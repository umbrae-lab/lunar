import { useCallback, useEffect, useState } from 'react';

import type { ReaderBookSearchBatch, ReaderRuntime } from '@/reader';

const SEARCH_DEBOUNCE_MS = 275;

interface BookSearchReport extends ReaderBookSearchBatch {
  readonly query: string;
  readonly status: 'searching' | 'completed' | 'truncated' | 'failed';
  readonly error?: unknown;
}

export function useReaderBookSearch(runtime: ReaderRuntime, query: string, isOpen: boolean) {
  const [report, setReport] = useState<BookSearchReport>();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setReport(undefined);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!isOpen || !query) return;
    const controller = new AbortController();
    const { signal } = controller;
    let current: BookSearchReport = { query, status: 'searching', results: [], searchedChapters: 0, totalChapters: 0 };
    const timer = setTimeout(() => {
      setReport(current);
      void runtime
        .searchBook({
          query,
          signal,
          onBatch: (batch) => {
            if (signal.aborted) return;
            current = { ...current, ...batch, results: [...current.results, ...batch.results] };
            setReport(current);
          },
        })
        .then(({ truncated }) => {
          if (!signal.aborted) setReport({ ...current, status: truncated ? 'truncated' : 'completed' });
        })
        .catch((error: unknown) => {
          if (!signal.aborted) setReport({ ...current, status: 'failed', error });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, isOpen, query, runtime]);

  return { report: report?.query === query ? report : undefined, retry };
}
