import {
  SYNC_PROTOCOL_VERSION,
  type LocalBookSyncRow,
  type RemoteBookEntry,
  type RemoteBookState,
  type RemoteCatalog,
  type RemoteSettingsSnapshot,
  type SyncBookmarkRecord,
  type SyncHighlightNoteRecord,
  type SyncHighlightRecord,
  type SyncReadingSessionRecord,
  type SyncReadingStateRecord,
  type SyncableSettingsPayload,
} from '../domain/sync-types';

export interface CatalogMergeResult {
  readonly mergedCatalog: RemoteCatalog;
  /** Cloud books that should be inserted or updated locally (metadata-only if not yet downloaded). */
  readonly upsertCloudBooks: readonly RemoteBookEntry[];
  /** Local books deleted on another device that should be removed locally. */
  readonly deleteLocalBookIds: readonly { readonly bookId: string; readonly deletedAt: number }[];
  /** Local books whose compressed EPUB archive is not yet present remotely. */
  readonly booksNeedingArchiveUpload: readonly LocalBookSyncRow[];
  readonly remoteChanged: boolean;
}

/**
 * Merges the local library and book tombstones against the remote catalog.
 * Tombstones win over older book metadata (`deletedAt >= updatedAt`); re-importing a book
 * after deletion produces a newer `updatedAt` and restores it cleanly.
 */
export function mergeCatalog(
  localBooks: readonly LocalBookSyncRow[],
  localBookTombstones: Readonly<Record<string, number>>,
  remoteCatalog: RemoteCatalog | undefined,
  now: number,
): CatalogMergeResult {
  const mergedTombstones: Record<string, number> = { ...(remoteCatalog?.tombstones ?? {}) };
  for (const [bookId, deletedAt] of Object.entries(localBookTombstones)) {
    mergedTombstones[bookId] = Math.max(mergedTombstones[bookId] ?? 0, deletedAt);
  }

  const localById = new Map(localBooks.map((book) => [book.id, book]));
  const remoteById = new Map(Object.entries(remoteCatalog?.books ?? {}));
  const allIds = new Set([...localById.keys(), ...remoteById.keys()]);

  const mergedBooks: Record<string, RemoteBookEntry> = {};
  const upsertCloudBooks: RemoteBookEntry[] = [];
  const deleteLocalBookIds: { readonly bookId: string; readonly deletedAt: number }[] = [];
  const booksNeedingArchiveUpload: LocalBookSyncRow[] = [];

  for (const bookId of allIds) {
    const local = localById.get(bookId);
    const remote = remoteById.get(bookId);
    const deletedAt = mergedTombstones[bookId] ?? 0;

    const localUpdatedAt = local?.localState === 'local' ? Math.max(local.updatedAt, local.addedAt) : 0;
    const latestUpdatedAt = Math.max(localUpdatedAt, remote?.updatedAt ?? 0);
    if (deletedAt > 0 && deletedAt >= latestUpdatedAt) {
      if (local) {
        deleteLocalBookIds.push({ bookId, deletedAt });
      }
      continue;
    }

    // Active book supersedes any older tombstone.
    if (deletedAt > 0) {
      delete mergedTombstones[bookId];
    }

    if (local && !remote) {
      // A cloud-only row caches another catalog's metadata. Only a local EPUB
      // can introduce a book to an active provider which does not list it.
      if (local.localState !== 'local') continue;
      const entry = localBookToRemoteEntry(local);
      mergedBooks[bookId] = entry;
      booksNeedingArchiveUpload.push(local);
      continue;
    }

    if (!local && remote) {
      mergedBooks[bookId] = remote;
      upsertCloudBooks.push(remote);
      continue;
    }

    if (local && remote) {
      const winner = local.localState === 'cloud' ? remote : mergeBookEntry(local, remote);
      mergedBooks[bookId] = winner;
      if (
        winner.title !== local.title ||
        winner.author !== local.author ||
        winner.lastOpenedAt !== local.lastOpenedAt ||
        winner.archiveSha256 !== local.remoteArchiveSha256 ||
        winner.storageFormat !== local.remoteStorageFormat
      ) {
        upsertCloudBooks.push(winner);
      }
      if (local.localState === 'local' && !winner.hasArchive) {
        booksNeedingArchiveUpload.push(local);
      }
    }
  }

  const mergedCatalog: RemoteCatalog = {
    version: SYNC_PROTOCOL_VERSION,
    updatedAt: now,
    books: mergedBooks,
    tombstones: mergedTombstones,
  };

  const remoteChanged = !catalogContentEqual(remoteCatalog, mergedCatalog);
  return {
    mergedCatalog,
    upsertCloudBooks,
    deleteLocalBookIds,
    booksNeedingArchiveUpload,
    remoteChanged,
  };
}

export interface LocalBookStateInput {
  readonly readingState?: SyncReadingStateRecord;
  readonly bookmarks: readonly SyncBookmarkRecord[];
  readonly bookmarkTombstones: Readonly<Record<string, number>>;
  readonly highlights: readonly SyncHighlightRecord[];
  readonly highlightTombstones: Readonly<Record<string, number>>;
}

export interface BookStateMergeResult {
  readonly mergedRemoteState: RemoteBookState;
  readonly readingStateToSave?: SyncReadingStateRecord;
  readonly bookmarksToSave: readonly SyncBookmarkRecord[];
  readonly bookmarkIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
  readonly highlightsToSave: readonly SyncHighlightRecord[];
  readonly highlightIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
  readonly remoteChanged: boolean;
}

/** Merges a single book's reading progress, bookmarks, highlights, notes, and tombstones. */
export function mergeBookState(
  bookId: string,
  local: LocalBookStateInput,
  remote: RemoteBookState | undefined,
  now: number,
): BookStateMergeResult {
  // 1. Reading state (LWW by updatedAt; ties prefer greater progression).
  let mergedReadingState = remote?.readingState;
  let readingStateToSave: SyncReadingStateRecord | undefined;

  if (local.readingState && !remote?.readingState) {
    mergedReadingState = {
      locator: local.readingState.locator,
      fallbackProgression: local.readingState.fallbackProgression,
      updatedAt: local.readingState.updatedAt,
    };
  } else if (!local.readingState && remote?.readingState) {
    readingStateToSave = {
      bookId,
      locator: remote.readingState.locator,
      fallbackProgression: remote.readingState.fallbackProgression,
      updatedAt: remote.readingState.updatedAt,
    };
  } else if (local.readingState && remote?.readingState) {
    const localTime = local.readingState.updatedAt;
    const remoteTime = remote.readingState.updatedAt;
    const remoteWins =
      remoteTime > localTime ||
      (remoteTime === localTime && remote.readingState.fallbackProgression > local.readingState.fallbackProgression);

    if (remoteWins) {
      mergedReadingState = remote.readingState;
      readingStateToSave = {
        bookId,
        locator: remote.readingState.locator,
        fallbackProgression: remote.readingState.fallbackProgression,
        updatedAt: remote.readingState.updatedAt,
      };
    } else {
      mergedReadingState = {
        locator: local.readingState.locator,
        fallbackProgression: local.readingState.fallbackProgression,
        updatedAt: local.readingState.updatedAt,
      };
    }
  }

  // 2. Bookmarks
  const mergedBookmarkTombstones: Record<string, number> = {
    ...(remote?.bookmarkTombstones ?? {}),
  };
  for (const [id, deletedAt] of Object.entries(local.bookmarkTombstones)) {
    mergedBookmarkTombstones[id] = Math.max(mergedBookmarkTombstones[id] ?? 0, deletedAt);
  }

  const localBookmarksById = new Map(local.bookmarks.map((item) => [item.id, item]));
  const remoteBookmarksById = new Map((remote?.bookmarks ?? []).map((item) => [item.id, item]));
  const allBookmarkIds = new Set([...localBookmarksById.keys(), ...remoteBookmarksById.keys()]);

  const mergedBookmarks: Omit<SyncBookmarkRecord, 'bookId'>[] = [];
  const bookmarksToSave: SyncBookmarkRecord[] = [];
  const bookmarkIdsToDelete: { readonly id: string; readonly deletedAt: number }[] = [];

  for (const id of allBookmarkIds) {
    const localItem = localBookmarksById.get(id);
    const remoteItem = remoteBookmarksById.get(id);
    const deletedAt = mergedBookmarkTombstones[id] ?? 0;
    const latest = Math.max(localItem?.updatedAt ?? 0, remoteItem?.updatedAt ?? 0);

    if (deletedAt > 0 && deletedAt >= latest) {
      if (localItem) bookmarkIdsToDelete.push({ id, deletedAt });
      continue;
    }
    if (deletedAt > 0) delete mergedBookmarkTombstones[id];

    if (localItem && !remoteItem) {
      mergedBookmarks.push(stripBookId(localItem));
    } else if (!localItem && remoteItem) {
      mergedBookmarks.push(remoteItem);
      bookmarksToSave.push({ ...remoteItem, bookId });
    } else if (localItem && remoteItem) {
      if (remoteItem.updatedAt > localItem.updatedAt) {
        mergedBookmarks.push(remoteItem);
        bookmarksToSave.push({ ...remoteItem, bookId });
      } else {
        mergedBookmarks.push(stripBookId(localItem));
      }
    }
  }
  mergedBookmarks.sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));

  // 3. Highlights & notes
  const mergedHighlightTombstones: Record<string, number> = {
    ...(remote?.highlightTombstones ?? {}),
  };
  for (const [id, deletedAt] of Object.entries(local.highlightTombstones)) {
    mergedHighlightTombstones[id] = Math.max(mergedHighlightTombstones[id] ?? 0, deletedAt);
  }

  const localHighlightsById = new Map(local.highlights.map((item) => [item.id, item]));
  const remoteHighlightsById = new Map((remote?.highlights ?? []).map((item) => [item.id, item]));
  const allHighlightIds = new Set([...localHighlightsById.keys(), ...remoteHighlightsById.keys()]);

  const mergedHighlights: Omit<SyncHighlightRecord, 'bookId'>[] = [];
  const highlightsToSave: SyncHighlightRecord[] = [];
  const highlightIdsToDelete: { readonly id: string; readonly deletedAt: number }[] = [];

  for (const id of allHighlightIds) {
    const localItem = localHighlightsById.get(id);
    const remoteItem = remoteHighlightsById.get(id);
    const deletedAt = mergedHighlightTombstones[id] ?? 0;
    const latest = Math.max(localItem?.updatedAt ?? 0, remoteItem?.updatedAt ?? 0);

    if (deletedAt > 0 && deletedAt >= latest) {
      if (localItem) highlightIdsToDelete.push({ id, deletedAt });
      continue;
    }
    if (deletedAt > 0) delete mergedHighlightTombstones[id];

    if (localItem && !remoteItem) {
      mergedHighlights.push(stripBookId(localItem));
    } else if (!localItem && remoteItem) {
      mergedHighlights.push(remoteItem);
      highlightsToSave.push({ ...remoteItem, bookId });
    } else if (localItem && remoteItem) {
      const merged = mergeHighlightRecord(localItem, remoteItem);
      mergedHighlights.push(merged);
      if (!highlightRecordsEqual(stripBookId(localItem), merged)) {
        highlightsToSave.push({ ...merged, bookId });
      }
    }
  }
  mergedHighlights.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));

  const mergedRemoteState: RemoteBookState = {
    version: SYNC_PROTOCOL_VERSION,
    bookId,
    updatedAt: now,
    ...(mergedReadingState ? { readingState: mergedReadingState } : {}),
    bookmarks: mergedBookmarks,
    bookmarkTombstones: mergedBookmarkTombstones,
    highlights: mergedHighlights,
    highlightTombstones: mergedHighlightTombstones,
  };

  const remoteChanged = !bookStateContentEqual(remote, mergedRemoteState);
  return {
    mergedRemoteState,
    readingStateToSave,
    bookmarksToSave,
    bookmarkIdsToDelete,
    highlightsToSave,
    highlightIdsToDelete,
    remoteChanged,
  };
}

/** Merges append-only reading sessions by id union, keeping the earliest start and latest end. */
export function mergeReadingSessions(
  local: readonly SyncReadingSessionRecord[],
  remote: readonly SyncReadingSessionRecord[],
): readonly SyncReadingSessionRecord[] {
  const byId = new Map<string, SyncReadingSessionRecord>();
  for (const session of [...local, ...remote]) {
    const existing = byId.get(session.id);
    if (!existing) {
      byId.set(session.id, session);
    } else {
      byId.set(session.id, {
        ...existing,
        startedAt: Math.min(existing.startedAt, session.startedAt),
        endedAt: Math.max(existing.endedAt, session.endedAt),
      });
    }
  }
  return [...byId.values()].sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id));
}

export interface SettingsMergeResult {
  readonly applyRemote?: SyncableSettingsPayload;
  readonly uploadSnapshot?: RemoteSettingsSnapshot;
}

export function mergeSettingsSnapshot(
  localSettings: SyncableSettingsPayload,
  localUpdatedAt: number,
  deviceId: string,
  remote: RemoteSettingsSnapshot | undefined,
): SettingsMergeResult {
  if (!remote) {
    return {
      uploadSnapshot: {
        version: SYNC_PROTOCOL_VERSION,
        updatedAt: localUpdatedAt,
        deviceId,
        settings: localSettings,
      },
    };
  }
  if (remote.updatedAt > localUpdatedAt) {
    return { applyRemote: remote.settings };
  }
  if (localUpdatedAt > remote.updatedAt && JSON.stringify(localSettings) !== JSON.stringify(remote.settings)) {
    return {
      uploadSnapshot: {
        version: SYNC_PROTOCOL_VERSION,
        updatedAt: localUpdatedAt,
        deviceId,
        settings: localSettings,
      },
    };
  }
  return {};
}

function localBookToRemoteEntry(local: LocalBookSyncRow): RemoteBookEntry {
  return {
    id: local.id,
    sha256: local.sha256,
    title: local.title,
    author: local.author,
    language: local.language,
    epubIdentifier: local.epubIdentifier,
    publisher: local.publisher,
    description: local.description,
    fileName: local.fileName,
    fileSize: local.fileSize,
    addedAt: local.addedAt,
    lastOpenedAt: local.lastOpenedAt,
    updatedAt: local.updatedAt,
    hasArchive: false,
  };
}

function mergeBookEntry(local: LocalBookSyncRow, remote: RemoteBookEntry): RemoteBookEntry {
  const preferRemoteMeta = remote.updatedAt > local.updatedAt;
  const lastOpenedAt = maxDefined(local.lastOpenedAt, remote.lastOpenedAt);
  return {
    id: local.id,
    sha256: local.sha256,
    title: preferRemoteMeta ? remote.title : local.title,
    author: preferRemoteMeta ? (remote.author ?? local.author) : (local.author ?? remote.author),
    language: preferRemoteMeta ? (remote.language ?? local.language) : (local.language ?? remote.language),
    epubIdentifier: preferRemoteMeta ? remote.epubIdentifier : local.epubIdentifier,
    publisher: preferRemoteMeta ? (remote.publisher ?? local.publisher) : (local.publisher ?? remote.publisher),
    description: preferRemoteMeta
      ? (remote.description ?? local.description)
      : (local.description ?? remote.description),
    fileName: preferRemoteMeta ? remote.fileName : local.fileName,
    fileSize: local.localState === 'local' && local.fileSize > 0 ? local.fileSize : remote.fileSize,
    addedAt: Math.min(local.addedAt, remote.addedAt),
    lastOpenedAt,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    coverPath: remote.coverPath,
    coverExtension: remote.coverExtension,
    hasArchive: remote.hasArchive,
    storageFormat: remote.storageFormat,
    archivePath: remote.archivePath,
    archiveSha256: remote.archiveSha256,
    archiveSize: remote.archiveSize,
    shardManifestPath: remote.shardManifestPath,
  };
}

function mergeHighlightRecord(
  local: SyncHighlightRecord,
  remote: Omit<SyncHighlightRecord, 'bookId'>,
): Omit<SyncHighlightRecord, 'bookId'> {
  const primary = remote.updatedAt > local.updatedAt ? remote : stripBookId(local);
  const notes = mergeNotes(local.notes, remote.notes);
  return {
    ...primary,
    notes,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt, ...notes.map((note) => note.updatedAt)),
  };
}

function mergeNotes(
  local: readonly SyncHighlightNoteRecord[],
  remote: readonly SyncHighlightNoteRecord[],
): readonly SyncHighlightNoteRecord[] {
  const byId = new Map<string, SyncHighlightNoteRecord>();
  for (const note of local) byId.set(note.id, note);
  for (const note of remote) {
    const existing = byId.get(note.id);
    if (!existing || note.updatedAt > existing.updatedAt) {
      byId.set(note.id, note);
    }
  }
  return [...byId.values()].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
}

function stripBookId<T extends { readonly bookId: string }>(record: T): Omit<T, 'bookId'> {
  const { bookId, ...rest } = record;
  void bookId;
  return rest;
}

function maxDefined(a?: number, b?: number): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function highlightRecordsEqual(
  left: Omit<SyncHighlightRecord, 'bookId'>,
  right: Omit<SyncHighlightRecord, 'bookId'>,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function catalogContentEqual(left: RemoteCatalog | undefined, right: RemoteCatalog): boolean {
  if (!left) return false;
  return (
    JSON.stringify(left.books) === JSON.stringify(right.books) &&
    JSON.stringify(left.tombstones) === JSON.stringify(right.tombstones)
  );
}

function bookStateContentEqual(left: RemoteBookState | undefined, right: RemoteBookState): boolean {
  if (!left) return false;
  return (
    JSON.stringify(left.readingState ?? null) === JSON.stringify(right.readingState ?? null) &&
    JSON.stringify(left.bookmarks) === JSON.stringify(right.bookmarks) &&
    JSON.stringify(left.bookmarkTombstones) === JSON.stringify(right.bookmarkTombstones) &&
    JSON.stringify(left.highlights) === JSON.stringify(right.highlights) &&
    JSON.stringify(left.highlightTombstones) === JSON.stringify(right.highlightTombstones)
  );
}
