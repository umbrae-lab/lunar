import type { NetworkAPI, NetworkResponse } from '@umbrae-labs/lunar-plugin-sdk';

import { LNOVEL_ORIGIN, normalizeImageUrl } from './content';
import type {
  DownloadedImage,
  LnovelAuthor,
  LnovelBook,
  LnovelChapter,
  LnovelChapterRef,
  LnovelTop,
  LnovelTopItem,
  LnovelVolume,
  LnovelVolumeSummary,
} from './models';

const REQUEST_TIMEOUT_MS = 30_000;

/** The weekly ranking is the only listing the public site itself renders. */
const TOP_PATH = '/api/bili/top/weekvisit';

export class LnovelClient {
  constructor(private readonly network: Pick<NetworkAPI, 'request'>) {}

  async top(signal?: AbortSignal): Promise<LnovelTop> {
    return parseTop(await this.json(TOP_PATH, signal));
  }

  async getBook(nid: number, signal?: AbortSignal): Promise<LnovelBook> {
    return parseBook(await this.json(`/api/bili/novel/${nid}`, signal), nid);
  }

  async getVolume(nid: number, vid: number, signal?: AbortSignal): Promise<LnovelVolume> {
    const volume = parseVolume(await this.json(`/api/bili/novel/${nid}/vol/${vid}`, signal), nid, vid);
    if (!volume.done || volume.chapters.length === 0) {
      throw new Error('本卷内容尚未准备好，请稍后重试。');
    }
    return volume;
  }

  async getChapter(nid: number, cid: number, signal?: AbortSignal): Promise<LnovelChapter> {
    return parseChapter(await this.json(`/api/bili/novel/${nid}/chapter/${cid}`, signal), nid, cid);
  }

  async getImage(url: string, signal?: AbortSignal): Promise<DownloadedImage> {
    const normalized = normalizeImageUrl(url);
    const response = await this.requestNetwork(normalized, signal, 'bytes');
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`封面或插图下载失败（HTTP ${response.status}）。`);
    }
    const format = imageFormat(header(response.headers, 'content-type'), response.bytes);
    if (!format) throw new Error('图片格式不受支持，无法生成完整 EPUB。');
    return { url: normalized, bytes: response.bytes, ...format };
  }

  private async json(path: string, signal?: AbortSignal): Promise<unknown> {
    const response = await this.requestUrl(`${LNOVEL_ORIGIN}${path}`, signal);
    try {
      return JSON.parse(response.body) as unknown;
    } catch {
      throw new Error('lnovel 返回了无法解析的数据。');
    }
  }

  private async requestUrl(
    url: string,
    signal?: AbortSignal,
    responseType: 'text' | 'bytes' = 'text',
  ): Promise<NetworkResponse> {
    const response = await this.requestNetwork(url, signal, responseType);
    if (response.status < 200 || response.status >= 300) throw new Error(httpMessage(response.status));
    return response;
  }

  private async requestNetwork(
    url: string,
    signal: AbortSignal | undefined,
    responseType: 'text' | 'bytes',
  ): Promise<NetworkResponse> {
    try {
      return await this.network.request({
        url,
        responseType,
        timeoutMs: REQUEST_TIMEOUT_MS,
        signal,
      });
    } catch (error) {
      throw mapNetworkError(error);
    }
  }
}

/** Accepts a numeric ID or a book URL from lnovel or its BiliNovel source. */
export function parseNovelId(value: string): number | undefined {
  const input = value.trim();
  if (/^\d+$/.test(input)) return normalizeNovelId(input);
  const match =
    /(?:^|\/)bili\/novel\/(\d+)(?:[/?#]|$)/i.exec(input) ??
    /^(?:https?:\/\/)?(?:www\.)?(?:linovelib\.com|bilinovel\.(?:com|net))\/novel\/(\d+)(?:\.html|\/(?:vol_\d+\.html)?)(?:[?#]|$)/i.exec(
      input,
    );
  return match ? normalizeNovelId(match[1]!) : undefined;
}

export function parseTop(payload: unknown): LnovelTop {
  const data = payloadData(payload);
  const items = asArray(data.items).flatMap((item) => {
    const parsed = parseTopItem(item);
    return parsed ? [parsed] : [];
  });
  return { title: asString(data.title)?.trim() || '周点击榜', items };
}

export function parseBook(payload: unknown, nid: number): LnovelBook {
  const data = payloadData(payload);
  const actual = asInteger(data.nid);
  if (actual !== nid) throw new Error('lnovel 返回了其他书籍的数据。');
  if (data.isDeleted === true) throw new Error('这本书已被来源站移除。');
  const name = asString(data.name)?.trim();
  if (!name) throw new Error(`找不到书籍 ID ${nid}，请检查编号。`);
  const volumes = requireAll(
    asArray(data.volumes).map((item) => parseVolumeSummary(item, nid)),
    '书籍的分卷数据无效，请稍后重试。',
  );
  if (new Set(volumes.map((volume) => volume.vid)).size !== volumes.length) {
    throw new Error('书籍的分卷数据包含重复项，请稍后重试。');
  }
  return {
    nid,
    name,
    authors: parseAuthors(data.authors),
    labels: parseLabels(data.labels),
    description: asString(data.description) ?? '',
    cover: asString(data.cover) || undefined,
    updatedAt: asString(data.updatedAt) ?? '',
    isDeleted: false,
    volumes,
  };
}

export function parseVolume(payload: unknown, nid: number, vid: number): LnovelVolume {
  const data = payloadData(payload);
  if (asInteger(data.nid) !== nid || asInteger(data.vid) !== vid) {
    throw new Error('lnovel 返回了其他分卷的数据。');
  }
  const chapters = requireAll(
    asArray(data.chapters).map((item) => parseChapterRef(item, nid, vid)),
    '分卷目录数据无效，请稍后重试。',
  );
  const unique = new Set(chapters.map((chapter) => chapter.cid));
  if (unique.size !== chapters.length) throw new Error('分卷目录包含重复章节，请稍后重试。');
  return {
    nid,
    vid,
    name: asString(data.name)?.trim() || '',
    authors: parseAuthors(data.authors),
    labels: parseLabels(data.labels),
    description: asString(data.description) ?? '',
    cover: asString(data.cover) || undefined,
    updatedAt: asString(data.updatedAt) ?? '',
    done: data.done === true,
    chapters,
  };
}

export function parseChapter(payload: unknown, nid: number, cid: number): LnovelChapter {
  const data = payloadData(payload);
  if (asInteger(data.nid) !== nid || asInteger(data.cid) !== cid) {
    throw new Error('lnovel 返回了其他章节的数据。');
  }
  const vid = asInteger(data.vid);
  if (data.vid !== undefined && (vid === undefined || vid < 0)) {
    throw new Error('lnovel 返回了无效的章节分卷编号。');
  }
  const title = asString(data.title)?.trim();
  const content = asString(data.content);
  if (!title || !content) throw new Error(`章节 ${cid} 没有可用的正文。`);
  return { nid, vid, cid, title, content };
}

function parseTopItem(value: unknown): LnovelTopItem | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const nid = asInteger(item.nid);
  const title = asString(item.title)?.trim();
  if (nid === undefined || nid < 0 || !title) return undefined;
  return {
    rank: asInteger(item.rank) || undefined,
    nid,
    title,
    cover: asString(item.cover) || undefined,
    author: asString(item.author) || undefined,
    library: asString(item.library) || undefined,
    status: asString(item.status) || undefined,
    updatedAt: asString(item.updatedAt) || undefined,
    latestChapter: asString(item.latestChapter) || undefined,
    description: asString(item.description) || undefined,
  };
}

function parseVolumeSummary(value: unknown, nid: number): LnovelVolumeSummary | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const vid = asInteger(item.vid);
  const title = asString(item.title)?.trim();
  if ((item.nid !== undefined && item.nid !== nid) || vid === undefined || vid < 0 || !title) return undefined;
  return {
    nid,
    vid,
    title,
    cover: asString(item.cover) ?? '',
    volume: asString(item.volume) ?? '',
  };
}

function parseChapterRef(value: unknown, nid: number, vid: number): LnovelChapterRef | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const cid = asInteger(item.cid);
  const title = asString(item.title)?.trim();
  if (cid === undefined || cid < 0 || !title) return undefined;
  if (asInteger(item.nid) !== nid || asInteger(item.vid) !== vid) return undefined;
  return { nid, vid, cid, title };
}

function parseAuthors(value: unknown): readonly LnovelAuthor[] {
  return asArray(value).flatMap((item) => {
    const author = asRecord(item);
    const name = asString(author?.name)?.trim();
    const position = asString(author?.position)?.trim();
    return name && position ? [{ name, position }] : [];
  });
}

function parseLabels(value: unknown): readonly string[] {
  return asArray(value)
    .map((item) => asString(item)?.trim())
    .filter((item): item is string => Boolean(item));
}

function payloadData(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload);
  if (!root || root.ok !== true) {
    throw new Error(asString(root?.message) || 'lnovel 没有返回可用的数据。');
  }
  const data = asRecord(root.data);
  if (!data) throw new Error('lnovel 没有返回可用的数据。');
  return data;
}

function httpMessage(status: number): string {
  if (status === 404) return 'lnovel 找不到对应的书籍或分卷。';
  if (status === 408 || status === 504) return 'lnovel 抓取超时，请稍后重试。';
  if (status === 429) return 'lnovel 请求过于频繁，请稍后重试。';
  if (status >= 500) return 'lnovel 服务暂时不可用，请稍后重试。';
  return `lnovel 请求失败（HTTP ${status}）。`;
}

function header(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

function imageFormat(
  contentType: string | undefined,
  bytes: Uint8Array,
): Pick<DownloadedImage, 'mediaType' | 'extension'> | undefined {
  if (bytes.byteLength < 4) return undefined;
  const type = contentType?.split(';')[0]?.trim().toLowerCase();
  if (type === 'image/avif' || ascii(bytes, 4, 8) === 'ftyp') return undefined;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mediaType: 'image/png', extension: 'png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mediaType: 'image/jpeg', extension: 'jpg' };
  }
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') {
    return { mediaType: 'image/gif', extension: 'gif' };
  }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
    return { mediaType: 'image/webp', extension: 'webp' };
  }
  return undefined;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function normalizeNovelId(value: string): number | undefined {
  const nid = Number(value);
  return Number.isSafeInteger(nid) && nid >= 0 ? nid : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function requireAll<T>(items: readonly (T | undefined)[], message: string): T[] {
  if (items.some((item) => item === undefined)) throw new Error(message);
  return items as T[];
}

/** The host reports transport failures with SDK error codes; keep the toast useful. */
function mapNetworkError(error: unknown): unknown {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  if (code === 'TIMEOUT') return new Error('lnovel 请求超时，请稍后重试。');
  if (code === 'QUOTA_EXCEEDED') return new Error('lnovel 返回的数据过大，无法导入。');
  if (code === 'NETWORK_DENIED') return new Error('lnovel 网络请求失败，请稍后重试。');
  return error;
}
