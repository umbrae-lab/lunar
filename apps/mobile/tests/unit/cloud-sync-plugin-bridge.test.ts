import { describe, expect, it, vi } from 'vitest';

import { SyncProviderRegistry } from '../../src/features/sync/services/sync-provider-registry';
import { createTestHost, flush, manifest, plugin } from './plugin-test-support';

describe('plugin sync provider bridge', () => {
  it('lists declared sync providers, lazily activates the plugin on resolve, and invalidates after disable', async () => {
    const code = `
      const { definePlugin } = require('@umbrae-labs/lunar-plugin-sdk');
      const store = new Map();
      module.exports = definePlugin({
        activate(ctx) {
          ctx.subscriptions.push(
            ctx.sync.registerProvider('custom-cloud', {
              async testConnection() { return { ok: true, message: 'pong' }; },
              async stat(path) {
                const value = store.get(path);
                return value ? { path, size: value.byteLength } : undefined;
              },
              async list() {
                return [...store.entries()].map(([path, value]) => ({ path, size: value.byteLength }));
              },
              async get(path) { return store.get(path); },
              async put(path, data) { store.set(path, new Uint8Array(data)); return { etag: 'e1' }; },
              async delete(path) { store.delete(path); },
            }),
          );
        },
      });
    `;

    const installed = plugin(code, {
      manifest: manifest({
        id: 'org.example.custom-sync',
        permissions: [{ name: 'sync.provider', reason: 'Provide custom cloud storage' }],
        contributes: {
          syncProviders: [
            {
              id: 'custom-cloud',
              title: 'My Custom Cloud',
              description: 'Custom sync storage plugin',
              icon: 'cloud',
            },
          ],
        },
      }),
    });

    const { host } = createTestHost();
    host.setPlugins([{ plugin: installed, enabled: true }]);

    const listed = host.listSyncProviders();
    expect(listed).toEqual([
      {
        id: 'plugin:org.example.custom-sync:custom-cloud',
        pluginId: 'org.example.custom-sync',
        localProviderId: 'custom-cloud',
        title: 'My Custom Cloud',
        description: 'Custom sync storage plugin',
        icon: 'cloud',
      },
    ]);

    const driver = await host.resolveSyncProvider('org.example.custom-sync', 'custom-cloud');
    expect(await driver.testConnection()).toEqual({ ok: true, message: 'pong' });
    const putResult = await driver.put('meta.json', new Uint8Array([1, 2, 3]));
    expect(putResult).toEqual({ etag: 'e1' });
    expect(await driver.get('meta.json')).toEqual(new Uint8Array([1, 2, 3]));

    // Disabling the plugin removes it from listed providers and ends its active driver generation.
    host.setPlugins([{ plugin: installed, enabled: false }]);
    await flush();
    expect(host.listSyncProviders()).toEqual([]);
    expect(() => driver.testConnection()).toThrow(/stopped/);
  });

  it('keeps SyncProviderRegistry snapshots referentially stable when replaceAll receives unchanged entries', () => {
    const registry = new SyncProviderRegistry();
    const listener = vi.fn();
    registry.subscribe(listener);

    const first = registry.list();
    expect(registry.list()).toBe(first);

    registry.replaceAll([]);
    expect(listener).not.toHaveBeenCalled();
    expect(registry.list()).toBe(first);

    const registration = {
      id: 'plugin:org.example.custom-sync:custom-cloud',
      pluginId: 'org.example.custom-sync',
      localProviderId: 'custom-cloud',
      title: 'Custom Cloud',
      resolveDriver: async () => {
        throw new Error('unused');
      },
    };
    registry.replaceAll([registration]);
    const second = registry.list();
    expect(listener).toHaveBeenCalledTimes(1);

    registry.replaceAll([{ ...registration }]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.list()).toBe(second);

    // Gaining an account page is a visible change for the cloud sync screen.
    const account = { read: async () => ({ state: 'disconnected' as const }), pageId: 'main' };
    registry.replaceAll([{ ...registration, account }]);
    expect(listener).toHaveBeenCalledTimes(2);
    registry.replaceAll([{ ...registration, account: { ...account } }]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('calls a driver factory once for each resolution and preserves that driver for the run', async () => {
    const code = `
      const { definePlugin } = require('@umbrae-labs/lunar-plugin-sdk');
      let runs = 0;
      module.exports = definePlugin({
        activate(ctx) {
          ctx.sync.registerProvider('account', () => {
            const message = String(++runs);
            return {
              async testConnection() { return { ok: true, message }; },
              async stat() {},
              async list() { return []; },
              async get() {},
              async put() { return {}; },
              async delete() {},
            };
          });
        },
      });
    `;
    const id = 'org.example.account-sync';
    const installed = plugin(code, {
      manifest: manifest({
        id,
        permissions: [{ name: 'sync.provider', reason: 'Provide an account sync backend' }],
        contributes: {
          slots: { 'app.route': [{ id: 'account', title: 'Account' }] },
          syncProviders: [{ id: 'account', title: 'Account' }],
        },
      }),
    });
    const { host } = createTestHost();
    host.setPlugins([{ plugin: installed, enabled: true }]);
    expect(host.listSyncProviders()).toEqual([
      { id: `plugin:${id}:account`, pluginId: id, localProviderId: 'account', title: 'Account', pageId: 'account' },
    ]);

    const firstRun = await host.resolveSyncProvider(id, 'account');
    const secondRun = await host.resolveSyncProvider(id, 'account');
    expect(await firstRun.testConnection()).toEqual({ ok: true, message: '1' });
    expect(await secondRun.testConnection()).toEqual({ ok: true, message: '2' });
    expect(await firstRun.testConnection()).toEqual({ ok: true, message: '1' });
  });

  it('opens cloud sync settings only for declared providers', async () => {
    const code = `
      const { definePlugin } = require('@umbrae-labs/lunar-plugin-sdk');
      module.exports = definePlugin({ activate(ctx) { globalThis.__syncCtx = ctx; } });
    `;
    const id = 'org.example.open-sync';
    const installed = plugin(code, {
      manifest: manifest({
        id,
        permissions: [{ name: 'sync.provider', reason: 'Provide an account sync backend' }],
        contributes: { syncProviders: [{ id: 'drive', title: 'Drive' }] },
      }),
    });
    const { host, deps } = createTestHost();
    host.setPlugins([{ plugin: installed, enabled: true }]);
    await host.ensureActive(id);
    const ctx = (globalThis as { __syncCtx?: { sync: { openSettings(id: string): void } } }).__syncCtx!;

    ctx.sync.openSettings('drive');
    expect(deps.ui.openSyncSettings).toHaveBeenCalledWith(`plugin:${id}:drive`);
    expect(() => ctx.sync.openSettings('other')).toThrow(/not declared/);
    expect(deps.ui.openSyncSettings).toHaveBeenCalledTimes(1);
  });
});
