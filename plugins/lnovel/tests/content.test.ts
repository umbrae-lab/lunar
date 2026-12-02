import { serializeXML } from '@epubook/xml';
import { describe, expect, it } from 'vitest';

import { descriptionToText, normalizeImageUrl, prepareChapterContent, safeFileName } from '../src/content';

function serialized(html: string, includeImages = true): string {
  const content = prepareChapterContent(html, { includeImages });
  return content.body.map((node) => serializeXML(node)).join('');
}

describe('chapter sanitising', () => {
  it('keeps readable markup and drops active content', () => {
    const html = `<script src="/x.js"></script><style>p{}</style>
      <p class="lead">第一段 &amp; <ruby>汉<rt>kan</rt></ruby></p>
      <center>居中</center><img data-src="/files/a.jpg" alt="图"><iframe src="/x">bad</iframe>`;
    const content = prepareChapterContent(html, { includeImages: true });
    const body = content.body.map((node) => serializeXML(node)).join('');
    expect(body).not.toContain('script');
    expect(body).not.toContain('iframe');
    expect(body).toContain('<p>第一段 &#x26; <ruby>汉<rt>kan</rt></ruby></p>');
    expect(body).toContain('<div class="center">居中</div>');
    expect(body).toContain('src="https://lnovel.animes.garden/bili/files/a.jpg"');
    expect(body).toContain('alt="图"');
    expect([...content.imageRefs.keys()]).toEqual(['https://lnovel.animes.garden/bili/files/a.jpg']);
  });

  it('drops images when the setting is off', () => {
    const content = prepareChapterContent('<p>文字</p><img src="/bili/img3/a.jpg">', { includeImages: false });
    expect(serialized('<p>文字</p><img src="/bili/img3/a.jpg">', false)).toBe('<p>文字</p>');
    expect(content.imageRefs.size).toBe(0);
  });

  it('keeps illustration-only chapters and allows them to become empty when images are off', () => {
    const html = '<img src="/bili/img3/a.jpg">';
    expect(prepareChapterContent(html, { includeImages: false }).body).toEqual([]);
    expect(prepareChapterContent(html, { includeImages: true }).body).toHaveLength(1);
    expect(() => prepareChapterContent('<script>x</script>', { includeImages: true })).toThrow('正文为空');
  });

  it('rejects a chapter with no text or illustrations in either mode', () => {
    const html = '<script>discard</script><p><br /></p>';
    expect(() => prepareChapterContent(html, { includeImages: true })).toThrow('正文为空');
    expect(() => prepareChapterContent(html, { includeImages: false })).toThrow('正文为空');
  });

  it('rejects an image without a source', () => {
    expect(() => prepareChapterContent('<img alt="missing">', { includeImages: true })).toThrow('缺少地址');
  });

  it('keeps external links but drops javascript targets', () => {
    const html = '<p><a href="/novel/8.html">书页</a><a href="javascript:alert(1)">坏链接</a></p>';
    const body = serialized(html);
    expect(body).toContain('href="https://www.linovelib.com/novel/8.html"');
    expect(body).not.toContain('javascript');
  });
});

describe('description text', () => {
  it('turns source HTML into readable metadata text', () => {
    expect(descriptionToText('<p>第一段<br>第二行</p><script>x</script><p>&nbsp;结束</p>')).toBe(
      '第一段\n第二行\n\n结束',
    );
    expect(descriptionToText('')).toBe('');
  });
});

describe('image URL normalisation', () => {
  it('maps upstream and saved hosts onto the current proxy', () => {
    expect(normalizeImageUrl('/bili/img3/a.jpg')).toBe('https://lnovel.animes.garden/bili/img3/a.jpg');
    expect(normalizeImageUrl('https://www.linovelib.com/files/a.jpg?x=1')).toBe(
      'https://lnovel.animes.garden/bili/files/a.jpg?x=1',
    );
    expect(normalizeImageUrl('https://img3.readpai.com/img3/a.jpg')).toBe(
      'https://lnovel.animes.garden/bili/img3/img3/a.jpg',
    );
    expect(normalizeImageUrl('http://lnovel.animes.garden/bili/files/a.jpg')).toBe(
      'https://lnovel.animes.garden/bili/files/a.jpg',
    );
  });

  it('rejects hosts the proxy cannot serve', () => {
    expect(() => normalizeImageUrl('https://example.com/a.jpg')).toThrow('无法下载');
    expect(() => normalizeImageUrl('data:image/png;base64,AAAA')).toThrow('无效');
  });
});

describe('EPUB file names', () => {
  it('removes characters Android and the host reject', () => {
    expect(safeFileName('a/b:c?')).toBe('a_b_c_.epub');
    expect(safeFileName('  trailing. ')).toBe('trailing.epub');
    expect(safeFileName('...')).toBe('lnovel.epub');
    expect(safeFileName('')).toBe('lnovel.epub');
  });

  it('fits the host limit without splitting astral characters', () => {
    const filename = safeFileName('😀'.repeat(105));
    expect(filename.length).toBeLessThanOrEqual(200);
    expect(filename).toBe(`${'😀'.repeat(97)}.epub`);
  });
});
