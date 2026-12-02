import type { NetworkAPI, NetworkResponse } from '@umbrae-labs/lunar-plugin-sdk';

import { attribute, extractDiv, plainText } from './html';
import type {
  DownloadedImage,
  Wenku8Book,
  Wenku8BookDetail,
  Wenku8ChapterContent,
  Wenku8ChapterRef,
  Wenku8ContentBlock,
  Wenku8FeedBook,
  Wenku8FeedSection,
  Wenku8Volume,
} from './models';

const DEFAULT_ORIGINS = ['https://www.wenku8.cc', 'https://www.wenku8.net'];

/** Sections of the WAP home page, keyed by the source's own title. */
const FEED_SECTIONS: Readonly<Record<string, string>> = {
  最近更新: 'lastupdate',
  新书风云榜: 'postdate',
  今日热榜: 'dayvisit',
  每周书单: 'weekly',
};

/** Home page order: what the user came for first, editorial lists last. */
const FEED_ORDER = ['lastupdate', 'postdate', 'dayvisit', 'weekly'];

/** The WAP reader serves one chapter in pages; this size returns it in one response. */
const WAP_PAGE_SIZE = 20_000;

/** Guard against a damaged pagination counter turning into an endless catalog walk. */
const MAX_CATALOG_PAGES = 40;
const MAX_CHAPTER_PAGES = 40;

/** A Wenku8 address inside pasted text, such as a share message; the scheme may be missing. */
const PASTED_URL =
  /(?:^|[^\w.-])((?:https?:\/\/)?(?:www\.)?wenku8\.(?:cc|net)(?::\d+)?\/[^\s，。！？、）)」』】"'<>]*)/i;

/**
 * Accepts a book ID, or a book, catalogue or chapter page URL from either known Wenku8 mirror,
 * also when the URL sits inside pasted text.
 */
export function parseBookId(value: string): string | undefined {
  const input = value.trim();
  if (/^[1-9]\d*$/.test(input)) return input;

  const pasted = PASTED_URL.exec(input)?.[1];
  if (!pasted) return undefined;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(pasted) ? pasted : `https://${pasted}`);
  } catch {
    return undefined;
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !/^(www\.)?wenku8\.(cc|net)$/.test(url.hostname) ||
    url.port ||
    url.username ||
    url.password
  ) {
    return undefined;
  }
  return bookIdFromPath(url);
}

function bookIdFromPath(url: URL): string | undefined {
  const path = url.pathname;
  let id: string | null | undefined;
  if (path === '/wap/article/articleinfo.php' || path === '/modules/article/articleinfo.php') {
    id = url.searchParams.get('id');
  } else if (path === '/modules/article/reader.php') {
    id = url.searchParams.get('aid');
  } else {
    id = /^\/book\/([1-9]\d*)\.htm$/.exec(path)?.[1];
    // Catalogue and chapter pages live under /novel/<id ÷ 1000>/<id>/.
    const catalog = /^\/novel\/(\d+)\/([1-9]\d*)\/(?:index\.htm|\d+\.htm)?$/.exec(path);
    if (!id && catalog && Math.floor(Number(catalog[2]) / 1_000) === Number(catalog[1])) id = catalog[2];
  }
  return id && /^[1-9]\d*$/.test(id) ? id : undefined;
}

export interface BookLoadOptions {
  readonly signal?: AbortSignal;
  readonly onCatalogProgress?: (page: number, pages: number) => void;
}

export class Wenku8Client {
  /** The desktop reader sits behind a bot challenge on some networks; stop retrying once it fails. */
  private desktopReaderBlocked = false;
  /** The mirror that answered last; one origin is often blocked where the other is not. */
  private activeOrigin = 0;

  constructor(
    private readonly network: Pick<NetworkAPI, 'request'>,
    private readonly origins: readonly string[] = DEFAULT_ORIGINS,
  ) {}

  /** The WAP home page sections: recently updated, new books, hot books and the weekly list. */
  async feed(signal?: AbortSignal): Promise<readonly Wenku8FeedSection[]> {
    return parseFeed(await this.get('/wap/', signal));
  }

  async getBook(id: string, options: BookLoadOptions = {}): Promise<Wenku8BookDetail> {
    const book = await this.detail(id, options.signal);
    const volumes = await this.catalog(id, options);
    if (volumes.length === 0) throw new Error(`书籍 ${id} 没有公开目录。`);
    return { book, volumes };
  }

  async getChapter(bookId: string, chapterId: string, signal?: AbortSignal): Promise<Wenku8ChapterContent> {
    const content =
      (await this.desktopChapter(bookId, chapterId, signal)) ?? (await this.wapChapter(bookId, chapterId, signal));
    if (content.blocks.length === 0 && !content.illustrationsOnly) {
      throw new Error(`章节 ${chapterId} 没有公开正文。`);
    }
    return content;
  }

  async getImage(url: string, signal?: AbortSignal): Promise<DownloadedImage> {
    const normalized = normalizeImageUrl(url);
    const candidates = [...new Set([normalized, fallbackImageUrl(normalized)])];
    let failure: unknown;
    for (const candidate of candidates) {
      try {
        const response = await this.request(candidate, signal, 'bytes');
        const format = imageFormat(response.bytes);
        if (!format) throw new Error(`不支持的图片格式：${candidate}`);
        return { url: candidate, bytes: response.bytes, ...format };
      } catch (error) {
        if (isCancellation(error)) throw error;
        failure = error;
      }
    }
    throw failure;
  }

  /** The desktop book page carries status, tags, heat and length; the WAP page is the fallback. */
  private async detail(id: string, signal?: AbortSignal): Promise<Wenku8Book> {
    try {
      const book = parseBookDetail(await this.get(`/book/${id}.htm?charset=utf-8`, signal), id);
      if (book.title) return book;
    } catch (error) {
      if (signal?.aborted || isCancellation(error)) throw error;
    }
    const fallback = parseWapBookDetail(await this.get(`/wap/article/articleinfo.php?id=${id}`, signal), id);
    if (fallback.title) return fallback;
    throw new Error(`找不到书籍 ID ${id}，请检查编号。`);
  }

  /** The WAP catalog paginates by chapter; every page after the first appends to the same volumes. */
  private async catalog(id: string, options: BookLoadOptions): Promise<readonly Wenku8Volume[]> {
    const pages: string[] = [];
    let total = 1;
    for (let page = 1; page <= total; page++) {
      const html = await this.get(`/wap/article/readbook.php?aid=${id}&page=${page}`, options.signal);
      const pagination = catalogPagination(html);
      if (page === 1) total = pagination?.total ?? total;
      if (
        total > MAX_CATALOG_PAGES ||
        (page > 1 && !pagination) ||
        (pagination && !matchesPage(pagination, page, total))
      ) {
        throw new Error('目录页数异常，已停止读取。');
      }
      if (total > 1 && !catalogTokens(html, id).some((token) => token.chapter)) {
        throw new Error(`目录第 ${page} 页没有可用章节，请稍后重试。`);
      }
      pages.push(html);
      options.onCatalogProgress?.(page, total);
    }
    return parseCatalogPages(pages, id);
  }

  /** Returns undefined when the desktop reader is unavailable, so the caller can use the WAP text. */
  private async desktopChapter(
    bookId: string,
    chapterId: string,
    signal?: AbortSignal,
  ): Promise<Wenku8ChapterContent | undefined> {
    if (this.desktopReaderBlocked) return undefined;
    try {
      const content = parseChapter(
        await this.get(`/modules/article/reader.php?aid=${bookId}&cid=${chapterId}&charset=utf-8`, signal),
      );
      // An empty chapter is not a blocked one: keep the desktop reader for the next chapter.
      if (content.blocks.length > 0) return content;
      return undefined;
    } catch (error) {
      if (isCancellation(error)) throw error;
      this.desktopReaderBlocked = true;
      return undefined;
    }
  }

  private async wapChapter(bookId: string, chapterId: string, signal?: AbortSignal): Promise<Wenku8ChapterContent> {
    const path = `/wap/article/readchapter.php?aid=${bookId}&cid=${chapterId}&psize=${WAP_PAGE_SIZE}`;
    const blocks: Wenku8ContentBlock[] = [];
    let total = 1;
    for (let page = 1; page <= total; page++) {
      const parsed = parseWapChapterPage(await this.get(`${path}&page=${page}`, signal));
      if (page === 1) total = parsed.pagination[0]?.total ?? total;
      if (
        total > MAX_CHAPTER_PAGES ||
        (page > 1 && parsed.pagination.length === 0) ||
        parsed.pagination.some((pagination) => !matchesPage(pagination, page, total))
      ) {
        throw new Error('章节页数异常，已停止读取。');
      }
      if (parsed.blocks.length === 0) throw new Error(`章节 ${chapterId} 第 ${page} 页没有公开正文。`);
      blocks.push(...parsed.blocks);
    }
    // The WAP reader replaces illustration-only chapters with a notice pointing at the desktop site.
    if (blocks.every((block) => block.type === 'text' && /纯图片内容|点击转跳主站看图/.test(block.text))) {
      return { blocks: [], illustrationsOnly: true };
    }
    return { blocks };
  }

  /** Mirrors serve the same pages; the first one that answers keeps the traffic. */
  private async get(path: string, signal?: AbortSignal): Promise<string> {
    const ordered = [
      this.origins[this.activeOrigin]!,
      ...this.origins.filter((_, index) => index !== this.activeOrigin),
    ];
    let failure: unknown;
    for (const origin of ordered) {
      try {
        const body = await this.fetchText(`${origin}${path}`, signal);
        this.activeOrigin = this.origins.indexOf(origin);
        return body;
      } catch (error) {
        if (isCancellation(error)) throw error;
        failure = error;
      }
    }
    throw failure;
  }

  private async fetchText(url: string, signal?: AbortSignal): Promise<string> {
    const response = await this.request(url, signal);
    if (/^\s*<html><body><h1>Welcome<\/h1>/i.test(response.body)) {
      throw new Error('Wenku8 返回了镜像占位页，请稍后重试。');
    }
    if (/Just a moment\.\.\.|_cf_chl_opt/.test(response.body)) {
      throw new Error('站点要求人机验证，请稍后重试。');
    }
    return response.body;
  }

  private async request(
    url: string,
    signal?: AbortSignal,
    responseType: 'text' | 'bytes' = 'text',
  ): Promise<NetworkResponse> {
    const response = await this.network.request({ url, signal, responseType, timeoutMs: 30_000 });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Wenku8 请求失败（HTTP ${response.status}）。`);
    }
    return response;
  }
}

export function parseFeed(html: string): readonly Wenku8FeedSection[] {
  const sections: Wenku8FeedSection[] = [];
  const markers = [...html.matchAll(/【([^】]{1,20})】/g)];
  markers.forEach((marker, index) => {
    const title = marker[1]!.trim();
    const body = html.slice((marker.index ?? 0) + marker[0].length, markers[index + 1]?.index ?? html.length);
    const books: Wenku8FeedBook[] = [];
    for (const link of body.matchAll(/articleinfo\.php\?id=(\d+)">([^<]*)<\/a>/g)) {
      const bookTitle = plainText(link[2]!);
      if (bookTitle) books.push({ id: link[1]!, title: bookTitle });
    }
    // A renamed section keeps its books; the plugin then shows the source's own title.
    if (books.length > 0) sections.push({ id: FEED_SECTIONS[title] ?? title, title, books });
  });
  return sections.sort((left, right) => feedRank(left.id) - feedRank(right.id));
}

function feedRank(id: string): number {
  const index = FEED_ORDER.indexOf(id);
  return index < 0 ? FEED_ORDER.length : index;
}

export function parseBookDetail(html: string, id: string): Wenku8Book {
  if (/该文章不存在|出现错误！/.test(html)) return { id, title: '', author: '', description: '' };
  const content = extractDiv(html, 'content') || html;
  const heading = /<td width="90%"[\s\S]{0,400}?<b>([\s\S]*?)<\/b>/i.exec(content)?.[1];
  const fallbackTitle = plainText(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').split(' - ')[0] ?? '';
  const title = plainText(heading ?? '') || fallbackTitle;
  if (!title) return { id, title: '', author: '', description: '' };
  return {
    id,
    title,
    author: field(content, '小说作者'),
    description: description(content),
    coverUrl: coverOf(content) ?? coverUrl(id),
    category: field(content, '文库分类'),
    status: field(content, '文章状态'),
    updatedAt: field(content, '最后更新'),
    lengthChars: numberField(content, '全文长度'),
    tags: tags(content),
    heat: grade(content, '作品热度'),
    risingHeat: grade(content, '当前热度上升指数为'),
    anime: /本作已动画化/.test(content),
  };
}

export function parseWapBookDetail(html: string, id: string): Wenku8Book {
  const title = plainText(/<b>([\s\S]*?)<\/b><br\/>/.exec(html)?.[1] ?? '');
  if (!title) return { id, title: '', author: '', description: '' };
  const description = /\[作品简介\]<br\/>\s*([\s\S]*?)<br\/>/i.exec(html)?.[1];
  return {
    id,
    title,
    author: plainText(/作者:<anchor>([\s\S]*?)<go/i.exec(html)?.[1] ?? ''),
    description: plainText(description ?? ''),
    coverUrl: coverOf(html) ?? coverUrl(id),
    category: plainText(/类别:<a[^>]*>([\s\S]*?)<\/a>/i.exec(html)?.[1] ?? ''),
    status: plainText(/状态:([^<]*)<br\/>/.exec(html)?.[1] ?? ''),
    updatedAt: plainText(/更新:([^<]*)<br\/>/.exec(html)?.[1] ?? ''),
    lengthChars: Number.parseInt(/字数:(\d+)/.exec(html)?.[1] ?? '', 10) || undefined,
    tags: [],
    anime: /本作已动画化/.test(html),
  };
}

/** Catalog pages split volumes, so chapters append to the volume opened by an earlier page. */
export function parseCatalogPages(pages: readonly string[], bookId: string): readonly Wenku8Volume[] {
  const volumes: { title: string; chapters: Wenku8ChapterRef[] }[] = [];
  for (const html of pages) {
    for (const token of catalogTokens(html, bookId)) {
      if (token.volume !== undefined) {
        volumes.push({ title: token.volume, chapters: [] });
        continue;
      }
      if (!token.chapter) continue;
      if (volumes.length === 0) volumes.push({ title: '正文', chapters: [] });
      volumes[volumes.length - 1]!.chapters.push(token.chapter);
    }
  }
  return volumes.filter((volume) => volume.chapters.length > 0);
}

export function parseChapter(html: string): Wenku8ChapterContent {
  const source = extractDiv(html, 'content').replace(/<ul\b[^>]*id=["']contentdp["'][^>]*>[\s\S]*?<\/ul>/gi, '');
  return { blocks: textBlocks(source) };
}

/** The WAP reader wraps the chapter between a header and a footer jump anchor. */
export function parseWapChapter(html: string): Wenku8ChapterContent {
  return { blocks: parseWapChapterPage(html).blocks };
}

interface Pagination {
  readonly page: number;
  readonly total: number;
}

function parseWapChapterPage(html: string): {
  readonly blocks: readonly Wenku8ContentBlock[];
  readonly pagination: readonly Pagination[];
} {
  const boundaries = [...html.matchAll(/<\/anchor>\s*<br\s*\/?>/gi)];
  if (boundaries.length < 2) return { blocks: [], pagination: [] };
  const first = boundaries[0]!;
  const last = boundaries[boundaries.length - 1]!;
  const start = first.index + first[0].length;
  const end = last.index + last[0].length;
  const pagination: Pagination[] = [];
  let bodyEnd = last.index;
  for (const match of html.matchAll(
    /\[(\d+)\/(\d+)\]\s*<input\b[^>]*>\s*<anchor\b[^>]*>[\s\S]*?<\/anchor>\s*<br\s*\/?>/gi,
  )) {
    const next = match.index + match[0].length;
    if (next !== start && next !== end) continue;
    pagination.push({ page: Number(match[1]), total: Number(match[2]) });
    if (next === end) {
      const beforeFooter = html.slice(start, match.index);
      const link = /<a\b[^>]*\bhref=["'][^"']*\breadchapter\.php\?[^"']*["'][^>]*>[^<]*<\/a>\s*$/i.exec(beforeFooter);
      bodyEnd = link ? start + link.index : match.index;
    }
  }
  return { blocks: textBlocks(html.slice(start, bodyEnd)), pagination };
}

export function normalizeImageUrl(value: string): string {
  const url = new URL(value.trim(), value.trim().startsWith('/') ? 'https://pic.wenku8.com' : DEFAULT_ORIGINS[0]);
  if (url.protocol === 'http:') url.protocol = 'https:';
  return url.href;
}

export function coverUrl(id: string): string {
  return `https://img.wenku8.com/image/${Math.floor(Number(id) / 1_000)}/${id}/${id}s.jpg`;
}

function textBlocks(source: string): readonly Wenku8ContentBlock[] {
  const blocks: Wenku8ContentBlock[] = [];
  const pushText = (html: string) => {
    const text = plainText(html);
    if (text) blocks.push({ type: 'text', text });
  };
  let position = 0;
  for (const match of source.matchAll(/<img\b[^>]*>|<br\s*\/?>/gi)) {
    pushText(source.slice(position, match.index));
    if (/^<img/i.test(match[0])) {
      const url = attribute(match[0], 'src');
      if (url) blocks.push({ type: 'image', url: normalizeImageUrl(url) });
    }
    position = match.index + match[0].length;
  }
  pushText(source.slice(position));
  return blocks;
}

function catalogTokens(html: string, bookId: string): readonly { volume?: string; chapter?: Wenku8ChapterRef }[] {
  const tokens: { volume?: string; chapter?: Wenku8ChapterRef }[] = [];
  const expression =
    /〖([^〗]{1,80})〗|<td\b[^>]*class=["']vcss["'][^>]*>([\s\S]*?)<\/td>|<a\b[^>]*\b(?:reader|readchapter)\.php\?[^>]*cid=\d+[^>]*>[\s\S]*?<\/a>/gi;
  for (const match of html.matchAll(expression)) {
    const volume = match[1] ?? match[2];
    if (volume !== undefined) {
      const title = plainText(volume);
      if (title) tokens.push({ volume: title });
      continue;
    }
    const href = attribute(match[0], 'href') ?? '';
    const chapterId = new RegExp(`aid=${bookId}(?:&|&amp;)cid=(\\d+)`).exec(href)?.[1];
    const title = plainText(match[0]);
    if (chapterId && title) tokens.push({ chapter: { id: chapterId, title } });
  }
  return tokens;
}

function catalogPagination(html: string): Pagination | undefined {
  let pagination: Pagination | undefined;
  // The counter sits next to the navigation controls outside any chapter link.
  for (const match of html.matchAll(/\[(\d+)\/(\d+)\](?=\s*(?:<(?:input|a|anchor|br)\b|<\/(?:p|card)\b|$))/gi)) {
    pagination = { page: Number(match[1]), total: Number(match[2]) };
  }
  return pagination;
}

function matchesPage(pagination: Pagination, page: number, total: number): boolean {
  return total >= page && pagination.page === page && pagination.total === total;
}

function field(content: string, label: string): string {
  return plainText(new RegExp(`${label}：([^<]*)`).exec(content)?.[1] ?? '');
}

function numberField(content: string, label: string): number | undefined {
  const value = Number.parseInt(new RegExp(`${label}：(\\d+)`).exec(content)?.[1] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function tags(content: string): readonly string[] {
  return field(content, '作品Tags').split(/\s+/).filter(Boolean);
}

function grade(content: string, label: string): string | undefined {
  const value = new RegExp(`${label}：([^<，,]*)`).exec(content)?.[1]?.trim();
  return value || undefined;
}

function description(content: string): string {
  const matched = /内容简介[：:]\s*<\/span>\s*<br\s*\/?>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i.exec(content)?.[1];
  return plainText(matched ?? '');
}

function coverOf(content: string): string | undefined {
  const url = /https?:\/\/img\.wenku8\.com\/image\/[^"'\s>]+/i.exec(content)?.[0];
  return url ? normalizeImageUrl(url) : undefined;
}

function fallbackImageUrl(value: string): string {
  const url = new URL(value);
  if (url.hostname === 'pic.777743.xyz') url.hostname = 'pic.wenku8.com';
  return url.href;
}

function isCancellation(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof error === 'object' && error !== null && 'code' in error && error.code === 'CANCELLED')
  );
}

function imageFormat(bytes: Uint8Array): Pick<DownloadedImage, 'mediaType' | 'extension'> | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mediaType: 'image/jpeg', extension: 'jpg' };
  }
  const signature = String.fromCharCode(...bytes.subarray(0, 12));
  if (signature.startsWith('\x89PNG\r\n\x1a\n')) {
    return { mediaType: 'image/png', extension: 'png' };
  }
  if (signature.startsWith('GIF87a') || signature.startsWith('GIF89a')) {
    return { mediaType: 'image/gif', extension: 'gif' };
  }
  if (signature.startsWith('RIFF') && signature.endsWith('WEBP')) {
    return { mediaType: 'image/webp', extension: 'webp' };
  }
  return undefined;
}
