import {
  SYNC_PROTOCOL_VERSION,
  type LocalBookSyncRow,
  type RemoteBookEntry,
  type RemoteBookState,
  type RemoteCatalog,
  type RemoteSessionShard,
  type RemoteSettingsSnapshot,
  type RemoteSyncMeta,
  type SyncBookmarkRecord,
  type SyncHighlightRecord,
  type SyncProgressListener,
  type SyncReadingSessionRecord,
  type SyncReadingStateRecord,
  type SyncRunSummary,
  type SyncStorageDriver,
  type SyncableSettingsPayload,
} from '../domain/sync-types';
import { sha256Hex, utf8Decode, utf8Encode } from './sync-crypto';
import {
  mergeBookState,
  mergeCatalog,
  mergeReadingSessions,
  mergeSettingsSnapshot,
  type LocalBookStateInput,
} from './sync-merge';

export const SYNC_PATHS = {
  meta: 'meta.json',
  catalog: 'catalog.json',
  settings: 'settings.json',
  bookState: (bookId: string) => `books/${bookId}/state.json`,
  bookCover: (bookId: string, ext: string) => `books/${bookId}/cover.${ext}`,
  bookArchive: (bookId: string) => `books/${bookId}/book.epub`,
  sessionsPrefix: 'sessions',
  sessionShard: (deviceId: string, month: string) => `sessions/${deviceId}/${month}.json`,
} as const;

export interface SyncLocalStore {
  listBooks(): Promise<readonly LocalBookSyncRow[]>;
  findBook(bookId: string): Promise<LocalBookSyncRow | undefined>;
  listBookTombstones(): Promise<Readonly<Record<string, number>>>;
  upsertCloudBook(entry: RemoteBookEntry, coverUri?: string): Promise<void>;
  markBookRemoteArchive(bookId: string, archiveSha256: string, storageFormat: 'epub' | 'rito-shards'): Promise<void>;
  markBookLocal(
    bookId: string,
    materialized: {
      readonly fileUri: string;
      readonly fileSize: number;
      readonly coverUri?: string;
      readonly assets?: readonly {
        readonly path: string;
        readonly uri: string;
        readonly byteSize: number;
        readonly sha256?: string;
      }[];
    },
  ): Promise<void>;
  deleteLocalBook(bookId: string, deletedAt: number): Promise<void>;
  readBookState(bookId: string): Promise<LocalBookStateInput>;
  applyBookStateMerge(
    bookId: string,
    changes: {
      readonly readingState?: SyncReadingStateRecord;
      readonly bookmarksToSave: readonly SyncBookmarkRecord[];
      readonly bookmarkIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
      readonly highlightsToSave: readonly SyncHighlightRecord[];
      readonly highlightIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
    },
  ): Promise<void>;
  listReadingSessions(): Promise<readonly SyncReadingSessionRecord[]>;
  upsertReadingSessions(sessions: readonly SyncReadingSessionRecord[]): Promise<number>;
  getSyncState<T>(key: string): Promise<T | undefined>;
  setSyncState(key: string, value: unknown): Promise<void>;
}

export interface SyncArchiveService {
  readCover(book: LocalBookSyncRow): Promise<{ readonly bytes: Uint8Array; readonly extension: string } | undefined>;
  saveCover(bookId: string, extension: string, bytes: Uint8Array): Promise<string>;
  packBookArchive(book: LocalBookSyncRow): Promise<Uint8Array>;
  materializeCloudBook(
    book: LocalBookSyncRow,
    archiveBytes: Uint8Array,
    onProgress?: (progress: number) => void,
  ): Promise<{
    readonly fileUri: string;
    readonly fileSize: number;
    readonly coverUri?: string;
    readonly assets?: readonly {
      readonly path: string;
      readonly uri: string;
      readonly byteSize: number;
      readonly sha256?: string;
    }[];
  }>;
  removeLocalBookFiles(book: LocalBookSyncRow): Promise<void>;
}

export interface SyncSettingsAdapter {
  readLocalSettings(): { readonly settings: SyncableSettingsPayload; readonly updatedAt: number };
  applyRemoteSettings(settings: SyncableSettingsPayload, updatedAt: number): void;
}

export interface SyncEngineDependencies {
  readonly store: SyncLocalStore;
  readonly archives: SyncArchiveService;
  readonly settings?: SyncSettingsAdapter;
  readonly now?: () => number;
}

export interface SyncRunOptions {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: string;
  readonly syncBooks: boolean;
  readonly syncSettings: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: SyncProgressListener;
}

export class CloudSyncEngine {
  private readonly now: () => number;

  constructor(private readonly deps: SyncEngineDependencies) {
    this.now = deps.now ?? Date.now;
  }

  async syncAll(driver: SyncStorageDriver, options: SyncRunOptions): Promise<SyncRunSummary> {
    const { signal, onProgress } = options;
    const startedAt = this.now();

    onProgress?.({ phase: 'connecting' });
    const connection = await driver.testConnection(signal);
    if (!connection.ok) {
      throw new Error(connection.message ?? 'Unable to connect to the sync provider.');
    }

    // 1. Catalog sync (books metadata + tombstones + covers + optional EPUB uploads)
    onProgress?.({ phase: 'catalog' });
    const remoteCatalog = await readJson<RemoteCatalog>(driver, SYNC_PATHS.catalog, signal);
    const localBooks = await this.deps.store.listBooks();
    const localBookTombstones = await this.deps.store.listBookTombstones();
    const catalogMerge = mergeCatalog(localBooks, localBookTombstones, remoteCatalog, this.now());

    // Apply remote book deletions locally.
    const localById = new Map(localBooks.map((book) => [book.id, book]));
    for (const deletion of catalogMerge.deleteLocalBookIds) {
      const target = localById.get(deletion.bookId);
      await this.deps.store.deleteLocalBook(deletion.bookId, deletion.deletedAt);
      if (target && target.localState === 'local') {
        await this.deps.archives.removeLocalBookFiles(target).catch(() => undefined);
      }
    }

    // Upsert cloud books & fetch their covers.
    let discoveredCloudBooks = 0;
    for (const remoteBook of catalogMerge.upsertCloudBooks) {
      const existing = localById.get(remoteBook.id);
      if (!existing) {
        discoveredCloudBooks += 1;
      }
      let coverUri = existing?.coverUri;
      if (!coverUri && remoteBook.coverPath) {
        const coverBytes = await driver.get(remoteBook.coverPath, { signal }).catch(() => undefined);
        if (coverBytes && coverBytes.byteLength > 0) {
          coverUri = await this.deps.archives.saveCover(remoteBook.id, remoteBook.coverExtension ?? 'jpg', coverBytes);
        }
      }
      await this.deps.store.upsertCloudBook(remoteBook, coverUri);
    }

    // Upload covers for local books missing remote cover.
    const mutableCatalogBooks: Record<string, RemoteBookEntry> = { ...catalogMerge.mergedCatalog.books };
    let catalogDirty = catalogMerge.remoteChanged;

    for (const localBook of localBooks) {
      if (localBook.localState !== 'local') continue;
      const entry = mutableCatalogBooks[localBook.id];
      if (!entry || entry.coverPath || !localBook.coverUri) continue;
      const cover = await this.deps.archives.readCover(localBook).catch(() => undefined);
      if (!cover) continue;
      const coverPath = SYNC_PATHS.bookCover(localBook.id, cover.extension);
      await driver.put(coverPath, cover.bytes, {
        contentType: coverMimeType(cover.extension),
        signal,
      });
      mutableCatalogBooks[localBook.id] = {
        ...entry,
        coverPath,
        coverExtension: cover.extension,
        updatedAt: Math.max(entry.updatedAt, this.now()),
      };
      catalogDirty = true;
    }

    // Upload compressed EPUB archives for local books if enabled.
    let uploadedBooks = 0;
    if (options.syncBooks && catalogMerge.booksNeedingArchiveUpload.length > 0) {
      const totalUploads = catalogMerge.booksNeedingArchiveUpload.length;
      for (let index = 0; index < totalUploads; index += 1) {
        const localBook = catalogMerge.booksNeedingArchiveUpload[index]!;
        const entry = mutableCatalogBooks[localBook.id];
        if (!entry) continue;
        onProgress?.({
          phase: 'uploading',
          completed: index,
          total: totalUploads,
          label: localBook.title,
        });
        const archiveBytes = await this.deps.archives.packBookArchive(localBook);
        const archiveSha256 = sha256Hex(archiveBytes);
        const archivePath = SYNC_PATHS.bookArchive(localBook.id);
        await driver.put(archivePath, archiveBytes, {
          contentType: 'application/epub+zip',
          signal,
        });
        mutableCatalogBooks[localBook.id] = {
          ...entry,
          hasArchive: true,
          storageFormat: 'epub',
          archivePath,
          archiveSha256,
          archiveSize: archiveBytes.byteLength,
          updatedAt: Math.max(entry.updatedAt, this.now()),
        };
        await this.deps.store.markBookRemoteArchive(localBook.id, archiveSha256, 'epub');
        uploadedBooks += 1;
        catalogDirty = true;
      }
    }

    if (catalogDirty) {
      const finalCatalog: RemoteCatalog = {
        ...catalogMerge.mergedCatalog,
        books: mutableCatalogBooks,
        updatedAt: this.now(),
      };
      await writeJson(driver, SYNC_PATHS.catalog, finalCatalog, signal);
    }

    // 2. Per-book state sync (reading progress, bookmarks, highlights, notes, tombstones)
    const activeBookIds = Object.keys(mutableCatalogBooks);
    let mergedStates = 0;
    for (let index = 0; index < activeBookIds.length; index += 1) {
      const bookId = activeBookIds[index]!;
      const bookEntry = mutableCatalogBooks[bookId];
      onProgress?.({
        phase: 'books',
        completed: index,
        total: activeBookIds.length,
        label: bookEntry?.title,
      });

      const statePath = SYNC_PATHS.bookState(bookId);
      const localState = await this.deps.store.readBookState(bookId);
      const remoteState = await readJson<RemoteBookState>(driver, statePath, signal);
      const merged = mergeBookState(bookId, localState, remoteState, this.now());

      const hasLocalUpdates =
        merged.readingStateToSave !== undefined ||
        merged.bookmarksToSave.length > 0 ||
        merged.bookmarkIdsToDelete.length > 0 ||
        merged.highlightsToSave.length > 0 ||
        merged.highlightIdsToDelete.length > 0;

      if (hasLocalUpdates) {
        await this.deps.store.applyBookStateMerge(bookId, {
          readingState: merged.readingStateToSave,
          bookmarksToSave: merged.bookmarksToSave,
          bookmarkIdsToDelete: merged.bookmarkIdsToDelete,
          highlightsToSave: merged.highlightsToSave,
          highlightIdsToDelete: merged.highlightIdsToDelete,
        });
        mergedStates += 1;
      }

      if (merged.remoteChanged) {
        await writeJson(driver, statePath, merged.mergedRemoteState, signal);
      }
    }

    // 3. Reading sessions sync (device + month sharded, append-only union)
    onProgress?.({ phase: 'sessions' });
    const mergedSessions = await this.syncReadingSessions(driver, options.deviceId, signal);

    // 4. Settings sync (optional)
    let settingsUpdated = false;
    if (options.syncSettings && this.deps.settings) {
      onProgress?.({ phase: 'settings' });
      const { settings: localSettings, updatedAt: localUpdatedAt } = this.deps.settings.readLocalSettings();
      const remoteSettings = await readJson<RemoteSettingsSnapshot>(driver, SYNC_PATHS.settings, signal);
      const settingsMerge = mergeSettingsSnapshot(localSettings, localUpdatedAt, options.deviceId, remoteSettings);
      if (settingsMerge.applyRemote && remoteSettings) {
        this.deps.settings.applyRemoteSettings(settingsMerge.applyRemote, remoteSettings.updatedAt);
        settingsUpdated = true;
      } else if (settingsMerge.uploadSnapshot) {
        await writeJson(driver, SYNC_PATHS.settings, settingsMerge.uploadSnapshot, signal);
      }
    }

    // 5. Update meta.json with this device's sync watermark.
    const existingMeta = await readJson<RemoteSyncMeta>(driver, SYNC_PATHS.meta, signal);
    const completedAt = Math.max(startedAt, this.now());
    const updatedMeta: RemoteSyncMeta = {
      version: SYNC_PROTOCOL_VERSION,
      updatedAt: completedAt,
      devices: {
        ...(existingMeta?.devices ?? {}),
        [options.deviceId]: {
          name: options.deviceName,
          platform: options.platform,
          lastSyncedAt: completedAt,
        },
      },
    };
    await writeJson(driver, SYNC_PATHS.meta, updatedMeta, signal);

    return {
      uploadedBooks,
      discoveredCloudBooks,
      mergedStates,
      mergedSessions,
      settingsUpdated,
      completedAt,
    };
  }

  /**
   * Downloads a cloud-only book on demand, verifies archive integrity, extracts it into
   * Lunar's managed book directory under the original `bookId`, and marks it local.
   */
  async downloadCloudBook(
    driver: SyncStorageDriver,
    bookId: string,
    options?: {
      readonly signal?: AbortSignal;
      readonly onProgress?: (progress: number) => void;
    },
  ): Promise<LocalBookSyncRow> {
    const book = await this.deps.store.findBook(bookId);
    if (!book) {
      throw new Error(`Book ${bookId} was not found in the library.`);
    }
    if (book.localState === 'local' && book.fileUri) {
      return book;
    }

    options?.onProgress?.(0.02);
    const remoteCatalog = await readJson<RemoteCatalog>(driver, SYNC_PATHS.catalog, options?.signal);
    const catalogEntry = remoteCatalog?.books[bookId];
    if (!catalogEntry?.hasArchive) {
      throw new Error('This EPUB is not available from the current sync provider.');
    }
    const archivePath = catalogEntry.archivePath ?? SYNC_PATHS.bookArchive(bookId);
    const expectedArchiveSha = catalogEntry.archiveSha256;

    const bytes = await driver.get(archivePath, {
      signal: options?.signal,
      onProgress: (loaded, total) => {
        if (total && total > 0) {
          options?.onProgress?.(0.05 + Math.min(loaded / total, 1) * 0.65);
        }
      },
    });
    if (!bytes || bytes.byteLength === 0) {
      throw new Error('The EPUB file is not available in cloud storage yet.');
    }

    if (expectedArchiveSha) {
      const actualSha = sha256Hex(bytes);
      if (actualSha !== expectedArchiveSha) {
        throw new Error('Downloaded EPUB checksum does not match the cloud manifest.');
      }
    }

    options?.onProgress?.(0.72);
    const materialized = await this.deps.archives.materializeCloudBook(book, bytes, (importProgress) => {
      options?.onProgress?.(0.72 + Math.min(importProgress, 1) * 0.26);
    });

    await this.deps.store.markBookLocal(bookId, materialized);
    options?.onProgress?.(1);

    const updated = await this.deps.store.findBook(bookId);
    if (!updated) {
      throw new Error(`Book ${bookId} disappeared after download.`);
    }
    return updated;
  }

  private async syncReadingSessions(
    driver: SyncStorageDriver,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<number> {
    const localSessions = await this.deps.store.listReadingSessions();

    // 1. Pull remote session shards from all devices and merge into SQLite.
    const remoteFiles = await driver.list(SYNC_PATHS.sessionsPrefix, signal).catch(() => []);
    const sessionShardEtags = (await this.deps.store.getSyncState<Record<string, string>>('sessionShardEtags')) ?? {};
    const nextEtags: Record<string, string> = { ...sessionShardEtags };
    let insertedCount = 0;

    for (const file of remoteFiles) {
      if (!file.path.endsWith('.json')) continue;
      if (file.etag && sessionShardEtags[file.path] === file.etag) continue;
      const shard = await readJson<RemoteSessionShard>(driver, file.path, signal);
      if (shard && Array.isArray(shard.sessions) && shard.sessions.length > 0) {
        insertedCount += await this.deps.store.upsertReadingSessions(shard.sessions);
      }
      if (file.etag) {
        nextEtags[file.path] = file.etag;
      }
    }

    // 2. Upload this device's monthly shards (grouped by YYYY-MM of startedAt).
    const grouped = new Map<string, SyncReadingSessionRecord[]>();
    for (const session of localSessions) {
      const month = formatYearMonth(session.startedAt);
      const list = grouped.get(month) ?? [];
      list.push(session);
      grouped.set(month, list);
    }

    for (const [month, sessions] of grouped) {
      const shardPath = SYNC_PATHS.sessionShard(deviceId, month);
      const existingShard = await readJson<RemoteSessionShard>(driver, shardPath, signal);
      const merged = mergeReadingSessions(sessions, existingShard?.sessions ?? []);
      if (existingShard && JSON.stringify(existingShard.sessions) === JSON.stringify(merged)) {
        continue;
      }
      const nextShard: RemoteSessionShard = {
        version: SYNC_PROTOCOL_VERSION,
        deviceId,
        month,
        updatedAt: this.now(),
        sessions: merged,
      };
      const putResult = await writeJson(driver, shardPath, nextShard, signal);
      if (putResult.etag) {
        nextEtags[shardPath] = putResult.etag;
      }
    }

    await this.deps.store.setSyncState('sessionShardEtags', nextEtags);
    return insertedCount;
  }
}

async function readJson<T>(driver: SyncStorageDriver, path: string, signal?: AbortSignal): Promise<T | undefined> {
  const bytes = await driver.get(path, { signal });
  if (!bytes || bytes.byteLength === 0) return undefined;
  try {
    return JSON.parse(utf8Decode(bytes)) as T;
  } catch {
    return undefined;
  }
}

async function writeJson(
  driver: SyncStorageDriver,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<{ readonly etag?: string }> {
  const bytes = utf8Encode(JSON.stringify(payload));
  return driver.put(path, bytes, {
    contentType: 'application/json; charset=utf-8',
    signal,
  });
}

function formatYearMonth(epochMs: number): string {
  const date = new Date(epochMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function coverMimeType(extension: string): string {
  switch (extension.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'image/jpeg';
  }
}
