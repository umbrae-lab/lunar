import { type Href, useFocusEffect, useRouter } from 'expo-router';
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
import { Keyboard, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/ui/icon';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import { useMarkInitialContentReady } from '@/hooks/use-mark-initial-content-ready';
import { useTranslation } from '@/i18n';
import { BUILTIN_S3_PROVIDER_ID, BUILTIN_WEBDAV_PROVIDER_ID, useSyncStore } from '@/stores';
import { DeviceNameSheet } from '../components/device-name-sheet';
import { ProviderAccountSummary } from '../components/provider-account-summary';
import { SyncProviderSheet } from '../components/sync-provider-sheet';
import { SyncAccountRequiredError, type SyncProviderDescriptor } from '../domain/sync-types';
import { useSyncProviderAccounts } from '../hooks/use-sync-provider-accounts';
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
  const foreground = useThemeColor('foreground');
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
  const isSyncing = useSyncStore((state) => state.isSyncing);
  const progress = useSyncStore((state) => state.progress);
  const lastSyncedAt = useSyncStore((state) => state.lastSyncedAt);
  const lastSyncError = useSyncStore((state) => state.lastSyncError);
  const clearSyncError = useSyncStore((state) => state.clearSyncError);

  const [isProviderSheetOpen, setIsProviderSheetOpen] = useState(false);
  const [isDeviceNameSheetOpen, setIsDeviceNameSheetOpen] = useState(false);

  // Local editable fields for secrets (kept out of MMKV).
  const [webdavPassword, setWebdavPassword] = useState('');
  const [hasStoredWebdavPassword, setHasStoredWebdavPassword] = useState(false);
  const [s3AccessKeyId, setS3AccessKeyId] = useState('');
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState('');
  const [hasStoredS3Secret, setHasStoredS3Secret] = useState(false);
  const [isTesting, setIsTesting] = useState(false);

  useFocusEffect(
    useCallback(
      () => () => {
        Keyboard.dismiss();
        setIsProviderSheetOpen(false);
        setIsDeviceNameSheetOpen(false);
      },
      [],
    ),
  );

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
  const accountStatuses = useSyncProviderAccounts(providers, `${isProviderSheetOpen}:${lastSyncError ?? ''}`);
  const activeAccount = activeProvider ? accountStatuses.get(activeProvider.id) : undefined;

  const openProviderAccount = useCallback(
    (provider: SyncProviderDescriptor) => {
      if (!provider.pluginId) return;
      const pageId = provider.account?.pageId;
      router.push(
        (pageId
          ? { pathname: '/plugin/[pluginId]/[pageId]', params: { pluginId: provider.pluginId, pageId } }
          : `/plugins/${encodeURIComponent(provider.pluginId)}`) as Href,
      );
    },
    [router],
  );

  const handleSelectProvider = useCallback(
    (providerId: string) => {
      const provider = providers.find((item) => item.id === providerId);
      if (provider?.account && accountStatuses.get(providerId)?.state === 'disconnected') {
        // A provider without an account cannot sync; send the user to connect it first.
        toast.show({ variant: 'default', label: t('sync.account.connectFirst', { provider: provider.title }) });
        openProviderAccount(provider);
        return;
      }
      if (providerId !== activeProviderId) {
        setActiveProviderId(providerId);
        clearSyncError();
      }
    },
    [accountStatuses, activeProviderId, clearSyncError, openProviderAccount, providers, setActiveProviderId, t, toast],
  );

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
      clearSyncError();
      toast.show({ variant: 'success', label: t('sync.credentialsSaved') });
    } catch (error) {
      toast.show({
        variant: 'danger',
        label: t('sync.credentialsSaveFailed'),
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }, [clearSyncError, persistSecretsIfEdited, t, toast]);

  const handleTestConnection = useCallback(async () => {
    if (isTesting || isSyncing) return;
    setIsTesting(true);
    try {
      await persistSecretsIfEdited();
      const result = await runtime.testConnection(activeProviderId);
      if (result.ok) {
        clearSyncError();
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
  }, [activeProviderId, clearSyncError, isSyncing, isTesting, persistSecretsIfEdited, runtime, t, toast]);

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
      if (error instanceof SyncAccountRequiredError) {
        toast.show({
          variant: 'danger',
          label: t(error.state === 'reconnect' ? 'sync.account.reconnectRequired' : 'sync.account.connectRequired', {
            provider: activeProvider?.title ?? '',
          }),
          description: t('sync.account.openPluginHint'),
        });
        return;
      }
      toast.show({
        variant: 'danger',
        label: t('sync.syncFailed'),
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }, [activeProvider?.title, isSyncing, isTesting, persistSecretsIfEdited, runtime, t, toast]);

  const statusText = isSyncing
    ? formatProgressLabel(progress, t)
    : lastSyncedAt
      ? t('sync.lastSynced', { time: new Date(lastSyncedAt).toLocaleString() })
      : t('sync.neverSynced');
  // A provider's raw error is less useful than telling the user which account to fix.
  const syncErrorText =
    lastSyncError && activeAccount?.state === 'reconnect'
      ? t('sync.account.reconnectRequired', { provider: activeProvider?.title ?? '' })
      : lastSyncError;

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
          {/* Group 1: Enable sync, Auto sync, Provider picker, Device name */}
          <ListGroup className="overflow-hidden rounded-3xl bg-surface">
            <ControlField
              accessibilityRole="switch"
              accessibilityState={{ checked: enabled }}
              className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
              isSelected={enabled}
              onSelectedChange={(next) => {
                setEnabled(next);
                if (!next) clearSyncError();
              }}>
              <View className="flex-1 pr-4">
                <Label className="text-base font-medium text-foreground">{t('sync.enableSync')}</Label>
                <Description className="mt-0.5 text-sm leading-5 text-muted">{statusText}</Description>
                {syncErrorText ? (
                  <Text className="mt-1 text-xs leading-4 text-danger" numberOfLines={2}>
                    {syncErrorText}
                  </Text>
                ) : null}
              </View>
              <ControlField.Indicator>
                <ToggleSwitch accessibilityElementsHidden />
              </ControlField.Indicator>
            </ControlField>

            <Separator className="mx-5" />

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

            <ListGroup.Item
              accessibilityRole="button"
              className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
              onPress={() => setIsProviderSheetOpen(true)}>
              <ListGroup.ItemContent>
                <ListGroup.ItemTitle className="text-base font-medium text-foreground">
                  {t('sync.providerSection')}
                </ListGroup.ItemTitle>
              </ListGroup.ItemContent>
              <Text className="ml-4 text-sm text-muted" numberOfLines={1}>
                {activeProvider?.title ?? ''}
              </Text>
              <ListGroup.ItemSuffix className="ml-2" iconProps={{ size: 18 }} />
            </ListGroup.Item>

            <Separator className="mx-5" />

            <ListGroup.Item
              accessibilityRole="button"
              className="min-h-[72px] px-5 py-4 active:bg-surface-secondary"
              onPress={() => setIsDeviceNameSheetOpen(true)}>
              <ListGroup.ItemContent>
                <ListGroup.ItemTitle className="text-base font-medium text-foreground">
                  {t('sync.deviceName')}
                </ListGroup.ItemTitle>
              </ListGroup.ItemContent>
              <Text className="ml-4 text-sm text-muted" numberOfLines={1}>
                {deviceName}
              </Text>
              <ListGroup.ItemSuffix className="ml-2" iconProps={{ size: 18 }} />
            </ListGroup.Item>
          </ListGroup>

          {/* Standalone Sync Now action */}
          <Button
            className="h-13 rounded-3xl"
            isDisabled={isSyncing || isTesting || !activeProvider?.available}
            variant="primary"
            onPress={() => void handleSyncNow()}>
            {isSyncing ? <Spinner size="sm" /> : null}
            <Button.Label>{isSyncing ? formatProgressLabel(progress, t) : t('sync.syncNow')}</Button.Label>
          </Button>

          {/* Sync Policy Options */}
          <View>
            <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.optionsSection')}</Text>
            <ListGroup className="overflow-hidden rounded-3xl bg-surface">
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
                    onChangeText={(url) => {
                      updateWebDavConfig({ url });
                      if (lastSyncError) clearSyncError();
                    }}
                  />
                </TextField>
                <TextField>
                  <Label>{t('sync.webdavUsername')}</Label>
                  <Input
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="user@example.com"
                    value={webdav.username}
                    onChangeText={(username) => {
                      updateWebDavConfig({ username });
                      if (lastSyncError) clearSyncError();
                    }}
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
                    onChangeText={(value) => {
                      setWebdavPassword(value);
                      if (lastSyncError) clearSyncError();
                    }}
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
                <View className="flex-row gap-3 pt-1">
                  <Button
                    className="flex-1"
                    isDisabled={isTesting || isSyncing}
                    variant="secondary"
                    onPress={() => void handleTestConnection()}>
                    {isTesting ? <Spinner size="sm" /> : null}
                    <Button.Label>{t('sync.testConnection')}</Button.Label>
                  </Button>
                  <Button
                    className="flex-1"
                    isDisabled={isTesting || isSyncing}
                    variant="secondary"
                    onPress={() => void handleSaveCredentials()}>
                    <Button.Label>{t('sync.saveConfig')}</Button.Label>
                  </Button>
                </View>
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
                    onChangeText={(endpoint) => {
                      updateS3Config({ endpoint });
                      if (lastSyncError) clearSyncError();
                    }}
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
                    onChangeText={(bucket) => {
                      updateS3Config({ bucket });
                      if (lastSyncError) clearSyncError();
                    }}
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
                    onChangeText={(value) => {
                      setS3AccessKeyId(value);
                      if (lastSyncError) clearSyncError();
                    }}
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
                    onChangeText={(value) => {
                      setS3SecretAccessKey(value);
                      if (lastSyncError) clearSyncError();
                    }}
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
                <View className="flex-row gap-3 pt-1">
                  <Button
                    className="flex-1"
                    isDisabled={isTesting || isSyncing}
                    variant="secondary"
                    onPress={() => void handleTestConnection()}>
                    {isTesting ? <Spinner size="sm" /> : null}
                    <Button.Label>{t('sync.testConnection')}</Button.Label>
                  </Button>
                  <Button
                    className="flex-1"
                    isDisabled={isTesting || isSyncing}
                    variant="secondary"
                    onPress={() => void handleSaveCredentials()}>
                    <Button.Label>{t('sync.saveConfig')}</Button.Label>
                  </Button>
                </View>
              </View>
            </View>
          ) : null}

          {activeProvider?.kind === 'plugin' && activeProvider.pluginId ? (
            <View>
              <Text className="mb-2 ml-3 text-sm font-medium text-muted">{t('sync.pluginConfigTitle')}</Text>
              <View className="gap-4 rounded-3xl bg-surface p-5">
                {activeProvider.account ? (
                  <ProviderAccountSummary status={activeAccount} />
                ) : (
                  <Text className="text-sm leading-5 text-muted">{t('sync.pluginConfigDescription')}</Text>
                )}
                {activeProvider.account && activeAccount && activeAccount.state !== 'connected' ? (
                  <Button variant="primary" onPress={() => openProviderAccount(activeProvider)}>
                    <Button.Label>
                      {t(activeAccount.state === 'reconnect' ? 'sync.account.reconnect' : 'sync.account.connect', {
                        provider: activeProvider.title,
                      })}
                    </Button.Label>
                  </Button>
                ) : (
                  <View className="flex-row gap-3">
                    <Button
                      className="flex-1"
                      isDisabled={isTesting || isSyncing}
                      variant="secondary"
                      onPress={() => void handleTestConnection()}>
                      {isTesting ? <Spinner size="sm" /> : null}
                      <Button.Label>{t('sync.testConnection')}</Button.Label>
                    </Button>
                    <Button
                      className="flex-1"
                      variant="secondary"
                      onPress={() =>
                        activeProvider.account
                          ? openProviderAccount(activeProvider)
                          : router.push(`/plugins/${encodeURIComponent(activeProvider.pluginId!)}` as Href)
                      }>
                      <Button.Label>
                        {activeProvider.account ? t('sync.account.manage') : t('plugins.openSettings')}
                      </Button.Label>
                    </Button>
                  </View>
                )}
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>

      <SyncProviderSheet
        accountStatuses={accountStatuses}
        activeProviderId={activeProviderId}
        isOpen={isProviderSheetOpen}
        providers={providers}
        onOpenChange={setIsProviderSheetOpen}
        onSelect={handleSelectProvider}
      />
      <DeviceNameSheet
        deviceName={deviceName}
        isOpen={isDeviceNameSheetOpen}
        onOpenChange={setIsDeviceNameSheetOpen}
        onSave={setDeviceName}
      />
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
