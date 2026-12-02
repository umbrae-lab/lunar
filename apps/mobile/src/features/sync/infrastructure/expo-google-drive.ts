import type { GoogleDriveAPI } from '@umbrae-labs/lunar-plugin-sdk';
import { requireOptionalNativeModule } from 'expo';
import { fetch as expoFetch, type FetchRequestInit } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import type { SyncProviderAccountStatus } from '../domain/sync-types';
import { GoogleDriveSession, type GoogleDriveAccount } from '../services/google-drive-session';

interface GoogleDriveAuthModule {
  isAvailable(): boolean;
  authorize(email: string | null, interactive: boolean): Promise<string | null>;
  clearToken(token: string): Promise<void>;
  revoke(email: string): Promise<void>;
}

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const accountKey = (pluginId: string) => `lunar_sync_drive_account.${pluginId}`;

export function googleDriveSessionFactory(): ((pluginId: string, lifetime: AbortSignal) => GoogleDriveAPI) | undefined {
  const native = requireOptionalNativeModule<GoogleDriveAuthModule>('LunarGoogleDriveAuth');
  if (!native?.isAvailable()) return undefined;

  return (pluginId, lifetime) => {
    const key = accountKey(pluginId);
    return new GoogleDriveSession({
      authorize: (email, interactive) => native.authorize(email, interactive),
      clearToken: (token) => native.clearToken(token),
      revoke: (email) => native.revoke(email),
      async readAccount() {
        return readStoredAccount(key);
      },
      saveAccount: (account) =>
        account
          ? SecureStore.setItemAsync(key, JSON.stringify(account), OPTIONS)
          : SecureStore.deleteItemAsync(key, OPTIONS),
      fetch: (url, options) => expoFetch(url, options as FetchRequestInit) as unknown as Promise<Response>,
      lifetime,
    });
  };
}

export async function clearGoogleDriveAccount(pluginId: string): Promise<void> {
  await SecureStore.deleteItemAsync(accountKey(pluginId), OPTIONS);
}

/** Reads the plugin's linked Drive account without starting the plugin or prompting Google. */
export async function readGoogleDriveAccountStatus(pluginId: string): Promise<SyncProviderAccountStatus> {
  const account = await readStoredAccount(accountKey(pluginId)).catch(() => undefined);
  if (!account) return { state: 'disconnected' };
  return { state: account.needsReconnect ? 'reconnect' : 'connected', email: account.email };
}

async function readStoredAccount(key: string): Promise<GoogleDriveAccount | undefined> {
  const text = await SecureStore.getItemAsync(key, OPTIONS);
  if (text === null) return undefined;
  const account = JSON.parse(text) as Partial<GoogleDriveAccount>;
  if (typeof account.email !== 'string' || typeof account.permissionId !== 'string') return undefined;
  return account.needsReconnect === true
    ? { email: account.email, permissionId: account.permissionId, needsReconnect: true }
    : { email: account.email, permissionId: account.permissionId };
}
