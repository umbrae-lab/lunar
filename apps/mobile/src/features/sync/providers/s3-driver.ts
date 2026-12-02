import type {
  SyncConnectionTestResult,
  SyncFileInfo,
  SyncPutOptions,
  SyncStorageDriver,
  SyncTransferOptions,
} from '../domain/sync-types';
import { hmacSha256, hmacSha256Hex, sha256Hex } from '../services/sync-crypto';
import { joinSyncPath, normalizeSyncPath } from '../services/sync-path';

export interface S3DriverOptions {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly prefix?: string;
  readonly forcePathStyle?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

const EMPTY_PAYLOAD_HASH = sha256Hex('');

export class S3SyncDriver implements SyncStorageDriver {
  private readonly endpointUrl: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly prefix: string;
  private readonly forcePathStyle: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(options: S3DriverOptions) {
    const endpoint = options.endpoint.trim();
    if (!endpoint) throw new Error('S3 endpoint is required.');
    const bucket = options.bucket.trim();
    if (!bucket) throw new Error('S3 bucket is required.');
    if (!options.accessKeyId.trim() || !options.secretAccessKey.trim()) {
      throw new Error('S3 access key ID and secret access key are required.');
    }

    this.endpointUrl = new URL(endpoint);
    if (this.endpointUrl.protocol !== 'https:' && this.endpointUrl.protocol !== 'http:') {
      throw new Error('S3 endpoint must use HTTP or HTTPS.');
    }
    this.region = options.region.trim() || 'us-east-1';
    this.bucket = bucket;
    this.accessKeyId = options.accessKeyId.trim();
    this.secretAccessKey = options.secretAccessKey.trim();
    this.prefix = normalizeSyncPath(options.prefix ?? '');
    this.forcePathStyle = options.forcePathStyle ?? true;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  async testConnection(signal?: AbortSignal): Promise<SyncConnectionTestResult> {
    try {
      const query: Record<string, string> = {
        'list-type': '2',
        'max-keys': '1',
      };
      if (this.prefix) {
        query.prefix = `${this.prefix}/`;
      }
      const response = await this.signedRequest('GET', '', { query, signal });
      if (response.ok) {
        return { ok: true };
      }
      const body = await response.text().catch(() => '');
      const code = extractXmlTag(body, 'Code');
      const message = extractXmlTag(body, 'Message');
      return {
        ok: false,
        message: code && message ? `${code}: ${message}` : `S3 returned HTTP ${response.status}`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<SyncFileInfo | undefined> {
    const normalized = normalizeSyncPath(path);
    const response = await this.signedRequest('HEAD', this.objectKey(normalized), { signal });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`S3 HEAD ${normalized} failed (${response.status})`);
    }
    const sizeHeader = response.headers.get('content-length');
    const size = sizeHeader !== null && Number.isFinite(Number(sizeHeader)) ? Number(sizeHeader) : undefined;
    const etag = cleanEtag(response.headers.get('etag'));
    const lastModified = parseDate(response.headers.get('last-modified'));
    return { path: normalized, size, etag, lastModified };
  }

  async list(prefix: string, signal?: AbortSignal): Promise<readonly SyncFileInfo[]> {
    const normalizedPrefix = normalizeSyncPath(prefix);
    const fullPrefix = this.objectKey(normalizedPrefix);
    const queryPrefix = fullPrefix ? `${fullPrefix.replace(/\/+$/, '')}/` : '';
    const files: SyncFileInfo[] = [];
    let continuationToken: string | undefined;

    while (true) {
      const query: Record<string, string> = { 'list-type': '2' };
      if (queryPrefix) query.prefix = queryPrefix;
      if (continuationToken) query['continuation-token'] = continuationToken;

      const response = await this.signedRequest('GET', '', { query, signal });
      if (!response.ok) {
        throw new Error(`S3 ListObjectsV2 failed (${response.status})`);
      }
      const xml = await response.text();
      const page = parseS3ListObjectsV2(xml, this.prefix);
      files.push(...page.files);
      if (!page.isTruncated || !page.nextContinuationToken) {
        break;
      }
      continuationToken = page.nextContinuationToken;
    }

    return files;
  }

  async get(path: string, options?: SyncTransferOptions): Promise<Uint8Array | undefined> {
    const normalized = normalizeSyncPath(path);
    const response = await this.signedRequest('GET', this.objectKey(normalized), { signal: options?.signal });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`S3 GET ${normalized} failed (${response.status})`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    options?.onProgress?.(bytes.byteLength, bytes.byteLength);
    return bytes;
  }

  async put(path: string, data: Uint8Array, options?: SyncPutOptions): Promise<{ readonly etag?: string }> {
    const normalized = normalizeSyncPath(path);
    const headers: Record<string, string> = {
      'content-type': options?.contentType ?? 'application/octet-stream',
    };
    if (options?.ifMatch) {
      headers['if-match'] = options.ifMatch;
    }
    const response = await this.signedRequest('PUT', this.objectKey(normalized), {
      headers,
      body: data,
      signal: options?.signal,
    });
    if (!response.ok) {
      throw new Error(`S3 PUT ${normalized} failed (${response.status})`);
    }
    options?.onProgress?.(data.byteLength, data.byteLength);
    return { etag: cleanEtag(response.headers.get('etag')) };
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    const normalized = normalizeSyncPath(path);
    const response = await this.signedRequest('DELETE', this.objectKey(normalized), { signal });
    if (response.status === 404 || (response.status >= 200 && response.status < 300)) {
      return;
    }
    throw new Error(`S3 DELETE ${normalized} failed (${response.status})`);
  }

  private objectKey(relativePath: string): string {
    return joinSyncPath(this.prefix, relativePath);
  }

  private buildTarget(
    objectKey: string,
    query?: Readonly<Record<string, string>>,
  ): {
    readonly url: string;
    readonly host: string;
    readonly canonicalUri: string;
    readonly canonicalQuery: string;
  } {
    const basePath = normalizeSyncPath(this.endpointUrl.pathname);
    let host = this.endpointUrl.host;
    let rawSegments: string[];
    if (this.forcePathStyle) {
      rawSegments = [basePath, this.bucket, objectKey].filter(Boolean);
    } else {
      host = `${this.bucket}.${this.endpointUrl.host}`;
      rawSegments = [basePath, objectKey].filter(Boolean);
    }

    const joined = rawSegments.join('/');
    const canonicalUri = joined ? `/${joined.split('/').filter(Boolean).map(awsUriEncode).join('/')}` : '/';

    const canonicalQuery = query
      ? Object.entries(query)
          .sort(([leftKey, leftVal], [rightKey, rightVal]) =>
            leftKey === rightKey ? leftVal.localeCompare(rightVal) : leftKey.localeCompare(rightKey),
          )
          .map(([key, value]) => `${awsUriEncode(key)}=${awsUriEncode(value)}`)
          .join('&')
      : '';

    const url = `${this.endpointUrl.protocol}//${host}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
    return { url, host, canonicalUri, canonicalQuery };
  }

  private signedRequest(
    method: 'GET' | 'HEAD' | 'PUT' | 'DELETE',
    objectKey: string,
    options?: {
      readonly query?: Readonly<Record<string, string>>;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: Uint8Array;
      readonly signal?: AbortSignal;
    },
  ): Promise<Response> {
    const target = this.buildTarget(objectKey, options?.query);
    const payloadHash = options?.body ? sha256Hex(options.body) : EMPTY_PAYLOAD_HASH;
    const headers = signAwsV4Headers({
      method,
      host: target.host,
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      region: this.region,
      service: 's3',
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      payloadHash,
      extraHeaders: options?.headers,
      date: this.now(),
    });

    return this.fetchImpl(target.url, {
      method,
      headers,
      body: options?.body ? toRequestBody(options.body) : undefined,
      signal: options?.signal,
    });
  }
}

export interface AwsV4SignInput {
  readonly method: string;
  readonly host: string;
  readonly canonicalUri: string;
  readonly canonicalQuery: string;
  readonly region: string;
  readonly service: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly payloadHash: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly date: Date;
}

/** Computes AWS Signature Version 4 headers for an HTTP request. */
export function signAwsV4Headers(input: AwsV4SignInput): Record<string, string> {
  const amzDate = formatAmzDate(input.date);
  const dateStamp = amzDate.slice(0, 8);

  const canonicalHeaderMap: Record<string, string> = {
    host: input.host.toLowerCase(),
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [name, value] of Object.entries(input.extraHeaders ?? {})) {
    canonicalHeaderMap[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ');
  }

  const sortedNames = Object.keys(canonicalHeaderMap).sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${canonicalHeaderMap[name]}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    input.method.toUpperCase(),
    input.canonicalUri,
    input.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256Hex(kSigning, stringToSign);

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const requestHeaders: Record<string, string> = {
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  };
  for (const [name, value] of Object.entries(input.extraHeaders ?? {})) {
    requestHeaders[name] = value;
  }
  return requestHeaders;
}

export interface ParsedS3ListPage {
  readonly files: readonly SyncFileInfo[];
  readonly isTruncated: boolean;
  readonly nextContinuationToken?: string;
}

export function parseS3ListObjectsV2(xml: string, rootPrefix: string): ParsedS3ListPage {
  const normalizedRoot = normalizeSyncPath(rootPrefix);
  const rootWithSlash = normalizedRoot ? `${normalizedRoot}/` : '';
  const files: SyncFileInfo[] = [];
  const contentsRegex = /<Contents\b[^>]*>([\s\S]*?)<\/Contents>/gi;

  for (const match of xml.matchAll(contentsRegex)) {
    const block = match[1] ?? '';
    const rawKey = extractXmlTag(block, 'Key');
    if (!rawKey) continue;
    const key = decodeXmlEntities(rawKey);
    if (key.endsWith('/')) continue;

    let relative = key;
    if (rootWithSlash) {
      if (!key.startsWith(rootWithSlash)) continue;
      relative = key.slice(rootWithSlash.length);
    }
    const normalizedPath = normalizeSyncPath(relative);
    if (!normalizedPath) continue;

    const sizeText = extractXmlTag(block, 'Size');
    const size = sizeText !== undefined && Number.isFinite(Number(sizeText)) ? Number(sizeText) : undefined;
    const etag = cleanEtag(extractXmlTag(block, 'ETag') ?? null);
    const lastModified = parseDate(extractXmlTag(block, 'LastModified') ?? null);
    files.push({ path: normalizedPath, size, etag, lastModified });
  }

  const isTruncated = extractXmlTag(xml, 'IsTruncated')?.toLowerCase() === 'true';
  const token = extractXmlTag(xml, 'NextContinuationToken');
  return {
    files,
    isTruncated,
    nextContinuationToken: token ? decodeXmlEntities(token) : undefined,
  };
}

function formatAmzDate(date: Date): string {
  const iso = date.toISOString();
  // YYYY-MM-DDTHH:mm:ss.sssZ -> YYYYMMDDTHHMMSSZ
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function extractXmlTag(xml: string, name: string): string | undefined {
  const regex = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i');
  const match = regex.exec(xml);
  return match?.[1]?.trim();
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function cleanEtag(value: string | null): string | undefined {
  if (!value) return undefined;
  return (
    decodeXmlEntities(value)
      .trim()
      .replace(/^"(.*)"$/, '$1') || undefined
  );
}

function parseDate(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function toRequestBody(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
