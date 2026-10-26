// A small S3 client (put, get, delete, list) signed with AWS Signature Version 4, without the AWS SDK.
// Works with Cloudflare R2, Backblaze B2, Hetzner Object Storage, AWS S3 and other S3-compatible storage.
// Uses path-style addresses (endpoint/bucket/key), which all of them accept.
import { createHash, createHmac } from 'node:crypto';

import { type PhotoStorage, assertPhotoKey, isPhotoKey } from './photoStorage';

export type S3Config = {
  /** e.g. https://<account-id>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  /** "auto" for Cloudflare R2. */
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

type Fetch = typeof fetch;

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
export const EMPTY_SHA256 = sha256('');

/** RFC 3986 encoding as SigV4 wants it: everything but A-Z a-z 0-9 - _ . ~ is %XX. */
export const uriEncode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Signs a request with AWS Signature Version 4 and returns the Authorization header. Every header in `headers`
 * is signed (they must include host and x-amz-date). `payloadHash` is the hex SHA-256 of the body.
 */
export function signV4({
  method,
  url,
  headers,
  payloadHash,
  region,
  service,
  accessKeyId,
  secretAccessKey,
}: {
  method: string;
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
}): string {
  const amzDate = headers['x-amz-date'];
  const day = amzDate.slice(0, 8);
  const lower = Object.entries(headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = lower.map(([k]) => k).join(';');
  // The path is already encoded once in the URL; S3 wants it exactly like that (no second encoding).
  const query = [...url.searchParams]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [
    method,
    url.pathname || '/',
    query,
    lower.map(([k, v]) => `${k}:${v}\n`).join(''),
    signedHeaders,
    payloadHash,
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** 20150830T123600Z */
const amzDateOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

const xmlText = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

export function s3Client(config: S3Config, { fetch: doFetch = fetch, now = () => new Date() } = {}) {
  const base = config.endpoint.replace(/\/$/, '');
  const objectUrl = (key: string) => new URL(`${base}/${uriEncode(config.bucket)}/${key.split('/').map(uriEncode).join('/')}`);

  async function send(method: string, url: URL, body?: Uint8Array, extra: Record<string, string> = {}) {
    const payloadHash = body ? sha256(body) : EMPTY_SHA256;
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-date': amzDateOf(now()),
      'x-amz-content-sha256': payloadHash,
      ...extra,
    };
    headers.authorization = signV4({ method, url, headers, payloadHash, service: 's3', ...config });
    delete headers.host; // fetch sets it itself (and refuses it as a header)
    return doFetch(url, { method, headers, body: body as Uint8Array<ArrayBuffer> | undefined });
  }

  async function fail(what: string, res: Response): Promise<never> {
    const text = await res.text().catch(() => '');
    const code = text.match(/<Code>([^<]*)<\/Code>/)?.[1];
    throw new Error(`S3 ${what} failed: HTTP ${res.status}${code ? ` ${code}` : ''}`);
  }

  return {
    async put(key: string, data: Uint8Array, contentType: string) {
      const res = await send('PUT', objectUrl(key), data, { 'content-type': contentType });
      if (!res.ok) await fail('put', res);
    },
    /** The response (body not read yet), or null when there is no such object. */
    async get(key: string): Promise<Response | null> {
      const res = await send('GET', objectUrl(key));
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) await fail('get', res);
      return res;
    },
    async delete(key: string) {
      const res = await send('DELETE', objectUrl(key));
      if (!res.ok && res.status !== 404) await fail('delete', res);
    },
    /** Every object whose key starts with `prefix`, page by page (ListObjectsV2). */
    async *list(prefix: string): AsyncIterable<{ key: string; modifiedAt: Date }> {
      let token: string | undefined;
      do {
        const url = new URL(`${base}/${uriEncode(config.bucket)}`);
        url.searchParams.set('list-type', '2');
        url.searchParams.set('prefix', prefix);
        if (token) url.searchParams.set('continuation-token', token);
        const res = await send('GET', url);
        if (!res.ok) await fail('list', res);
        const xml = await res.text();
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = item.match(/<Key>([^<]*)<\/Key>/)?.[1];
          const modified = item.match(/<LastModified>([^<]*)<\/LastModified>/)?.[1];
          if (key && modified) yield { key: xmlText(key), modifiedAt: new Date(modified) };
        }
        const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
        const next = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/)?.[1];
        token = truncated && next ? xmlText(next) : undefined;
      } while (token);
    },
  };
}

const S3_ENV_NAMES = {
  endpoint: 'PHOTOS_S3_ENDPOINT',
  accessKeyId: 'PHOTOS_S3_ACCESS_KEY_ID',
  secretAccessKey: 'PHOTOS_S3_SECRET_ACCESS_KEY',
} as const;

/**
 * The photo bucket from the environment (PHOTOS_S3_*), or null when PHOTOS_S3_BUCKET is empty (photos stay on
 * the server disk). Throws when the bucket is set but something else it needs is missing.
 */
export function s3ConfigFromEnv(env: Record<string, string | undefined>): S3Config | null {
  const bucket = env.PHOTOS_S3_BUCKET?.trim();
  if (!bucket) return null;
  const config: S3Config = {
    bucket,
    endpoint: env.PHOTOS_S3_ENDPOINT?.trim() ?? '',
    region: env.PHOTOS_S3_REGION?.trim() || 'auto',
    accessKeyId: env.PHOTOS_S3_ACCESS_KEY_ID?.trim() ?? '',
    secretAccessKey: env.PHOTOS_S3_SECRET_ACCESS_KEY?.trim() ?? '',
  };
  const missing = (Object.keys(S3_ENV_NAMES) as (keyof typeof S3_ENV_NAMES)[]).filter((k) => !config[k]);
  if (missing.length) {
    throw new Error(`PHOTOS_S3_BUCKET is set but ${missing.map((k) => S3_ENV_NAMES[k]).join(', ')} is empty`);
  }
  if (!/^https?:\/\//.test(config.endpoint)) throw new Error('PHOTOS_S3_ENDPOINT must start with https://');
  return config;
}

/** Photos live under this folder of the bucket; the cleanup never looks outside it. */
export const S3_PHOTO_PREFIX = 'photos/';

/** Photos in an S3-compatible bucket. The bucket stays private: the API reads photos and passes them on. */
export function s3PhotoStorage(config: S3Config, options?: Parameters<typeof s3Client>[1]): PhotoStorage {
  const s3 = s3Client(config, options);
  return {
    name: `S3 bucket ${config.bucket}`,
    async save(key, data, contentType) {
      assertPhotoKey(key);
      await s3.put(S3_PHOTO_PREFIX + key, data, contentType);
    },
    async read(key) {
      if (!isPhotoKey(key)) return null;
      const res = await s3.get(S3_PHOTO_PREFIX + key);
      if (!res?.body) return null;
      const length = Number(res.headers.get('content-length'));
      return { body: res.body, size: Number.isFinite(length) && length > 0 ? length : undefined };
    },
    async delete(key) {
      assertPhotoKey(key);
      await s3.delete(S3_PHOTO_PREFIX + key);
    },
    async *list() {
      for await (const { key, modifiedAt } of s3.list(S3_PHOTO_PREFIX)) {
        const name = key.slice(S3_PHOTO_PREFIX.length);
        if (isPhotoKey(name)) yield { key: name, modifiedAt };
      }
    },
  };
}
