import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import { DATABASE_MIGRATIONS } from '../../src/db/migrations';
import type {
  LocalBookSyncRow,
  SyncFileInfo,
  SyncStorageDriver,
} from '../../src/features/sync/domain/sync-types';
import { SQLiteSyncStore } from '../../src/features/sync/infrastructure/sqlite-sync-store';
import { sha256Hex, utf8Encode } from '../../src/features/sync/services/sync-crypto';
import { CloudSyncEngine, type SyncArchiveService } from '../../src/features/sync/services/sync-engine';

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function createDeviceDb() {
  const sqlite = new DatabaseSync(':memory:');
  databases.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const migration of DATABASE_MIGRATIONS) {
    for (const statement of migration.statements) sqlite.exec(statement);
  }
  const adapter = {
    getAllAsync: async (sql: string, ...args: SQLInputValue[]) => sqlite.prepare(sql).all(...args),
    getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => sqlite.prepare(sql).get(...args) ?? null,
    runAsync: async (sql: string, ...args: SQLInputValue[]) => sqlite.prepare(sql).run(...args),
    withExclusiveTransactionAsync: async (callback: (transaction: SQLiteDatabase) => Promise<void>) => {
      sqlite.exec('BEGIN');
      try {
        await callback(adapter as unknown as SQLiteDatabase);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, store: new SQLiteSyncStore(adapter as unknown as SQLiteDatabase) };
}

function createMemoryDriver(): SyncStorageDriver & { readonly files: Map<string, { bytes: Uint8Array; etag: string }> } {
  const files = new Map<string, { bytes: Uint8Array; etag: string }>();
  let version = 0;
  return {
    files,
    async testConnection() {
      return { ok: true };
    },
    async stat(path): Promise<SyncFileInfo | undefined> {
      const entry = files.get(path);
      return entry ? { path, size: entry.bytes.byteLength, etag: entry.etag } : undefined;
    },
    async list(prefix): Promise<readonly SyncFileInfo[]> {
      const clean = prefix.replace(/^\/+|\/+$/g, '');
      const result: SyncFileInfo[] = [];
      for (const [path, entry] of files) {
        if (!clean || path.startsWith(`${clean}/`) || path === clean) {
          result.push({ path, size: entry.bytes.byteLength, etag: entry.etag });
        }
      }
      return result;
    },
    async get(path) {
      return files.get(path)?.bytes;
    },
    async put(path, data) {
      version += 1;
      const etag = `v${version}`;
      files.set(path, { bytes: new Uint8Array(data), etag });
      return { etag };
    },
    async delete(path) {
      files.delete(path);
    },
  };
}

function createMemoryArchives(archiveBytesByBookId: Map<string, Uint8Array>): SyncArchiveService {
  const savedCovers = new Map<string, Uint8Array>();
  return {
    async readCover(book) {
      const bytes = savedCovers.get(book.id);
      return bytes ? { bytes, extension: 'jpg' } : undefined;
    },
    async saveCover(bookId, extension, bytes) {
      savedCovers.set(bookId, bytes);
      return `file:///covers/${bookId}.${extension}`;
    },
    async packBookArchive(book) {
      return archiveBytesByBookId.get(book.id) ?? utf8Encode(`EPUB:${book.id}`);
    },
    async materializeCloudBook(book: LocalBookSyncRow, archiveBytes: Uint8Array) {
      archiveBytesByBookId.set(book.id, archiveBytes);
      return {
        fileUri: `file:///books/${book.id}/book.epub`,
        fileSize: archiveBytes.byteLength,
        coverUri: book.coverUri,
        assets: [],
      };
    },
    async removeLocalBookFiles() {
      // No-op in memory tests.
    },
  };
}

describe('CloudSyncEngine two-device bidirectional sync', () => {
  it('syncs catalog, progress, bookmarks, highlights, sessions, deletions and on-demand book download', async () => {
    const remoteDriver = createMemoryDriver();
    const deviceA = createDeviceDb();
    const deviceB = createDeviceDb();

    const archiveA = new Map<string, Uint8Array>([['sha-book-1', utf8Encode('fake-epub-binary-content')]]);
    const archiveB = new Map<string, Uint8Array>();

    let clock = 1_700_000_000_000;
    const engineA = new CloudSyncEngine({
      store: deviceA.store,
      archives: createMemoryArchives(archiveA),
      now: () => (clock += 1000),
    });
    const engineB = new CloudSyncEngine({
      store: deviceB.store,
      archives: createMemoryArchives(archiveB),
      now: () => (clock += 1000),
    });

    // 1. Device A imports a book, reads to 45%, adds a bookmark, a highlight with a note, and a session.
    deviceA.sqlite
      .prepare(
        `INSERT INTO books (
          id, title, author, epub_identifier, file_uri, file_name, file_size, sha256,
          metadata_version, added_at, updated_at, local_state
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 2, ?, ?, 'local')`,
      )
      .run(
        'sha-book-1',
        'The Moon and Sixpence',
        'W. Somerset Maugham',
        'urn:moon',
        'file:///books/sha-book-1/book.epub',
        'moon.epub',
        24,
        'sha-book-1',
        clock,
        clock,
      );

    deviceA.sqlite
      .prepare(
        `INSERT INTO reading_states (
          book_id, locator_json, fallback_progression, typography_json, theme, rito_version, updated_at
        ) VALUES (?, ?, ?, '{}', 'light', '1', ?)`,
      )
      .run('sha-book-1', JSON.stringify({ spineIdref: 'ch3', chapterProgress: 0.45 }), 0.45, clock);

    deviceA.sqlite
      .prepare(
        `INSERT INTO bookmarks (id, book_id, locator_json, label, text, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('bm-1', 'sha-book-1', JSON.stringify({ spineIdref: 'ch2', chapterProgress: 0.2 }), 'Ch 2', 'excerpt', clock);

    deviceA.sqlite
      .prepare(
        `INSERT INTO reader_highlights (
          id, book_id, href, source_range_json, text, created_at, color, style, notes_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'yellow', 'highlight', ?)`,
      )
      .run(
        'hl-1',
        'sha-book-1',
        'ch2.xhtml',
        JSON.stringify({ start: { nodePath: [1], textOffset: 0 }, end: { nodePath: [1], textOffset: 6 } }),
        'quoted',
        clock,
        JSON.stringify([{ id: 'n1', content: 'Initial thought', createdAt: clock, updatedAt: clock }]),
      );

    deviceA.sqlite
      .prepare(
        `INSERT INTO reading_sessions (id, book_id, started_at, ended_at, time_zone)
         VALUES (?, ?, ?, ?, 'UTC')`,
      )
      .run('sess-a1', 'sha-book-1', clock - 600_000, clock);

    const summaryA = await engineA.syncAll(remoteDriver, {
      deviceId: 'device-a',
      deviceName: 'Phone A',
      platform: 'ios',
      syncBooks: true,
      syncSettings: false,
    });
    expect(summaryA.uploadedBooks).toBe(1);

    // 2. Device B syncs: receives cloud book metadata (not downloaded yet) + all reading data.
    const summaryB = await engineB.syncAll(remoteDriver, {
      deviceId: 'device-b',
      deviceName: 'Tablet B',
      platform: 'android',
      syncBooks: true,
      syncSettings: false,
    });
    expect(summaryB.discoveredCloudBooks).toBe(1);
    expect(summaryB.mergedStates).toBe(1);
    expect(summaryB.mergedSessions).toBe(1);

    const bookOnB = await deviceB.store.findBook('sha-book-1');
    expect(bookOnB?.localState).toBe('cloud');
    expect(bookOnB?.remoteArchiveSha256).toBe(sha256Hex(utf8Encode('fake-epub-binary-content')));

    const stateOnB = await deviceB.store.readBookState('sha-book-1');
    expect(stateOnB.readingState?.fallbackProgression).toBe(0.45);
    expect(stateOnB.bookmarks).toHaveLength(1);
    expect(stateOnB.highlights).toHaveLength(1);
    expect(stateOnB.highlights[0]!.notes[0]!.content).toBe('Initial thought');

    // 3. Device B downloads the book on demand; preserves original bookId and switches to local.
    const downloaded = await engineB.downloadCloudBook(remoteDriver, 'sha-book-1');
    expect(downloaded.id).toBe('sha-book-1');
    expect(downloaded.localState).toBe('local');
    expect(downloaded.fileUri).toBe('file:///books/sha-book-1/book.epub');

    // 4. Device B deletes the bookmark (SQLite trigger records tombstone) & advances progress to 72%.
    deviceB.sqlite.prepare('DELETE FROM bookmarks WHERE id = ?').run('bm-1');
    const later = Date.now() + 10_000;
    deviceB.sqlite
      .prepare('UPDATE reading_states SET fallback_progression = ?, updated_at = ? WHERE book_id = ?')
      .run(0.72, later, 'sha-book-1');

    // Verify trigger captured the bookmark tombstone automatically.
    const stateAfterDelete = await deviceB.store.readBookState('sha-book-1');
    expect(stateAfterDelete.bookmarkTombstones['bm-1']).toBeGreaterThan(0);

    await engineB.syncAll(remoteDriver, {
      deviceId: 'device-b',
      deviceName: 'Tablet B',
      platform: 'android',
      syncBooks: true,
      syncSettings: false,
    });

    // 5. Device A syncs back: gets 72% progress and bookmark stays deleted (does NOT resurrect).
    await engineA.syncAll(remoteDriver, {
      deviceId: 'device-a',
      deviceName: 'Phone A',
      platform: 'ios',
      syncBooks: true,
      syncSettings: false,
    });

    const finalStateA = await deviceA.store.readBookState('sha-book-1');
    expect(finalStateA.readingState?.fallbackProgression).toBe(0.72);
    expect(finalStateA.bookmarks).toHaveLength(0);
  });
});
