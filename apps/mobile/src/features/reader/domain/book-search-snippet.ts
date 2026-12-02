import type { ReaderBookSearchHit } from '@/reader';

/** Rito marks a context cut at either side with three ASCII dots. */
const RitoContextEllipsis = '...';
/** Rito keeps this many UTF-16 units of page text on either side of a hit. */
const RitoContextUnits = 30;
/** Text kept before the hit, so the hit lands on the snippet's first line. */
const SnippetLeadUnits = 16;

export interface BookSearchSnippet {
  readonly before: string;
  readonly match: string;
  readonly after: string;
  readonly leadingEllipsis: boolean;
  readonly trailingEllipsis: boolean;
}

export interface BookSearchChapterGroup {
  readonly key: string;
  readonly chapterNumber: number;
  readonly chapterTitle?: string;
  readonly hits: readonly ReaderBookSearchHit[];
}

/**
 * Builds a result snippet centred on the hit from Rito's page-text context.
 *
 * Page text separates every layout line with a newline, so the context's line
 * breaks are visual wraps rather than authored spaces. The chapter heading that
 * opens a page is dropped when the hit lies after it, since the result row
 * already names the chapter.
 */
export function createBookSearchSnippet(context: string, query: string, chapterTitle?: string): BookSearchSnippet {
  let text = context;
  let leadingEllipsis = text.startsWith(RitoContextEllipsis);
  if (leadingEllipsis) text = text.slice(RitoContextEllipsis.length);
  const trailingEllipsis = text.endsWith(RitoContextEllipsis);
  if (trailingEllipsis) text = text.slice(0, -RitoContextEllipsis.length);

  const range = locateHit(text, query.trim(), leadingEllipsis, trailingEllipsis);
  if (!range) {
    return { before: joinBookSearchLines(text), match: '', after: '', leadingEllipsis, trailingEllipsis };
  }

  let start = 0;
  if (!leadingEllipsis && chapterTitle) {
    const headingEnd = findHeadingEnd(text, chapterTitle);
    if (headingEnd !== undefined && headingEnd <= range.start) start = headingEnd;
    // A hit inside the heading keeps it, set apart from the paragraph below.
    else if (headingEnd !== undefined) text = `${text.slice(0, headingEnd - 1)} ${text.slice(headingEnd)}`;
  }
  if (range.start - start > SnippetLeadUnits) {
    start = range.start - SnippetLeadUnits;
    if (isLowSurrogate(text.charCodeAt(start))) start += 1;
    // Never open on a partial Latin word.
    while (start < range.start && isWordCharacter(text[start - 1]) && isWordCharacter(text[start])) start += 1;
    leadingEllipsis = true;
  }

  const { text: joined, offsets } = joinLinesWithOffsets(text.slice(start));
  const matchStart = offsets[range.start - start] ?? joined.length;
  const matchEnd = offsets[range.end - start] ?? joined.length;
  return {
    before: joined.slice(0, matchStart),
    match: joined.slice(matchStart, matchEnd),
    after: joined.slice(matchEnd),
    leadingEllipsis,
    trailingEllipsis,
  };
}

export function formatBookSearchSnippet(snippet: BookSearchSnippet): string {
  return `${snippet.leadingEllipsis ? '…' : ''}${snippet.before}${snippet.match}${snippet.after}${snippet.trailingEllipsis ? '…' : ''}`;
}

/**
 * Collapses line breaks and runs of white space. A wrapped line break between
 * CJK text disappears, while Latin words keep one separating space.
 */
export function joinBookSearchLines(text: string): string {
  return joinLinesWithOffsets(text).text;
}

/** Groups hits by chapter, keeping the spine order in which they arrive. */
export function groupBookSearchHits(hits: readonly ReaderBookSearchHit[]): readonly BookSearchChapterGroup[] {
  const groups = new Map<number, { chapterTitle?: string; hits: ReaderBookSearchHit[] }>();
  for (const hit of hits) {
    const group = groups.get(hit.chapterNumber);
    if (group) group.hits.push(hit);
    else groups.set(hit.chapterNumber, { chapterTitle: hit.chapterTitle, hits: [hit] });
  }
  return [...groups].map(([chapterNumber, group]) => ({
    key: String(chapterNumber),
    chapterNumber,
    chapterTitle: group.chapterTitle,
    hits: group.hits,
  }));
}

function locateHit(
  text: string,
  query: string,
  leadingEllipsis: boolean,
  trailingEllipsis: boolean,
): { readonly start: number; readonly end: number } | undefined {
  if (!query) return undefined;
  const [haystack, needle] = foldCase(text, query);
  // Rito centres the context on its hit, so the occurrence closest to where it
  // placed the hit is the hit itself rather than an earlier repeat.
  const expected = leadingEllipsis
    ? RitoContextUnits
    : trailingEllipsis
      ? text.length - RitoContextUnits - needle.length
      : 0;
  let best: number | undefined;
  for (let index = haystack.indexOf(needle); index >= 0; index = haystack.indexOf(needle, index + 1)) {
    if (best === undefined || Math.abs(index - expected) < Math.abs(best - expected)) best = index;
  }
  return best === undefined ? undefined : { start: best, end: best + needle.length };
}

function foldCase(text: string, query: string): readonly [string, string] {
  const foldedText = text.toLowerCase();
  const foldedQuery = query.toLowerCase();
  // Offsets must keep addressing the original text.
  return foldedText.length === text.length && foldedQuery.length === query.length
    ? [foldedText, foldedQuery]
    : [text, query];
}

function findHeadingEnd(text: string, chapterTitle: string): number | undefined {
  const title = compact(chapterTitle);
  if (!title) return undefined;
  let heading = '';
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) {
    heading = compact(text.slice(0, index));
    if (heading === title) return index + 1;
    if (heading.length >= title.length || !title.startsWith(heading)) return undefined;
  }
  return undefined;
}

function joinLinesWithOffsets(text: string): { readonly text: string; readonly offsets: readonly number[] } {
  let joined = '';
  const offsets: number[] = [];
  let index = 0;
  while (index < text.length) {
    if (!/\s/u.test(text[index])) {
      offsets[index] = joined.length;
      joined += text[index];
      index += 1;
      continue;
    }
    let end = index;
    while (end < text.length && /\s/u.test(text[end])) end += 1;
    const previous = joined.at(-1);
    const next = text[end];
    const separator =
      previous === undefined ||
      next === undefined ||
      (text.slice(index, end).includes('\n') && joinsTight(previous, next))
        ? ''
        : ' ';
    // A hit ending at the gap must not take its separator along.
    for (let gap = index; gap < end; gap += 1) offsets[gap] = joined.length;
    joined += separator;
    index = end;
  }
  offsets[text.length] = joined.length;
  return { text: joined, offsets };
}

function joinsTight(previous: string, next: string): boolean {
  return (isCjk(previous) || isCjk(next)) && !isLatinWord(previous) && !isLatinWord(next);
}

function isCjk(character: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fc\uff00-\uffef]/u.test(character);
}

function isLatinWord(character: string): boolean {
  return /[\p{L}\p{N}]/u.test(character) && !isCjk(character);
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && isLatinWord(character);
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function compact(value: string): string {
  return value.replace(/\s+/gu, '');
}
