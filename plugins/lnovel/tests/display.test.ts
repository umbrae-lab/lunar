import { describe, expect, it } from 'vitest';

import { formatDate, splitLabels } from '../src/display';

describe('formatDate', () => {
  it('shows an ISO timestamp on its China Standard Time date in the app language', () => {
    expect(formatDate('2026-12-01T16:30:00.000Z', 'zh-CN')).toBe('2026-12-02');
    expect(formatDate('2026-12-01T16:30:00.000Z', 'en')).toBe('Dec 2, 2026');
    expect(formatDate('2026-12-02T08:00:00+08:00', 'zh-Hans')).toBe('2026-12-02');
  });
});

describe('splitLabels', () => {
  it('moves the serial status and the imprint out of the genre tags', () => {
    expect(splitLabels(['完结', 'MF文库J', '校园', ' 恋爱 ', '校园', ''])).toEqual({
      status: '完结',
      publisher: 'MF文库J',
      tags: ['校园', '恋爱'],
    });
  });

  it('keeps every label as a tag when none is a status or an imprint', () => {
    expect(splitLabels(['奇幻', '冒险'])).toEqual({ status: undefined, publisher: undefined, tags: ['奇幻', '冒险'] });
  });
});
