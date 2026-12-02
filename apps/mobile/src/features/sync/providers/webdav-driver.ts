import type {
  SyncConnectionTestResult,
  SyncFileInfo,
  SyncPutOptions,
  SyncStorageDriver,
  SyncTransferOptions,
} from '../domain/sync-types';
import { encodeBase64, utf8Encode } from '../services/sync-crypto';
import { encodeSyncUrlPath, joinSyncPath, normalizeSyncPath, parentSyncDirectories } from '../services/sync-path';

export interface WebDavDriverOptions {
  readonly url: string;
  readonly username?: string;
  readonly password?: string;
  readonly rootPath?: string;
  readonly fetchImpl?: typeof fetch;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getetag/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>`;

export class WebDavSyncDriver implements SyncStorageDriver {
  private readonly baseUrl: string;
  private readonly basePathname: string;
  private readonly authHeader?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly ensuredDirs = new Set<string>();

  constructor(options: WebDavDriverOptions) {
    const rawUrl = options.url.trim();
    if (!rawUrl) {
      throw new Error('WebDAV URL is required.');
    }
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('WebDAV URL must use HTTP or HTTPS.');
    }
    const rootSegment = normalizeSyncPath(options.rootPath ?? '');
    const baseSegments = [normalizeSyncPath(parsed.pathname), rootSegment].filter(Boolean).join('/');
    const encodedPath = baseSegments ? `/${encodeSyncUrlPath(baseSegments)}` : '';
    this.baseUrl = `${parsed.origin}${encodedPath}`.replace(/\/+$/, '');
    this.basePathname = `${encodedPath}/`.replace(/\/+/g, '/');

    if (options.username || options.password) {
      const token = encodeBase64(utf8Encode(`${options.username ?? ''}:${options.password ?? ''}`));
      this.authHeader = `Basic ${token}`;
    }
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async testConnection(signal?: AbortSignal): Promise<SyncConnectionTestResult> {
    try {
      await this.ensureDirectory('', signal);
      const response = await this.request(this.directoryUrl(''), {
        method: 'PROPFIND',
        headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
        body: PROPFIND_BODY,
        signal,
      });
      if (response.status >= 200 && response.status < 300) {
        return { ok: true };
      }
      if (response.status === 401 || response.status === 403) {
        return { ok: false, message: `Authentication failed (${response.status})` };
      }
      return { ok: false, message: `Server returned HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<SyncFileInfo | undefined> {
    const normalized = normalizeSyncPath(path);
    const response = await this.request(this.fileUrl(normalized), { method: 'HEAD', signal });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`WebDAV HEAD ${normalized} failed (${response.status})`);
    }
    const sizeHeader = response.headers.get('content-length');
    const size = sizeHeader !== null && Number.isFinite(Number(sizeHeader)) ? Number(sizeHeader) : undefined;
    const etag = cleanEtag(response.headers.get('etag'));
    const lastModified = parseHttpDate(response.headers.get('last-modified'));
    return { path: normalized, size, etag, lastModified };
  }

  async list(prefix: string, signal?: AbortSignal): Promise<readonly SyncFileInfo[]> {
    const normalizedPrefix = normalizeSyncPath(prefix);
    const results: SyncFileInfo[] = [];
    await this.walkDirectory(normalizedPrefix, results, signal);
    return results;
  }

  async get(path: string, options?: SyncTransferOptions): Promise<Uint8Array | undefined> {
    const normalized = normalizeSyncPath(path);
    const response = await this.request(this.fileUrl(normalized), { method: 'GET', signal: options?.signal });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`WebDAV GET ${normalized} failed (${response.status})`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    options?.onProgress?.(bytes.byteLength, bytes.byteLength);
    return bytes;
  }

  async put(path: string, data: Uint8Array, options?: SyncPutOptions): Promise<{ readonly etag?: string }> {
    const normalized = normalizeSyncPath(path);
    for (const dir of parentSyncDirectories(normalized)) {
      await this.ensureDirectory(dir, options?.signal);
    }
    await this.ensureDirectory('', options?.signal);

    const headers: Record<string, string> = {
      'Content-Type': options?.contentType ?? 'application/octet-stream',
    };
    if (options?.ifMatch) {
      headers['If-Match'] = options.ifMatch;
    }

    const response = await this.request(this.fileUrl(normalized), {
      method: 'PUT',
      headers,
      body: toRequestBody(data),
      signal: options?.signal,
    });
    if (!response.ok) {
      throw new Error(`WebDAV PUT ${normalized} failed (${response.status})`);
    }
    options?.onProgress?.(data.byteLength, data.byteLength);
    return { etag: cleanEtag(response.headers.get('etag')) };
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    const normalized = normalizeSyncPath(path);
    const response = await this.request(this.fileUrl(normalized), { method: 'DELETE', signal });
    if (response.status === 404 || (response.status >= 200 && response.status < 300)) {
      return;
    }
    throw new Error(`WebDAV DELETE ${normalized} failed (${response.status})`);
  }

  private async walkDirectory(dirPath: string, output: SyncFileInfo[], signal?: AbortSignal): Promise<void> {
    const response = await this.request(this.directoryUrl(dirPath), {
      method: 'PROPFIND',
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY,
      signal,
    });
    if (response.status === 404) return;
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`WebDAV PROPFIND ${dirPath || '/'} failed (${response.status})`);
    }
    const xml = await response.text();
    const entries = parseWebDavPropfind(xml, this.basePathname);
    const currentNormalized = normalizeSyncPath(dirPath);

    for (const entry of entries) {
      if (entry.path === currentNormalized) continue;
      if (currentNormalized && !entry.path.startsWith(`${currentNormalized}/`)) continue;
      if (entry.isCollection) {
        await this.walkDirectory(entry.path, output, signal);
      } else if (entry.path) {
        output.push({
          path: entry.path,
          size: entry.size,
          etag: entry.etag,
          lastModified: entry.lastModified,
        });
      }
    }
  }

  private async ensureDirectory(relativeDir: string, signal?: AbortSignal): Promise<void> {
    const normalized = normalizeSyncPath(relativeDir);
    if (this.ensuredDirs.has(normalized)) return;

    const segments = normalized ? normalized.split('/') : [];
    // Ensure root first if rootPath is non-empty and not yet ensured.
    if (!this.ensuredDirs.has('')) {
      if (this.basePathname !== '/') {
        const rootResponse = await this.request(this.directoryUrl(''), { method: 'MKCOL', signal });
        if (
          (rootResponse.status >= 200 && rootResponse.status < 300) ||
          rootResponse.status === 405 ||
          rootResponse.status === 301 ||
          rootResponse.status === 409
        ) {
          this.ensuredDirs.add('');
        } else if (rootResponse.status === 401 || rootResponse.status === 403) {
          throw new Error(`WebDAV authentication failed (${rootResponse.status})`);
        }
      } else {
        this.ensuredDirs.add('');
      }
    }

    let current = '';
    for (const segment of segments) {
      current = joinSyncPath(current, segment);
      if (this.ensuredDirs.has(current)) continue;
      const response = await this.request(this.directoryUrl(current), { method: 'MKCOL', signal });
      if ((response.status >= 200 && response.status < 300) || response.status === 405 || response.status === 301) {
        this.ensuredDirs.add(current);
      } else if (response.status === 401 || response.status === 403) {
        throw new Error(`WebDAV authentication failed (${response.status})`);
      } else if (response.status !== 409) {
        throw new Error(`WebDAV MKCOL ${current} failed (${response.status})`);
      }
    }
  }

  private fileUrl(relativePath: string): string {
    const encoded = encodeSyncUrlPath(relativePath);
    return encoded ? `${this.baseUrl}/${encoded}` : this.baseUrl;
  }

  private directoryUrl(relativePath: string): string {
    const encoded = encodeSyncUrlPath(relativePath);
    return encoded ? `${this.baseUrl}/${encoded}/` : `${this.baseUrl}/`;
  }

  private request(url: string, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = {};
    if (init.headers) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key] = value;
      }
    }
    if (this.authHeader) {
      headers.Authorization = this.authHeader;
    }
    return this.fetchImpl(url, { ...init, headers });
  }
}

export interface ParsedWebDavEntry {
  readonly path: string;
  readonly isCollection: boolean;
  readonly size?: number;
  readonly etag?: string;
  readonly lastModified?: number;
}

/** Parses WebDAV PROPFIND multistatus XML responses across common server XML namespace prefixes. */
export function parseWebDavPropfind(xml: string, basePathname: string): readonly ParsedWebDavEntry[] {
  const normalizedBase = basePathname.endsWith('/') ? basePathname : `${basePathname}/`;
  const decodedBase = safeDecodePath(normalizedBase);
  const entries: ParsedWebDavEntry[] = [];
  const responseRegex = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;

  for (const match of xml.matchAll(responseRegex)) {
    const block = match[1] ?? '';
    const rawHref = extractXmlTag(block, 'href');
    if (!rawHref) continue;

    let pathname = decodeXmlEntities(rawHref.trim());
    if (/^https?:\/\//i.test(pathname)) {
      try {
        pathname = new URL(pathname).pathname;
      } catch {
        continue;
      }
    }
    const decodedPath = safeDecodePath(pathname);
    const isCollection =
      /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(block) ||
      (decodedPath.endsWith('/') && !extractXmlTag(block, 'getcontentlength'));

    let relative: string;
    const comparablePath = decodedPath.endsWith('/') ? decodedPath : `${decodedPath}/`;
    if (comparablePath === decodedBase) {
      relative = '';
    } else if (decodedPath.startsWith(decodedBase)) {
      relative = decodedPath.slice(decodedBase.length);
    } else if (decodedBase !== '/' && decodedPath.startsWith(decodedBase.slice(0, -1))) {
      relative = decodedPath.slice(decodedBase.length - 1);
    } else {
      continue;
    }

    const normalizedRelative = normalizeSyncPath(relative);
    const lengthText = extractXmlTag(block, 'getcontentlength');
    const size = lengthText !== undefined && Number.isFinite(Number(lengthText)) ? Number(lengthText) : undefined;
    const etag = cleanEtag(extractXmlTag(block, 'getetag') ?? null);
    const lastModified = parseHttpDate(extractXmlTag(block, 'getlastmodified') ?? null);

    entries.push({
      path: normalizedRelative,
      isCollection,
      size,
      etag,
      lastModified,
    });
  }

  return entries;
}

function extractXmlTag(xml: string, localName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`,
    'i',
  );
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

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function cleanEtag(value: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = decodeXmlEntities(value).trim();
  return trimmed.replace(/^W\//i, '').replace(/^"(.*)"$/, '$1') || undefined;
}

function parseHttpDate(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function toRequestBody(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
