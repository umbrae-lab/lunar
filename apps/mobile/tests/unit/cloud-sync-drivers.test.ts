import { describe, expect, it, vi } from 'vitest';

import {
  S3SyncDriver,
  parseS3ListObjectsV2,
  signAwsV4Headers,
} from '../../src/features/sync/providers/s3-driver';
import {
  WebDavSyncDriver,
  parseWebDavPropfind,
} from '../../src/features/sync/providers/webdav-driver';
import { sha256Hex, utf8Encode } from '../../src/features/sync/services/sync-crypto';

describe('WebDAV sync driver', () => {
  it('parses PROPFIND XML across DAV namespace variants', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/lunar-sync/sessions/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/dav/lunar-sync/sessions/dev1/2026-12.json</D:href>
          <D:propstat>
            <D:prop>
              <D:resourcetype/>
              <D:getcontentlength>421</D:getcontentlength>
              <D:getetag>&quot;etag-123&quot;</D:getetag>
              <D:getlastmodified>Tue, 01 Dec 2026 10:00:00 GMT</D:getlastmodified>
            </D:prop>
          </D:propstat>
        </D:response>
      </D:multistatus>`;

    const entries = parseWebDavPropfind(xml, '/dav/lunar-sync/');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ path: 'sessions', isCollection: true });
    expect(entries[1]).toMatchObject({
      path: 'sessions/dev1/2026-12.json',
      isCollection: false,
      size: 421,
      etag: 'etag-123',
    });
  });

  it('sends Basic Auth, creates parent folders via MKCOL, and writes bytes with PUT', async () => {
    const calls: { method: string; url: string; auth?: string }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({ method: init?.method ?? 'GET', url: String(input), auth: headers?.Authorization });
      if (init?.method === 'MKCOL') return new Response(null, { status: 201 });
      if (init?.method === 'PUT') return new Response(null, { status: 201, headers: { etag: '"abc"' } });
      return new Response(null, { status: 404 });
    });

    const driver = new WebDavSyncDriver({
      url: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      rootPath: '/lunar-sync',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await driver.put('books/b1/state.json', utf8Encode('{"ok":true}'), {
      contentType: 'application/json',
    });

    expect(result.etag).toBe('abc');
    expect(calls.every((call) => call.auth === 'Basic YWxpY2U6c2VjcmV0')).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'MKCOL https://dav.example.com/dav/lunar-sync/',
      'MKCOL https://dav.example.com/dav/lunar-sync/books/',
      'MKCOL https://dav.example.com/dav/lunar-sync/books/b1/',
      'PUT https://dav.example.com/dav/lunar-sync/books/b1/state.json',
    ]);
  });
});

describe('S3 sync driver', () => {
  it('computes deterministic AWS Signature V4 headers matching the reference test vector', () => {
    // Reference vector based on AWS SigV4 GetObject specification
    const headers = signAwsV4Headers({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      canonicalUri: '/test.txt',
      canonicalQuery: '',
      region: 'us-east-1',
      service: 's3',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      payloadHash: sha256Hex(''),
      extraHeaders: { range: 'bytes=0-9' },
      date: new Date('2013-05-24T00:00:00Z'),
    });

    expect(headers['x-amz-date']).toBe('20130524T000000Z');
    expect(headers.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('parses ListObjectsV2 XML and strips the configured prefix', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>tok-2</NextContinuationToken>
        <Contents>
          <Key>lunar-sync/sessions/dev1/2026-12.json</Key>
          <LastModified>2026-12-01T12:00:00.000Z</LastModified>
          <ETag>&quot;e1&quot;</ETag>
          <Size>128</Size>
        </Contents>
      </ListBucketResult>`;

    const page = parseS3ListObjectsV2(xml, 'lunar-sync');
    expect(page.isTruncated).toBe(true);
    expect(page.nextContinuationToken).toBe('tok-2');
    expect(page.files).toEqual([
      {
        path: 'sessions/dev1/2026-12.json',
        size: 128,
        etag: 'e1',
        lastModified: Date.parse('2026-12-01T12:00:00.000Z'),
      },
    ]);
  });

  it('supports path-style PUT and virtual-host-style GET requests', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      if (init?.method === 'PUT') return new Response(null, { status: 200, headers: { etag: '"s3-etag"' } });
      return new Response(utf8Encode('hello'), { status: 200 });
    });

    const pathStyle = new S3SyncDriver({
      endpoint: 'https://minio.local:9000',
      region: 'us-east-1',
      bucket: 'books',
      prefix: 'lunar-sync',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      forcePathStyle: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => new Date('2026-12-01T00:00:00Z'),
    });
    const put = await pathStyle.put('meta.json', utf8Encode('{}'));
    expect(put.etag).toBe('s3-etag');

    const virtualHost = new S3SyncDriver({
      endpoint: 'https://s3.amazonaws.com',
      region: 'us-east-1',
      bucket: 'my-bucket',
      prefix: 'lunar',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      forcePathStyle: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => new Date('2026-12-01T00:00:00Z'),
    });
    const bytes = await virtualHost.get('meta.json');
    expect(bytes).toEqual(utf8Encode('hello'));

    expect(requestedUrls).toEqual([
      'PUT https://minio.local:9000/books/lunar-sync/meta.json',
      'GET https://my-bucket.s3.amazonaws.com/lunar/meta.json',
    ]);
  });
});
