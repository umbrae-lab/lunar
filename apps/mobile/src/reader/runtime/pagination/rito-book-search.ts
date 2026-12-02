import type { ReaderBookSearchRequest, ReaderBookSearchResult } from '../../contracts';
import type { RitoArtifact, RitoArtifactRequest, RitoPublication, RitoReaderSession } from '../../rito/rito-native';
import { toReaderLocator } from '../../rito/saved-locator';
import { ReaderOperationQueue } from '../cache/reader-operation-queue';

const MAX_RESULTS = 100;
// Visible sessions use monotonically increasing JS number revisions. Keep
// these independent native session IDs in the rest of Rito's signed range.
let nextSearchSessionId = 0x7fff_ffff_ffff_ffffn;

export type RitoSearchSessionOpener = (
  data: Uint8Array,
  request: RitoArtifactRequest,
) => Promise<{
  readonly session: Pick<
    RitoReaderSession,
    'nextRequestId' | 'requestArtifact' | 'adoptForeground' | 'releaseArtifact' | 'search' | 'dispose'
  >;
  readonly artifact: Pick<RitoArtifact, 'sessionId' | 'artifactId'>;
}>;

/** Scans chapter-local Rito artifacts without moving the visible reading session. */
export class RitoBookSearch {
  private readonly queue = new ReaderOperationQueue();
  private active?: AbortController;
  private readonly chapters: RitoPublication['spine'];

  constructor(
    spine: RitoPublication['spine'],
    private readonly labels: ReadonlyMap<string, string>,
    private readonly open: RitoSearchSessionOpener,
  ) {
    const seen = new Set<string>();
    this.chapters = spine.filter(({ href }) => {
      if (seen.has(href)) return false;
      seen.add(href);
      return true;
    });
  }

  async search(
    request: ReaderBookSearchRequest,
    layoutRequest: RitoArtifactRequest,
    loadData: () => Promise<ArrayBuffer>,
  ): Promise<ReaderBookSearchResult> {
    assertSearching(request.signal);
    this.active?.abort();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    this.active = controller;
    request.signal.addEventListener('abort', cancel);
    try {
      return await this.queue.enqueue(() => this.scan(request, layoutRequest, loadData, controller.signal));
    } finally {
      request.signal.removeEventListener('abort', cancel);
      if (this.active === controller) this.active = undefined;
    }
  }

  async close(): Promise<void> {
    this.active?.abort();
    await this.queue.drain();
  }

  private async scan(
    request: ReaderBookSearchRequest,
    layoutRequest: RitoArtifactRequest,
    loadData: () => Promise<ArrayBuffer>,
    signal: AbortSignal,
  ): Promise<ReaderBookSearchResult> {
    assertSearching(signal);
    const query = request.query.trim();
    const first = this.chapters[0];
    if (!query || !first) return { truncated: false };

    const data = await loadData();
    assertSearching(signal);
    const openRequest = {
      ...layoutRequest,
      sessionId: nextSearchSessionId--,
      requestId: 1n,
      locator: { href: first.href },
    };
    const { session, artifact: initialArtifact } = await this.open(new Uint8Array(data), openRequest);
    let artifact = initialArtifact;
    let found = 0;
    try {
      for (const [index, chapter] of this.chapters.entries()) {
        assertSearching(signal);
        if (index > 0) {
          const next = await session.requestArtifact({
            ...openRequest,
            requestId: session.nextRequestId,
            locator: { href: chapter.href },
          });
          assertSearching(signal);
          await session.adoptForeground({
            sessionId: next.sessionId,
            expectedVisibleArtifactId: artifact.artifactId,
            candidateArtifactId: next.artifactId,
          });
          await session.releaseArtifact(artifact.artifactId);
          artifact = next;
          assertSearching(signal);
        }

        // Probe one extra result, including in later chapters when the cap is
        // already full, so an exactly full result set can still be complete.
        const remaining = MAX_RESULTS - found;
        const response = await session.search({
          sessionId: artifact.sessionId,
          artifactId: artifact.artifactId,
          query,
          limit: remaining + 1,
        });
        assertSearching(signal);
        const chapterNumber = chapter.spineIndex + 1;
        const chapterTitle = this.labels.get(chapter.href);
        const results = response.results.slice(0, remaining).map((hit) => ({
          context: hit.context,
          chapterNumber,
          chapterTitle,
          // Source coordinates survive changing font size. Rito sometimes cannot
          // map a rendered hit back to source text (such as generated content).
          locator: hit.locator
            ? toReaderLocator(hit.locator, this.chapters)
            : {
                spineIdref: chapter.idref,
                manifestHref: chapter.href,
                chapterProgress: Math.min(1, hit.pageIndex / Math.max(1, response.searchedPageCount - 1)),
              },
        }));
        found += results.length;
        request.onBatch({ results, searchedChapters: index + 1, totalChapters: this.chapters.length });
        if (response.truncated || response.results.length > remaining) return { truncated: true };
        // Both sessions share Rito's native executor. Give UI cancellation and
        // foreground navigation a turn before submitting the next chapter.
        if (index + 1 < this.chapters.length) {
          await new Promise<void>((resume) => setTimeout(resume, 0));
        }
      }
      return { truncated: false };
    } finally {
      await session.dispose();
    }
  }
}

function assertSearching(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error('Book search cancelled.');
  error.name = 'AbortError';
  throw error;
}
