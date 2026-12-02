import { describe, expect, it, vi } from 'vitest';

import { GoogleDriveSyncDriver } from '../../src/features/sync/providers/google-drive-driver';
import { GoogleDriveSession, type GoogleDriveAccount } from '../../src/features/sync/services/google-drive-session';

const account = { email: 'reader@example.test', permissionId: 'reader-id' };

function file(id: string, path: string, modifiedTime = '2026-11-27T08:00:00Z') {
  return { id, name: `lunar-sync-v1/${path}`, size: '2', modifiedTime };
}

describe('Google Drive storage driver', () => {
  it('paginates app data files and chooses the most recent object for duplicate names', async () => {
    const request = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({
          files: [file('old', 'catalog/one.json'), file('unrelated', 'catalogs/two.json')],
          nextPageToken: 'next',
        }),
      )
      .mockResolvedValueOnce(Response.json({ files: [file('new', 'catalog/one.json', '2026-12-02T09:00:00Z')] }));
    const driver = new GoogleDriveSyncDriver(request);
    expect(await driver.list('catalog')).toEqual([
      { path: 'catalog/one.json', size: 2, lastModified: Date.parse('2026-12-02T09:00:00Z') },
    ]);
    const urls = request.mock.calls.map(([url]) => new URL(url));
    expect(urls[0]?.searchParams.get('spaces')).toBe('appDataFolder');
    expect(urls[0]?.searchParams.get('q')).toBe("trashed = false and name contains 'lunar-sync-v1/catalog/'");
    expect(urls[1]?.searchParams.get('pageToken')).toBe('next');
  });

  it('writes a new small file with app data metadata and updates the selected ID conditionally', async () => {
    const request = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ files: [] }))
      .mockResolvedValueOnce(Response.json(file('first', "notes/reader's.json"), { headers: { etag: '"one"' } }))
      .mockResolvedValueOnce(Response.json({ files: [file('first', "notes/reader's.json")] }))
      .mockResolvedValueOnce(Response.json({}, { headers: { etag: '"two"' } }));
    const driver = new GoogleDriveSyncDriver(request);
    const bytes = Uint8Array.from([10, 11]);
    expect(await driver.put("notes/reader's.json", bytes)).toEqual({ etag: '"one"' });
    expect(await driver.put("notes/reader's.json", bytes, { ifMatch: '"one"' })).toEqual({ etag: '"two"' });
    expect(new URL(request.mock.calls[0]![0]).searchParams.get('q')).toContain("reader\\'s.json");
    const create = request.mock.calls[1]![1];
    expect(new Headers(create.headers).get('content-type')).toMatch(/^multipart\/related/);
    expect(new TextDecoder().decode(create.body as ArrayBuffer)).toContain('"parents":["appDataFolder"]');
    const [updateUrl, update] = request.mock.calls[3]!;
    expect(new URL(updateUrl).pathname).toBe('/upload/drive/v3/files/first');
    expect(update.method).toBe('PATCH');
    expect(new Headers(update.headers).get('if-match')).toBe('"one"');
  });

  it('uploads large books in an authenticated Drive session and refuses a foreign upload URL', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024 + 1);
    const sessionUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=s1';
    const request = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ files: [] }))
      .mockResolvedValueOnce(new Response(null, { headers: { location: sessionUrl } }))
      .mockResolvedValueOnce(Response.json({ id: 'new-book' }))
      .mockResolvedValueOnce(Response.json({ files: [] }))
      .mockResolvedValueOnce(
        new Response(null, { headers: { location: sessionUrl.replace('www.googleapis.com', 'example.test') } }),
      );
    const driver = new GoogleDriveSyncDriver(request);
    await driver.put('books/first.epub', bytes);
    const [startUrl, start] = request.mock.calls[1]!;
    const [uploadUrl, upload] = request.mock.calls[2]!;
    expect(new URL(startUrl).searchParams.get('uploadType')).toBe('resumable');
    expect(new Headers(start.headers).get('x-upload-content-length')).toBe(String(bytes.byteLength));
    expect(uploadUrl).toBe(sessionUrl);
    expect(upload.method).toBe('PUT');
    expect((upload.body as ArrayBuffer).byteLength).toBe(bytes.byteLength);
    await expect(driver.put('books/second.epub', bytes)).rejects.toThrow('valid upload session');
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('downloads binary content and removes all copies of the requested object', async () => {
    const copies = [file('second', 'book.epub'), file('first', 'book.epub')];
    const request = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ files: copies }))
      .mockResolvedValueOnce(new Response(Uint8Array.from([9, 10])))
      .mockResolvedValueOnce(Response.json({ files: copies }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const driver = new GoogleDriveSyncDriver(request);
    const progress = vi.fn();
    expect(await driver.get('book.epub', { onProgress: progress })).toEqual(Uint8Array.from([9, 10]));
    expect(progress).toHaveBeenCalledWith(2, 2);
    expect(new URL(request.mock.calls[1]![0]).searchParams.get('alt')).toBe('media');
    await driver.delete('book.epub');
    expect(request.mock.calls.slice(-2).map(([url, init]) => [new URL(url).pathname, init.method])).toEqual([
      ['/drive/v3/files/first', 'DELETE'],
      ['/drive/v3/files/second', 'DELETE'],
    ]);
  });
});

describe('Google Drive authorization session', () => {
  const about = (user = account) =>
    Response.json({ user: { emailAddress: user.email, permissionId: user.permissionId } });

  function setup(initial?: GoogleDriveAccount) {
    let saved = initial;
    const lifetime = new AbortController();
    const authorize = vi.fn<(email: string | null, interactive: boolean) => Promise<string | null>>();
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const clearToken = vi.fn(async () => undefined);
    const revoke = vi.fn(async () => undefined);
    const session = new GoogleDriveSession({
      authorize,
      clearToken,
      revoke,
      readAccount: async () => saved,
      async saveAccount(account) {
        saved = account;
      },
      fetch,
      lifetime: lifetime.signal,
    });
    return { session, lifetime, authorize, fetch, clearToken, revoke };
  }

  it('stores only account identity, refreshes silently after HTTP 401, and revokes on disconnect', async () => {
    const { session, authorize, fetch, clearToken, revoke } = setup();
    authorize.mockResolvedValueOnce('first-token').mockResolvedValueOnce('fresh-token');
    fetch
      .mockResolvedValueOnce(about())
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(about())
      .mockResolvedValueOnce(Response.json({ files: [] }));
    expect(await session.connect()).toEqual({ email: account.email });
    expect(await session.getConnection()).toEqual({ email: account.email });
    expect(await session.storage.testConnection()).toEqual({ ok: true });
    expect(authorize.mock.calls).toEqual([
      [null, true],
      [account.email, false],
    ]);
    expect(clearToken).toHaveBeenCalledWith('first-token');
    expect(new Headers(fetch.mock.calls[3]![1].headers).get('authorization')).toBe('Bearer fresh-token');
    expect(fetch.mock.calls.every(([, options]) => options.redirect === 'error')).toBe(true);
    await session.disconnect();
    expect(revoke).toHaveBeenCalledWith(account.email);
    expect(await session.getConnection()).toBeUndefined();
  });

  it('refuses silent authorization that belongs to another account', async () => {
    const { session, authorize, fetch } = setup(account);
    authorize.mockResolvedValue('other-token');
    fetch.mockResolvedValueOnce(about({ ...account, permissionId: 'different' }));
    await expect(session.storage.list('')).rejects.toThrow('different account');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URL(fetch.mock.calls[0]![0]).pathname).toBe('/drive/v3/about');
    expect(await session.getConnection()).toEqual({ email: account.email, needsReconnect: true });
  });

  it('flags a revoked account until the user connects again', async () => {
    const { session, authorize, fetch } = setup(account);
    authorize.mockResolvedValueOnce(null);
    await expect(session.storage.list('')).rejects.toThrow('Reconnect Google Drive');
    expect(await session.getConnection()).toEqual({ email: account.email, needsReconnect: true });

    authorize.mockResolvedValueOnce('fresh-token');
    fetch.mockResolvedValueOnce(about());
    expect(await session.connect()).toEqual({ email: account.email });
    expect(authorize).toHaveBeenLastCalledWith(account.email, true);
    expect(await session.getConnection()).toEqual({ email: account.email });
  });

  it('keeps the account linked when Google is temporarily unreachable', async () => {
    const { session, authorize } = setup(account);
    authorize.mockRejectedValueOnce(new Error('DRIVE_AUTH_FAILED'));
    await expect(session.storage.list('')).rejects.toThrow('DRIVE_AUTH_FAILED');
    expect(await session.getConnection()).toEqual({ email: account.email });
  });

  it('does not let an existing sync driver write after switching Google accounts', async () => {
    const { session, authorize, fetch } = setup();
    const second = { email: 'second@example.test', permissionId: 'second-id' };
    authorize.mockResolvedValueOnce('first-token').mockResolvedValueOnce('second-token');
    fetch
      .mockResolvedValueOnce(about())
      .mockResolvedValueOnce(Response.json({ files: [] }))
      .mockResolvedValueOnce(about(second))
      .mockResolvedValueOnce(Response.json({ files: [] }));
    await session.connect();
    const firstRun = session.storage;
    await expect(firstRun.list('')).resolves.toEqual([]);
    await session.disconnect();
    await session.connect();

    await expect(firstRun.put('catalog.json', new Uint8Array([1]))).rejects.toThrow('cancelled');
    expect(fetch).toHaveBeenCalledTimes(3);
    await expect(session.storage.list('')).resolves.toEqual([]);
    expect(new Headers(fetch.mock.calls[3]![1].headers).get('authorization')).toBe('Bearer second-token');
  });

  it.each([true, false])(
    'retries a stale cached token during account verification (interactive=%s)',
    async (interactive) => {
      const { session, authorize, fetch, clearToken } = setup(account);
      authorize.mockResolvedValueOnce('stale-token').mockResolvedValueOnce('valid-token');
      fetch
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(about())
        .mockResolvedValueOnce(Response.json({ files: [] }));
      if (interactive) {
        await expect(session.connect()).resolves.toEqual({ email: account.email });
      } else {
        await expect(session.storage.list('')).resolves.toEqual([]);
      }
      expect(authorize.mock.calls).toEqual([
        [account.email, interactive],
        [account.email, interactive],
      ]);
      expect(clearToken).toHaveBeenCalledExactlyOnceWith('stale-token');
    },
  );

  it('skips network activity for already-aborted work and revokes access to a dead generation', async () => {
    const { session, authorize, fetch, lifetime } = setup(account);
    await expect(session.storage.list('', AbortSignal.abort())).rejects.toThrow('cancelled');
    lifetime.abort();
    await expect(session.connect()).rejects.toThrow('cancelled');
    expect(authorize).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
