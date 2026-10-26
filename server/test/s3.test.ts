import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { EMPTY_SHA256, s3ConfigFromEnv, s3PhotoStorage, signV4 } from '../src/services/s3';

const key = (n: number) => `${n.toString(16).padStart(32, '0')}.jpg`;

describe('AWS Signature Version 4', () => {
  it('matches the AWS test suite (get-vanilla)', () => {
    const auth = signV4({
      method: 'GET',
      url: new URL('https://example.amazonaws.com/'),
      headers: { host: 'example.amazonaws.com', 'x-amz-date': '20150830T123600Z' },
      payloadHash: EMPTY_SHA256,
      region: 'us-east-1',
      service: 'service',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    });
    assert.equal(
      auth,
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, ' +
        'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
  });

  it('matches the S3 documentation example (GET object with a range)', () => {
    const auth = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        host: 'examplebucket.s3.amazonaws.com',
        range: 'bytes=0-9',
        'x-amz-content-sha256': EMPTY_SHA256,
        'x-amz-date': '20130524T000000Z',
      },
      payloadHash: EMPTY_SHA256,
      region: 'us-east-1',
      service: 's3',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    });
    assert.match(auth, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, /);
    assert.match(auth, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  });
});

/** An S3 bucket in memory that answers like R2 (path-style), and checks every request is signed. */
function fakeS3({ pageSize = 1000 } = {}) {
  const objects = new Map<string, { data: Uint8Array; type: string; modified: string }>();
  const requests: { method: string; url: URL; headers: Headers }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    requests.push({ method, url, headers });
    assert.match(headers.get('authorization') ?? '', /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request, /);
    const body = init?.body ? new Uint8Array(init.body as Uint8Array) : new Uint8Array();
    assert.equal(headers.get('x-amz-content-sha256'), createHash('sha256').update(body).digest('hex'));
    const [, bucket, ...rest] = url.pathname.split('/');
    assert.equal(bucket, 'photos-bucket');
    const objectKey = rest.map(decodeURIComponent).join('/');
    if (method === 'PUT') {
      objects.set(objectKey, { data: body, type: headers.get('content-type')!, modified: new Date().toISOString() });
      return new Response(null, { status: 200 });
    }
    if (method === 'DELETE') {
      objects.delete(objectKey);
      return new Response(null, { status: 204 });
    }
    if (objectKey) {
      const o = objects.get(objectKey);
      if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      return new Response(o.data as Uint8Array<ArrayBuffer>, {
        headers: { 'content-type': o.type, 'content-length': String(o.data.byteLength) },
      });
    }
    // ListObjectsV2
    const prefix = url.searchParams.get('prefix') ?? '';
    const start = Number(url.searchParams.get('continuation-token') ?? 0);
    const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const page = keys.slice(start, start + pageSize);
    const truncated = start + pageSize < keys.length;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${page
      .map((k) => `<Contents><Key>${k}</Key><LastModified>${objects.get(k)!.modified}</LastModified><Size>1</Size></Contents>`)
      .join('')}<IsTruncated>${truncated}</IsTruncated>${
      truncated ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : ''
    }</ListBucketResult>`;
    return new Response(xml, { headers: { 'content-type': 'application/xml' } });
  };
  return { objects, requests, fetch: fetch as typeof globalThis.fetch };
}

const config = {
  endpoint: 'https://account.r2.cloudflarestorage.com',
  bucket: 'photos-bucket',
  region: 'auto',
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET',
};

describe('S3 photo storage', () => {
  it('saves, reads, lists and deletes photos under photos/ in the bucket', async () => {
    const s3 = fakeS3();
    const storage = s3PhotoStorage(config, { fetch: s3.fetch });
    await storage.save(key(1), new Uint8Array([1, 2, 3]), 'image/jpeg');
    assert.deepEqual([...s3.objects.keys()], [`photos/${key(1)}`]);
    assert.equal(s3.objects.get(`photos/${key(1)}`)!.type, 'image/jpeg');
    assert.equal(s3.requests[0].url.href, `https://account.r2.cloudflarestorage.com/photos-bucket/photos/${key(1)}`);

    const photo = await storage.read(key(1));
    assert.equal(photo?.size, 3);
    assert.deepEqual(new Uint8Array(await new Response(photo!.body).arrayBuffer()), new Uint8Array([1, 2, 3]));
    assert.equal(await storage.read(key(2)), null);

    const listed = [];
    for await (const f of storage.list()) listed.push(f.key);
    assert.deepEqual(listed, [key(1)]);

    await storage.delete(key(1));
    await storage.delete(key(1));
    assert.equal(s3.objects.size, 0);
  });

  it('lists every page and ignores other objects in the bucket', async () => {
    const s3 = fakeS3({ pageSize: 2 });
    const storage = s3PhotoStorage(config, { fetch: s3.fetch });
    for (let i = 1; i <= 5; i++) await storage.save(key(i), new Uint8Array([i]), 'image/jpeg');
    s3.objects.set('havaqarar.db/generations/x', { data: new Uint8Array(), type: '', modified: new Date().toISOString() });
    s3.objects.set('photos/notes.txt', { data: new Uint8Array(), type: '', modified: new Date().toISOString() });
    const listed = [];
    for await (const f of storage.list()) listed.push(f.key);
    assert.deepEqual(listed, [1, 2, 3, 4, 5].map(key));
    const lists = s3.requests.filter((r) => r.url.searchParams.get('list-type') === '2');
    assert.ok(lists.length >= 3);
    assert.ok(lists.every((r) => r.url.searchParams.get('prefix') === 'photos/'));
  });

  it('refuses keys that are not photo keys and reports provider errors', async () => {
    const storage = s3PhotoStorage(config, {
      fetch: (async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })) as typeof fetch,
    });
    await assert.rejects(storage.save('../x.jpg', new Uint8Array(), 'image/jpeg'), /Not a photo key/);
    await assert.rejects(storage.save(key(1), new Uint8Array(), 'image/jpeg'), /S3 put failed: HTTP 403 AccessDenied/);
    await assert.rejects(storage.read(key(1)), /S3 get failed: HTTP 403/);
  });

  it('reads its settings from the environment', () => {
    assert.equal(s3ConfigFromEnv({}), null);
    assert.deepEqual(
      s3ConfigFromEnv({
        PHOTOS_S3_BUCKET: 'b',
        PHOTOS_S3_ENDPOINT: 'https://x.r2.cloudflarestorage.com',
        PHOTOS_S3_ACCESS_KEY_ID: 'id',
        PHOTOS_S3_SECRET_ACCESS_KEY: 'secret',
      }),
      { bucket: 'b', endpoint: 'https://x.r2.cloudflarestorage.com', region: 'auto', accessKeyId: 'id', secretAccessKey: 'secret' },
    );
    assert.throws(() => s3ConfigFromEnv({ PHOTOS_S3_BUCKET: 'b' }), /PHOTOS_S3_ENDPOINT, PHOTOS_S3_ACCESS_KEY_ID/);
  });
});
