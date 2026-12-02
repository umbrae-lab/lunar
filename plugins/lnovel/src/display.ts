import type { DownloadInfo } from '@umbrae-labs/lunar-plugin-sdk';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The source publishes its dates in China Standard Time, which has no daylight saving. */
const SOURCE_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * Formats a source date for the app language without `Intl`, whose locale data differs between
 * JavaScript engines. English gets `Dec 2, 2026`; other languages get the unambiguous `2026-12-02`.
 */
export function formatDate(value: string, locale: string): string {
  const parts = dateParts(value.trim());
  if (!parts) return value;
  if (/^en\b/i.test(locale)) return `${MONTHS[parts.month - 1]} ${parts.day}, ${parts.year}`;
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function dateParts(value: string): DateParts | undefined {
  const plain = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (plain) return validParts(Number(plain[1]), Number(plain[2]), Number(plain[3]));
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  const source = new Date(time + SOURCE_UTC_OFFSET_MS);
  return { year: source.getUTCFullYear(), month: source.getUTCMonth() + 1, day: source.getUTCDate() };
}

function validParts(year: number, month: number, day: number): DateParts | undefined {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { year, month, day } : undefined;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export interface BulkDownloadPlan<V> {
  /** Volumes without a download yet. */
  readonly enqueue: readonly V[];
  /** Paused or failed downloads to run again. */
  readonly resume: readonly string[];
}

/** What "download all" has to do; volumes already queued, running or in the library are left alone. */
export function planBulkDownload<V>(
  volumes: readonly V[],
  latestDownload: (volume: V) => DownloadInfo | undefined,
): BulkDownloadPlan<V> {
  const enqueue: V[] = [];
  const resume: string[] = [];
  for (const volume of volumes) {
    const download = latestDownload(volume);
    if (!download) enqueue.push(volume);
    else if (download.status === 'paused' || download.status === 'failed') resume.push(download.id);
  }
  return { enqueue, resume };
}

export interface BookLabels {
  readonly status?: string;
  readonly publisher?: string;
  /** Genre tags, the only labels shown as chips. */
  readonly tags: readonly string[];
}

const STATUS_LABEL = /^(?:连载中?|連載中?|已?完结|已?完結|完本|已完成|断更|停更|暂停更新|暂停)$/;
const PUBLISHER_LABEL = /文[库庫]/;

/** The source mixes the serial status and the imprint into its genre labels; split them apart. */
export function splitLabels(labels: readonly string[]): BookLabels {
  let status: string | undefined;
  let publisher: string | undefined;
  const tags: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    if (!status && STATUS_LABEL.test(label)) status = label;
    else if (!publisher && PUBLISHER_LABEL.test(label)) publisher = label;
    else if (!tags.includes(label)) tags.push(label);
  }
  return { status, publisher, tags };
}
