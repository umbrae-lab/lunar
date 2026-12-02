import type { DownloadInfo } from '@umbrae-labs/lunar-plugin-sdk';
import { describe, expect, it } from 'vitest';

import { formatDate, planBulkDownload } from '../src/display';

describe('formatDate', () => {
  it.each([
    ['2026-12-02', 'zh-CN', '2026-12-02'],
    ['2026/1/5', 'zh-CN', '2026-01-05'],
    ['2026-12-02', 'en', 'Dec 2, 2026'],
    ['2026-12-02', 'en-US', 'Dec 2, 2026'],
    ['2026-12-01T16:30:00.000Z', 'zh-CN', '2026-12-02'],
  ])('formats %s for %s', (value, locale, expected) => expect(formatDate(value, locale)).toBe(expected));

  it('keeps text it cannot read as a date', () => {
    expect(formatDate('昨天', 'zh-CN')).toBe('昨天');
    expect(formatDate('2026-13-02', 'zh-CN')).toBe('2026-13-02');
  });
});

describe('planBulkDownload', () => {
  const download = (id: string, status: DownloadInfo['status']) => ({ id, status }) as DownloadInfo;

  it('queues new volumes, resumes stalled ones and leaves the rest alone', () => {
    const latest = new Map<string, DownloadInfo>([
      ['running', download('d1', 'running')],
      ['queued', download('d2', 'queued')],
      ['done', download('d3', 'completed')],
      ['paused', download('d4', 'paused')],
      ['failed', download('d5', 'failed')],
    ]);
    const plan = planBulkDownload(['new', 'running', 'queued', 'done', 'paused', 'failed'], (volume) =>
      latest.get(volume),
    );
    expect(plan).toEqual({ enqueue: ['new'], resume: ['d4', 'd5'] });
  });
});
