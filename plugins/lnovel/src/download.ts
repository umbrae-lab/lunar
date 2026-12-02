import type { Element } from '@epubook/xml';
import type { DownloadFiles, DownloadJob, DownloadOutput, SettingsAPI } from '@umbrae-labs/lunar-plugin-sdk';
import { strFromU8, strToU8 } from 'fflate';

import type { LnovelClient } from './client';
import { descriptionToText, normalizeImageUrl, prepareChapterContent, safeFileName } from './content';
import { buildVolumeEpub } from './epub';
import type {
  DownloadedImage,
  ImageExtension,
  ImageMediaType,
  LnovelBook,
  LnovelVolume,
  LnovelVolumeSummary,
  PreparedChapter,
} from './models';

/** What the plugin enqueues for one volume; Lunar hands it back on every run. */
export interface VolumeDownloadParams {
  readonly book: LnovelBook;
  readonly summary: LnovelVolumeSummary;
  readonly settings?: VolumeDownloadSettings;
}

interface VolumeDownloadSettings {
  readonly includeImages: boolean;
  readonly requestDelayMs: number;
}

export interface VolumeDownloadOptions extends VolumeDownloadSettings {
  readonly client: Pick<LnovelClient, 'getVolume' | 'getChapter' | 'getImage'>;
}

export function readVolumeDownloadSettings(settings: SettingsAPI): VolumeDownloadSettings {
  return {
    includeImages: settings.get<boolean>('includeImages') !== false,
    requestDelayMs: settings.get<number>('requestDelayMs') ?? 300,
  };
}

interface StoredChapter {
  readonly cid: number;
  readonly title: string;
  readonly content: string;
}

interface StoredImage {
  readonly url: string;
  readonly file: string;
  readonly mediaType: ImageMediaType;
  readonly extension: ImageExtension;
}

/** Identifies a volume's download, so tapping it again finds the unfinished one. */
export function volumeDownloadKey(book: Pick<LnovelBook, 'nid'>, summary: Pick<LnovelVolumeSummary, 'vid'>): string {
  return `volume:${book.nid}:${summary.vid}`;
}

export function volumeTitle(
  book: Pick<LnovelBook, 'name'>,
  summary: Pick<LnovelVolumeSummary, 'title' | 'volume'>,
): string {
  return summary.title.trim() || `${book.name} ${summary.volume}`.trim() || book.name;
}

/**
 * Fetches one volume serially, persists the volume manifest, chapters, and images in the
 * download's files as soon as they arrive so Lunar's retries skip what is already fetched,
 * and packages the result as an EPUB.
 */
export async function runVolumeDownload(
  job: DownloadJob<VolumeDownloadParams>,
  options: VolumeDownloadOptions,
): Promise<DownloadOutput> {
  const { book, summary } = job.params;
  const { client } = options;
  const files = job.files;

  abortIfNeeded(job.signal);
  if (summary.nid !== book.nid) throw finalError('书籍的分卷数据无效，请重新打开书籍。');
  const settings = job.params.settings ?? (await readJson<VolumeDownloadSettings>(files, 'settings.json'));
  const { includeImages, requestDelayMs } = settings ?? options;
  // Queued jobs from older versions acquire a settings snapshot on their first run after upgrade.
  if (!settings) await writeJson(files, 'settings.json', { includeImages, requestDelayMs });
  let volume = await readJson<LnovelVolume>(files, 'volume.json');
  if (!volume || volume.nid !== book.nid || volume.vid !== summary.vid) {
    job.progress({ completed: 0, label: '正在获取分卷…' });
    volume = await client.getVolume(book.nid, summary.vid, job.signal);
    await writeJson(files, 'volume.json', volume);
  }
  if (volume.chapters.length === 0) throw finalError('这一卷没有可导入的章节。');

  const chapters: PreparedChapter[] = [];
  const imageRefs = new Map<string, Element[]>();
  const delayMs = Number.isFinite(requestDelayMs) ? Math.max(0, requestDelayMs) : 0;
  let fetchedChapter = false;

  for (const [index, reference] of volume.chapters.entries()) {
    abortIfNeeded(job.signal);
    const name = chapterFile(index);
    let stored = await readJson<StoredChapter>(files, name);
    const fromCache = stored?.cid === reference.cid;
    if (!stored || !fromCache) {
      if (fetchedChapter) await delay(delayMs, job.signal);
      fetchedChapter = true;
      const chapter = await client.getChapter(book.nid, reference.cid, job.signal);
      if (chapter.vid !== undefined && chapter.vid !== volume.vid) {
        throw new Error('lnovel 返回了其他分卷的章节。');
      }
      const title = chapter.title.trim() || reference.title;
      stored = { cid: reference.cid, title, content: chapter.content };
    }
    const content = prepareChapterContent(stored.content, { includeImages });
    if (!fromCache) await writeJson(files, name, stored);
    for (const [url, nodes] of content.imageRefs) {
      const references = imageRefs.get(url);
      if (references) references.push(...nodes);
      else imageRefs.set(url, [...nodes]);
    }
    chapters.push({ cid: stored.cid, title: stored.title, body: content.body });
    job.progress({ completed: index + 1, total: volume.chapters.length, label: stored.title });
  }

  const coverSource = includeImages ? volume.cover || summary.cover : undefined;
  const coverUrl = coverSource ? normalizeImageUrl(coverSource) : undefined;
  if (coverUrl && !imageRefs.has(coverUrl)) imageRefs.set(coverUrl, []);

  const images = new Map<string, DownloadedImage>();
  const imageUrls = [...imageRefs.keys()];
  for (const [index, url] of imageUrls.entries()) {
    abortIfNeeded(job.signal);
    const metaName = imageMetaFile(index);
    const storedMeta = await readJson<StoredImage>(files, metaName);
    let downloaded: DownloadedImage | undefined;
    if (storedMeta && storedMeta.url === url) {
      const bytes = await files.read(storedMeta.file);
      if (bytes) {
        downloaded = {
          url: storedMeta.url,
          bytes,
          mediaType: storedMeta.mediaType,
          extension: storedMeta.extension,
        };
      }
    }
    if (!downloaded) {
      downloaded = await client.getImage(url, job.signal);
      const file = `image-${index}.${downloaded.extension}`;
      await files.write(file, downloaded.bytes);
      await writeJson(files, metaName, {
        url: downloaded.url,
        file,
        mediaType: downloaded.mediaType,
        extension: downloaded.extension,
      } satisfies StoredImage);
    }
    images.set(url, downloaded);
    job.progress({
      completed: index + 1,
      total: imageUrls.length,
      label: url === coverUrl ? '封面' : '插图',
    });
  }

  abortIfNeeded(job.signal);
  const title = volume.name.trim() || volumeTitle(book, summary);
  const authors = (volume.authors.length > 0 ? volume.authors : book.authors).filter((author) => author.name.trim());
  const creator = authors.find((author) => author.position === 'author') ?? authors[0];
  const bytes = await buildVolumeEpub({
    title,
    description: descriptionToText(volume.description) || descriptionToText(book.description) || title,
    creator: creator?.name ?? '未知',
    contributors: authors.filter((author) => author !== creator).map((author) => author.name),
    date: volume.updatedAt || book.updatedAt,
    source: `https://www.linovelib.com/novel/${book.nid}/vol_${volume.vid}.html`,
    identifier: `urn:lnovel:bili:${book.nid}:vol:${volume.vid}`,
    chapters,
    images,
    imageRefs,
    coverUrl,
  });
  abortIfNeeded(job.signal);
  return { fileName: safeFileName(title), bytes };
}

function chapterFile(index: number): string {
  return `chapter-${index}.json`;
}

function imageMetaFile(index: number): string {
  return `image-${index}.json`;
}

async function writeJson(files: DownloadFiles, name: string, value: unknown): Promise<void> {
  await files.write(name, strToU8(JSON.stringify(value)));
}

async function readJson<T>(files: DownloadFiles, name: string): Promise<T | undefined> {
  const bytes = await files.read(name);
  return bytes ? (JSON.parse(strFromU8(bytes)) as T) : undefined;
}

/** A failure that another attempt cannot fix; Lunar does not retry it automatically. */
function finalError(message: string): Error {
  return Object.assign(new Error(message), { retryable: false });
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  abortIfNeeded(signal);
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      resolve();
    };
    const aborted = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      reject(abortError());
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

function abortError(): Error {
  const error = new Error('下载已取消。');
  error.name = 'AbortError';
  return error;
}
