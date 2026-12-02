import type { ExternalSyncProviderRegistration } from '../domain/sync-types';

/**
 * Extension-point registry for external (plugin-contributed) cloud sync providers.
 * `features/sync` defines and owns this registry; `features/plugins` populates it
 * at the application boundary so `features/sync` never depends on `features/plugins`.
 */
export class SyncProviderRegistry {
  private readonly providers = new Map<string, ExternalSyncProviderRegistration>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly ExternalSyncProviderRegistration[] = [];

  register(provider: ExternalSyncProviderRegistration): () => void {
    this.providers.set(provider.id, provider);
    this.emit();
    return () => {
      if (this.providers.get(provider.id) === provider) {
        this.providers.delete(provider.id);
        this.emit();
      }
    };
  }

  replaceAll(providers: readonly ExternalSyncProviderRegistration[]): void {
    if (
      providers.length === this.snapshot.length &&
      providers.every((provider, index) => {
        const current = this.snapshot[index];
        return (
          current !== undefined &&
          current.id === provider.id &&
          current.title === provider.title &&
          current.description === provider.description &&
          current.icon === provider.icon &&
          Boolean(current.account) === Boolean(provider.account) &&
          current.account?.pageId === provider.account?.pageId
        );
      })
    ) {
      return;
    }
    this.providers.clear();
    for (const provider of providers) {
      this.providers.set(provider.id, provider);
    }
    this.emit();
  }

  list(): readonly ExternalSyncProviderRegistration[] {
    return this.snapshot;
  }

  get(id: string): ExternalSyncProviderRegistration | undefined {
    return this.providers.get(id);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    this.snapshot = [...this.providers.values()];
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const syncProviderRegistry = new SyncProviderRegistry();
