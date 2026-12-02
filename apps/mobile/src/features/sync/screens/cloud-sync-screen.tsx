import { type Href, useRouter } from 'expo-router';
import { Button } from 'heroui-native/button';
import { ControlField } from 'heroui-native/control-field';
import { Description } from 'heroui-native/description';
import { useThemeColor } from 'heroui-native/hooks';
import { Input } from 'heroui-native/input';
import { Label } from 'heroui-native/label';
import { ListGroup } from 'heroui-native/list-group';
import { Separator } from 'heroui-native/separator';
import { Spinner } from 'heroui-native/spinner';
import { TextField } from 'heroui-native/text-field';
import { useToast } from 'heroui-native/toast';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { Icon } from '@/components/ui/icon';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import { useMarkInitialContentReady } from '@/hooks/use-mark-initial-content-ready';
import { useTranslation } from '@/i18n';
import {
  BUILTIN_GOOGLE_DRIVE_PROVIDER_ID,
  BUILTIN_S3_PROVIDER_ID,
  BUILTIN_WEBDAV_PROVIDER_ID,
  useSyncStore,
} from '@/stores';
import {
  readS3Secrets,
  readWebDavPassword,
  writeS3Secrets,
  writeWebDavPassword,
} from '../infrastructure/expo-sync-secrets';
import { getSyncRuntime } from '../runtime/sync-runtime';

export function CloudSyncScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const [foreground, muted] = useThemeColor(['foreground', 'muted']);
  const activeColor = useCSSVariable('--color-navigation-active') as string;
  useMarkInitialContentReady(true);

  const runtime = getSyncRuntime();
  const providers = useSyncExternalStore(runtime.subscribeProviders, runtime.listProviders, runtime.listProviders);

  const enabled = useSyncStore((state) => state.enabled);
  const setEnabled = useSyncStore((state) => state.setEnabled);
  const activeProviderId = useSyncStore((state) => state.activeProviderId);
  const setActiveProviderId = useSyncStore((state) => state.setActiveProviderId);
  const deviceName = useSyncStore((state) => state.deviceName);
  const setDeviceName = useSyncStore((state) => state.setDeviceName);
  const autoSync = useSyncStore((state) => state.autoSync);
  const setAutoSync = useSyncStore((state) => state.setAutoSync);
  const syncBooks = useSyncStore((state) => state.syncBooks);
  const setSyncBooks = useSyncStore((state) => state.setSyncBooks);
  const syncSettings = useSyncStore((state) => state.syncSettings);
  const setSyncSettings = useSyncStore((state) => state.setSyncSettings);
  const webdav = useSyncStore((state) => state.webdav);
  const updateWebDavConfig = useSyncStore((state) => state.updateWebDavConfig);
  const s3 = useSyncStore((state) => state.s3);
  const updateS3Config = useSyncStore((state) => state.updateS3Config);
  const googleDrive = useSyncStore((state) => state.googleDrive);
  const updateGoogleDriveConfig = useSyncStore((state) => state.updateGoogleDriveConfig);
  const isSyncing = useSyncStore((state) => state.isSyncing);
  const progress = useSyncStore((state) => state.progress);
  const lastSyncedAt = useSyncStore((state) => state.lastSyncedAt);
  const lastSyncError = useSyncStore((state) => state.lastSyncError);

  // Local editable fields for secrets (kept out of MMKV).
  const [webdavPassword, setWebdavPassword] = useState('');
  const [hasStoredWebdavPassword, setHasStoredWebdavPassword] = useState(false);
  const [s3AccessKeyId, setS3AccessKeyId] = useState('');
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState('');
  const [hasStoredS3Secret, setHasStoredS3Secret] = useState(false);
  const [isTesting, setIsTesting] = useState(false);

  useEffect(() => {
    let active = true;
    void readWebDavPassword().then((password) => {
      if (active) setHasStoredWebdavPassword(password.length > 0);
    });
    void readS3Secrets().then((secrets) => {
      if (active) {
        setS3AccessKeyId(secrets.accessKeyId);
        setHasStoredS3Secret(secrets.secretAccessKey.length > 0);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const activeProvider = providers.find((item) => item.id === activeProviderId) ?? providers[0];

  const persistSecretsIfEdited = useCallback(async () => {
    if (activeProviderId === BUILTIN_WEBDAV_PROVIDER_ID && webdavPassword.length > 0) {
      await writeWebDavPassword(webdavPassword);
      setHasStoredWebdavPassword(true);
      setWebdavPassword('');
    }
    if (activeProviderId === BUILTIN_S3_PROVIDER_ID) {
      const existing = await readS3Secrets();
      const nextAccessKey = s3AccessKeyId.trim();
      const nextSecret = s3SecretAccessKey.length > 0 ? s3SecretAccessKey : existing.secretAccessKey;
      await writeS3Secrets({ accessKeyId: nextAccessKey, secretAccessKey: nextSecret });
      setHasStoredS3Secret(nextSecret.length > 0);
      setS3SecretAccessKey('');
    }
  }, [activeProviderId, s3AccessKeyId, s3SecretAccessKey, webdavPassword]);

  const handleSaveCredentials = useCallback(async () => {
    try {
      await persistSecretsIfEdited();
      toast.show({ variant: 'success', label: t('sync.credentialsSaved') });
    } catch (error) {
      toast.show({
        variant: 'danger',
        label: t('sync.credentialsSaveFailed'),
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }, [persistSecretsIfEdited, t, toast]);

  const handleTestConnection = useCallback(async () => {
    if (isTesting || isSyncing) return;
    setIsTesting(true);
    try {
      await persistSecretsIfEdited();
      const result = await runtime.testConnection(activeProviderId);
      if (result.ok) {
        toast.show({ variant: 'success', label: t('sync.connectionSuccess') });
      } else {
        toast.show({
          variant: 'danger',
          label: t('sync.connectionFailed'),
          description: result.message,
        });
      }
    } catch (error) {
      toast.show({
        variant: 'danger',
        label: t('sync.connectionFailed'),
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsTesting(false);
    }
  }, [activeProviderId, isSyncing, isTesting, persistSecretsIfEdited, runtime, t, toast]);

  const handleSyncNow = useCallback(async () => {
    if (isSyncing || isTesting) return;
    try {
      await persistSecretsIfEdited();
      const summary = await runtime.syncNow();
      if (summary) {
        toast.show({
          variant: 'success',
          label: t('sync.syncCompleted'),
          description: t('sync.syncCompletedSummary', {
            books: summary.discoveredCloudBooks + summary.uploadedBooks,
            states: summary.mergedStates,
          }),
        });
      }
    } catch (error) {
      toast.show({
        variant: 'danger',
        label: t('sync.syncFailed'),
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }, [isSyncing, isTesting, persistSecretsIfEdited, runtime, t, toast]);

  const statusText = isSyncing
    ? formatProgressLabel(progress, t)
    : lastSyncedAt
      ? t('sync.lastSynced', { time: new Date(lastSyncedAt).toLocaleString() })
      : t('sync.neverSynced');

  return (
    <View
      className="flex-1 bg-background"
      style={{
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}>
      <View className="w-full max-w-[800px] flex-row items-center gap-2 self-center px-4 py-2">
        <Button
          isIconOnly
          accessibilityLabel={t('settings.backToSettings')}
          className="size-12 rounded-full"
          variant="ghost"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/(tabs)/settings');
          }}>
          <Icon name="back" size={22} color={foreground} />
        </Button>
        <Text accessibilityRole="header" className="min-w-0 flex-1 text-2xl font-semibold text-foreground">
          {t('sync.title')}
        </Text>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerClassName="grow px-4 pt-4 pb-12">
        <View className="w-full max-w-[800px] gap-6 self-center">
          {/* Status & main toggle */}
          <ListGroup className="overflow-hidden rounded-3xl bg-surface">
            <ControlField
              accessibilityRole="switch"
              accessibilityState={{ checked: enabled }}
              className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
              isSelected={enabled}
              onSelectedChange={setEnabled}>
              <View className="flex-1 pr-4">
                <Label className="text-base font-medium text-foreground">{t('sync.enableSync')}</Label>
                <Description className="mt-0.5 text-sm leading-5 text-muted">{statusText}</Description>
                {lastSyncError ? (
                  <Text className="mt-1 text-xs leading-4 text-danger" numberOfLines={3}>
                    {lastSyncError}
                  </Text>
                ) : null}
              </View>
              <ControlField.Indicator>
                <ToggleSwitch accessibilityElementsHidden />
              </ControlField.Indicator>
            </ControlField>
            <Separator className="mx-5" />
            <View className="flex-row gap-3 px-5 py-4">
              <Button
                className="flex-1"
                isDisabled={isTesting || isSyncing || !activeProvider?.available}
                variant="secondary"
                onPress={() => void handleTestConnection()}>
                {isTesting ? <Spinner size="sm" /> : null}
                <Button.Label>{t('sync.testConnection')}</Button.Label>
              </Button>
              <Button
                className="flex-1"
                isDisabled={isSyncing || isTesting || !activeProvider?.available}
                variant="primary"
                onPress={() => void handleSyncNow()}>
                {isSyncing ? <Spinner size="sm" /> : null}
                <Button.Label>{isSyncing ? t('sync.syncing') : t('sync.syncNow')}</Button.Label>
              </Button>
            </View>
          </ListGroup>

          {/* Provider selector */}
          <View>
            <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.providerSection')}</Text>
            <ListGroup className="overflow-hidden rounded-3xl bg-surface">
              {providers.map((provider, index) => {
                const selected = provider.id === activeProviderId;
                return (
                  <View key={provider.id}>
                    {index > 0 ? <Separator className="mx-5" /> : null}
                    <ListGroup.Item
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      className="min-h-[68px] px-5 py-3.5 active:bg-surface-secondary"
                      onPress={() => setActiveProviderId(provider.id)}>
                      <View className="mr-3.5">
                        <Icon name={provider.icon} size={20} color={selected ? activeColor : muted} />
                      </View>
                      <ListGroup.ItemContent>
                        <ListGroup.ItemTitle
                          className="text-base font-medium"
                          style={{ color: selected ? activeColor : foreground }}>
                          {provider.title}
                        </ListGroup.ItemTitle>
                        {provider.description ? (
                          <ListGroup.ItemDescription className="mt-0.5 text-sm leading-5 text-muted">
                            {provider.description}
                          </ListGroup.ItemDescription>
                        ) : null}
                      </ListGroup.ItemContent>
                      {provider.comingSoon ? (
                        <Text className="ml-2 text-xs text-muted">{t('sync.comingSoon')}</Text>
                      ) : selected ? (
                        <Icon name="check" size={18} color={activeColor} />
                      ) : null}
                    </ListGroup.Item>
                  </View>
                );
              })}
            </ListGroup>
            <Text className="mt-2 ml-3 text-xs leading-4 text-muted">{t('sync.pluginProviderHint')}</Text>
          </View>

          {/* Provider Configuration */}
          {activeProviderId === BUILTIN_WEBDAV_PROVIDER_ID ? (
            <View>
              <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.webdavConfig')}</Text>
              <View className="gap-4 rounded-3xl bg-surface p-5">
                <TextField>
                  <Label>{t('sync.webdavUrl')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    placeholder="https://dav.example.com/dav/"
                    value={webdav.url}
                    onChangeText={(url) => updateWebDavConfig({ url })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.webdavUsername')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="user@example.com"
                    value={webdav.username}
                    onChangeText={(username) => updateWebDavConfig({ username })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.webdavPassword')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={
                      hasStoredWebdavPassword ? t('sync.secretSavedPlaceholder') : t('sync.passwordPlaceholder')
                    }
                    secureTextEntry
                    value={webdavPassword}
                    onChangeText={setWebdavPassword}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.remoteRootPath')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="/lunar-sync"
                    value={webdav.rootPath}
                    onChangeText={(rootPath) => updateWebDavConfig({ rootPath })}
                  />
                </TextField>
                <Button variant="secondary" onPress={() => void handleSaveCredentials()}>
                  <Button.Label>{t('sync.saveConfig')}</Button.Label>
                </Button>
              </View>
            </View>
          ) : null}

          {activeProviderId === BUILTIN_S3_PROVIDER_ID ? (
            <View>
              <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.s3Config')}</Text>
              <View className="gap-4 rounded-3xl bg-surface p-5">
                <TextField>
                  <Label>{t('sync.s3Endpoint')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    placeholder="https://s3.amazonaws.com"
                    value={s3.endpoint}
                    onChangeText={(endpoint) => updateS3Config({ endpoint })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.s3Region')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="auto"
                    value={s3.region}
                    onChangeText={(region) => updateS3Config({ region })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.s3Bucket')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="my-lunar-sync"
                    value={s3.bucket}
                    onChangeText={(bucket) => updateS3Config({ bucket })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.s3Prefix')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="lunar-sync"
                    value={s3.prefix}
                    onChangeText={(prefix) => updateS3Config({ prefix })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.s3AccessKeyId')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="AKIA..."
                    value={s3AccessKeyId}
                    onChangeText={setS3AccessKeyId}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.s3SecretAccessKey')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={hasStoredS3Secret ? t('sync.secretSavedPlaceholder') : t('sync.secretKeyPlaceholder')}
                    secureTextEntry
                    value={s3SecretAccessKey}
                    onChangeText={setS3SecretAccessKey}
                  />
                </TextField>
                <ControlField
                  accessibilityRole="switch"
                  accessibilityState={{ checked: s3.forcePathStyle }}
                  className="py-1"
                  isSelected={s3.forcePathStyle}
                  onSelectedChange={(forcePathStyle) => updateS3Config({ forcePathStyle })}>
                  <View className="flex-1 pr-4">
                    <Label className="text-base font-medium text-foreground">{t('sync.s3ForcePathStyle')}</Label>
                    <Description className="mt-0.5 text-sm leading-5 text-muted">
                      {t('sync.s3ForcePathStyleDescription')}
                    </Description>
                  </View>
                  <ControlField.Indicator>
                    <ToggleSwitch accessibilityElementsHidden />
                  </ControlField.Indicator>
                </ControlField>
                <Button variant="secondary" onPress={() => void handleSaveCredentials()}>
                  <Button.Label>{t('sync.saveConfig')}</Button.Label>
                </Button>
              </View>
            </View>
          ) : null}

          {activeProviderId === BUILTIN_GOOGLE_DRIVE_PROVIDER_ID ? (
            <View>
              <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.googleDriveConfig')}</Text>
              <View className="gap-4 rounded-3xl bg-surface p-5">
                <Text className="text-sm leading-5 text-muted">{t('sync.googleDrivePhase2Hint')}</Text>
                <TextField>
                  <Label>{t('sync.googleDriveClientId')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="xxxxxxxx.apps.googleusercontent.com"
                    value={googleDrive.clientId}
                    onChangeText={(clientId) => updateGoogleDriveConfig({ clientId })}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.googleDriveRootFolder')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="LunarSync"
                    value={googleDrive.rootFolder}
                    onChangeText={(rootFolder) => updateGoogleDriveConfig({ rootFolder })}
                  />
                </TextField>
              </View>
            </View>
          ) : null}

          {activeProvider?.kind === 'plugin' && activeProvider.pluginId ? (
            <View>
              <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.pluginConfigTitle')}</Text>
              <View className="gap-3 rounded-3xl bg-surface p-5">
                <Text className="text-sm leading-5 text-muted">{t('sync.pluginConfigDescription')}</Text>
                <Button
                  variant="secondary"
                  onPress={() => router.push(`/plugins/${encodeURIComponent(activeProvider.pluginId!)}` as Href)}>
                  <Button.Label>{t('plugins.openSettings')}</Button.Label>
                </Button>
              </View>
            </View>
          ) : null}

          {/* Sync Behavior Options */}
          <View>
            <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.optionsSection')}</Text>
            <ListGroup className="overflow-hidden rounded-3xl bg-surface">
              <ControlField
                accessibilityRole="switch"
                accessibilityState={{ checked: autoSync }}
                className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
                isSelected={autoSync}
                onSelectedChange={setAutoSync}>
                <View className="flex-1 pr-4">
                  <Label className="text-base font-medium text-foreground">{t('sync.autoSync')}</Label>
                  <Description className="mt-0.5 text-sm leading-5 text-muted">
                    {t('sync.autoSyncDescription')}
                  </Description>
                </View>
                <ControlField.Indicator>
                  <ToggleSwitch accessibilityElementsHidden />
                </ControlField.Indicator>
              </ControlField>
              <Separator className="mx-5" />
              <ControlField
                accessibilityRole="switch"
                accessibilityState={{ checked: syncBooks }}
                className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
                isSelected={syncBooks}
                onSelectedChange={setSyncBooks}>
                <View className="flex-1 pr-4">
                  <Label className="text-base font-medium text-foreground">{t('sync.syncBooks')}</Label>
                  <Description className="mt-0.5 text-sm leading-5 text-muted">
                    {t('sync.syncBooksDescription')}
                  </Description>
                </View>
                <ControlField.Indicator>
                  <ToggleSwitch accessibilityElementsHidden />
                </ControlField.Indicator>
              </ControlField>
              <Separator className="mx-5" />
              <ControlField
                accessibilityRole="switch"
                accessibilityState={{ checked: syncSettings }}
                className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
                isSelected={syncSettings}
                onSelectedChange={setSyncSettings}>
                <View className="flex-1 pr-4">
                  <Label className="text-base font-medium text-foreground">{t('sync.syncSettings')}</Label>
                  <Description className="mt-0.5 text-sm leading-5 text-muted">
                    {t('sync.syncSettingsDescription')}
                  </Description>
                </View>
                <ControlField.Indicator>
                  <ToggleSwitch accessibilityElementsHidden />
                </ControlField.Indicator>
              </ControlField>
            </ListGroup>
          </View>

          {/* Device Name */}
          <View>
            <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.deviceSection')}</Text>
            <View className="rounded-3xl bg-surface p-5">
              <TextField>
                <Label>{t('sync.deviceName')}</Label>
                <Input placeholder="Lunar" value={deviceName} onChangeText={setDeviceName} />
              </TextField>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

function formatProgressLabel(
  progress: ReturnType<typeof useSyncStore.getState>['progress'],
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (!progress) return t('sync.syncing');
  switch (progress.phase) {
    case 'connecting':
      return t('sync.phaseConnecting');
    case 'catalog':
      return t('sync.phaseCatalog');
    case 'uploading':
      return t('sync.phaseUploading', {
        title: progress.label ?? '',
        completed: (progress.completed ?? 0) + 1,
        total: progress.total ?? 1,
      });
    case 'books':
      return t('sync.phaseBooks', {
        completed: (progress.completed ?? 0) + 1,
        total: progress.total ?? 1,
      });
    case 'sessions':
      return t('sync.phaseSessions');
    case 'settings':
      return t('sync.phaseSettings');
    default:
      return t('sync.syncing');
  }
}
