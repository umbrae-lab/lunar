import {
  compactReaderText,
  createReaderTextSelectionFromSourceRange,
  findReaderTextSelectionByText,
  type ReaderRenderFrame,
  type ReaderSnapshot,
  type ReaderSourceRange,
} from '../../../reader';
import type { ReaderOverlayRect } from '../../../reader/native';

/** A search hit the reader has just opened, marked until the reader moves on. */
export interface ReaderSearchHitMark {
  readonly revisionId: number;
  readonly href: string;
  readonly sourceRange?: ReaderSourceRange;
  readonly text: string;
}

export function createReaderSearchHitOverlayResolver(mark: ReaderSearchHitMark, color: string) {
  const text = compactReaderText(mark.text).toLocaleLowerCase();
  const cache = new WeakMap<ReaderRenderFrame, readonly ReaderOverlayRect[]>();
  return (snapshot: ReaderSnapshot, frame: ReaderRenderFrame): readonly ReaderOverlayRect[] => {
    if (snapshot.revisionId !== mark.revisionId || !text) return [];
    const href = frame.manifestHref ?? snapshot.position?.locator?.manifestHref ?? '';
    if (href !== mark.href) return [];
    const cached = cache.get(frame);
    if (cached) return cached;
    const entries = frame.hits ?? [];
    // The hit's source range is exact; text lookup is only for layouts that
    // carry no source coordinates, where it marks the page's first occurrence.
    const sourced = entries.some((entry) => entry.sourcePoint);
    const selection = sourced
      ? mark.sourceRange && createReaderTextSelectionFromSourceRange(entries, mark.sourceRange)
      : findReaderTextSelectionByText(entries, mark.text);
    const overlays =
      selection && compactReaderText(selection.text).toLocaleLowerCase() === text
        ? selection.bounds.map((bounds) => ({ revisionId: mark.revisionId, bounds, color, radius: 2 }))
        : [];
    cache.set(frame, overlays);
    return overlays;
  };
}
