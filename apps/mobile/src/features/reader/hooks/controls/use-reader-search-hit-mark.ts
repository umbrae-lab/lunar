import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ReaderSnapshot } from '@/reader';
import type { ReaderOverlaySource } from '@/reader/native';
import type { BookSearchNavigation } from '../../components/panels/book-search';
import {
  createReaderSearchHitOverlayResolver,
  type ReaderSearchHitMark,
} from '../../services/search-hit-overlay-service';

const SEARCH_HIT_MARK_MS = 3500;

interface SearchHitMarkState extends ReaderSearchHitMark {
  readonly spread: string;
}

function spreadKey(snapshot: ReaderSnapshot) {
  return `${snapshot.bookId ?? ''}:${snapshot.revisionId}:${snapshot.spreadIndex}`;
}

/** Briefly marks the text of a book search result the reader has just opened. */
export function useReaderSearchHitMark(snapshot: ReaderSnapshot, color: string) {
  const [mark, setMark] = useState<SearchHitMarkState>();
  const spread = spreadKey(snapshot);
  const previousSpread = useRef(spread);

  useEffect(() => {
    const moved = previousSpread.current !== spread;
    previousSpread.current = spread;
    // The session snapshot may catch up to the navigation after the mark is set.
    if (moved && mark && mark.spread !== spread) setMark(undefined);
  }, [mark, spread]);

  useEffect(() => {
    if (!mark) return;
    const timer = setTimeout(() => setMark(undefined), SEARCH_HIT_MARK_MS);
    return () => clearTimeout(timer);
  }, [mark]);

  const markResult = useCallback(({ snapshot: target, hit, text }: BookSearchNavigation) => {
    const href = hit.locator.manifestHref;
    setMark(
      href
        ? {
            spread: spreadKey(target),
            revisionId: target.revisionId,
            href,
            sourceRange: hit.locator.sourceRange,
            text,
          }
        : undefined,
    );
  }, []);

  const source = useMemo<ReaderOverlaySource | undefined>(
    () => (mark ? { key: 'search-hit', resolvePage: createReaderSearchHitOverlayResolver(mark, color) } : undefined),
    [color, mark],
  );

  return { source, markResult };
}
