import type { IconSource } from '@/components/ui/icon';
import type { ReaderLocator, ReaderSourceRange, ReaderTypography } from '@/reader';
import type {
  ApplicationThemeMode,
  ReaderPaperColors,
  ReaderReadingMode,
  ReaderExcerptPreferences,
  SyncRunSummary,
  SyncRuntimeProgress,
} from '@/stores';
import type { LanguagePreference } from '@/i18n';
import type { ReaderPageAnimationStyle } from '@/reader/native';

export type SyncBookLocalState = 'local' | 'cloud';
export type SyncBookStorageFormat = 'epub' | 'rito-shards';

export const SYNC_PROTOCOL_VERSION = 1;

export interface SyncFileInfo {
  readonly path: string;
  readonly size?: number;
  readonly etag?: string;
  readonly lastModified?: number;
}

export interface SyncTransferOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (loaded: number, total?: number) => void;
}

export interface SyncPutOptions extends SyncTransferOptions {
  readonly contentType?: string;
  readonly ifMatch?: string;
}

export interface SyncConnectionTestResult {
  readonly ok: boolean;
  readonly message?: string;
}

export interface SyncStorageDriver {
  testConnection(signal?: AbortSignal): Promise<SyncConnectionTestResult>;
  stat(path: string, signal?: AbortSignal): Promise<SyncFileInfo | undefined>;
  list(prefix: string, signal?: AbortSignal): Promise<readonly SyncFileInfo[]>;
  get(path: string, options?: SyncTransferOptions): Promise<Uint8Array | undefined>;
  put(path: string, data: Uint8Array, options?: SyncPutOptions): Promise<{ readonly etag?: string }>;
  delete(path: string, signal?: AbortSignal): Promise<void>;
}

export type SyncProviderKind = 'builtin' | 'plugin';

/** Whether a provider that needs a signed-in account can sync right now. */
export interface SyncProviderAccountStatus {
  readonly state: 'connected' | 'disconnected' | 'reconnect';
  readonly email?: string;
}

/** Lets the host show a provider's account without starting its plugin. */
export interface SyncProviderAccount {
  read(): Promise<SyncProviderAccountStatus>;
  /** Plugin page where the user manages the account. */
  readonly pageId?: string;
}

/** A manual sync was refused because the provider's account cannot authorize it. */
export class SyncAccountRequiredError extends Error {
  constructor(readonly state: Exclude<SyncProviderAccountStatus['state'], 'connected'>) {
    super(state === 'reconnect' ? 'Reconnect the sync account to continue.' : 'Connect a sync account first.');
    this.name = 'SyncAccountRequiredError';
  }
}

export interface ExternalSyncProviderRegistration {
  /** Globally unique id, e.g. `plugin:<pluginId>:<providerId>`. */
  readonly id: string;
  readonly pluginId: string;
  readonly localProviderId: string;
  readonly title: string;
  readonly description?: string;
  readonly icon?: IconSource;
  readonly account?: SyncProviderAccount;
  readonly resolveDriver: () => Promise<SyncStorageDriver>;
}

export interface SyncProviderDescriptor {
  readonly id: string;
  readonly kind: SyncProviderKind;
  readonly title: string;
  readonly description?: string;
  readonly icon: IconSource;
  readonly pluginId?: string;
  readonly account?: SyncProviderAccount;
  readonly available: boolean;
}

// Remote sync payloads

export interface RemoteDeviceInfo {
  readonly name: string;
  readonly platform: string;
  readonly lastSyncedAt: number;
}

export interface RemoteSyncMeta {
  readonly version: typeof SYNC_PROTOCOL_VERSION;
  readonly updatedAt: number;
  readonly devices: Readonly<Record<string, RemoteDeviceInfo>>;
}

export interface RemoteBookEntry {
  readonly id: string;
  readonly sha256: string;
  readonly title: string;
  readonly author?: string;
  readonly language?: string;
  readonly epubIdentifier: string;
  readonly publisher?: string;
  readonly description?: string;
  readonly fileName: string;
  readonly fileSize: number;
  readonly addedAt: number;
  readonly lastOpenedAt?: number;
  readonly updatedAt: number;
  readonly coverPath?: string;
  readonly coverExtension?: string;
  readonly hasArchive: boolean;
  /** Extensible format discriminator: `'epub'` today, `'rito-shards'` reserved for future Rito sharded streaming. */
  readonly storageFormat?: SyncBookStorageFormat;
  readonly archivePath?: string;
  readonly archiveSha256?: string;
  readonly archiveSize?: number;
  readonly shardManifestPath?: string;
}

export interface RemoteCatalog {
  readonly version: typeof SYNC_PROTOCOL_VERSION;
  readonly updatedAt: number;
  readonly books: Readonly<Record<string, RemoteBookEntry>>;
  /** Book deletions keyed by bookId -> deletedAt (epoch ms). */
  readonly tombstones: Readonly<Record<string, number>>;
}

export interface SyncReadingStateRecord {
  readonly bookId: string;
  readonly locator?: ReaderLocator;
  readonly fallbackProgression: number;
  readonly updatedAt: number;
}

export interface SyncBookmarkRecord {
  readonly id: string;
  readonly bookId: string;
  readonly locator: ReaderLocator;
  readonly label: string;
  readonly text: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SyncHighlightNoteRecord {
  readonly id: string;
  readonly content: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SyncHighlightRecord {
  readonly id: string;
  readonly bookId: string;
  readonly href: string;
  readonly sourceRange: ReaderSourceRange;
  readonly text: string;
  readonly color: 'yellow' | 'pink' | 'purple' | 'blue' | 'green';
  readonly style: 'highlight' | 'underline' | 'wavy';
  readonly notes: readonly SyncHighlightNoteRecord[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SyncReadingSessionRecord {
  readonly id: string;
  readonly bookId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly timeZone: string;
}

export interface RemoteBookState {
  readonly version: typeof SYNC_PROTOCOL_VERSION;
  readonly bookId: string;
  readonly updatedAt: number;
  readonly readingState?: {
    readonly locator?: ReaderLocator;
    readonly fallbackProgression: number;
    readonly updatedAt: number;
  };
  readonly bookmarks: readonly Omit<SyncBookmarkRecord, 'bookId'>[];
  readonly bookmarkTombstones: Readonly<Record<string, number>>;
  readonly highlights: readonly Omit<SyncHighlightRecord, 'bookId'>[];
  readonly highlightTombstones: Readonly<Record<string, number>>;
}

export interface RemoteSessionShard {
  readonly version: typeof SYNC_PROTOCOL_VERSION;
  readonly deviceId: string;
  readonly month: string;
  readonly updatedAt: number;
  readonly sessions: readonly SyncReadingSessionRecord[];
}

export interface SyncableSettingsPayload {
  readonly application: {
    readonly themeMode: ApplicationThemeMode;
    readonly language: LanguagePreference;
    readonly resumeReadingOnLaunch: boolean;
  };
  readonly reader: {
    readonly typography: ReaderTypography;
    readonly readingMode: ReaderReadingMode;
    readonly animationStyle: ReaderPageAnimationStyle;
    readonly keepScreenAwake: boolean;
    readonly showSystemStatusBar: boolean;
    readonly volumeKeysTurnPages: boolean;
    readonly paperColors: ReaderPaperColors;
    readonly excerptPreferences: ReaderExcerptPreferences;
  };
}

export interface RemoteSettingsSnapshot {
  readonly version: typeof SYNC_PROTOCOL_VERSION;
  readonly updatedAt: number;
  readonly deviceId: string;
  readonly settings: SyncableSettingsPayload;
}

export interface LocalBookSyncRow {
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
  readonly localState: SyncBookLocalState;
  readonly remoteArchiveSha256?: string;
  readonly remoteStorageFormat?: SyncBookStorageFormat;
}

export type SyncProgressListener = (progress: SyncRuntimeProgress) => void;
export type { SyncRunSummary, SyncRuntimeProgress };
