import type { DownloadFiles, DownloadJob } from '@umbrae-labs/lunar-plugin-sdk';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

import type { LnovelClient } from '../src/client';
import {
  runVolumeDownload,
  volumeDownloadKey,
  volumeTitle,
  type VolumeDownloadParams,
} from '../src/download';
import type { DownloadedImage, LnovelBook, LnovelChapter, LnovelVolume, LnovelVolumeSummary } from '../src/models';

const COVER_URL = 'https://lnovel.animes.garden/bili/files/cover.jpg';
const IMAGE_URL = 'https://lnovel.animes.garden/bili/img3/a.png';
const JPEG: DownloadedImage = {
  url: COVER_URL,
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  mediaType: 'image/jpeg',
  extension: 'jpg',
};
const PNG: DownloadedImage = {
  url: IMAGE_URL,
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  mediaType: 'image/png',
  extension: 'png',
};

const book: LnovelBook = {
  nid: 8,
  name: '欢迎来到实力至上主义的教室',
  authors: [
    { name: '衣笠彰梧', position: 'author' },
    { name: 'トモセ シュンサク', position: 'illustrator' },
  ],
  labels: ['完结'],
  description: '<p>书籍简介</p>',
  cover: COVER_URL,
  updatedAt: '2024-04-09T06:13:43.000Z',
  volumes: [{ nid: 8, vid: 1840, title: '第一卷', cover: '', volume: '' }],
};
const summary: LnovelVolumeSummary = { nid: 8, vid: 1840, title: '第一卷', cover: '', volume: '' };

const volume: LnovelVolume = {
  nid: 8,
  vid: 1840,
  name: '欢迎来到实力至上主义的教室 1',
  authors: book.authors,
  labels: book.labels,
  description: '<p>分卷简介</p>',
  cover: COVER_URL,
  updatedAt: '2024-04-08T16:00:00.000Z',
  done: true,
  chapters: [
    { nid: 8, vid: 1840, cid: 1, title: '插图' },
    { nid: 8, vid: 1840, cid: 2, title: '序章' },
  ],
};

const chapters = new Map<number, LnovelChapter>([
  [1, { nid: 8, vid: 1840, cid: 1, title: '插图', content: '<p>版权页</p><img src="/bili/img3/a.png">' }],
  [2, { nid: 8, vid: 1840, cid: 2, title: '序章', content: '<p>正文</p>' }],
]);

function createMemoryFiles(): DownloadFiles {
  const store = new Map<string, Uint8Array>();
  return {
    async write(name, bytes) {
      store.set(name, new Uint8Array(bytes));
    },
    async read(name) {
      const value = store.get(name);
      return value ? new Uint8Array(value) : undefined;
    },
    async has(name) {
      return store.has(name);
    },
    async delete(name) {
      store.delete(name);
    },
    async list() {
      return [...store.keys()];
    },
  };
}

function createJob(
  params: VolumeDownloadParams,
  overrides: {
    files?: DownloadFiles;
    signal?: AbortSignal;
    progress?: ReturnType<typeof vi.fn>;
    warn?: ReturnType<typeof vi.fn>;
    attempt?: number;
  } = {},
): DownloadJob<VolumeDownloadParams> {
  const controller = new AbortController();
  return {
    id: 'dl-1',
    params,
    attempt: overrides.attempt ?? 1,
    signal: overrides.signal ?? controller.signal,
    checkpoint: undefined,
    progress: overrides.progress ?? vi.fn(),
    saveCheckpoint: vi.fn(async () => {}),
    warn: overrides.warn ?? vi.fn(),
    files: overrides.files ?? createMemoryFiles(),
  };
}

function fakeClient(overrides: Partial<Record<keyof LnovelClient, unknown>> = {}) {
  const client = {
    getVolume: vi.fn(async () => volume),
    getChapter: vi.fn(async (_nid: number, cid: number) => {
      const chapter = chapters.get(cid);
      if (!chapter) throw new Error(`missing chapter ${cid}`);
      return chapter;
    }),
    getImage: vi.fn(async (url: string) => {
      if (url === COVER_URL) return JPEG;
      if (url === IMAGE_URL) return PNG;
      throw new Error(`unexpected image ${url}`);
    }),
    ...overrides,
  };
  return client as unknown as LnovelClient;
}

describe('volume download', () => {
  it('builds stable keys and titles', () => {
    expect(volumeDownloadKey(book, summary)).toBe('volume:8:1840');
    expect(volumeTitle(book, summary)).toBe('第一卷');
    expect(volumeTitle(book, { title: '', volume: '第2卷' })).toBe('欢迎来到实力至上主义的教室 第2卷');
  });

  it('downloads chapters, cover and illustrations in order', async () => {
    const progress = vi.fn();
    const client = fakeClient();
    const result = await runVolumeDownload(createJob({ book, summary }, { progress }), {
      client,
      includeImages: true,
      requestDelayMs: 0,
    });

    expect(result.fileName).toBe('欢迎来到实力至上主义的教室 1.epub');
    const entries = unzipSync(result.bytes);
    expect(entries['OEBPS/images/cover.jpg']).toEqual(JPEG.bytes);
    expect(entries['OEBPS/images/image-1.png']).toEqual(PNG.bytes);
    const opf = strFromU8(entries['OEBPS/content.opf']!);
    expect(opf).toContain('<dc:description>分卷简介</dc:description>');
    expect(opf).toContain('<dc:creator id="creator">衣笠彰梧</dc:creator>');
    expect(opf).toContain('<dc:contributor>トモセ シュンサク</dc:contributor>');
    const chapter = strFromU8(entries['OEBPS/chapter-2.xhtml']!);
    expect(chapter).toContain('<h1>序章</h1>');
    expect(chapter).toContain('<p>正文</p>');

    expect(progress.mock.calls.map(([value]) => value)).toEqual([
      { completed: 0, label: '正在获取分卷…' },
      { completed: 1, total: 2, label: '插图' },
      { completed: 2, total: 2, label: '序章' },
      { completed: 1, total: 2, label: '插图' },
      { completed: 2, total: 2, label: '封面' },
    ]);
    expect((client.getImage as ReturnType<typeof vi.fn>).mock.calls).toEqual([
      [IMAGE_URL, expect.any(AbortSignal)],
      [COVER_URL, expect.any(AbortSignal)],
    ]);
  });

  it('can package text only without requesting images', async () => {
    const client = fakeClient();
    const params = { book, summary, settings: { includeImages: false, requestDelayMs: 0 } };
    const result = await runVolumeDownload(createJob(params), {
      client,
      includeImages: true,
      requestDelayMs: 0,
    });
    const entries = unzipSync(result.bytes);
    expect(entries['OEBPS/images/cover.jpg']).toBeUndefined();
    expect(entries['OEBPS/images/image-1.png']).toBeUndefined();
    expect(strFromU8(entries['OEBPS/content.opf']!)).not.toContain('cover-image');
    expect(strFromU8(entries['OEBPS/chapter-1.xhtml']!)).not.toContain('<img');
    expect(client.getImage).not.toHaveBeenCalled();
  });

  it('shares a repeated illustration between chapters', async () => {
    const repeated = new Map(chapters);
    repeated.set(2, { nid: 8, vid: 1840, cid: 2, title: '序章', content: '<p>正文</p><img src="/bili/img3/a.png">' });
    const client = fakeClient({
      getChapter: vi.fn(async (_nid: number, cid: number) => repeated.get(cid)),
    });
    const result = await runVolumeDownload(createJob({ book, summary }), {
      client,
      includeImages: true,
      requestDelayMs: 0,
    });
    const entries = unzipSync(result.bytes);
    expect(Object.keys(entries).filter((name) => name.includes('/images/image-'))).toHaveLength(1);
    expect(client.getImage).toHaveBeenCalledTimes(2);
  });

  it('resumes an older job with its saved settings, volume, chapter and image files', async () => {
    const files = createMemoryFiles();
    const controller = new AbortController();
    let imageCalls = 0;
    const client = fakeClient({
      getImage: vi.fn(async (url: string) => {
        imageCalls += 1;
        if (imageCalls === 1) {
          controller.abort();
          return PNG;
        }
        if (url === COVER_URL) return JPEG;
        throw new Error(`unexpected image ${url}`);
      }),
    });

    await expect(
      runVolumeDownload(createJob({ book, summary }, { files, signal: controller.signal }), {
        client,
        includeImages: true,
        requestDelayMs: 0,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(client.getVolume).toHaveBeenCalledTimes(1);
    expect(client.getChapter).toHaveBeenCalledTimes(2);
    expect(client.getImage).toHaveBeenCalledTimes(1);

    const output = await runVolumeDownload(createJob({ book, summary }, { files, attempt: 2 }), {
      client,
      includeImages: false,
      requestDelayMs: 0,
    });

    expect(output.fileName).toBe('欢迎来到实力至上主义的教室 1.epub');
    expect(client.getVolume).toHaveBeenCalledTimes(1);
    expect(client.getChapter).toHaveBeenCalledTimes(2);
    expect(client.getImage).toHaveBeenCalledTimes(2);
    expect((client.getImage as ReturnType<typeof vi.fn>).mock.calls[1]).toEqual([COVER_URL, expect.any(AbortSignal)]);
  });

  it('rejects a chapter explicitly assigned to another volume before checkpointing it', async () => {
    const files = createMemoryFiles();
    const client = fakeClient({
      getChapter: vi.fn(async () => ({ ...chapters.get(1)!, vid: volume.vid + 1 })),
    });
    await expect(
      runVolumeDownload(createJob({ book, summary }, { files }), {
        client,
        includeImages: false,
        requestDelayMs: 0,
      }),
    ).rejects.toThrow('其他分卷的章节');
    expect(await files.has('chapter-0.json')).toBe(false);
  });

  it('fails when the volume is not ready', async () => {
    const client = fakeClient({
      getVolume: vi.fn(async () => {
        throw new Error('本卷内容尚未准备好，请稍后重试。');
      }),
    });
    await expect(
      runVolumeDownload(createJob({ book, summary }), {
        client,
        includeImages: true,
        requestDelayMs: 0,
      }),
    ).rejects.toThrow('尚未准备好');
  });

  it('marks empty volumes as non-retryable failures', async () => {
    const client = fakeClient({
      getVolume: vi.fn(async () => ({ ...volume, chapters: [] })),
    });
    await expect(
      runVolumeDownload(createJob({ book, summary }), {
        client,
        includeImages: false,
        requestDelayMs: 0,
      }),
    ).rejects.toMatchObject({ retryable: false });
  });
});
