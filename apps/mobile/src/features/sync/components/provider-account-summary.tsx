import { useThemeColor } from 'heroui-native/hooks';
import { Text, View } from 'react-native';

import { Icon } from '@/components/ui/icon';
import { useTranslation } from '@/i18n';
import type { SyncProviderAccountStatus } from '../domain/sync-types';

interface ProviderAccountSummaryProps {
  /** Undefined while the account is still being read. */
  readonly status: SyncProviderAccountStatus | undefined;
}

/** Shows which account a sign-in based sync provider uses and whether it can sync. */
export function ProviderAccountSummary({ status }: ProviderAccountSummaryProps) {
  const { t } = useTranslation();
  const [success, danger, muted] = useThemeColor(['success', 'danger', 'muted']);
  const state = status?.state;
  const title =
    state === 'connected'
      ? t('sync.account.connected')
      : state === 'reconnect'
        ? t('sync.account.needsReconnect')
        : state === 'disconnected'
          ? t('sync.account.disconnected')
          : t('sync.account.checking');
  const detail =
    state === 'disconnected'
      ? t('sync.account.disconnectedDescription')
      : state === 'reconnect'
        ? t('sync.account.needsReconnectDescription', { email: status?.email ?? '' })
        : status?.email;

  return (
    <View
      accessible
      accessibilityLabel={[t('sync.account.label'), title, detail].filter(Boolean).join(', ')}
      className="flex-row items-center gap-3">
      <View className="size-10 items-center justify-center rounded-full bg-surface-secondary">
        <Icon
          name={state === 'connected' ? 'cloudCheck' : state === 'reconnect' ? 'cloudOff' : 'cloud'}
          size={20}
          color={state === 'connected' ? success : state === 'reconnect' ? danger : muted}
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-base font-medium text-foreground">{title}</Text>
        {detail ? (
          <Text className="mt-0.5 text-sm leading-5 text-muted" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
