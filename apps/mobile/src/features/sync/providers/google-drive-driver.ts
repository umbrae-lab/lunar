import type {
  SyncConnectionTestResult,
  SyncFileInfo,
  SyncPutOptions,
  SyncStorageDriver,
  SyncTransferOptions,
} from '../domain/sync-types';
import { utf8Encode } from '../services/sync-crypto';
import { normalizeSyncPath } from '../services/sync-path';

const DRIVE = 'https://www.googleapis.com/drive/v3/';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/';
const FILE_FIELDS = 'id,name,size,modifiedTime';
const OBJECT_PREFIX = 'lunar-sync-v1/';
const RESUMABLE_THRESHOLD = 5 * 1024 * 1024;

interface DriveUploadMetadata {
  readonly name: string;
  readonly parents: readonly ['appDataFolder'];
  readonly mimeType: string;
}

interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly size?: string;
  readonly modifiedTime?: string;
}

interface DriveFilePage {
  readonly files?: readonly DriveFile[];
  readonly nextPageToken?: string;
}

export class GoogleDriveSyncDriver implements SyncStorageDriver {
  constructor(private readonly request: (url: string, init: RequestInit) => Promise<Response>) {}

  async testConnection(signal?: AbortSignal): Promise<SyncConnectionTestResult> {
    try {
      await this.listPage(`name contains '${OBJECT_PREFIX}'`, undefined, signal, 1);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<SyncFileInfo | undefined> {
    const normalized = objectPath(path);
    const [file] = await this.find(normalized, signal);
    if (!file) return undefined;
    const response = await this.request(driveFileUrl(file.id, { fields: FILE_FIELDS }), { signal });
    if (response.status === 404) return undefined;
    expectOk(response, 'stat');
    const metadata = (await response.json()) as DriveFile;
    return { ...fileInfo(normalized, metadata), etag: response.headers.get('etag') ?? undefined };
  }

  async list(prefix: string, signal?: AbortSignal): Promise<readonly SyncFileInfo[]> {
    const path = normalizeSyncPath(prefix);
    const directory = path ? `${path}/` : '';
    const namePrefix = OBJECT_PREFIX + directory;
    const files = await this.listFiles(`name contains '${escapeQuery(namePrefix)}'`, signal);
    const selected = new Map<string, DriveFile>();
    for (const file of files.sort(compareFiles)) {
      if (!file.name.startsWith(namePrefix)) continue;
      const relative = file.name.slice(OBJECT_PREFIX.length);
      if (relative && !selected.has(relative)) selected.set(relative, file);
    }
    return [...selected.entries()].map(([relative, file]) => fileInfo(relative, file));
  }

  async get(path: string, options?: SyncTransferOptions): Promise<Uint8Array | undefined> {
    const [file] = await this.find(objectPath(path), options?.signal);
    if (!file) return undefined;
    const response = await this.request(driveFileUrl(file.id, { alt: 'media' }), { signal: options?.signal });
    if (response.status === 404) return undefined;
    expectOk(response, 'download');
    const data = new Uint8Array(await response.arrayBuffer());
    options?.onProgress?.(data.byteLength, data.byteLength);
    return data;
  }

  async put(path: string, data: Uint8Array, options?: SyncPutOptions): Promise<{ readonly etag?: string }> {
    const normalized = objectPath(path);
    const [file] = await this.find(normalized, options?.signal);
    const contentType = options?.contentType ?? 'application/octet-stream';
    if (/[^\x20-\x7e]/.test(contentType)) throw new Error('Invalid Google Drive upload content type.');
    if (!file && options?.ifMatch) throw new Error('The Google Drive file changed before upload.');
    const metadata: DriveUploadMetadata = {
      name: OBJECT_PREFIX + normalized,
      parents: ['appDataFolder'],
      mimeType: contentType,
    };
    let response: Response;
    if (data.byteLength > RESUMABLE_THRESHOLD) {
      response = await this.uploadLargeFile(file, metadata, data, options);
    } else if (file) {
      const headers: Record<string, string> = { 'Content-Type': contentType };
      if (options?.ifMatch) headers['If-Match'] = options.ifMatch;
      response = await this.request(
        apiUrl(UPLOAD, `files/${encodeURIComponent(file.id)}`, { uploadType: 'media', fields: FILE_FIELDS }),
        { method: 'PATCH', body: data.slice().buffer, headers, signal: options?.signal },
      );
    } else {
      const boundary = `lunar-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
      response = await this.request(apiUrl(UPLOAD, 'files', { uploadType: 'multipart', fields: FILE_FIELDS }), {
        method: 'POST',
        body: multipartBody(boundary, metadata, data),
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        signal: options?.signal,
      });
    }
    expectOk(response, 'upload');
    await response.arrayBuffer();
    options?.onProgress?.(data.byteLength, data.byteLength);
    return { etag: response.headers.get('etag') ?? undefined };
  }

  private async uploadLargeFile(
    file: DriveFile | undefined,
    metadata: DriveUploadMetadata,
    data: Uint8Array,
    options?: SyncPutOptions,
  ): Promise<Response> {
    const path = file ? `files/${encodeURIComponent(file.id)}` : 'files';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': metadata.mimeType,
      'X-Upload-Content-Length': String(data.byteLength),
    };
    if (options?.ifMatch) headers['If-Match'] = options.ifMatch;
    const start = await this.request(apiUrl(UPLOAD, path, { uploadType: 'resumable', fields: FILE_FIELDS }), {
      method: file ? 'PATCH' : 'POST',
      headers,
      body: JSON.stringify(file ? {} : metadata),
      signal: options?.signal,
    });
    expectOk(start, 'start upload');
    const location = start.headers.get('location');
    await start.arrayBuffer();
    const target = location && new URL(location, UPLOAD);
    if (
      !target ||
      target.origin !== 'https://www.googleapis.com' ||
      !/^\/upload\/drive\/v3\/files(?:\/[^/]+)?$/.test(target.pathname) ||
      !target.searchParams.has('upload_id') ||
      target.username ||
      target.password
    ) {
      throw new Error('Google Drive did not return a valid upload session.');
    }
    return this.request(target.href, {
      method: 'PUT',
      headers: { 'Content-Type': metadata.mimeType },
      body: data.slice().buffer,
      signal: options?.signal,
    });
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    for (const file of await this.find(objectPath(path), signal)) {
      const response = await this.request(driveFileUrl(file.id), { method: 'DELETE', signal });
      if (response.status !== 404) expectOk(response, 'delete');
    }
  }

  private async find(path: string, signal?: AbortSignal): Promise<DriveFile[]> {
    const files = await this.listFiles(`name = '${escapeQuery(OBJECT_PREFIX + path)}'`, signal);
    return files.filter((file) => file.name === OBJECT_PREFIX + path).sort(compareFiles);
  }

  private async listFiles(query: string, signal?: AbortSignal): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    const seen = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await this.listPage(query, pageToken, signal);
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (seen.has(pageToken)) throw new Error('Google Drive repeated a list page.');
        seen.add(pageToken);
      }
    } while (pageToken);
    return files;
  }

  private async listPage(
    query: string,
    pageToken: string | undefined,
    signal?: AbortSignal,
    pageSize = 100,
  ): Promise<DriveFilePage> {
    const response = await this.request(
      apiUrl(DRIVE, 'files', {
        spaces: 'appDataFolder',
        q: `trashed = false and ${query}`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: String(pageSize),
        ...(pageToken ? { pageToken } : {}),
      }),
      { signal },
    );
    expectOk(response, 'list');
    return (await response.json()) as DriveFilePage;
  }
}

function driveFileUrl(id: string, params?: Record<string, string>): string {
  return apiUrl(DRIVE, `files/${encodeURIComponent(id)}`, params);
}

function apiUrl(base: string, resource: string, params?: Record<string, string>): string {
  return base + resource + (params ? `?${new URLSearchParams(params)}` : '');
}

function objectPath(path: string): string {
  const normalized = normalizeSyncPath(path);
  if (!normalized) throw new RangeError('A Google Drive sync file requires a path.');
  return normalized;
}

function escapeQuery(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

/** Drive allows duplicate names when two devices create the same object concurrently. */
function compareFiles(left: DriveFile, right: DriveFile): number {
  const leftTime = Date.parse(left.modifiedTime ?? '') || 0;
  const rightTime = Date.parse(right.modifiedTime ?? '') || 0;
  return rightTime - leftTime || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function fileInfo(path: string, file: DriveFile): SyncFileInfo {
  const size = Number(file.size);
  const modified = Date.parse(file.modifiedTime ?? '');
  return {
    path,
    size: Number.isSafeInteger(size) && size >= 0 ? size : undefined,
    lastModified: Number.isFinite(modified) ? modified : undefined,
  };
}

function multipartBody(boundary: string, metadata: DriveUploadMetadata, data: Uint8Array): ArrayBuffer {
  const head = utf8Encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`,
  );
  const tail = utf8Encode(`\r\n--${boundary}--\r\n`);
  const bytes = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  bytes.set(head);
  bytes.set(data, head.byteLength);
  bytes.set(tail, head.byteLength + data.byteLength);
  return bytes.buffer;
}

function expectOk(response: Response, operation: string): void {
  if (!response.ok) {
    if (response.body) void response.body.cancel().catch(() => undefined);
    throw new Error(`Google Drive ${operation} failed (HTTP ${response.status}).`);
  }
}
