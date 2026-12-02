import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import type { SyncProviderAccountStatus, SyncProviderDescriptor } from '../domain/sync-types';

export type SyncProviderAccountStatuses = ReadonlyMap<string, SyncProviderAccountStatus>;

/**
 * Reads the account of every provider that signs in, again whenever the screen regains focus
 * (accounts are managed on the plugin's page) or `refreshKey` changes.
 */
export function useSyncProviderAccounts(
  providers: readonly SyncProviderDescriptor[],
  refreshKey?: unknown,
): SyncProviderAccountStatuses {
  const [statuses, setStatuses] = useState<SyncProviderAccountStatuses>(() => new Map());
  const [focusCount, setFocusCount] = useState(0);

  useFocusEffect(useCallback(() => setFocusCount((count) => count + 1), []));

  useEffect(() => {
    let active = true;
    void Promise.all(
      providers.map(async (provider) => {
        const status = await provider.account?.read().catch(() => undefined);
        return [provider.id, status] as const;
      }),
    ).then((entries) => {
      if (!active) return;
      const next = new Map<string, SyncProviderAccountStatus>();
      for (const [id, status] of entries) if (status) next.set(id, status);
      setStatuses(next);
    });
    return () => {
      active = false;
    };
  }, [focusCount, providers, refreshKey]);

  return statuses;
}
