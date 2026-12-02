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
  private readonly driver = new GoogleDriveSyncDriver((url, init) => this.request(url, init));
  private access?: Access;
  private refreshing?: Promise<Access>;
  private changing = false;
  private transfers = new AbortController();

  constructor(private readonly options: GoogleDriveSessionOptions) {}

  get storage(): SyncStorageDriver {
    // A sync run keeps its driver even while it is working with local data.
    // Its next remote operation must still belong to the original account.
    const connection = this.transfers.signal;
    const driver = this.driver;
    return {
      testConnection: (signal) => this.transfer(connection, signal, (active) => driver.testConnection(active)),
      stat: (path, signal) => this.transfer(connection, signal, (active) => driver.stat(path, active)),
      list: (prefix, signal) => this.transfer(connection, signal, (active) => driver.list(prefix, active)),
      get: (path, options) =>
        this.transfer(connection, options?.signal, (signal) => driver.get(path, { ...options, signal })),
      put: (path, data, options) =>
        this.transfer(connection, options?.signal, (signal) => driver.put(path, data, { ...options, signal })),
      delete: (path, signal) => this.transfer(connection, signal, (active) => driver.delete(path, active)),
    };
  }

  async getConnection(): Promise<GoogleDriveConnection | undefined> {
    this.assertLive();
    const account = await this.options.readAccount();
    this.assertLive();
    return account && toConnection(account);
  }

  async connect(): Promise<GoogleDriveConnection | undefined> {
    return this.changeConnection(async () => {
      const previous = await this.options.readAccount();
      const result = await this.authorizeVerified(previous?.email ?? null, true, this.options.lifetime);
      this.assertLive();
      if (!result) return undefined;
      const { account, token } = result;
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
    connection: AbortSignal,
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.changing) throw new Error('Wait for the Google Drive connection change to finish.');
    const controller = new AbortController();
    const sources = [this.options.lifetime, connection, signal];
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
    assertNotAborted(init.signal);
    let access = await this.getAccess();
    assertNotAborted(init.signal);
    let response = await this.fetchAuthorized(url, init, access.value);
    if (response.status === 401) {
      if (response.body) void response.body.cancel().catch(() => undefined);
      assertNotAborted(init.signal);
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
    if (rejected && this.access === rejected) this.access = undefined;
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
    const connection = this.transfers.signal;
    const previous = await this.options.readAccount();
    if (!previous) throw new Error('Connect Google Drive in the plugin before syncing.');
    if (rejected) await this.options.clearToken(rejected.value);
    let result: Awaited<ReturnType<GoogleDriveSession['authorizeVerified']>>;
    try {
      result = await this.transfer(connection, undefined, (signal) =>
        this.authorizeVerified(previous.email, false, signal),
      );
    } catch (error) {
      if (error instanceof AccountVerificationError) await this.markNeedsReconnect(previous, connection);
      throw error;
    }
    if (!result) {
      await this.markNeedsReconnect(previous, connection);
      throw new Error('Reconnect Google Drive in the plugin to continue syncing.');
    }
    const { account, token } = result;
    if (account.permissionId !== previous.permissionId) {
      await this.markNeedsReconnect(previous, connection);
      throw new Error('Google Drive returned a different account. Reconnect in the plugin.');
    }
    if (previous.needsReconnect && this.isCurrent(connection)) {
      await this.options.saveAccount({ email: previous.email, permissionId: previous.permissionId });
    }
    return this.makeAccess(token);
  }

  /** Records that only an interactive `connect()` can restore this account. */
  private async markNeedsReconnect(previous: GoogleDriveAccount, connection: AbortSignal): Promise<void> {
    if (previous.needsReconnect || !this.isCurrent(connection)) return;
    try {
      await this.options.saveAccount({ ...previous, needsReconnect: true });
    } catch {
      // The sync error still reaches the user; the flag is only a hint for the account page.
    }
  }

  private isCurrent(connection: AbortSignal): boolean {
    return !this.changing && !connection.aborted && !this.options.lifetime.aborted;
  }

  private async authorizeVerified(
    email: string | null,
    interactive: boolean,
    signal: AbortSignal,
  ): Promise<{ account: GoogleDriveAccount; token: string } | undefined> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assertNotAborted(signal);
      const token = await this.options.authorize(email, interactive);
      assertNotAborted(signal);
      if (!token) return undefined;

      const account = await this.identify(token, signal);
      assertNotAborted(signal);
      if (account) return { account, token };
      if (attempt === 0) await this.options.clearToken(token);
    }
    throw new AccountVerificationError();
  }

  private async identify(token: string, signal: AbortSignal): Promise<GoogleDriveAccount | undefined> {
    const response = await this.fetchAuthorized(ABOUT, { signal }, token);
    if (!response.ok) {
      if (response.body) void response.body.cancel().catch(() => undefined);
      if (response.status === 401) return undefined;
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

class AccountVerificationError extends Error {
  constructor() {
    super('Google Drive could not verify the account. Reconnect in the plugin.');
  }
}

function toConnection(account: GoogleDriveAccount): GoogleDriveConnection {
  return account.needsReconnect ? { email: account.email, needsReconnect: true } : { email: account.email };
}

function assertNotAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new Error('The Google Drive operation was cancelled.');
}
