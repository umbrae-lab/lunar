import { Platform } from 'react-native';

import { getLunarDatabase } from '@/db';
import {
  BUILTIN_S3_PROVIDER_ID,
  BUILTIN_WEBDAV_PROVIDER_ID,
  useApplicationSettingsStore,
  useReaderStore,
  useSyncStore,
  type SyncRunSummary,
} from '@/stores';
import {
  SyncAccountRequiredError,
  type LocalBookSyncRow,
  type SyncConnectionTestResult,
  type SyncProviderAccountStatus,
  type SyncProviderDescriptor,
  type SyncStorageDriver,
  type SyncableSettingsPayload,
} from '../domain/sync-types';
import { ExpoSyncBookArchiveService } from '../infrastructure/expo-sync-book-archive';
import { readS3Secrets, readWebDavPassword } from '../infrastructure/expo-sync-secrets';
import { SQLiteSyncStore } from '../infrastructure/sqlite-sync-store';
import { S3SyncDriver } from '../providers/s3-driver';
import { WebDavSyncDriver } from '../providers/webdav-driver';
import { CloudSyncEngine, type SyncSettingsAdapter } from '../services/sync-engine';
import { syncProviderRegistry } from '../services/sync-provider-registry';

export interface SyncRuntime {
  listProviders(): readonly SyncProviderDescriptor[];
  subscribeProviders(listener: () => void): () => void;
  testConnection(providerId?: string): Promise<SyncConnectionTestResult>;
  syncNow(options?: { readonly silent?: boolean }): Promise<SyncRunSummary | undefined>;
  scheduleAutoSync(delayMs?: number): void;
  downloadCloudBook(bookId: string, onProgress?: (progress: number) => void): Promise<LocalBookSyncRow>;
  onLibraryChanged(listener: () => void): () => void;
}

let runtimeInstance: SyncRuntime | undefined;

export function getSyncRuntime(): SyncRuntime {
  runtimeInstance ??= createSyncRuntime();
  return runtimeInstance;
}

function createSyncRuntime(): SyncRuntime {
  const libraryListeners = new Set<() => void>();
  let inFlightSync: Promise<SyncRunSummary | undefined> | undefined;
  let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSettingsModifiedAt = Date.now();
  let applyingRemoteSettings = false;

  // Track local preference edits so LWW settings sync only uploads when this device changed something.
  useApplicationSettingsStore.subscribe(() => {
    if (!applyingRemoteSettings) lastSettingsModifiedAt = Date.now();
  });
  useReaderStore.subscribe(() => {
    if (!applyingRemoteSettings) lastSettingsModifiedAt = Date.now();
  });

  const settingsAdapter: SyncSettingsAdapter = {
    readLocalSettings() {
      const app = useApplicationSettingsStore.getState();
      const reader = useReaderStore.getState();
      const settings: SyncableSettingsPayload = {
        application: {
          themeMode: app.themeMode,
          language: app.language,
          resumeReadingOnLaunch: app.resumeReadingOnLaunch,
        },
        reader: {
          typography: reader.typography,
          readingMode: reader.readingMode,
          animationStyle: reader.animationStyle,
          keepScreenAwake: reader.keepScreenAwake,
          showSystemStatusBar: reader.showSystemStatusBar,
          volumeKeysTurnPages: reader.volumeKeysTurnPages,
          paperColors: reader.paperColors,
          excerptPreferences: reader.excerptPreferences,
        },
      };
      return { settings, updatedAt: lastSettingsModifiedAt };
    },
    applyRemoteSettings(remote, updatedAt) {
      applyingRemoteSettings = true;
      try {
        const app = useApplicationSettingsStore.getState();
        app.setThemeMode(remote.application.themeMode);
        app.setLanguage(remote.application.language);
        app.setResumeReadingOnLaunch(remote.application.resumeReadingOnLaunch);

        const reader = useReaderStore.getState();
        reader.setTypography(remote.reader.typography);
        reader.setReadingMode(remote.reader.readingMode);
        reader.setAnimationStyle(remote.reader.animationStyle);
        reader.setKeepScreenAwake(remote.reader.keepScreenAwake);
        reader.setShowSystemStatusBar(remote.reader.showSystemStatusBar);
        reader.setVolumeKeysTurnPages(remote.reader.volumeKeysTurnPages);
        reader.setPaperColor('light', remote.reader.paperColors.light);
        reader.setPaperColor('dark', remote.reader.paperColors.dark);
        reader.setExcerptPreferences(remote.reader.excerptPreferences);
        lastSettingsModifiedAt = updatedAt;
      } finally {
        applyingRemoteSettings = false;
      }
    },
  };

  async function resolveDriver(providerId: string): Promise<SyncStorageDriver> {
    const state = useSyncStore.getState();
    if (providerId === BUILTIN_WEBDAV_PROVIDER_ID) {
      const password = await readWebDavPassword();
      return new WebDavSyncDriver({
        url: state.webdav.url,
        username: state.webdav.username,
        password,
        rootPath: state.webdav.rootPath,
      });
    }
    if (providerId === BUILTIN_S3_PROVIDER_ID) {
      const secrets = await readS3Secrets();
      return new S3SyncDriver({
        endpoint: state.s3.endpoint,
        region: state.s3.region,
        bucket: state.s3.bucket,
        prefix: state.s3.prefix,
        forcePathStyle: state.s3.forcePathStyle,
        accessKeyId: secrets.accessKeyId,
        secretAccessKey: secrets.secretAccessKey,
      });
    }

    const external = syncProviderRegistry.get(providerId);
    if (!external) {
      throw new Error(`Sync provider "${providerId}" is not available or its plugin is disabled.`);
    }
    return external.resolveDriver();
  }

  async function createEngine(): Promise<CloudSyncEngine> {
    const database = await getLunarDatabase();
    return new CloudSyncEngine({
      store: new SQLiteSyncStore(database),
      archives: new ExpoSyncBookArchiveService(),
      settings: settingsAdapter,
    });
  }

  function notifyLibraryChanged() {
    for (const listener of libraryListeners) {
      listener();
    }
  }

  const builtinProviders: readonly SyncProviderDescriptor[] = [
    {
      id: BUILTIN_WEBDAV_PROVIDER_ID,
      kind: 'builtin',
      title: 'WebDAV',
      description: 'Nextcloud, Jianguoyun, NAS, Alist / OpenList',
      icon: 'server',
      available: true,
    },
    {
      id: BUILTIN_S3_PROVIDER_ID,
      kind: 'builtin',
      title: 'S3 / S3-Compatible',
      description: 'AWS S3, Cloudflare R2, MinIO, OSS, COS',
      icon: 'database',
      available: true,
    },
  ];

  let cachedExternalSnapshot = syncProviderRegistry.list();
  let cachedProvidersSnapshot: readonly SyncProviderDescriptor[] = buildProvidersSnapshot(
    builtinProviders,
    cachedExternalSnapshot,
  );

  const listProviders = (): readonly SyncProviderDescriptor[] => {
    const externalSnapshot = syncProviderRegistry.list();
    if (externalSnapshot !== cachedExternalSnapshot) {
      cachedExternalSnapshot = externalSnapshot;
      cachedProvidersSnapshot = buildProvidersSnapshot(builtinProviders, externalSnapshot);
    }
    return cachedProvidersSnapshot;
  };

  return {
    listProviders,

    subscribeProviders: syncProviderRegistry.subscribe,

    async testConnection(providerId?: string): Promise<SyncConnectionTestResult> {
      try {
        const targetId = providerId ?? useSyncStore.getState().activeProviderId;
        const driver = await resolveDriver(targetId);
        return await driver.testConnection();
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },

    async syncNow(options?: { readonly silent?: boolean }): Promise<SyncRunSummary | undefined> {
      if (inFlightSync) return inFlightSync;
      const state = useSyncStore.getState();
      if (options?.silent) {
        if (!state.enabled) return undefined;
        if (state.activeProviderId === BUILTIN_WEBDAV_PROVIDER_ID && !state.webdav.url.trim()) {
          return undefined;
        }
        if (
          state.activeProviderId === BUILTIN_S3_PROVIDER_ID &&
          (!state.s3.endpoint.trim() || !state.s3.bucket.trim())
        ) {
          return undefined;
        }
      }

      const run = (async () => {
        try {
          const account = await readAccountStatus(state.activeProviderId);
          if (account && account.state !== 'connected') {
            if (options?.silent) return undefined;
            throw new SyncAccountRequiredError(account.state);
          }
          state.setSyncing(true, { phase: 'connecting' });
          const driver = await resolveDriver(state.activeProviderId);
          const engine = await createEngine();
          const summary = await engine.syncAll(driver, {
            deviceId: state.deviceId,
            deviceName: state.deviceName,
            platform: Platform.OS,
            syncBooks: state.syncBooks,
            syncSettings: state.syncSettings,
            onProgress: (progress) => {
              useSyncStore.getState().setSyncing(true, progress);
            },
          });
          useSyncStore.getState().recordSyncSuccess(summary);
          if (summary.discoveredCloudBooks > 0 || summary.mergedStates > 0 || summary.uploadedBooks > 0) {
            notifyLibraryChanged();
          }
          return summary;
        } catch (error) {
          if (error instanceof SyncAccountRequiredError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          useSyncStore.getState().recordSyncError(message);
          if (!options?.silent) {
            throw error;
          }
          return undefined;
        } finally {
          inFlightSync = undefined;
        }
      })();

      inFlightSync = run;
      return run;
    },

    scheduleAutoSync(delayMs = 3_000) {
      const state = useSyncStore.getState();
      if (!state.enabled || !state.autoSync) return;
      if (autoSyncTimer) clearTimeout(autoSyncTimer);
      autoSyncTimer = setTimeout(() => {
        autoSyncTimer = undefined;
        void this.syncNow({ silent: true });
      }, delayMs);
    },

    async downloadCloudBook(bookId: string, onProgress?: (progress: number) => void): Promise<LocalBookSyncRow> {
      const state = useSyncStore.getState();
      const driver = await resolveDriver(state.activeProviderId);
      const engine = await createEngine();
      const book = await engine.downloadCloudBook(driver, bookId, { onProgress });
      notifyLibraryChanged();
      return book;
    },

    onLibraryChanged(listener: () => void) {
      libraryListeners.add(listener);
      return () => {
        libraryListeners.delete(listener);
      };
    },
  };
}

function buildProvidersSnapshot(
  builtinProviders: readonly SyncProviderDescriptor[],
  externalProviders: ReturnType<typeof syncProviderRegistry.list>,
): readonly SyncProviderDescriptor[] {
  if (externalProviders.length === 0) return builtinProviders;
  return [
    ...builtinProviders,
    ...externalProviders.map((item): SyncProviderDescriptor => ({
      id: item.id,
      kind: 'plugin',
      title: item.title,
      description: item.description,
      icon: item.icon ?? 'cloud',
      pluginId: item.pluginId,
      account: item.account,
      available: true,
    })),
  ];
}

async function readAccountStatus(providerId: string): Promise<SyncProviderAccountStatus | undefined> {
  const account = syncProviderRegistry.get(providerId)?.account;
  return account?.read().catch(() => undefined);
}
