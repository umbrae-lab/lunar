import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { prepareChapterContent } from '../src/content';
import { buildVolumeEpub } from '../src/epub';
import type { DownloadedImage } from '../src/models';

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

async function build(cover = true): Promise<Record<string, Uint8Array>> {
  const content = prepareChapterContent(
    '<h2>小标题</h2><p>第一段 &amp; 第二段</p><img src="/bili/img3/a.png" alt="插图">',
    { includeImages: true },
  );
  return unzipSync(
    await buildVolumeEpub({
      title: '第一卷',
      description: '简介 & <内容>',
      creator: '作者',
      contributors: ['插画'],
      date: '2024-04-08T16:00:00.000Z',
      source: 'https://www.linovelib.com/novel/8/vol_1840.html',
      identifier: 'urn:lnovel:bili:8:vol:1840',
      chapters: [{ cid: 1, title: '序章 & 开端', body: content.body }],
      images: cover
        ? new Map([
            [COVER_URL, JPEG],
            [IMAGE_URL, PNG],
          ])
        : new Map([[IMAGE_URL, PNG]]),
      imageRefs: content.imageRefs,
      coverUrl: cover ? COVER_URL : undefined,
    }),
  );
}

describe('EPUB generation', () => {
  it('writes an EPUB 3 package Rito can inspect', async () => {
    const entries = await build();
    expect(Object.keys(entries)[0]).toBe('mimetype');
    expect(strFromU8(entries.mimetype!)).toBe('application/epub+zip');
    expect(strFromU8(entries['META-INF/container.xml']!)).toContain('OEBPS/content.opf');

    const opf = strFromU8(entries['OEBPS/content.opf']!);
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('unique-identifier="book-id"');
    expect(opf).toContain('<dc:identifier id="book-id">urn:lnovel:bili:8:vol:1840</dc:identifier>');
    expect(opf).toContain('<dc:title>第一卷</dc:title>');
    expect(opf).toContain('<dc:creator id="creator">作者</dc:creator>');
    expect(opf).toContain('<dc:language>zh-CN</dc:language>');
    expect(opf).toContain('<dc:description>简介 &amp; &lt;内容&gt;</dc:description>');
    expect(opf).toContain('<dc:source>https://www.linovelib.com/novel/8/vol_1840.html</dc:source>');
    expect(opf).toContain('<dc:contributor>插画</dc:contributor>');
    expect(opf).toMatch(/<meta property="dcterms:modified">\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z<\/meta>/);
    expect(opf).toContain('href="images/cover.jpg"');
    expect(opf).toContain('properties="cover-image"');
    expect(opf).toContain('href="nav.xhtml"');
    expect(opf).toContain('properties="nav"');
    expect(opf).toMatch(/<spine>[\s\S]*<itemref idref="cover"\/>[\s\S]*<itemref idref="chapter-1"\/>/);
    expect(opf).not.toContain('toc="ncx"');
  });

  it('lists chapters in the navigation document and rewrites images', async () => {
    const entries = await build();
    const nav = strFromU8(entries['OEBPS/nav.xhtml']!);
    expect(nav).toContain('xmlns:epub="http://www.idpf.org/2007/ops"');
    expect(nav).toContain('<nav epub:type="toc">');
    expect(nav).toContain('<a href="chapter-1.xhtml">序章 &#x26; 开端</a>');

    const chapter = strFromU8(entries['OEBPS/chapter-1.xhtml']!);
    expect(chapter).toContain('xmlns="http://www.w3.org/1999/xhtml"');
    expect(chapter).toContain('<h1>序章 &#x26; 开端</h1>');
    expect(chapter).toContain('<h2>小标题</h2>');
    expect(chapter).toContain('<p>第一段 &#x26; 第二段</p>');
    expect(chapter).toContain('<img src="images/image-1.png" alt="插图"');
    expect(chapter).not.toContain('https://lnovel.animes.garden');
    expect(entries['OEBPS/images/image-1.png']).toEqual(PNG.bytes);

    const cover = strFromU8(entries['OEBPS/cover.xhtml']!);
    expect(cover).toContain('<img src="images/cover.jpg" alt="第一卷"');
    expect(entries['OEBPS/images/cover.jpg']).toEqual(JPEG.bytes);
  });

  it('omits the cover page when there is no cover', async () => {
    const entries = await build(false);
    expect(entries['OEBPS/cover.xhtml']).toBeUndefined();
    expect(strFromU8(entries['OEBPS/content.opf']!)).not.toContain('cover-image');
    expect(strFromU8(entries['OEBPS/chapter-1.xhtml']!)).toContain('images/image-1.png');
  });

  it.each([undefined, {}])('scopes the UUID fallback to EPUB construction with crypto=%j', async (crypto) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: true });
    try {
      const entries = await build(false);
      expect(strFromU8(entries['OEBPS/content.opf']!)).toContain('urn:lnovel:bili:8:vol:1840');
      expect(globalThis.crypto).toBe(crypto);
      expect(globalThis.crypto?.randomUUID).toBeUndefined();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
  });

  it('refuses to build an empty volume', async () => {
    await expect(
      buildVolumeEpub({
        title: '空卷',
        description: '',
        creator: '',
        contributors: [],
        date: '',
        source: '',
        identifier: 'urn:lnovel:bili:8:vol:1',
        chapters: [],
        images: new Map(),
        imageRefs: new Map(),
      }),
    ).rejects.toThrow('没有可导入的章节');
  });
});
