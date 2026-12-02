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
  // A query submitted from the keyboard skips the typing debounce.
  const [submitted, setSubmitted] = useState<string>();
  const immediate = Boolean(query) && submitted === query;
  const current = report?.query === query ? report : undefined;
  const retry = useCallback(() => {
    setReport(undefined);
    setAttempt((value) => value + 1);
  }, []);
  const submit = useCallback(() => {
    if (!query) return;
    if (current?.status === 'failed') retry();
    else if (!current) setSubmitted(query);
  }, [current, query, retry]);

  useEffect(() => {
    if (!isOpen || !query) return;
    const controller = new AbortController();
    const { signal } = controller;
    let latest: BookSearchReport = { query, status: 'searching', results: [], searchedChapters: 0, totalChapters: 0 };
    const timer = setTimeout(
      () => {
        setReport(latest);
        void runtime
          .searchBook({
            query,
            signal,
            onBatch: (batch) => {
              if (signal.aborted) return;
              latest = { ...latest, ...batch, results: [...latest.results, ...batch.results] };
              setReport(latest);
            },
          })
          .then(({ truncated }) => {
            if (!signal.aborted) setReport({ ...latest, status: truncated ? 'truncated' : 'completed' });
          })
          .catch((error: unknown) => {
            if (!signal.aborted) setReport({ ...latest, status: 'failed', error });
          });
      },
      immediate ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, immediate, isOpen, query, runtime]);

  return { report: current, retry, submit };
}
