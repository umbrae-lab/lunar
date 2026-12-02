import type { SQLiteDatabase } from 'expo-sqlite';

import { DEFAULT_READER_TYPOGRAPHY, type ReaderLocator, type ReaderSourceRange } from '@/reader';
import type {
  LocalBookSyncRow,
  RemoteBookEntry,
  SyncBookmarkRecord,
  SyncHighlightNoteRecord,
  SyncHighlightRecord,
  SyncReadingSessionRecord,
  SyncReadingStateRecord,
} from '../domain/sync-types';
import type { SyncLocalStore } from '../services/sync-engine';
import type { LocalBookStateInput } from '../services/sync-merge';

interface BookRow {
  readonly id: string;
  readonly title: string;
  readonly author: string | null;
  readonly language: string | null;
  readonly epub_identifier: string;
  readonly publisher: string | null;
  readonly description: string | null;
  readonly file_uri: string;
  readonly file_name: string;
  readonly file_size: number;
  readonly sha256: string;
  readonly cover_uri: string | null;
  readonly metadata_version: number;
  readonly added_at: number;
  readonly last_opened_at: number | null;
  readonly updated_at: number;
  readonly local_state: string | null;
  readonly remote_archive_sha256: string | null;
  readonly remote_storage_format: string | null;
}

interface TombstoneRow {
  readonly entity_id: string;
  readonly deleted_at: number;
}

interface ReadingStateRow {
  readonly book_id: string;
  readonly locator_json: string;
  readonly fallback_progression: number;
  readonly updated_at: number;
}

interface BookmarkRow {
  readonly id: string;
  readonly book_id: string;
  readonly locator_json: string;
  readonly label: string | null;
  readonly text: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface HighlightRow {
  readonly id: string;
  readonly book_id: string;
  readonly href: string;
  readonly source_range_json: string;
  readonly text: string;
  readonly color: string;
  readonly style: string;
  readonly notes_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface SessionRow {
  readonly id: string;
  readonly book_id: string;
  readonly started_at: number;
  readonly ended_at: number;
  readonly time_zone: string;
}

interface SyncStateRow {
  readonly value_json: string;
}

const DEFAULT_BOOK_METADATA_VERSION = 2;

export class SQLiteSyncStore implements SyncLocalStore {
  constructor(private readonly database: SQLiteDatabase) {}

  async listBooks(): Promise<readonly LocalBookSyncRow[]> {
    const rows = await this.database.getAllAsync<BookRow>('SELECT * FROM books');
    return rows.map(mapBookRow);
  }

  async findBook(bookId: string): Promise<LocalBookSyncRow | undefined> {
    const row = await this.database.getFirstAsync<BookRow>('SELECT * FROM books WHERE id = ? LIMIT 1', bookId);
    return row ? mapBookRow(row) : undefined;
  }

  async listBookTombstones(): Promise<Readonly<Record<string, number>>> {
    const rows = await this.database.getAllAsync<TombstoneRow>(
      "SELECT entity_id, deleted_at FROM sync_tombstones WHERE entity_type = 'book'",
    );
    const map: Record<string, number> = {};
    for (const row of rows) map[row.entity_id] = row.deleted_at;
    return map;
  }

  async upsertCloudBook(entry: RemoteBookEntry, coverUri?: string): Promise<void> {
    const existing = await this.findBook(entry.id);
    if (existing) {
      await this.database.runAsync(
        `UPDATE books SET
          title = ?,
          author = ?,
          language = ?,
          epub_identifier = ?,
          publisher = ?,
          description = ?,
          file_name = ?,
          cover_uri = COALESCE(?, cover_uri),
          last_opened_at = COALESCE(?, last_opened_at),
          updated_at = ?,
          remote_archive_sha256 = COALESCE(?, remote_archive_sha256),
          remote_storage_format = COALESCE(?, remote_storage_format)
        WHERE id = ?`,
        entry.title,
        entry.author ?? null,
        entry.language ?? null,
        entry.epubIdentifier,
        entry.publisher ?? null,
        entry.description ?? null,
        entry.fileName,
        coverUri ?? null,
        entry.lastOpenedAt ?? null,
        entry.updatedAt,
        entry.archiveSha256 ?? null,
        entry.storageFormat ?? null,
        entry.id,
      );
      return;
    }

    await this.database.runAsync(
      `INSERT INTO books (
        id, title, author, language, epub_identifier, publisher, description,
        file_uri, file_name, file_size, sha256, cover_uri, metadata_version,
        added_at, last_opened_at, updated_at, local_state, remote_archive_sha256, remote_storage_format
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 'cloud', ?, ?)`,
      entry.id,
      entry.title,
      entry.author ?? null,
      entry.language ?? null,
      entry.epubIdentifier,
      entry.publisher ?? null,
      entry.description ?? null,
      entry.fileName,
      entry.fileSize,
      entry.sha256,
      coverUri ?? null,
      DEFAULT_BOOK_METADATA_VERSION,
      entry.addedAt,
      entry.lastOpenedAt ?? null,
      entry.updatedAt,
      entry.archiveSha256 ?? null,
      entry.storageFormat ?? 'epub',
    );
  }

  async markBookRemoteArchive(
    bookId: string,
    archiveSha256: string,
    storageFormat: 'epub' | 'rito-shards',
  ): Promise<void> {
    await this.database.runAsync(
      'UPDATE books SET remote_archive_sha256 = ?, remote_storage_format = ? WHERE id = ?',
      archiveSha256,
      storageFormat,
      bookId,
    );
  }

  async markBookLocal(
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
  ): Promise<void> {
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `UPDATE books SET
          file_uri = ?,
          file_size = ?,
          cover_uri = COALESCE(?, cover_uri),
          local_state = 'local'
        WHERE id = ?`,
        materialized.fileUri,
        materialized.fileSize,
        materialized.coverUri ?? null,
        bookId,
      );
      if (materialized.assets && materialized.assets.length > 0) {
        await transaction.runAsync('DELETE FROM book_assets WHERE book_id = ?', bookId);
        for (const asset of materialized.assets) {
          await transaction.runAsync(
            `INSERT INTO book_assets (book_id, path, uri, byte_size, sha256)
             VALUES (?, ?, ?, ?, ?)`,
            bookId,
            asset.path,
            asset.uri,
            asset.byteSize,
            asset.sha256 ?? null,
          );
        }
      }
    });
  }

  async deleteLocalBook(bookId: string, deletedAt: number): Promise<void> {
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync('DELETE FROM books WHERE id = ?', bookId);
      await transaction.runAsync(
        `INSERT INTO sync_tombstones (entity_type, entity_id, book_id, deleted_at)
         VALUES ('book', ?, ?, ?)
         ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
        bookId,
        bookId,
        deletedAt,
      );
    });
  }

  async readBookState(bookId: string): Promise<LocalBookStateInput> {
    const [stateRow, bookmarkRows, highlightRows, bookmarkTombstoneRows, highlightTombstoneRows] = await Promise.all([
      this.database.getFirstAsync<ReadingStateRow>(
        'SELECT book_id, locator_json, fallback_progression, updated_at FROM reading_states WHERE book_id = ? LIMIT 1',
        bookId,
      ),
      this.database.getAllAsync<BookmarkRow>(
        'SELECT id, book_id, locator_json, label, text, created_at, updated_at FROM bookmarks WHERE book_id = ?',
        bookId,
      ),
      this.database.getAllAsync<HighlightRow>(
        `SELECT id, book_id, href, source_range_json, text, color, style, notes_json, created_at, updated_at
         FROM reader_highlights WHERE book_id = ?`,
        bookId,
      ),
      this.database.getAllAsync<TombstoneRow>(
        "SELECT entity_id, deleted_at FROM sync_tombstones WHERE entity_type = 'bookmark' AND book_id = ?",
        bookId,
      ),
      this.database.getAllAsync<TombstoneRow>(
        "SELECT entity_id, deleted_at FROM sync_tombstones WHERE entity_type = 'highlight' AND book_id = ?",
        bookId,
      ),
    ]);

    const readingState: SyncReadingStateRecord | undefined = stateRow
      ? {
          bookId: stateRow.book_id,
          locator: safeParseJson<ReaderLocator | null>(stateRow.locator_json) ?? undefined,
          fallbackProgression: clampProgression(stateRow.fallback_progression),
          updatedAt: stateRow.updated_at,
        }
      : undefined;

    const bookmarks: SyncBookmarkRecord[] = [];
    for (const row of bookmarkRows) {
      const locator = safeParseJson<ReaderLocator>(row.locator_json);
      if (!locator) continue;
      bookmarks.push({
        id: row.id,
        bookId: row.book_id,
        locator,
        label: row.label ?? '',
        text: row.text,
        createdAt: row.created_at,
        updatedAt: row.updated_at > 0 ? row.updated_at : row.created_at,
      });
    }

    const highlights: SyncHighlightRecord[] = [];
    for (const row of highlightRows) {
      const sourceRange = safeParseJson<ReaderSourceRange>(row.source_range_json);
      if (!sourceRange) continue;
      const notes = safeParseJson<SyncHighlightNoteRecord[]>(row.notes_json) ?? [];
      highlights.push({
        id: row.id,
        bookId: row.book_id,
        href: row.href,
        sourceRange,
        text: row.text,
        color: normalizeColor(row.color),
        style: normalizeStyle(row.style),
        notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at > 0 ? row.updated_at : row.created_at,
      });
    }

    const bookmarkTombstones: Record<string, number> = {};
    for (const row of bookmarkTombstoneRows) bookmarkTombstones[row.entity_id] = row.deleted_at;

    const highlightTombstones: Record<string, number> = {};
    for (const row of highlightTombstoneRows) highlightTombstones[row.entity_id] = row.deleted_at;

    return {
      readingState,
      bookmarks,
      bookmarkTombstones,
      highlights,
      highlightTombstones,
    };
  }

  async applyBookStateMerge(
    bookId: string,
    changes: {
      readonly readingState?: SyncReadingStateRecord;
      readonly bookmarksToSave: readonly SyncBookmarkRecord[];
      readonly bookmarkIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
      readonly highlightsToSave: readonly SyncHighlightRecord[];
      readonly highlightIdsToDelete: readonly { readonly id: string; readonly deletedAt: number }[];
    },
  ): Promise<void> {
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      if (changes.readingState) {
        const rs = changes.readingState;
        await transaction.runAsync(
          `INSERT INTO reading_states (
            book_id, locator_json, fallback_progression, current_page, total_pages,
            typography_json, theme, rito_version, updated_at
          ) VALUES (?, ?, ?, NULL, NULL, ?, 'light', '1', ?)
          ON CONFLICT(book_id) DO UPDATE SET
            locator_json = excluded.locator_json,
            fallback_progression = excluded.fallback_progression,
            updated_at = excluded.updated_at`,
          bookId,
          JSON.stringify(rs.locator ?? null),
          clampProgression(rs.fallbackProgression),
          JSON.stringify(DEFAULT_READER_TYPOGRAPHY),
          rs.updatedAt,
        );
        await transaction.runAsync(
          'UPDATE books SET last_opened_at = MAX(COALESCE(last_opened_at, 0), ?) WHERE id = ?',
          rs.updatedAt,
          bookId,
        );
      }

      for (const del of changes.bookmarkIdsToDelete) {
        await transaction.runAsync('DELETE FROM bookmarks WHERE book_id = ? AND id = ?', bookId, del.id);
        await transaction.runAsync(
          `INSERT INTO sync_tombstones (entity_type, entity_id, book_id, deleted_at)
           VALUES ('bookmark', ?, ?, ?)
           ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
          del.id,
          bookId,
          del.deletedAt,
        );
      }

      for (const bookmark of changes.bookmarksToSave) {
        await transaction.runAsync(
          `INSERT INTO bookmarks (id, book_id, locator_json, label, text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             locator_json = excluded.locator_json,
             label = excluded.label,
             text = excluded.text,
             updated_at = excluded.updated_at`,
          bookmark.id,
          bookId,
          JSON.stringify(bookmark.locator),
          bookmark.label,
          bookmark.text,
          bookmark.createdAt,
          bookmark.updatedAt,
        );
        await transaction.runAsync(
          "DELETE FROM sync_tombstones WHERE entity_type = 'bookmark' AND entity_id = ?",
          bookmark.id,
        );
      }

      for (const del of changes.highlightIdsToDelete) {
        await transaction.runAsync('DELETE FROM reader_highlights WHERE book_id = ? AND id = ?', bookId, del.id);
        await transaction.runAsync(
          `INSERT INTO sync_tombstones (entity_type, entity_id, book_id, deleted_at)
           VALUES ('highlight', ?, ?, ?)
           ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
          del.id,
          bookId,
          del.deletedAt,
        );
      }

      for (const highlight of changes.highlightsToSave) {
        await transaction.runAsync(
          `INSERT INTO reader_highlights (
            id, book_id, href, source_range_json, text, created_at, color, style, notes_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(book_id, href, source_range_json) DO UPDATE SET
            id = excluded.id,
            text = excluded.text,
            color = excluded.color,
            style = excluded.style,
            notes_json = excluded.notes_json,
            updated_at = excluded.updated_at`,
          highlight.id,
          bookId,
          highlight.href,
          JSON.stringify(highlight.sourceRange),
          highlight.text,
          highlight.createdAt,
          highlight.color,
          highlight.style,
          JSON.stringify(highlight.notes),
          highlight.updatedAt,
        );
        await transaction.runAsync(
          "DELETE FROM sync_tombstones WHERE entity_type = 'highlight' AND entity_id = ?",
          highlight.id,
        );
      }
    });
  }

  async listReadingSessions(): Promise<readonly SyncReadingSessionRecord[]> {
    const rows = await this.database.getAllAsync<SessionRow>(
      'SELECT id, book_id, started_at, ended_at, time_zone FROM reading_sessions ORDER BY started_at ASC',
    );
    return rows.map((row) => ({
      id: row.id,
      bookId: row.book_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      timeZone: row.time_zone,
    }));
  }

  async upsertReadingSessions(sessions: readonly SyncReadingSessionRecord[]): Promise<number> {
    if (sessions.length === 0) return 0;
    let applied = 0;
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      for (const session of sessions) {
        // Only insert sessions whose book exists in the library (respecting FK).
        const exists = await transaction.getFirstAsync<{ readonly id: string }>(
          'SELECT id FROM books WHERE id = ? LIMIT 1',
          session.bookId,
        );
        if (!exists) continue;
        const result = await transaction.runAsync(
          `INSERT INTO reading_sessions (id, book_id, started_at, ended_at, time_zone)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             started_at = MIN(reading_sessions.started_at, excluded.started_at),
             ended_at = MAX(reading_sessions.ended_at, excluded.ended_at)
           WHERE excluded.ended_at > reading_sessions.ended_at OR excluded.started_at < reading_sessions.started_at`,
          session.id,
          session.bookId,
          session.startedAt,
          session.endedAt,
          session.timeZone,
        );
        if (result.changes > 0) applied += 1;
      }
    });
    return applied;
  }

  async getSyncState<T>(key: string): Promise<T | undefined> {
    const row = await this.database.getFirstAsync<SyncStateRow>(
      'SELECT value_json FROM sync_state WHERE key = ? LIMIT 1',
      key,
    );
    return row ? safeParseJson<T>(row.value_json) : undefined;
  }

  async setSyncState(key: string, value: unknown): Promise<void> {
    await this.database.runAsync(
      `INSERT INTO sync_state (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      Date.now(),
    );
  }
}

function mapBookRow(row: BookRow): LocalBookSyncRow {
  return {
    id: row.id,
    title: row.title,
    author: row.author ?? undefined,
    language: row.language ?? undefined,
    epubIdentifier: row.epub_identifier,
    publisher: row.publisher ?? undefined,
    description: row.description ?? undefined,
    fileUri: row.file_uri,
    fileName: row.file_name,
    fileSize: row.file_size,
    sha256: row.sha256,
    coverUri: row.cover_uri ?? undefined,
    metadataVersion: row.metadata_version,
    addedAt: row.added_at,
    lastOpenedAt: row.last_opened_at ?? undefined,
    updatedAt: row.updated_at,
    localState: row.local_state === 'cloud' ? 'cloud' : 'local',
    remoteArchiveSha256: row.remote_archive_sha256 ?? undefined,
    remoteStorageFormat:
      row.remote_storage_format === 'epub' || row.remote_storage_format === 'rito-shards'
        ? row.remote_storage_format
        : undefined,
  };
}

function safeParseJson<T>(value: string): T | undefined {
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

function clampProgression(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function normalizeColor(value: string): SyncHighlightRecord['color'] {
  switch (value) {
    case 'pink':
    case 'purple':
    case 'blue':
    case 'green':
      return value;
    default:
      return 'yellow';
  }
}

function normalizeStyle(value: string): SyncHighlightRecord['style'] {
  switch (value) {
    case 'underline':
    case 'wavy':
      return value;
    default:
      return 'highlight';
  }
}
