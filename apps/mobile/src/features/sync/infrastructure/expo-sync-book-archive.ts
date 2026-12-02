import { Directory, File, Paths } from 'expo-file-system';
import { unzipSync, zipSync, type Zippable } from 'fflate';

import { inspectReaderBookEntries } from '@/reader';
import type { LocalBookSyncRow } from '../domain/sync-types';
import { sha256Hex } from '../services/sync-crypto';
import type { SyncArchiveService } from '../services/sync-engine';

const EPUB_FILE_NAME = 'book.epub';

/**
 * Manages local EPUB & cover serialization for cloud sync.
 *
 * Lunar stores managed EPUBs locally as uncompressed STORE ZIPs for fast Rito reads.
 * When uploading, we repack them as standard DEFLATE-compressed EPUBs (`mimetype` stored
 * uncompressed first) to minimize cloud transfer size; when downloading on another device,
 * we materialize the entries and STORE `book.epub` under the original `book.id` so every
 * device shares the exact same canonical book identity.
 */
export class ExpoSyncBookArchiveService implements SyncArchiveService {
  async readCover(
    book: LocalBookSyncRow,
  ): Promise<{ readonly bytes: Uint8Array; readonly extension: string } | undefined> {
    if (!book.coverUri) return undefined;
    const file = new File(book.coverUri);
    if (!file.exists) return undefined;
    const bytes = await file.bytes();
    const match = /\.([a-z0-9]+)$/i.exec(book.coverUri);
    const extension = sanitizeExtension(match?.[1] ?? 'jpg');
    return { bytes, extension };
  }

  async saveCover(bookId: string, extension: string, bytes: Uint8Array): Promise<string> {
    const ext = sanitizeExtension(extension);
    const bookDir = ensureBookDirectory(bookId);
    const target = new File(bookDir, `cover.${ext}`);
    target.create({ intermediates: true, overwrite: true });
    target.write(bytes);
    return target.uri;
  }

  async packBookArchive(book: LocalBookSyncRow): Promise<Uint8Array> {
    if (!book.fileUri) {
      throw new Error(`Book ${book.id} has no local EPUB file.`);
    }
    const source = new File(book.fileUri);
    if (!source.exists) {
      throw new Error(`Managed EPUB is missing for book ${book.id}.`);
    }
    const rawBytes = await source.bytes();
    const entries = unzipSync(rawBytes);

    // Build a valid compressed EPUB archive: `mimetype` must stay uncompressed first.
    const zippable: Zippable = {};
    if (entries.mimetype) {
      zippable.mimetype = [entries.mimetype, { level: 0 }];
    }
    for (const [name, data] of Object.entries(entries)) {
      if (name === 'mimetype' || name.endsWith('/')) continue;
      const alreadyCompressed = /\.(?:jpe?g|png|webp|gif|avif|woff2?|mp3|mp4|m4a)$/i.test(name);
      zippable[name] = [data, { level: alreadyCompressed ? 0 : 6 }];
    }
    return zipSync(zippable);
  }

  async materializeCloudBook(
    book: LocalBookSyncRow,
    archiveBytes: Uint8Array,
    onProgress?: (progress: number) => void,
  ): Promise<{
    readonly fileUri: string;
    readonly fileSize: number;
    readonly coverUri?: string;
    readonly assets: readonly {
      readonly path: string;
      readonly uri: string;
      readonly byteSize: number;
      readonly sha256: string;
    }[];
  }> {
    onProgress?.(0.1);
    const entries = unzipSync(archiveBytes);
    const bookDir = ensureBookDirectory(book.id);
    const entriesDir = new Directory(bookDir, 'entries');
    entriesDir.create({ intermediates: true, idempotent: true });

    const normalizedEntries: [string, Uint8Array][] = [];
    for (const [rawName, data] of Object.entries(entries)) {
      if (!rawName || rawName.endsWith('/')) continue;
      const normalized = normalizeEntryPath(rawName);
      if (!normalized) continue;
      normalizedEntries.push([normalized, data]);
    }

    const assets: {
      readonly path: string;
      readonly uri: string;
      readonly byteSize: number;
      readonly sha256: string;
    }[] = [];
    const entryMap = new Map<string, Uint8Array>();
    const total = Math.max(normalizedEntries.length, 1);

    for (let index = 0; index < normalizedEntries.length; index += 1) {
      const [path, data] = normalizedEntries[index]!;
      const parts = path.split('/');
      const fileName = parts.pop()!;
      const parent = parts.length > 0 ? new Directory(entriesDir, ...parts) : entriesDir;
      if (parts.length > 0) {
        parent.create({ intermediates: true, idempotent: true });
      }
      const entryFile = new File(parent, fileName);
      entryFile.create({ intermediates: true, overwrite: true });
      entryFile.write(data);
      assets.push({
        path,
        uri: entryFile.uri,
        byteSize: data.byteLength,
        sha256: sha256Hex(data),
      });
      entryMap.set(path, data);
      if (index % 16 === 0) {
        onProgress?.(0.15 + ((index + 1) / total) * 0.55);
      }
    }

    // Repack as STORE ZIP (level 0) for fast Rito reading, preserving mimetype first.
    const storeZippable: Zippable = {};
    const mimetypeBytes = entryMap.get('mimetype');
    if (mimetypeBytes) {
      storeZippable.mimetype = [mimetypeBytes, { level: 0 }];
    }
    for (const [path, data] of normalizedEntries) {
      if (path === 'mimetype') continue;
      storeZippable[path] = [data, { level: 0 }];
    }
    const storeArchive = zipSync(storeZippable, { level: 0 });
    const targetFile = new File(bookDir, EPUB_FILE_NAME);
    targetFile.create({ intermediates: true, overwrite: true });
    targetFile.write(storeArchive);
    onProgress?.(0.88);

    let coverUri = book.coverUri;
    if (!coverUri) {
      try {
        const inspection = await inspectReaderBookEntries(async (path) => entryMap.get(path));
        if (inspection.cover) {
          coverUri = await this.saveCover(book.id, inspection.cover.fileExtension, inspection.cover.bytes);
        }
      } catch {
        // Cover extraction is best-effort; synced cover may already exist.
      }
    }

    onProgress?.(1);
    return {
      fileUri: targetFile.uri,
      fileSize: storeArchive.byteLength,
      coverUri,
      assets,
    };
  }

  async removeLocalBookFiles(book: LocalBookSyncRow): Promise<void> {
    const booksDir = new Directory(Paths.document, 'books');
    const bookDir = new Directory(booksDir, book.id);
    if (bookDir.exists) {
      bookDir.delete();
    }
  }
}

function ensureBookDirectory(bookId: string): Directory {
  const booksDir = new Directory(Paths.document, 'books');
  booksDir.create({ intermediates: true, idempotent: true });
  const bookDir = new Directory(booksDir, bookId);
  bookDir.create({ intermediates: true, idempotent: true });
  return bookDir;
}

function sanitizeExtension(extension: string): string {
  const normalized = extension.toLowerCase().replace(/[^a-z\d]/g, '');
  return /^(?:avif|bmp|gif|ico|img|jpg|jpeg|png|svg|tif|tiff|webp)$/.test(normalized) ? normalized : 'jpg';
}

function normalizeEntryPath(rawPath: string): string | undefined {
  const parts = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part.length > 0 && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..' || part.includes('\0'))) {
    return undefined;
  }
  return parts.join('/');
}
