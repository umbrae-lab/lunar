import { describe, expect, it } from 'vitest';

import {
  createBookSearchSnippet,
  formatBookSearchSnippet,
  groupBookSearchHits,
  joinBookSearchLines,
} from '../../src/features/reader/domain/book-search-snippet';
import type { ReaderBookSearchHit } from '../../src/reader/contracts';

describe('joinBookSearchLines', () => {
  it('joins wrapped CJK lines without inventing spaces', () => {
    expect(joinBookSearchLines('把回港的\n路照得很长。\n林遥在码头停下')).toBe('把回港的路照得很长。林遥在码头停下');
    expect(joinBookSearchLines('他说：\n“最\n后一艘”')).toBe('他说：“最后一艘”');
  });

  it('keeps one space between Latin words and around mixed scripts', () => {
    expect(joinBookSearchLines('  the light\nspread   over the\nsea ')).toBe('the light spread over the sea');
    expect(joinBookSearchLines('打开\nLunar\n阅读')).toBe('打开 Lunar 阅读');
  });
});

describe('createBookSearchSnippet', () => {
  it('drops the chapter heading and isolates the hit', () => {
    const snippet = createBookSearchSnippet('归途\n灯塔的光沿着海面缓缓展开，把回港的\n路照得很长。...', '回港', '归途');

    expect(snippet).toEqual({
      before: '灯塔的光沿着海面缓缓展开，把',
      match: '回港',
      after: '的路照得很长。',
      leadingEllipsis: false,
      trailingEllipsis: true,
    });
    expect(formatBookSearchSnippet(snippet)).toBe('灯塔的光沿着海面缓缓展开，把回港的路照得很长。…');
  });

  it('keeps a heading that holds the hit apart from the paragraph', () => {
    const snippet = createBookSearchSnippet('归途\n灯塔的光', '归途', '归途');

    expect([snippet.before, snippet.match, snippet.after]).toEqual(['', '归途', ' 灯塔的光']);
  });

  it('trims a long lead to a window that opens on a whole word', () => {
    const snippet = createBookSearchSnippet('...xxxxx yyyyyyyyyyyyyy harbours cat sat on the mat...', 'CAT');

    expect(snippet.leadingEllipsis).toBe(true);
    expect(snippet.before).toBe('harbours ');
    expect(snippet.match).toBe('cat');
    expect(snippet.after).toBe(' sat on the mat');
  });

  it('chooses the repeat Rito centred the context on', () => {
    const context = `...灯塔${'海'.repeat(28)}灯塔照亮${'海'.repeat(28)}...`;
    const snippet = createBookSearchSnippet(context, '灯塔');

    expect(snippet.match).toBe('灯塔');
    expect(snippet.after.startsWith('照亮')).toBe(true);
    expect(snippet.before).toHaveLength(16);
  });

  it('keeps the trailing gap out of the hit', () => {
    const snippet = createBookSearchSnippet('the cat\nsat', 'cat');

    expect([snippet.before, snippet.match, snippet.after]).toEqual(['the ', 'cat', ' sat']);
  });

  it('falls back to the joined context when the hit cannot be located', () => {
    expect(createBookSearchSnippet('灯塔的\n光', '海')).toMatchObject({ before: '灯塔的光', match: '' });
  });
});

describe('groupBookSearchHits', () => {
  it('groups hits by chapter in spine order', () => {
    const hit = (chapterNumber: number, context: string): ReaderBookSearchHit => ({
      context,
      chapterNumber,
      chapterTitle: `Chapter ${chapterNumber}`,
      locator: { spineIdref: String(chapterNumber), manifestHref: `${chapterNumber}.xhtml`, chapterProgress: 0 },
    });
    const groups = groupBookSearchHits([hit(2, 'a'), hit(2, 'b'), hit(5, 'c')]);

    expect(groups.map(({ chapterNumber, hits }) => [chapterNumber, hits.map(({ context }) => context)])).toEqual([
      [2, ['a', 'b']],
      [5, ['c']],
    ]);
  });
});
