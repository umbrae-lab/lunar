import { BottomSheet } from 'heroui-native/bottom-sheet';
import { useThemeColor } from 'heroui-native/hooks';
import { ListGroup } from 'heroui-native/list-group';
import { Separator } from 'heroui-native/separator';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { Icon } from '@/components/ui/icon';
import { useTranslation } from '@/i18n';
import { BUILTIN_S3_PROVIDER_ID, BUILTIN_WEBDAV_PROVIDER_ID } from '@/stores';
import type { SyncProviderDescriptor } from '../domain/sync-types';
import type { SyncProviderAccountStatuses } from '../hooks/use-sync-provider-accounts';

interface SyncProviderSheetProps {
  readonly isOpen: boolean;
  readonly providers: readonly SyncProviderDescriptor[];
  readonly accountStatuses: SyncProviderAccountStatuses;
  readonly activeProviderId: string;
  readonly onSelect: (providerId: string) => void;
  readonly onOpenChange: (isOpen: boolean) => void;
}

/** Bottom sheet drawer for selecting a built-in or plugin-contributed sync provider. */
export function SyncProviderSheet({
  isOpen,
  providers,
  accountStatuses,
  activeProviderId,
  onSelect,
  onOpenChange,
}: SyncProviderSheetProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [foreground, muted] = useThemeColor(['foreground', 'muted']);
  const activeColor = useCSSVariable('--color-navigation-active') as string;

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange}>
      <BottomSheet.Portal unstable_accessibilityContainerViewIsModal>
        <BottomSheet.Overlay />
        <BottomSheet.Content
          backgroundClassName="rounded-t-3xl bg-background dark:bg-surface"
          bottomInset={insets.bottom}
          contentContainerClassName="gap-4 px-5 pb-6"
          enableOverDrag={false}>
          <BottomSheet.Title className="text-xl text-foreground">{t('sync.providerSection')}</BottomSheet.Title>
          <ListGroup className="overflow-hidden rounded-2xl bg-surface dark:bg-surface-secondary">
            {providers.map((provider, index) => {
              const selected = provider.id === activeProviderId;
              const description =
                provider.id === BUILTIN_WEBDAV_PROVIDER_ID
                  ? t('sync.builtinProviderDescriptions.webdav')
                  : provider.id === BUILTIN_S3_PROVIDER_ID
                    ? t('sync.builtinProviderDescriptions.s3')
                    : provider.description;
              const accountState = provider.account ? accountStatuses.get(provider.id)?.state : undefined;
              const accountLabel =
                accountState === 'disconnected'
                  ? t('sync.account.disconnected')
                  : accountState === 'reconnect'
                    ? t('sync.account.needsReconnect')
                    : undefined;
              return (
                <View key={provider.id}>
                  {index > 0 ? <Separator className="mx-4 bg-border dark:bg-surface-tertiary/60" /> : null}
                  <ListGroup.Item
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityHint={
                      accountState === 'disconnected'
                        ? t('sync.account.connectFirst', { provider: provider.title })
                        : undefined
                    }
                    className="min-h-[64px] px-4 py-3.5 active:bg-surface-secondary dark:active:bg-surface-tertiary"
                    onPress={() => {
                      onSelect(provider.id);
                      onOpenChange(false);
                    }}>
                    <View className="mr-3.5">
                      <Icon name={provider.icon} size={20} color={selected ? activeColor : muted} />
                    </View>
                    <ListGroup.ItemContent>
                      <ListGroup.ItemTitle
                        className="text-base font-medium"
                        style={{ color: selected ? activeColor : foreground }}>
                        {provider.title}
                      </ListGroup.ItemTitle>
                      {description ? (
                        <ListGroup.ItemDescription className="mt-0.5 text-sm leading-5 text-muted">
                          {description}
                        </ListGroup.ItemDescription>
                      ) : null}
                    </ListGroup.ItemContent>
                    {accountLabel ? (
                      <Text
                        className={
                          accountState === 'reconnect'
                            ? 'ml-3 text-xs font-medium text-danger'
                            : 'ml-3 text-xs font-medium text-muted'
                        }>
                        {accountLabel}
                      </Text>
                    ) : null}
                    {selected ? <Icon name="check" size={18} color={activeColor} /> : null}
                  </ListGroup.Item>
                </View>
              );
            })}
          </ListGroup>
          <Text className="px-1 text-xs leading-4 text-muted">{t('sync.pluginProviderHint')}</Text>
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  );
}
