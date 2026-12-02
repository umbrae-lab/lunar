import { describe, expect, it } from 'vitest';

import {
  SYNC_PROTOCOL_VERSION,
  type LocalBookSyncRow,
  type RemoteBookState,
  type RemoteCatalog,
} from '../../src/features/sync/domain/sync-types';
import { mergeBookState, mergeCatalog, mergeReadingSessions } from '../../src/features/sync/services/sync-merge';

function makeLocalBook(overrides: Partial<LocalBookSyncRow> = {}): LocalBookSyncRow {
  return {
    id: 'book-1',
    title: 'Sample Book',
    author: 'Author',
    epubIdentifier: 'urn:uuid:1',
    fileUri: 'file:///books/book-1/book.epub',
    fileName: 'sample.epub',
    fileSize: 1024,
    sha256: 'book-1',
    metadataVersion: 2,
    addedAt: 1000,
    updatedAt: 1000,
    localState: 'local',
    ...overrides,
  };
}

describe('cloud sync merge', () => {
  it('keeps remote archive claims scoped to the active catalog', () => {
    const cache = makeLocalBook({
      id: 'old-cloud',
      localState: 'cloud',
      fileUri: undefined,
      remoteArchiveSha256: 'old-provider-sha',
      remoteStorageFormat: 'epub',
    });
    const localBook = makeLocalBook({ remoteArchiveSha256: 'old-provider-sha', remoteStorageFormat: 'epub' });
    const current = {
      id: 'old-cloud',
      sha256: 'old-cloud',
      title: 'Current catalog metadata',
      epubIdentifier: 'urn:uuid:1',
      fileName: 'sample.epub',
      fileSize: 1024,
      addedAt: 100,
      updatedAt: 100,
      hasArchive: false,
    };
    const empty = mergeCatalog([cache, localBook], {}, undefined, 2000);
    expect(empty.mergedCatalog.books['old-cloud']).toBeUndefined();
    expect(empty.mergedCatalog.books[localBook.id]).toMatchObject({ hasArchive: false });
    expect(empty.mergedCatalog.books[localBook.id]?.archiveSha256).toBeUndefined();
    expect(empty.booksNeedingArchiveUpload).toEqual([localBook]);

    const other = mergeCatalog(
      [cache],
      {},
      { version: SYNC_PROTOCOL_VERSION, updatedAt: 200, books: { [current.id]: current }, tombstones: {} },
      2000,
    );
    expect(other.mergedCatalog.books[current.id]).toEqual(current);
    expect(other.upsertCloudBooks).toEqual([current]);
  });

  it('does not let a newer cloud-only cache remove the active provider’s deletion record', () => {
    const cached = makeLocalBook({ localState: 'cloud', fileUri: undefined, updatedAt: 1200 });
    const remote = {
      version: SYNC_PROTOCOL_VERSION,
      updatedAt: 1100,
      books: {},
      tombstones: { [cached.id]: 1100 },
    } satisfies RemoteCatalog;
    const merged = mergeCatalog([cached], {}, remote, 1300);
    expect(merged.mergedCatalog.tombstones).toEqual(remote.tombstones);
    expect(merged.deleteLocalBookIds).toEqual([{ bookId: cached.id, deletedAt: 1100 }]);
    expect(merged.remoteChanged).toBe(false);
  });

  it('discovers cloud books and respects book deletion tombstones without resurrecting deleted books', () => {
    const remoteCatalog: RemoteCatalog = {
      version: SYNC_PROTOCOL_VERSION,
      updatedAt: 2000,
      books: {
        'book-remote': {
          id: 'book-remote',
          sha256: 'book-remote',
          title: 'Cloud Only Book',
          epubIdentifier: 'urn:remote',
          fileName: 'cloud.epub',
          fileSize: 2048,
          addedAt: 1500,
          updatedAt: 1500,
          hasArchive: true,
          storageFormat: 'epub',
          archivePath: 'books/book-remote/book.epub',
          archiveSha256: 'abc',
        },
        'book-deleted-locally': {
          id: 'book-deleted-locally',
          sha256: 'book-deleted-locally',
          title: 'Deleted Book',
          epubIdentifier: 'urn:del',
          fileName: 'del.epub',
          fileSize: 512,
          addedAt: 1000,
          updatedAt: 1200,
          hasArchive: true,
        },
      },
      tombstones: {
        'book-deleted-remotely': 3000,
      },
    };

    const localBooks = [
      makeLocalBook({ id: 'book-local', sha256: 'book-local', updatedAt: 1800 }),
      makeLocalBook({ id: 'book-deleted-remotely', sha256: 'book-deleted-remotely', updatedAt: 1000 }),
    ];

    const result = mergeCatalog(localBooks, { 'book-deleted-locally': 2500 }, remoteCatalog, 4000);

    expect(result.upsertCloudBooks.map((b) => b.id)).toEqual(['book-remote']);
    expect(result.deleteLocalBookIds).toEqual([{ bookId: 'book-deleted-remotely', deletedAt: 3000 }]);
    expect(result.booksNeedingArchiveUpload.map((b) => b.id)).toEqual(['book-local']);
    expect(Object.keys(result.mergedCatalog.books).sort()).toEqual(['book-local', 'book-remote']);
    expect(result.mergedCatalog.tombstones).toEqual({
      'book-deleted-remotely': 3000,
      'book-deleted-locally': 2500,
    });
  });

  it('merges reading progress LWW, bookmarks, highlights, notes and tombstones', () => {
    const remote: RemoteBookState = {
      version: SYNC_PROTOCOL_VERSION,
      bookId: 'book-1',
      updatedAt: 5000,
      readingState: {
        locator: { spineIdref: 'ch2', chapterProgress: 0.6 },
        fallbackProgression: 0.55,
        updatedAt: 4000,
      },
      bookmarks: [
        {
          id: 'bm-remote',
          locator: { spineIdref: 'ch1', chapterProgress: 0.2 },
          label: 'Ch 1',
          text: 'quote',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      bookmarkTombstones: { 'bm-removed-remote': 3000 },
      highlights: [
        {
          id: 'hl-1',
          href: 'ch1.xhtml',
          sourceRange: { start: { nodePath: [1], textOffset: 0 }, end: { nodePath: [1], textOffset: 5 } },
          text: 'hello',
          color: 'blue',
          style: 'underline',
          notes: [
            { id: 'n1', content: 'remote newer', createdAt: 1000, updatedAt: 3500 },
            { id: 'n2', content: 'from remote', createdAt: 2000, updatedAt: 2000 },
          ],
          createdAt: 1000,
          updatedAt: 3500,
        },
      ],
      highlightTombstones: {},
    };

    const result = mergeBookState(
      'book-1',
      {
        readingState: {
          bookId: 'book-1',
          locator: { spineIdref: 'ch1', chapterProgress: 0.5 },
          fallbackProgression: 0.2,
          updatedAt: 2000,
        },
        bookmarks: [
          {
            id: 'bm-removed-remote',
            bookId: 'book-1',
            locator: { spineIdref: 'ch1', chapterProgress: 0.1 },
            label: 'Old',
            text: '',
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
        bookmarkTombstones: {},
        highlights: [
          {
            id: 'hl-1',
            bookId: 'book-1',
            href: 'ch1.xhtml',
            sourceRange: { start: { nodePath: [1], textOffset: 0 }, end: { nodePath: [1], textOffset: 5 } },
            text: 'hello',
            color: 'yellow',
            style: 'highlight',
            notes: [
              { id: 'n1', content: 'local older', createdAt: 1000, updatedAt: 2000 },
              { id: 'n3', content: 'local extra', createdAt: 2500, updatedAt: 2500 },
            ],
            createdAt: 1000,
            updatedAt: 2500,
          },
        ],
        highlightTombstones: {},
      },
      remote,
      6000,
    );

    expect(result.readingStateToSave?.fallbackProgression).toBe(0.55);
    expect(result.bookmarksToSave.map((b) => b.id)).toEqual(['bm-remote']);
    expect(result.bookmarkIdsToDelete).toEqual([{ id: 'bm-removed-remote', deletedAt: 3000 }]);
    expect(result.highlightsToSave).toHaveLength(1);
    expect(result.highlightsToSave[0]!.color).toBe('blue');
    expect(result.highlightsToSave[0]!.notes.map((n) => `${n.id}:${n.content}`)).toEqual([
      'n1:remote newer',
      'n2:from remote',
      'n3:local extra',
    ]);
  });

  it('unions append-only reading sessions and keeps widest time bounds per session id', () => {
    const merged = mergeReadingSessions(
      [
        { id: 's1', bookId: 'b1', startedAt: 100, endedAt: 300, timeZone: 'UTC' },
        { id: 's2', bookId: 'b1', startedAt: 500, endedAt: 600, timeZone: 'UTC' },
      ],
      [
        { id: 's1', bookId: 'b1', startedAt: 100, endedAt: 450, timeZone: 'UTC' },
        { id: 's3', bookId: 'b2', startedAt: 700, endedAt: 900, timeZone: 'UTC' },
      ],
    );

    expect(merged).toEqual([
      { id: 's1', bookId: 'b1', startedAt: 100, endedAt: 450, timeZone: 'UTC' },
      { id: 's2', bookId: 'b1', startedAt: 500, endedAt: 600, timeZone: 'UTC' },
      { id: 's3', bookId: 'b2', startedAt: 700, endedAt: 900, timeZone: 'UTC' },
    ]);
  });
});
