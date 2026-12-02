import * as SecureStore from 'expo-secure-store';

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const KEYS = {
  webdavPassword: 'lunar_sync_webdav_password',
  s3AccessKeyId: 'lunar_sync_s3_access_key_id',
  s3SecretAccessKey: 'lunar_sync_s3_secret_access_key',
  googleDriveRefreshToken: 'lunar_sync_gdrive_refresh_token',
} as const;

export interface S3Secrets {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export async function readWebDavPassword(): Promise<string> {
  return (await SecureStore.getItemAsync(KEYS.webdavPassword, OPTIONS)) ?? '';
}

export async function writeWebDavPassword(password: string): Promise<void> {
  if (!password) {
    await SecureStore.deleteItemAsync(KEYS.webdavPassword, OPTIONS);
    return;
  }
  await SecureStore.setItemAsync(KEYS.webdavPassword, password, OPTIONS);
}

export async function readS3Secrets(): Promise<S3Secrets> {
  const [accessKeyId, secretAccessKey] = await Promise.all([
    SecureStore.getItemAsync(KEYS.s3AccessKeyId, OPTIONS),
    SecureStore.getItemAsync(KEYS.s3SecretAccessKey, OPTIONS),
  ]);
  return {
    accessKeyId: accessKeyId ?? '',
    secretAccessKey: secretAccessKey ?? '',
  };
}

export async function writeS3Secrets(secrets: S3Secrets): Promise<void> {
  await Promise.all([
    secrets.accessKeyId
      ? SecureStore.setItemAsync(KEYS.s3AccessKeyId, secrets.accessKeyId, OPTIONS)
      : SecureStore.deleteItemAsync(KEYS.s3AccessKeyId, OPTIONS),
    secrets.secretAccessKey
      ? SecureStore.setItemAsync(KEYS.s3SecretAccessKey, secrets.secretAccessKey, OPTIONS)
      : SecureStore.deleteItemAsync(KEYS.s3SecretAccessKey, OPTIONS),
  ]);
}

export async function readGoogleDriveRefreshToken(): Promise<string> {
  return (await SecureStore.getItemAsync(KEYS.googleDriveRefreshToken, OPTIONS)) ?? '';
}

export async function writeGoogleDriveRefreshToken(token: string): Promise<void> {
  if (!token) {
    await SecureStore.deleteItemAsync(KEYS.googleDriveRefreshToken, OPTIONS);
    return;
  }
  await SecureStore.setItemAsync(KEYS.googleDriveRefreshToken, token, OPTIONS);
}
