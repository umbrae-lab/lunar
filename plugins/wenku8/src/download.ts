import { strFromU8, strToU8 } from 'fflate';
import type {
  DownloadFiles,
  DownloadJob,
  DownloadOutput,
  EpubBlock,
  EpubBuildInput,
  EpubChapter,
  EpubImage,
  SettingsAPI,
} from '@umbrae-labs/lunar-plugin-sdk';

import type { Wenku8Client } from './client';
import { safeFileName } from './html';
import type { DownloadedImage, Wenku8Book, Wenku8Volume } from './models';

/** What the plugin enqueues for one volume; Lunar hands it back on every run. */
export interface VolumeDownloadParams {
  readonly book: Wenku8Book;
  readonly volume: Wenku8Volume;
  readonly settings?: VolumeDownloadSettings;
}

interface VolumeDownloadSettings {
  readonly includeImages: boolean;
  readonly requestDelayMs: number;
}

export interface VolumeDownloadOptions extends VolumeDownloadSettings {
  readonly client: Pick<Wenku8Client, 'getChapter' | 'getImage'>;
  readonly buildEpub: (input: EpubBuildInput) => Promise<Uint8Array>;
}

export function readVolumeDownloadSettings(settings: SettingsAPI): VolumeDownloadSettings {
  return {
    includeImages: settings.get<boolean>('includeImages') !== false,
    requestDelayMs: settings.get<number>('requestDelayMs') ?? 300,
  };
}

type StoredBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly file: string; readonly mediaType: DownloadedImage['mediaType'] };

/** A fetched chapter as kept in the download's files, so a retry fetches only what is missing. */
interface StoredChapter {
  readonly title: string;
  readonly includeImages: boolean;
  /** The chapter holds only illustrations that could not be reached. */
  readonly skipped?: boolean;
  readonly blocks: readonly StoredBlock[];
}

interface StoredCover {
  readonly file?: string;
  readonly mediaType?: DownloadedImage['mediaType'];
}

/** Identifies a volume's download, so tapping it again finds the unfinished one. */
export function volumeDownloadKey(book: Pick<Wenku8Book, 'id'>, volume: Wenku8Volume): string {
  return `volume:${book.id}:${volume.chapters[0]?.id ?? volume.title}`;
}

export function volumeTitle(book: Pick<Wenku8Book, 'title'>, volume: Pick<Wenku8Volume, 'title'>): string {
  return `${book.title} ${volume.title}`.trim();
}

/**
 * Downloads one volume serially to avoid bursts against the public website. Each chapter is kept
 * in the download's files as soon as it arrives, so Lunar's retries continue from the first
 * chapter still missing. The finished text and images become one EPUB.
 */
export async function runVolumeDownload(
  job: DownloadJob<VolumeDownloadParams>,
  options: VolumeDownloadOptions,
): Promise<DownloadOutput> {
  const { book, volume } = job.params;
  const { client } = options;
  const files = job.files;
  if (volume.chapters.length === 0) throw finalError('这一卷没有章节。');
  if (job.signal.aborted) throw abortError();
  const settings = job.params.settings ?? (await readJson<VolumeDownloadSettings>(files, 'settings.json'));
  const { includeImages, requestDelayMs } = settings ?? options;
  // Queued jobs from older versions acquire a settings snapshot on their first run after upgrade.
  if (!settings) await writeJson(files, 'settings.json', { includeImages, requestDelayMs });

  if (includeImages && book.coverUrl && !(await files.has('cover.json'))) {
    let cover: StoredCover = {};
    try {
      const image = await client.getImage(book.coverUrl, job.signal);
      const file = `cover.${image.extension}`;
      await files.write(file, image.bytes);
      cover = { file, mediaType: image.mediaType };
    } catch (error) {
      if (job.signal.aborted) throw error;
      job.warn('封面下载失败，将生成不带封面的 EPUB。');
    }
    await writeJson(files, 'cover.json', cover);
  }

  let fetched = false;
  for (const [index, chapter] of volume.chapters.entries()) {
    if (job.signal.aborted) throw abortError();
    const name = chapterFile(index);
    const cached = await readJson<StoredChapter>(files, name);
    // Older chapter files do not say whether images were omitted when they were fetched.
    if (cached?.includeImages !== includeImages || cached.skipped) {
      // Requests are spaced out, including across the chapters a retry skipped.
      if (fetched) await delay(requestDelayMs, job.signal);
      fetched = true;
      const content = await client.getChapter(book.id, chapter.id, job.signal);
      let stored: StoredChapter;
      if (content.illustrationsOnly) {
        job.warn(`章节「${chapter.title}」只有插图，主站当前不可达，已跳过。`);
        stored = { title: chapter.title, includeImages, skipped: true, blocks: [] };
      } else {
        const blocks: StoredBlock[] = [];
        for (const [position, block] of content.blocks.entries()) {
          if (block.type === 'text') {
            blocks.push(block);
          } else if (includeImages) {
            if (job.signal.aborted) throw abortError();
            const image = await client.getImage(block.url, job.signal);
            const file = `image-${index}-${position}.${image.extension}`;
            await files.write(file, image.bytes);
            blocks.push({ type: 'image', file, mediaType: image.mediaType });
          }
        }
        stored = { title: chapter.title, includeImages, blocks };
      }
      await writeJson(files, name, stored);
    }
    job.progress({ completed: index + 1, total: volume.chapters.length, label: chapter.title });
  }
  if (job.signal.aborted) throw abortError();

  const images = new Map<string, EpubImage>();
  const image = async (file: string, mediaType: DownloadedImage['mediaType']): Promise<EpubImage> => {
    const cached = images.get(file);
    if (cached) return cached;
    const bytes = await files.read(file);
    if (!bytes) throw new Error(`下载的图片 ${file} 已丢失，请重试。`);
    const loaded = { bytes, mediaType };
    images.set(file, loaded);
    return loaded;
  };
  const chapters: EpubChapter[] = [];
  for (const index of volume.chapters.keys()) {
    const stored = await readJson<StoredChapter>(files, chapterFile(index));
    if (!stored) throw new Error(`下载的章节 ${index + 1} 已丢失，请重试。`);
    if (stored.skipped) continue;
    const blocks: EpubBlock[] = [];
    for (const block of stored.blocks) {
      blocks.push(
        block.type === 'text'
          ? { type: 'paragraph', text: block.text }
          : { type: 'image', image: await image(block.file, block.mediaType), alt: '插图' },
      );
    }
    chapters.push({ title: stored.title, blocks });
  }
  if (chapters.length === 0) throw finalError('这一卷没有可导入的正文。');

  const storedCover = includeImages ? await readJson<StoredCover>(files, 'cover.json') : undefined;
  const cover =
    storedCover?.file && storedCover.mediaType ? await image(storedCover.file, storedCover.mediaType) : undefined;
  const title = volumeTitle(book, volume);
  const bytes = await options.buildEpub({
    title,
    author: book.author || undefined,
    language: 'zh-CN',
    description: book.description || undefined,
    publisher: '轻小说文库',
    source: `https://www.wenku8.net/book/${book.id}.htm`,
    identifier: `urn:wenku8:${book.id}:${volume.chapters[0]!.id}`,
    subjects: book.tags?.filter(Boolean),
    cover,
    chapters,
  });
  return { fileName: safeFileName(title), bytes };
}

function chapterFile(index: number): string {
  return `chapter-${index}.json`;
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

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      resolve();
    };
    const aborted = () => {
      clearTimeout(timer);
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
