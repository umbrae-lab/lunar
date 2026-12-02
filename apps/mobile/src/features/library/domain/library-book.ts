export type BookLocalState = 'local' | 'cloud';
export type BookRemoteStorageFormat = 'epub' | 'rito-shards';

export interface LibraryBookRecord {
  readonly id: string;
  readonly title: string;
  readonly author?: string;
  readonly language?: string;
  readonly epubIdentifier: string;
  readonly publisher?: string;
  readonly description?: string;
  readonly fileUri: string;
  readonly fileName: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly coverUri?: string;
  readonly metadataVersion: number;
  readonly addedAt: number;
  readonly lastOpenedAt?: number;
  readonly updatedAt: number;
  readonly readingProgress?: number;
  /** `'local'` when the EPUB is downloaded on this device; `'cloud'` when only synced metadata is present. */
  readonly localState?: BookLocalState;
  readonly remoteArchiveSha256?: string;
  readonly remoteStorageFormat?: BookRemoteStorageFormat;
}
