import type { DownloadFiles, DownloadJob, EpubBuildInput } from '@umbrae-labs/lunar-plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import {
  runVolumeDownload,
  volumeDownloadKey,
  volumeTitle,
  type VolumeDownloadParams,
} from '../src/download';

const book = {
  id: '1',
  title: 'Book',
  author: 'Author',
  description: 'Summary',
  coverUrl: 'https://img.wenku8.com/cover.jpg',
  tags: ['Fantasy', ''],
};

const volume = {
  title: 'Volume 1',
  chapters: [
    { id: '2', title: 'One' },
    { id: '3', title: 'Two' },
  ],
};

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

describe('volume download', () => {
  it('builds stable keys and titles', () => {
    expect(volumeDownloadKey(book, volume)).toBe('volume:1:2');
    expect(volumeDownloadKey(book, { title: 'Empty', chapters: [] })).toBe('volume:1:Empty');
    expect(volumeTitle(book, volume)).toBe('Book Volume 1');
  });

  it('downloads serially, reports progress, and passes structured input to buildEpub', async () => {
    const getChapter = vi.fn(async (_book: string, chapter: string) => ({
      blocks: [{ type: 'text' as const, text: `Chapter ${chapter}` }],
    }));
    const getImage = vi.fn();
    const epubBytes = new Uint8Array([1, 2, 3]);
    const buildEpub = vi.fn(async (_input: EpubBuildInput) => epubBytes);
    const progress = vi.fn();
    const job = createJob({ book, volume }, { progress });

    const output = await runVolumeDownload(job, {
      client: { getChapter, getImage },
      includeImages: false,
      requestDelayMs: 0,
      buildEpub,
    });

    expect(output).toEqual({ fileName: 'Book Volume 1.epub', bytes: epubBytes });
    expect(getImage).not.toHaveBeenCalled();
    expect(progress.mock.calls.map(([value]) => value)).toEqual([
      { completed: 1, total: 2, label: 'One' },
      { completed: 2, total: 2, label: 'Two' },
    ]);
    expect(buildEpub).toHaveBeenCalledWith({
      title: 'Book Volume 1',
      author: 'Author',
      language: 'zh-CN',
      description: 'Summary',
      publisher: '轻小说文库',
      source: 'https://www.wenku8.net/book/1.htm',
      identifier: 'urn:wenku8:1:2',
      subjects: ['Fantasy'],
      cover: undefined,
      chapters: [
        { title: 'One', blocks: [{ type: 'paragraph', text: 'Chapter 2' }] },
        { title: 'Two', blocks: [{ type: 'paragraph', text: 'Chapter 3' }] },
      ],
    });
  });

  it('resumes an older job using its saved settings and completed chapters', async () => {
    const files = createMemoryFiles();
    const controller = new AbortController();
    const getChapter = vi.fn(async (_book: string, chapter: string) => {
      if (chapter === '2') {
        controller.abort();
        return { blocks: [{ type: 'text' as const, text: 'First chapter' }] };
      }
      return { blocks: [{ type: 'text' as const, text: 'Second chapter' }] };
    });
    const getImage = vi.fn();
    const buildEpub = vi.fn(async () => new Uint8Array([9]));

    await expect(
      runVolumeDownload(createJob({ book, volume }, { files, signal: controller.signal }), {
        client: { getChapter, getImage },
        includeImages: false,
        requestDelayMs: 0,
        buildEpub,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getChapter).toHaveBeenCalledTimes(1);
    expect(buildEpub).not.toHaveBeenCalled();

    const retryProgress = vi.fn();
    const output = await runVolumeDownload(
      createJob({ book, volume }, { files, progress: retryProgress, attempt: 2 }),
      {
        client: { getChapter, getImage },
        includeImages: true,
        requestDelayMs: 0,
        buildEpub,
      },
    );

    expect(output.fileName).toBe('Book Volume 1.epub');
    expect(getChapter).toHaveBeenCalledTimes(2);
    expect(getChapter).toHaveBeenLastCalledWith('1', '3', expect.any(AbortSignal));
    expect(retryProgress.mock.calls.map(([value]) => value.completed)).toEqual([1, 2]);
    expect(buildEpub).toHaveBeenCalledTimes(1);
    expect(getImage).not.toHaveBeenCalled();
  });

  it('uses the queued image setting and refetches any legacy chapter with unknown settings', async () => {
    const files = createMemoryFiles();
    await files.write(
      'chapter-0.json',
      new TextEncoder().encode(JSON.stringify({ title: 'One', blocks: [{ type: 'text', text: 'Old checkpoint' }] })),
    );
    const getChapter = vi.fn(async (_book: string, chapter: string) => ({
      blocks: [{ type: 'text' as const, text: `Chapter ${chapter}` }],
    }));
    const getImage = vi.fn();
    const buildEpub = vi.fn(async () => new Uint8Array([9]));
    const params = { book, volume, settings: { includeImages: false, requestDelayMs: 0 } };

    await runVolumeDownload(createJob(params, { files }), {
      client: { getChapter, getImage },
      includeImages: true,
      requestDelayMs: 0,
      buildEpub,
    });

    expect(getChapter.mock.calls.map(([, chapter]) => chapter)).toEqual(['2', '3']);
    expect(getImage).not.toHaveBeenCalled();
  });

  it('persists cover and chapter images when includeImages is enabled', async () => {
    const coverBytes = new Uint8Array([0xff, 0xd8]);
    const illustrationBytes = new Uint8Array([0x89, 0x50]);
    const getChapter = vi.fn(async (_book: string, chapter: string) =>
      chapter === '2'
        ? {
            blocks: [
              { type: 'text' as const, text: 'Intro' },
              { type: 'image' as const, url: 'https://img.wenku8.com/p1.png' },
            ],
          }
        : { blocks: [], illustrationsOnly: true },
    );
    const getImage = vi.fn(async (url: string) =>
      url.endsWith('cover.jpg')
        ? { url, bytes: coverBytes, mediaType: 'image/jpeg' as const, extension: 'jpg' as const }
        : { url, bytes: illustrationBytes, mediaType: 'image/png' as const, extension: 'png' as const },
    );
    const warn = vi.fn();
    const buildEpub = vi.fn(async () => new Uint8Array([7]));

    await runVolumeDownload(createJob({ book, volume }, { warn }), {
      client: { getChapter, getImage },
      includeImages: true,
      requestDelayMs: 0,
      buildEpub,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(buildEpub).toHaveBeenCalledWith(
      expect.objectContaining({
        cover: { bytes: coverBytes, mediaType: 'image/jpeg' },
        chapters: [
          {
            title: 'One',
            blocks: [
              { type: 'paragraph', text: 'Intro' },
              {
                type: 'image',
                image: { bytes: illustrationBytes, mediaType: 'image/png' },
                alt: '插图',
              },
            ],
          },
        ],
      }),
    );
  });

  it('warns and continues when the cover image fails to download', async () => {
    const getChapter = vi.fn(async () => ({ blocks: [{ type: 'text' as const, text: 'Body' }] }));
    const getImage = vi.fn(async () => {
      throw new Error('cover 404');
    });
    const warn = vi.fn();
    const buildEpub = vi.fn(async () => new Uint8Array([4]));

    await runVolumeDownload(createJob({ book, volume: { title: 'V1', chapters: [{ id: '2', title: 'One' }] } }, { warn }), {
      client: { getChapter, getImage },
      includeImages: true,
      requestDelayMs: 0,
      buildEpub,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(buildEpub).toHaveBeenCalledWith(expect.objectContaining({ cover: undefined }));
  });

  it('marks empty or non-importable volumes as non-retryable failures', async () => {
    const buildEpub = vi.fn(async () => new Uint8Array());
    await expect(
      runVolumeDownload(createJob({ book, volume: { title: 'Empty', chapters: [] } }), {
        client: { getChapter: vi.fn(), getImage: vi.fn() },
        includeImages: false,
        requestDelayMs: 0,
        buildEpub,
      }),
    ).rejects.toMatchObject({ retryable: false });

    await expect(
      runVolumeDownload(createJob({ book, volume: { title: 'OnlyImages', chapters: [{ id: '2', title: 'One' }] } }), {
        client: {
          getChapter: vi.fn(async () => ({ blocks: [], illustrationsOnly: true })),
          getImage: vi.fn(),
        },
        includeImages: false,
        requestDelayMs: 0,
        buildEpub,
      }),
    ).rejects.toMatchObject({ retryable: false });
  });
});
