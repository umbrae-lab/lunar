import type { GoogleDriveAPI, GoogleDriveConnection } from '@umbrae-labs/lunar-plugin-sdk';
import type { SyncStorageDriver } from '../domain/sync-types';
import { GoogleDriveSyncDriver } from '../providers/google-drive-driver';

const TOKEN_REUSE_MS = 15 * 60_000;
const ABOUT = 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)';

export interface GoogleDriveAccount extends GoogleDriveConnection {
  readonly permissionId: string;
}

interface GoogleDriveSessionOptions {
  readonly authorize: (email: string | null, interactive: boolean) => Promise<string | null>;
  readonly clearToken: (token: string) => Promise<void>;
  readonly revoke: (email: string) => Promise<void>;
  readonly readAccount: () => Promise<GoogleDriveAccount | undefined>;
  readonly saveAccount: (account: GoogleDriveAccount | undefined) => Promise<void>;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly lifetime: AbortSignal;
}

interface Access {
  readonly value: string;
  readonly expiresAt: number;
}

export class GoogleDriveSession implements GoogleDriveAPI {
  readonly storage: SyncStorageDriver;
  private access?: Access;
  private refreshing?: Promise<Access>;
  private changing = false;
  private transfers = new AbortController();

  constructor(private readonly options: GoogleDriveSessionOptions) {
    const driver = new GoogleDriveSyncDriver((url, init) => this.request(url, init));
    this.storage = {
      testConnection: (signal) => this.transfer(signal, (active) => driver.testConnection(active)),
      stat: (path, signal) => this.transfer(signal, (active) => driver.stat(path, active)),
      list: (prefix, signal) => this.transfer(signal, (active) => driver.list(prefix, active)),
      get: (path, options) => this.transfer(options?.signal, (signal) => driver.get(path, { ...options, signal })),
      put: (path, data, options) =>
        this.transfer(options?.signal, (signal) => driver.put(path, data, { ...options, signal })),
      delete: (path, signal) => this.transfer(signal, (active) => driver.delete(path, active)),
    };
  }

  async getConnection(): Promise<GoogleDriveConnection | undefined> {
    this.assertLive();
    const account = await this.options.readAccount();
    this.assertLive();
    return account && { email: account.email };
  }

  async connect(): Promise<GoogleDriveConnection | undefined> {
    return this.changeConnection(async () => {
      const previous = await this.options.readAccount();
      this.assertLive();
      const token = await this.options.authorize(previous?.email ?? null, true);
      this.assertLive();
      if (!token) return undefined;
      const account = await this.identify(token);
      this.assertLive();
      if (previous && account.permissionId !== previous.permissionId) {
        throw new Error('Google Drive returned a different account. Disconnect the previous account first.');
      }
      await this.options.saveAccount(account);
      this.access = this.makeAccess(token);
      return { email: account.email };
    });
  }

  async disconnect(): Promise<void> {
    await this.changeConnection(async () => {
      const account = await this.options.readAccount();
      this.assertLive();
      if (!account) return;
      await this.options.revoke(account.email);
      await this.options.saveAccount(undefined);
    });
  }

  private async changeConnection<T>(operation: () => Promise<T>): Promise<T> {
    this.assertLive();
    if (this.changing) throw new Error('A Google Drive connection change is already in progress.');
    this.changing = true;
    this.transfers.abort();
    this.access = undefined;
    try {
      // A silent refresh started before this change has to finish without publishing its result.
      await this.refreshing?.catch(() => undefined);
      return await operation();
    } finally {
      this.transfers = new AbortController();
      this.changing = false;
    }
  }

  private async transfer<T>(
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.changing) throw new Error('Wait for the Google Drive connection change to finish.');
    const controller = new AbortController();
    const sources = [this.options.lifetime, this.transfers.signal, signal];
    const abort = () => controller.abort();
    for (const source of sources) {
      if (source?.aborted) abort();
      else source?.addEventListener('abort', abort);
    }
    try {
      assertNotAborted(controller.signal);
      const result = await operation(controller.signal);
      assertNotAborted(controller.signal);
      return result;
    } finally {
      for (const source of sources) source?.removeEventListener('abort', abort);
    }
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    let access = await this.getAccess();
    assertNotAborted(init.signal);
    let response = await this.fetchAuthorized(url, init, access.value);
    if (response.status === 401) {
      if (response.body) void response.body.cancel().catch(() => undefined);
      access = await this.getAccess(access);
      assertNotAborted(init.signal);
      response = await this.fetchAuthorized(url, init, access.value);
    }
    return response;
  }

  private async getAccess(rejected?: Access): Promise<Access> {
    this.assertLive();
    if (this.changing) throw new Error('Wait for the Google Drive connection change to finish.');
    if (this.access && this.access !== rejected && this.access.expiresAt > Date.now()) return this.access;
    if (this.refreshing) return this.refreshing;
    const refreshing = this.refresh(rejected);
    this.refreshing = refreshing;
    try {
      const access = await refreshing;
      if (!this.changing) this.access = access;
      return access;
    } finally {
      if (this.refreshing === refreshing) this.refreshing = undefined;
    }
  }

  private async refresh(rejected?: Access): Promise<Access> {
    const previous = await this.options.readAccount();
    if (!previous) throw new Error('Connect Google Drive in the plugin before syncing.');
    if (rejected) await this.options.clearToken(rejected.value);
    this.assertLive();
    const token = await this.options.authorize(previous.email, false);
    this.assertLive();
    if (!token) throw new Error('Reconnect Google Drive in the plugin to continue syncing.');
    const account = await this.transfer(undefined, (signal) => this.identify(token, signal));
    if (account.permissionId !== previous.permissionId) {
      throw new Error('Google Drive returned a different account. Reconnect in the plugin.');
    }
    return this.makeAccess(token);
  }

  private async identify(token: string, signal = this.options.lifetime): Promise<GoogleDriveAccount> {
    const response = await this.fetchAuthorized(ABOUT, { signal }, token);
    if (!response.ok) {
      if (response.body) void response.body.cancel().catch(() => undefined);
      throw new Error(`Google Drive could not verify the account (HTTP ${response.status}).`);
    }
    const result = (await response.json()) as { user?: { emailAddress?: string; permissionId?: string } };
    const email = result.user?.emailAddress;
    const permissionId = result.user?.permissionId;
    if (typeof email !== 'string' || !email || typeof permissionId !== 'string' || !permissionId) {
      throw new Error('Google Drive did not return an account identity.');
    }
    return { email, permissionId };
  }

  private fetchAuthorized(url: string, init: RequestInit, token: string): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return this.options.fetch(url, { ...init, headers, redirect: 'error' });
  }

  private makeAccess(value: string): Access {
    return { value, expiresAt: Date.now() + TOKEN_REUSE_MS };
  }

  private assertLive(): void {
    assertNotAborted(this.options.lifetime);
  }
}

function assertNotAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new Error('The Google Drive operation was cancelled.');
}
