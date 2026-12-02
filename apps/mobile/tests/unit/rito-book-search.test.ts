import type { RitoArtifact, RitoArtifactRequest, RitoSearchRequest, RitoSearchResult } from '@umbrae-labs/rito-rn';
import { describe, expect, it, vi } from 'vitest';

import type { ReaderBookSearchBatch } from '../../src/reader/contracts';
import { RitoBookSearch } from '../../src/reader/runtime/pagination/rito-book-search';

const layoutRequest: RitoArtifactRequest = {
  sessionId: 3n,
  requestId: 17n,
  layout: { viewportWidth: 400, viewportHeight: 800, spreadMode: 'single' },
  locator: { href: 'second.xhtml', progression: 0.5 },
};
const spine = [
  { href: 'first.xhtml', idref: 'first', spineIndex: 0, linearIndex: 0 },
  { href: 'second.xhtml', idref: 'second', spineIndex: 1, linearIndex: 1 },
  { href: 'second.xhtml', idref: 'second', spineIndex: 2, linearIndex: 2 },
];
const textPosition = { blockIndex: 0, lineIndex: 0, runIndex: 0, charIndex: 0 };
const sourceRange = { start: { nodePath: [1], textOffset: 2n }, end: { nodePath: [1], textOffset: 3n } };
const hit: RitoSearchResult = {
  pageIndex: 2,
  spreadIndex: 2,
  start: textPosition,
  end: { ...textPosition, charIndex: 1 },
  context: 'A cat in the second chapter',
  locator: { href: 'second.xhtml', sourceRange },
};

function fixture(resultsByArtifact: ReadonlyMap<bigint, readonly RitoSearchResult[]>) {
  const session = {
    nextRequestId: 2n,
    requestArtifact: vi.fn(
      async ({ sessionId, requestId }: RitoArtifactRequest) =>
        ({
          sessionId,
          artifactId: requestId,
        }) as RitoArtifact,
    ),
    adoptForeground: vi.fn(
      async () =>
        ({}) as Awaited<ReturnType<typeof import('@umbrae-labs/rito-rn').RitoReaderSession.prototype.adoptForeground>>,
    ),
    releaseArtifact: vi.fn(async () => undefined),
    search: vi.fn(async ({ artifactId, query, limit }: RitoSearchRequest) => {
      const results = resultsByArtifact.get(artifactId) ?? [];
      return {
        artifactId,
        query,
        results: results.slice(0, limit),
        searchedPageCount: 5,
        truncated: results.length > (limit ?? results.length),
      };
    }),
    dispose: vi.fn(async () => undefined),
  };
  const open = vi.fn(async (_: Uint8Array, { sessionId }: RitoArtifactRequest) => ({
    session,
    artifact: { sessionId, artifactId: 1n },
  }));
  const searcher = new RitoBookSearch(spine, new Map([['second.xhtml', 'Second chapter']]), open);
  const loadData = vi.fn(async () => new ArrayBuffer(10));
  const onBatch = vi.fn<(batch: ReaderBookSearchBatch) => void>();
  const controller = new AbortController();
  return { searcher, open, session, loadData, onBatch, controller };
}

describe('Rito whole-book search', () => {
  it('searches unread chapters in a separate session and returns source locators', async () => {
    const { searcher, loadData, onBatch, session, open, controller } = fixture(
      new Map([[2n, [hit, { ...hit, locator: undefined }]]]),
    );
    expect(loadData).not.toHaveBeenCalled();
    await expect(
      searcher.search({ query: ' cat ', onBatch, signal: controller.signal }, layoutRequest, loadData),
    ).resolves.toEqual({ truncated: false });

    const [, opened] = open.mock.calls[0];
    expect(opened).toMatchObject({ requestId: 1n, locator: { href: 'first.xhtml' } });
    expect(opened.sessionId).not.toBe(layoutRequest.sessionId);
    expect(session.requestArtifact).toHaveBeenCalledOnce();
    expect(session.requestArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: opened.sessionId,
        locator: { href: 'second.xhtml' },
      }),
    );
    expect(session.adoptForeground).toHaveBeenCalledWith({
      sessionId: opened.sessionId,
      expectedVisibleArtifactId: 1n,
      candidateArtifactId: 2n,
    });
    expect(session.releaseArtifact).toHaveBeenCalledWith(1n);
    expect(onBatch).toHaveBeenNthCalledWith(1, { results: [], searchedChapters: 1, totalChapters: 2 });
    expect(onBatch).toHaveBeenNthCalledWith(2, {
      searchedChapters: 2,
      totalChapters: 2,
      results: [
        {
          chapterNumber: 2,
          chapterTitle: 'Second chapter',
          context: hit.context,
          locator: {
            spineIdref: 'second',
            manifestHref: 'second.xhtml',
            chapterProgress: 0,
            sourceRange: { start: { nodePath: [1], textOffset: 2 }, end: { nodePath: [1], textOffset: 3 } },
          },
        },
        expect.objectContaining({
          locator: { spineIdref: 'second', manifestHref: 'second.xhtml', chapterProgress: 0.5 },
        }),
      ],
    });
    expect(session.dispose).toHaveBeenCalledOnce();
    expect(loadData).toHaveBeenCalledOnce();
  });

  it.each([
    { extra: [], truncated: false },
    { extra: [hit], truncated: true },
  ])(
    'checks for extra hits in later chapters once the cap is reached and reports truncated=$truncated',
    async ({ extra, truncated }) => {
      const { searcher, loadData, onBatch, session, controller } = fixture(
        new Map([
          [1n, Array<RitoSearchResult>(100).fill({ ...hit, locator: undefined })],
          [2n, extra],
        ]),
      );
      await expect(
        searcher.search({ query: 'cat', onBatch, signal: controller.signal }, layoutRequest, loadData),
      ).resolves.toEqual({ truncated });
      expect(onBatch.mock.calls[0][0].results).toHaveLength(100);
      expect(onBatch.mock.calls[1][0].results).toHaveLength(0);
      expect(session.search.mock.calls[1][0].limit).toBe(1);
      expect(session.dispose).toHaveBeenCalledOnce();
    },
  );

  it('drops a cancelled native response, closes its session and lets the next query run', async () => {
    const { searcher, loadData, onBatch, session, open, controller } = fixture(new Map([[2n, [hit]]]));
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof session.search>>>();
    session.search.mockImplementationOnce(() => reply.promise);
    const result = searcher.search({ query: 'cat', onBatch, signal: controller.signal }, layoutRequest, loadData);
    const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(session.search).toHaveBeenCalledOnce());
    controller.abort();

    const nextBatch = vi.fn();
    const next = searcher.search(
      { query: 'dog', onBatch: nextBatch, signal: new AbortController().signal },
      layoutRequest,
      loadData,
    );
    expect(open).toHaveBeenCalledOnce();
    reply.resolve({ artifactId: 1n, query: 'cat', searchedPageCount: 5, results: [hit], truncated: false });
    await cancelled;
    await expect(next).resolves.toEqual({ truncated: false });
    expect(onBatch).not.toHaveBeenCalled();
    expect(nextBatch).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[0][1].sessionId).not.toBe(open.mock.calls[1][1].sessionId);
    expect(session.dispose).toHaveBeenCalledTimes(2);
  });

  it('yields after delivering a chapter so dismissal cannot submit the next native request', async () => {
    const { searcher, loadData, onBatch, session, controller } = fixture(new Map());
    onBatch.mockImplementationOnce(() => {
      setTimeout(() => controller.abort(), 0);
    });
    await expect(
      searcher.search({ query: 'cat', onBatch, signal: controller.signal }, layoutRequest, loadData),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(session.search).toHaveBeenCalledOnce();
    expect(session.requestArtifact).not.toHaveBeenCalled();
    expect(session.dispose).toHaveBeenCalledOnce();
  });
});
