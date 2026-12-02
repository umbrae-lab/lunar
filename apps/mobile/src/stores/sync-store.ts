import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { mmkvStateStorage } from './mmkv-state-storage';

export const BUILTIN_WEBDAV_PROVIDER_ID = 'builtin:webdav';
export const BUILTIN_S3_PROVIDER_ID = 'builtin:s3';
export const BUILTIN_GOOGLE_DRIVE_PROVIDER_ID = 'builtin:gdrive';

export interface WebDavSyncConfig {
  readonly url: string;
  readonly username: string;
  readonly rootPath: string;
}

export interface S3SyncConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly forcePathStyle: boolean;
}

export interface GoogleDriveSyncConfig {
  readonly clientId: string;
  readonly rootFolder: string;
}

export interface SyncRunSummary {
  readonly uploadedBooks: number;
  readonly discoveredCloudBooks: number;
  readonly mergedStates: number;
  readonly mergedSessions: number;
  readonly settingsUpdated: boolean;
  readonly completedAt: number;
}

export interface SyncRuntimeProgress {
  readonly phase: 'connecting' | 'catalog' | 'books' | 'sessions' | 'settings' | 'uploading' | 'downloading';
  readonly completed?: number;
  readonly total?: number;
  readonly label?: string;
}

interface SyncStoreState {
  readonly enabled: boolean;
  readonly activeProviderId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly autoSync: boolean;
  readonly syncBooks: boolean;
  readonly syncSettings: boolean;
  readonly webdav: WebDavSyncConfig;
  readonly s3: S3SyncConfig;
  readonly googleDrive: GoogleDriveSyncConfig;
  readonly lastSyncedAt?: number;
  readonly lastSyncError?: string;
  readonly lastSyncSummary?: SyncRunSummary;
  /** Runtime-only fields; excluded from MMKV persistence. */
  readonly isSyncing: boolean;
  readonly progress?: SyncRuntimeProgress;
  setEnabled(enabled: boolean): void;
  setActiveProviderId(providerId: string): void;
  setDeviceName(name: string): void;
  setAutoSync(enabled: boolean): void;
  setSyncBooks(enabled: boolean): void;
  setSyncSettings(enabled: boolean): void;
  updateWebDavConfig(patch: Partial<WebDavSyncConfig>): void;
  updateS3Config(patch: Partial<S3SyncConfig>): void;
  updateGoogleDriveConfig(patch: Partial<GoogleDriveSyncConfig>): void;
  setSyncing(isSyncing: boolean, progress?: SyncRuntimeProgress): void;
  recordSyncSuccess(summary: SyncRunSummary): void;
  recordSyncError(error: string): void;
  clearSyncError(): void;
}

type PersistedSyncState = Pick<
  SyncStoreState,
  | 'enabled'
  | 'activeProviderId'
  | 'deviceId'
  | 'deviceName'
  | 'autoSync'
  | 'syncBooks'
  | 'syncSettings'
  | 'webdav'
  | 's3'
  | 'googleDrive'
  | 'lastSyncedAt'
  | 'lastSyncError'
  | 'lastSyncSummary'
>;

const DEFAULT_WEBDAV_CONFIG: WebDavSyncConfig = {
  url: '',
  username: '',
  rootPath: '/lunar-sync',
};

const DEFAULT_S3_CONFIG: S3SyncConfig = {
  endpoint: '',
  region: 'auto',
  bucket: '',
  prefix: 'lunar-sync',
  forcePathStyle: true,
};

const DEFAULT_GOOGLE_DRIVE_CONFIG: GoogleDriveSyncConfig = {
  clientId: '',
  rootFolder: 'LunarSync',
};

function generateDeviceId(): string {
  const bytes = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

export const useSyncStore = create<SyncStoreState>()(
  persist<SyncStoreState, [], [], Partial<PersistedSyncState>>(
    (set) => ({
      enabled: false,
      activeProviderId: BUILTIN_WEBDAV_PROVIDER_ID,
      deviceId: generateDeviceId(),
      deviceName: 'Lunar',
      autoSync: true,
      syncBooks: true,
      syncSettings: true,
      webdav: DEFAULT_WEBDAV_CONFIG,
      s3: DEFAULT_S3_CONFIG,
      googleDrive: DEFAULT_GOOGLE_DRIVE_CONFIG,
      isSyncing: false,
      setEnabled: (enabled) => set({ enabled }),
      setActiveProviderId: (activeProviderId) => set({ activeProviderId }),
      setDeviceName: (deviceName) => set({ deviceName: deviceName.trim() || 'Lunar' }),
      setAutoSync: (autoSync) => set({ autoSync }),
      setSyncBooks: (syncBooks) => set({ syncBooks }),
      setSyncSettings: (syncSettings) => set({ syncSettings }),
      updateWebDavConfig: (patch) =>
        set((state) => ({
          webdav: { ...state.webdav, ...patch },
        })),
      updateS3Config: (patch) =>
        set((state) => ({
          s3: { ...state.s3, ...patch },
        })),
      updateGoogleDriveConfig: (patch) =>
        set((state) => ({
          googleDrive: { ...state.googleDrive, ...patch },
        })),
      setSyncing: (isSyncing, progress) => set({ isSyncing, progress: isSyncing ? progress : undefined }),
      recordSyncSuccess: (summary) =>
        set({
          lastSyncedAt: summary.completedAt,
          lastSyncSummary: summary,
          lastSyncError: undefined,
          isSyncing: false,
          progress: undefined,
        }),
      recordSyncError: (error) =>
        set({
          lastSyncError: error,
          isSyncing: false,
          progress: undefined,
        }),
      clearSyncError: () => set({ lastSyncError: undefined }),
    }),
    {
      name: 'settings.sync',
      version: 1,
      storage: createJSONStorage(() => mmkvStateStorage),
      partialize: ({
        enabled,
        activeProviderId,
        deviceId,
        deviceName,
        autoSync,
        syncBooks,
        syncSettings,
        webdav,
        s3,
        googleDrive,
        lastSyncedAt,
        lastSyncError,
        lastSyncSummary,
      }) => ({
        enabled,
        activeProviderId,
        deviceId,
        deviceName,
        autoSync,
        syncBooks,
        syncSettings,
        webdav,
        s3,
        googleDrive,
        lastSyncedAt,
        lastSyncError,
        lastSyncSummary,
      }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<PersistedSyncState>;
        return {
          ...current,
          ...stored,
          deviceId: typeof stored.deviceId === 'string' && stored.deviceId.trim() ? stored.deviceId : current.deviceId,
          webdav: { ...DEFAULT_WEBDAV_CONFIG, ...(stored.webdav ?? {}) },
          s3: { ...DEFAULT_S3_CONFIG, ...(stored.s3 ?? {}) },
          googleDrive: { ...DEFAULT_GOOGLE_DRIVE_CONFIG, ...(stored.googleDrive ?? {}) },
          isSyncing: false,
          progress: undefined,
        };
      },
    },
  ),
);
