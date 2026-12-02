import { describe, expect, it, vi } from 'vitest';
import type { NetworkRequest, NetworkResponse } from '@umbrae-labs/lunar-plugin-sdk';

import { LnovelClient, parseBook, parseChapter, parseNovelId, parseTop, parseVolume } from '../src/client';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function response(overrides: Partial<NetworkResponse>): NetworkResponse {
  return {
    status: 200,
    headers: {},
    body: '',
    bytes: new Uint8Array(),
    json: <T>() => JSON.parse('null') as T,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200): NetworkResponse {
  return response({ status, body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });
}

const bookPayload = {
  ok: true,
  data: {
    nid: 8,
    name: '欢迎来到实力至上主义的教室',
    authors: [
      { name: '衣笠彰梧', position: 'author' },
      { name: 'トモセ シュンサク', position: 'illustrator' },
    ],
    labels: ['完结', 'MF文库J'],
    description: '简介<br>第二行',
    cover: 'https://lnovel.animes.garden/bili/files/article/image/0/8/8s.jpg',
    updatedAt: '2024-04-09T06:13:43.000Z',
    volumes: [
      {
        nid: 8,
        vid: 1840,
        title: '欢迎来到实力至上主义的教室 1',
        cover: '',
        volume: '',
      },
    ],
  },
};

describe('lnovel source parsing', () => {
  it('accepts numeric IDs and book URLs', () => {
    expect(parseNovelId('8')).toBe(8);
    expect(parseNovelId(' 0008 ')).toBe(8);
    expect(parseNovelId('https://lnovel.animes.garden/bili/novel/8')).toBe(8);
    expect(parseNovelId('https://lnovel.animes.garden/bili/novel/8/vol/1840')).toBe(8);
    expect(parseNovelId('https://lnovel.animes.garden/bili/novel/8?from=share')).toBe(8);
    expect(parseNovelId('lnovel.animes.garden/bili/novel/8')).toBe(8);
    expect(parseNovelId('bili/novel/8')).toBe(8);
    expect(parseNovelId('https://www.linovelib.com/novel/4972.html')).toBe(4972);
    expect(parseNovelId('https://www.bilinovel.com/novel/4972/vol_306964.html?from=share')).toBe(4972);
    expect(parseNovelId('bilinovel.net/novel/4972.html')).toBe(4972);
    expect(parseNovelId('https://www.bilinovel.com.example.org/novel/4972.html')).toBeUndefined();
    expect(parseNovelId('https://www.bilinovel.com/novel/4972/1234.html')).toBeUndefined();
    expect(parseNovelId('hello')).toBeUndefined();
    expect(parseNovelId('-1')).toBeUndefined();
  });

  it('keeps the ranking order and drops malformed rows', () => {
    const top = parseTop({
      ok: true,
      data: {
        title: '周点击榜',
        items: [
          { rank: 1, nid: 8, title: '第一本', author: '作者' },
          { rank: 2, nid: -1, title: '坏数据' },
          { rank: 3, nid: 9, title: '' },
          { rank: 4, nid: 10, title: '第二本', description: '简介' },
        ],
      },
    });
    expect(top.title).toBe('周点击榜');
    expect(top.items).toEqual([
      { rank: 1, nid: 8, title: '第一本', author: '作者' },
      { rank: 4, nid: 10, title: '第二本', description: '简介' },
    ]);
  });

  it('parses a book and its volume rows', () => {
    const book = parseBook(bookPayload, 8);
    expect(book).toMatchObject({
      nid: 8,
      name: '欢迎来到实力至上主义的教室',
      labels: ['完结', 'MF文库J'],
      authors: [
        { name: '衣笠彰梧', position: 'author' },
        { name: 'トモセ シュンサク', position: 'illustrator' },
      ],
    });
    expect(book.volumes).toEqual([{ nid: 8, vid: 1840, title: '欢迎来到实力至上主义的教室 1', cover: '', volume: '' }]);
  });

  it('rejects a book payload for a different ID or a deleted book', () => {
    expect(() => parseBook(bookPayload, 9)).toThrow('其他书籍');
    expect(() => parseBook({ ok: true, data: { ...bookPayload.data, isDeleted: true } }, 8)).toThrow('移除');
    expect(() => parseBook({ ok: true, data: { ...bookPayload.data, name: '' } }, 8)).toThrow('找不到书籍');
  });

  it('rejects a volume row for another book and accepts a row with no explicit owner', () => {
    const row = bookPayload.data.volumes[0]!;
    const withRow = (volumes: readonly unknown[]) => ({ ...bookPayload, data: { ...bookPayload.data, volumes } });
    expect(() => parseBook(withRow([{ ...row, nid: 100 }]), 8)).toThrow('分卷数据无效');
    expect(parseBook(withRow([{ ...row, nid: undefined }]), 8).volumes[0]?.nid).toBe(8);
  });

  it('rejects malformed volume and chapter rows instead of importing a partial book', () => {
    expect(() =>
      parseBook(
        {
          ok: true,
          data: {
            ...bookPayload.data,
            volumes: [
              { nid: 8, vid: 1840, title: '正常', cover: '', volume: '' },
              { nid: 8, vid: -1, title: '坏数据', cover: '', volume: '' },
            ],
          },
        },
        8,
      ),
    ).toThrow('分卷数据无效');
    expect(() =>
      parseVolume(
        {
          ok: true,
          data: {
            nid: 8,
            vid: 1840,
            chapters: [
              { nid: 8, vid: 1840, cid: 1, title: '正常' },
              { nid: 8, vid: 1840, cid: -1, title: '坏数据' },
            ],
            done: true,
          },
        },
        8,
        1840,
      ),
    ).toThrow('分卷目录数据无效');
  });

  it('parses a volume and chapter payload', () => {
    const volume = parseVolume(
      {
        ok: true,
        data: {
          nid: 8,
          vid: 1840,
          name: '第一卷',
          chapters: [{ nid: 8, vid: 1840, cid: 1, title: '序章' }],
          done: true,
        },
      },
      8,
      1840,
    );
    expect(volume).toMatchObject({ name: '第一卷', done: true, chapters: [{ cid: 1, title: '序章' }] });
    expect(
      parseChapter({ ok: true, data: { nid: 8, vid: 1840, cid: 1, title: '序章', content: '<p>正文</p>' } }, 8, 1),
    ).toMatchObject({
      cid: 1,
      title: '序章',
      content: '<p>正文</p>',
    });
  });

  it('reports a volume that is not ready', async () => {
    const client = new LnovelClient({
      request: async () =>
        jsonResponse({
          ok: true,
          data: { nid: 8, vid: 1840, name: '第一卷', chapters: [], done: false },
        }),
    });
    await expect(client.getVolume(8, 1840)).rejects.toThrow('尚未准备好');
  });
});

describe('LnovelClient requests', () => {
  it('reads the ranking from the public API', async () => {
    const request = vi.fn(async () =>
      jsonResponse({ ok: true, data: { title: '周点击榜', items: [{ rank: 1, nid: 8, title: '第一本' }] } }),
    );
    const client = new LnovelClient({ request } as never);
    expect(await client.top()).toMatchObject({ title: '周点击榜', items: [{ nid: 8 }] });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://lnovel.animes.garden/api/bili/top/weekvisit',
        timeoutMs: 30_000,
      }),
    );
  });

  it('turns host transport codes into readable messages', async () => {
    const client = new LnovelClient({
      request: async () => {
        const error = new Error('The request timed out');
        Object.assign(error, { code: 'TIMEOUT' });
        throw error;
      },
    });
    await expect(client.top()).rejects.toThrow('请求超时');
  });

  it('maps HTTP failures to user-facing messages', async () => {
    const client = new LnovelClient({ request: async () => response({ status: 408 }) });
    await expect(client.getBook(8)).rejects.toThrow('抓取超时');
  });

  it('downloads an image with binary mode and detects its format', async () => {
    const request = vi.fn(async (input: NetworkRequest) =>
      response({ bytes: JPEG, headers: { 'content-type': 'image/jpeg' }, status: 200 }),
    );
    const client = new LnovelClient({ request } as never);
    await expect(client.getImage('https://img3.readpai.com/img3/a.jpg')).resolves.toMatchObject({
      url: 'https://lnovel.animes.garden/bili/img3/img3/a.jpg',
      mediaType: 'image/jpeg',
      extension: 'jpg',
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://lnovel.animes.garden/bili/img3/img3/a.jpg',
        responseType: 'bytes',
      }),
    );
  });

  it('detects PNG bytes without a content type', async () => {
    const client = new LnovelClient({
      request: async () => response({ bytes: PNG, headers: {}, status: 200 }),
    });
    await expect(client.getImage('https://lnovel.animes.garden/bili/files/a.png')).resolves.toMatchObject({
      mediaType: 'image/png',
      extension: 'png',
    });
  });

  it('reports an image HTTP failure separately from a data failure', async () => {
    const client = new LnovelClient({ request: async () => response({ status: 404 }) });
    await expect(client.getImage('https://lnovel.animes.garden/bili/files/missing.jpg')).rejects.toThrow(
      '封面或插图下载失败',
    );
  });

  it('rejects formats an EPUB reader cannot use', async () => {
    const client = new LnovelClient({
      request: async () =>
        response({ bytes: new Uint8Array([0, 0, 0, 24]), headers: { 'content-type': 'image/avif' } }),
    });
    await expect(client.getImage('https://lnovel.animes.garden/bili/files/a.avif')).rejects.toThrow('图片格式');
  });

  it('rejects a non-JSON response', async () => {
    const client = new LnovelClient({ request: async () => response({ body: '<html>oops</html>' }) });
    await expect(client.top()).rejects.toThrow('无法解析');
  });
});
