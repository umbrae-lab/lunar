import { definePlugin, usePlugin, useT, type GoogleDriveConnection } from '@umbrae-labs/lunar-plugin-sdk';
import { Button, EmptyState, ScrollArea, Spinner, Stack, Surface, Text } from '@umbrae-labs/lunar-plugin-sdk/ui';
import { useEffect, useRef, useState } from 'react';

export default definePlugin({
  activate(ctx) {
    ctx.ui.registerRoute('main', DriveAccountScreen);
    const drive = ctx.services.googleDrive;
    if (drive) ctx.sync.registerProvider('drive', () => drive.storage);
  },
});

function DriveAccountScreen() {
  const ctx = usePlugin();
  const t = useT();
  const drive = ctx.services.googleDrive;
  const mounted = useRef(false);
  const busy = useRef(false);
  const [operation, setOperation] = useState<'load' | 'connect' | 'disconnect'>();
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
          if (mounted.current) {
            setError(t('account.failed'));
            ctx.ui.toast(t('account.failed'), 'danger');
          }
        })
        .finally(() => {
          busy.current = false;
          if (mounted.current) setOperation(undefined);
        });
    }
    return () => {
      mounted.current = false;
    };
  }, [drive, ctx, t]);

  if (!drive) return <EmptyState icon="cloud" title={t('name')} description={t('account.unsupported')} />;

  async function change(kind: 'connect' | 'disconnect') {
    if (!drive || busy.current) return;
    busy.current = true;
    setOperation(kind);
    setError(undefined);
    try {
      if (kind === 'disconnect') {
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
      } else {
        const connection = await drive.connect();
        if (mounted.current && connection) setAccount(connection);
      }
    } catch {
      if (mounted.current) {
        const message = t('account.failed');
        setError(message);
        ctx.ui.toast(message, 'danger');
      }
    } finally {
      busy.current = false;
      if (mounted.current) setOperation(undefined);
    }
  }

  if (operation === 'load') return <Spinner />;

  return (
    <ScrollArea padding="lg" gap="md">
      <Surface padding="lg">
        <Stack gap="sm">
          <Text weight="semibold">
            {account ? t('account.signedIn', { email: account.email }) : t('account.notConnected')}
          </Text>
          {account ? <Text tone="muted">{t('account.nextStep')}</Text> : null}
          {error ? <Text tone="danger">{error}</Text> : null}
          <Button
            disabled={operation !== undefined}
            loading={operation === 'connect'}
            onPress={() => void change('connect')}>
            {t(account ? 'account.reconnect' : 'account.connect')}
          </Button>
          {account ? (
            <Button
              variant="secondary"
              disabled={operation !== undefined}
              loading={operation === 'disconnect'}
              onPress={() => void change('disconnect')}>
              {t('account.disconnect')}
            </Button>
          ) : null}
        </Stack>
      </Surface>
    </ScrollArea>
  );
}
