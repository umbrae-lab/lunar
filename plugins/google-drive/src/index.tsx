import { definePlugin, usePlugin, useT, type GoogleDriveConnection } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  EmptyState,
  Heading,
  Icon,
  List,
  ListItem,
  Row,
  ScrollArea,
  Spinner,
  Stack,
  Surface,
  Text,
  type IconProps,
} from '@umbrae-labs/lunar-plugin-sdk/ui';
import { useEffect, useRef, useState } from 'react';

const PROVIDER_ID = 'drive';

const SYNCED_CONTENT = [
  { key: 'progress', icon: 'bookmark' },
  { key: 'notes', icon: 'edit' },
  { key: 'statistics', icon: 'chart' },
  { key: 'settings', icon: 'settings' },
  { key: 'books', icon: 'book' },
] as const satisfies readonly { key: string; icon: IconProps['name'] }[];

export default definePlugin({
  activate(ctx) {
    ctx.ui.registerRoute('main', DriveAccountScreen);
    const drive = ctx.services.googleDrive;
    if (drive) ctx.sync.registerProvider(PROVIDER_ID, () => drive.storage);
  },
});

type Operation = 'load' | 'connect' | 'disconnect';

/** Maps native authorization failures to a message the user can act on. */
function failureKey(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'DRIVE_UNAVAILABLE') return 'error.unavailable';
  if (code === 'DRIVE_AUTH_BUSY') return 'error.busy';
  return 'error.connect';
}

function DriveAccountScreen() {
  const ctx = usePlugin();
  const t = useT();
  const drive = ctx.services.googleDrive;
  const mounted = useRef(false);
  const busy = useRef(false);
  const [operation, setOperation] = useState<Operation>();
  const [account, setAccount] = useState<GoogleDriveConnection>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    mounted.current = true;
    if (drive) {
      setOperation('load');
      busy.current = true;
      void drive
        .getConnection()
        .then((connection) => {
          if (mounted.current) setAccount(connection);
        })
        .catch(() => {
          if (mounted.current) setError(t('error.load'));
        })
        .finally(() => {
          busy.current = false;
          if (mounted.current) setOperation(undefined);
        });
    }
    return () => {
      mounted.current = false;
    };
  }, [drive, t]);

  if (!drive) return <EmptyState icon="cloud" title={t('name')} description={t('account.unsupported')} />;
  if (operation === 'load') return <Spinner />;

  const fail = (message: string) => {
    if (!mounted.current) return;
    setError(message);
    ctx.ui.toast(message, 'danger');
  };

  async function connect() {
    if (!drive || busy.current) return;
    busy.current = true;
    setOperation('connect');
    setError(undefined);
    try {
      const connection = await drive.connect();
      if (!mounted.current) return;
      if (connection) {
        setAccount(connection);
        ctx.ui.toast(t('account.connected', { email: connection.email }), 'success');
      } else {
        ctx.ui.toast(t('account.cancelled'));
      }
    } catch (caught) {
      fail(t(failureKey(caught)));
    } finally {
      busy.current = false;
      if (mounted.current) setOperation(undefined);
    }
  }

  async function disconnect() {
    if (!drive || busy.current) return;
    busy.current = true;
    setOperation('disconnect');
    setError(undefined);
    try {
      const confirmed = await ctx.ui.confirm({
        title: t('account.confirmDisconnect'),
        message: t('account.confirmDisconnectBody'),
        confirmLabel: t('account.disconnect'),
        destructive: true,
      });
      if (!confirmed || !mounted.current) return;
      await drive.disconnect();
      if (mounted.current) {
        setAccount(undefined);
        ctx.ui.toast(t('account.disconnected'), 'success');
      }
    } catch {
      fail(t('error.disconnect'));
    } finally {
      busy.current = false;
      if (mounted.current) setOperation(undefined);
    }
  }

  const idle = operation === undefined;
  const healthy = account !== undefined && !account.needsReconnect;

  return (
    <ScrollArea padding="lg" gap="lg">
      <Surface padding="lg">
        <Stack gap="lg">
          <Row gap="md" align="center">
            <Icon name="cloud" size={32} tone={healthy ? 'success' : account ? 'danger' : 'muted'} />
            <Stack gap="xs" style={{ flex: 1 }}>
              <Heading level={2}>{t('name')}</Heading>
              {account ? (
                <Text size="sm" tone="muted" numberOfLines={1} selectable>
                  {account.email}
                </Text>
              ) : null}
              <Text size="sm" weight="medium" tone={healthy ? 'success' : account ? 'danger' : 'muted'}>
                {t(healthy ? 'status.connected' : account ? 'status.reconnect' : 'status.disconnected')}
              </Text>
            </Stack>
          </Row>
          <Text tone="muted">
            {t(healthy ? 'account.ready' : account ? 'account.reconnectBody' : 'account.intro')}
          </Text>
          {error ? <Text tone="danger">{error}</Text> : null}
          {healthy ? (
            <Button
              icon="settings"
              disabled={!idle}
              accessibilityLabel={t('account.useForSync')}
              onPress={() => ctx.sync.openSettings(PROVIDER_ID)}>
              {t('account.useForSync')}
            </Button>
          ) : (
            <Button
              icon="cloud"
              disabled={!idle}
              loading={operation === 'connect'}
              accessibilityLabel={t(account ? 'account.reconnectLabel' : 'account.connect', {
                email: account?.email ?? '',
              })}
              onPress={() => void connect()}>
              {t(account ? 'account.reconnect' : 'account.connect')}
            </Button>
          )}
        </Stack>
      </Surface>

      <Stack gap="sm">
        <Text size="sm" weight="semibold" tone="muted">
          {t('content.title')}
        </Text>
        <List>
          {SYNCED_CONTENT.map((item) => (
            <ListItem
              key={item.key}
              icon={item.icon}
              title={t(`content.${item.key}`)}
              description={t(`content.${item.key}Description`)}
            />
          ))}
        </List>
      </Stack>

      <Surface tone="secondary" padding="lg">
        <Row gap="md" align="start">
          <Icon name="info" tone="muted" />
          <Stack gap="xs" style={{ flex: 1 }}>
            <Text weight="semibold">{t('privacy.title')}</Text>
            <Text size="sm" tone="muted">
              {t('privacy.body')}
            </Text>
          </Stack>
        </Row>
      </Surface>

      {account ? (
        <Button
          variant="danger"
          disabled={!idle}
          loading={operation === 'disconnect'}
          accessibilityLabel={t('account.disconnectLabel', { email: account.email })}
          onPress={() => void disconnect()}>
          {t('account.disconnect')}
        </Button>
      ) : null}
    </ScrollArea>
  );
}
