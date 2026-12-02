import { useEffect, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';

import { useSyncStore } from '@/stores';
import { getSyncRuntime } from '../runtime/sync-runtime';

/** Triggers debounced background cloud sync on launch and when returning to the foreground. */
export function SyncRuntimeProvider({ children }: PropsWithChildren) {
  const enabled = useSyncStore((state) => state.enabled);
  const autoSync = useSyncStore((state) => state.autoSync);

  useEffect(() => {
    if (!enabled || !autoSync) return undefined;
    const runtime = getSyncRuntime();
    runtime.scheduleAutoSync(1_500);

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        runtime.scheduleAutoSync(1_500);
      }
    });
    return () => {
      subscription.remove();
    };
  }, [enabled, autoSync]);

  return children;
}
