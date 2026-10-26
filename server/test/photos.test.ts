import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import type { ErrorContext } from '../src/services/errorReporting';
import { runDaily } from '../src/services/jobs';
import { setStatus } from '../src/services/orders';
import { localPhotoStorage, memoryPhotoStorage, type PhotoStorage } from '../src/services/photoStorage';
import { cleanupPhotos, copyPhotos, ORPHAN_GRACE_MS, photoSigner } from '../src/services/photos';
import type { CodeSender } from '../src/services/verification';

let db: DB;
let app: ReturnType<typeof createApp>;
let storage: ReturnType<typeof memoryPhotoStorage>;
let reported: { err: unknown; context?: ErrorContext }[];

const sent = new Map<string, string>();
const sender: CodeSender = {
  channel: 'telegram',
  send: async (phone, code) => {
    sent.set(phone, code);
    return {};
  },
};
const key = (n: number, ext = 'jpg') => `${n.toString(16).padStart(32, '0')}.${ext}`;

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function register(phone = '091123456') {
  await call('POST', '/auth/code', { phone });
  const res = await call('POST', '/auth/verify', { phone, code: sent.get(`+374${phone.slice(-8)}`), name: 'Anna' });
  return res.json.token as string;
}

const order = { address: 'Yerevan, Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false };

async function placeOrder(token: string) {
  return (await call('POST', '/orders', order, token)).json.id as number;
}

async function upload(token: string, orderId: number, type = 'image/jpeg') {
  const form = new FormData();
  form.append('photo', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type }));
  return app.request(`/orders/${orderId}/photos`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
}

function setup(photos: PhotoStorage = storage) {
  app = createApp(db, {
    codeSender: sender,
    adminPassword: 'pw',
    photos,
    photoSecret: 'test-secret',
    reportError: (err, context) => reported.push({ err, context }),
  });
}

beforeEach(() => {
  db = openDb(':memory:');
  storage = memoryPhotoStorage();
  reported = [];
  sent.clear();
  setup();
});

describe('private photos', () => {
  it('stores the upload and gives the owner a signed address', async () => {
    const token = await register();
    const id = await placeOrder(token);
    const res = await upload(token, id);
    assert.equal(res.status, 201);
    const { path } = (await res.json()) as { path: string };
    assert.match(path, /^\/photos\/\d+\?exp=\d+&sig=[0-9a-f]{32}$/);
    assert.equal(storage.files.size, 1);

    const detail = await call('GET', `/orders/${id}`, undefined, token);
    assert.deepEqual(detail.json.photos, [path]);

    // No sign-in needed with the signed address (an image view can't send one).
    const served = await app.request(path);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(served.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(served.headers.get('Cache-Control') ?? '', /private/);
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), new Uint8Array([1, 2, 3]));
  });

  it('refuses unsigned, tampered and expired addresses, and other clients', async () => {
    const token = await register();
    const id = await placeOrder(token);
    const { path } = (await (await upload(token, id)).json()) as { path: string };
    const photoPath = path.split('?')[0];

    assert.equal((await app.request(photoPath)).status, 401);
    const tampered = path.slice(0, -1) + (path.endsWith('0') ? '1' : '0');
    assert.equal((await app.request(tampered)).status, 401);
    assert.equal((await app.request(path.replace(/exp=\d+/, 'exp=99999999999'))).status, 401);
    // The owner's sign-in works without a signature; another client's doesn't (looks like a missing photo).
    const withToken = (t: string) => app.request(photoPath, { headers: { Authorization: `Bearer ${t}` } });
    assert.equal((await withToken(token)).status, 200);
    const other = await register('091999999');
    assert.equal((await withToken(other)).status, 404);
    assert.equal((await app.request('/photos/999?exp=1&sig=x')).status, 404);

    // Signed addresses end.
    const signer = photoSigner('test-secret');
    const row = db.prepare('SELECT id, storage_key FROM order_photos').get() as { id: number; storage_key: string };
    const old = signer.url(row.id, row.storage_key, Date.now() - 13 * 3600_000);
    assert.equal((await app.request(old)).status, 401);
    const fresh = signer.url(row.id, row.storage_key);
    assert.equal((await app.request(fresh)).status, 200);
    // An address is tied to the file: the same row id with another file doesn't open.
    assert.equal(signer.verify(row.id, key(1), ...(fresh.match(/exp=(\d+)&sig=(\w+)/)!.slice(1) as [string, string])), false);
  });

  it('no longer serves files at the public /uploads address', async () => {
    const token = await register();
    const id = await placeOrder(token);
    await upload(token, id);
    const [stored] = storage.files.keys();
    assert.equal((await app.request(`/uploads/${stored}`)).status, 404);
  });

  it('shows photos to the dispatcher behind the panel password', async () => {
    const token = await register();
    const id = await placeOrder(token);
    await upload(token, id);
    // Sign in to the panel as the bootstrap admin (ADMIN_PASSWORD) and use its session cookie.
    const signIn = await app.request('http://localhost/admin/login', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'admin', password: 'pw' }).toString(),
    });
    const cookie = (signIn.headers.get('Set-Cookie') ?? '').split(';')[0];
    const page = await (await app.request(`http://localhost/admin/orders/${id}`, { headers: { Cookie: cookie } })).text();
    const src = page.match(/<img src="(\/admin\/photos\/\d+)"/)?.[1];
    assert.ok(src);
    assert.equal((await app.request(`http://localhost${src}`, { headers: { Cookie: cookie } })).status, 200);
    assert.notEqual((await app.request(`http://localhost${src}`)).status, 200);
  });

  it('removes the file when the row cannot be written', async () => {
    const token = await register();
    const id = await placeOrder(token);
    // The order is cancelled while the photo is being stored.
    const slow: PhotoStorage = {
      ...storage,
      save: async (k, data, type) => {
        await storage.save(k, data, type);
        setStatus(db, id, 'cancelled');
      },
    };
    setup(slow);
    const res = await upload(token, id);
    assert.deepEqual([res.status, await res.json()], [409, { error: 'order_closed' }]);
    assert.equal(storage.files.size, 0);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM order_photos').get() as { n: number }).n, 0);
  });

  it('reports a storage failure as a server error without a row', async () => {
    const token = await register();
    const id = await placeOrder(token);
    setup({ ...storage, save: async () => Promise.reject(new Error('bucket down')) });
    const res = await upload(token, id);
    assert.equal(res.status, 500);
    assert.equal(reported.length, 1);
    assert.deepEqual(reported[0].context, { source: 'http', method: 'POST', path: `/orders/${id}/photos` });
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM order_photos').get() as { n: number }).n, 0);
  });

  it('deletes the files with the account', async () => {
    const token = await register();
    const id = await placeOrder(token);
    await upload(token, id);
    setStatus(db, id, 'cancelled');
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
    assert.equal(storage.files.size, 0);
  });
});

describe('photo migration', () => {
  it('turns old /uploads/ paths into storage keys that are served', async () => {
    const old = new Database(':memory:');
    migrate(old, 9);
    old.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
    old.prepare(
      `INSERT INTO orders (client_id, address, scheduled_at, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
       VALUES (1, 'Abovyan 1', NULL, '2', 3, 0, 0, 0, 20000, 'searching')`,
    ).run();
    old.prepare('INSERT INTO order_photos (order_id, path) VALUES (1, ?)').run(`/uploads/${key(7)}`);
    migrate(old);
    assert.deepEqual(old.prepare('SELECT storage_key FROM order_photos').all(), [{ storage_key: key(7) }]);

    db = old;
    await storage.save(key(7), new Uint8Array([9]), 'image/jpeg');
    setup();
    const signed = photoSigner('test-secret').url(1, key(7));
    assert.equal((await app.request(signed)).status, 200);
  });
});

function addOrderWithPhoto(storageKey: string) {
  db.prepare("INSERT OR IGNORE INTO users (id, phone, name, password_hash) VALUES (1, '+37491123456', 'Anna', '')").run();
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (client_id, address, scheduled_at, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
         VALUES (1, 'Abovyan 1', NULL, '2', 3, 0, 0, 0, 20000, 'searching')`,
      )
      .run().lastInsertRowid,
  );
  db.prepare('INSERT INTO order_photos (order_id, storage_key) VALUES (?, ?)').run(orderId, storageKey);
  return orderId;
}

describe('photo cleanup', () => {
  it('removes orphaned files (after an hour) and rows of orders that are gone', async () => {
    const now = Date.now();
    const old = new Date(now - ORPHAN_GRACE_MS - 1000);
    addOrderWithPhoto(key(1));
    const gone = addOrderWithPhoto(key(2));
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM orders WHERE id = ?').run(gone);
    db.pragma('foreign_keys = ON');
    for (const k of [key(1), key(2), key(3), key(4)]) await storage.save(k, new Uint8Array([1]), 'image/jpeg');
    for (const k of [key(1), key(2), key(3)]) storage.files.get(k)!.modifiedAt = old;
    // key(4) is fresh: maybe an upload whose row is being written right now.

    assert.deepEqual(await cleanupPhotos(db, storage, now), { rows: 1, files: 1 });
    assert.deepEqual([...storage.files.keys()].sort(), [key(1), key(4)]);
    assert.deepEqual(db.prepare('SELECT storage_key FROM order_photos').all(), [{ storage_key: key(1) }]);
  });

  it('leaves other files in the photo folder alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'havaqarar-photos-'));
    const local = localPhotoStorage(dir);
    writeFileSync(join(dir, 'havaqarar.db'), 'not a photo');
    writeFileSync(join(dir, key(5)), 'orphan');
    const past = new Date(Date.now() - 2 * ORPHAN_GRACE_MS);
    utimesSync(join(dir, 'havaqarar.db'), past, past);
    utimesSync(join(dir, key(5)), past, past);
    assert.deepEqual(await cleanupPhotos(db, local), { rows: 0, files: 1 });
    assert.equal(existsSync(join(dir, 'havaqarar.db')), true);
    assert.equal(existsSync(join(dir, key(5))), false);
  });

  it('runs a daily job at most once a day, across restarts', async () => {
    let runs = 0;
    const job = async () => void runs++;
    const t = Date.now();
    assert.equal(await runDaily(db, 'x', job, t), true);
    assert.equal(await runDaily(db, 'x', job, t + 5 * 60_000), false);
    assert.equal(await runDaily(db, 'x', job, t + 23 * 3600_000), false);
    assert.equal(await runDaily(db, 'x', job, t + 24 * 3600_000), true);
    assert.equal(runs, 2);
  });

  it('runs the cleanup from the scheduler and reports its failures', async () => {
    let lists = 0;
    const failing: PhotoStorage = {
      ...storage,
      // eslint-disable-next-line require-yield -- fails before the first item
      async *list() {
        lists++;
        throw new Error('bucket down');
      },
    };
    const silent = { name: 'test', send: async () => {} };
    const tick = scheduler({ db, notifier: silent, photos: failing, reportError: (err, context) => reported.push({ err, context }) });
    const t = Date.now();
    await tick(t);
    await tick(t + 5 * 60_000);
    assert.equal(lists, 1);
    assert.equal(reported.length, 1);
    assert.deepEqual(reported[0].context, { source: 'scheduler', job: 'photo-cleanup' });
  });
});

describe('photo storage on disk', () => {
  it('saves, reads, lists and deletes, and refuses anything but photo keys', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'havaqarar-photos-')), 'not-yet-made');
    const local = localPhotoStorage(dir);
    assert.equal(await local.read(key(1)), null);
    await local.save(key(1, 'png'), new Uint8Array([4, 5]), 'image/png');
    const photo = await local.read(key(1, 'png'));
    assert.equal(photo?.size, 2);
    assert.deepEqual(new Uint8Array(await new Response(photo!.body).arrayBuffer()), new Uint8Array([4, 5]));
    const listed = [];
    for await (const f of local.list()) listed.push(f.key);
    assert.deepEqual(listed, [key(1, 'png')]);
    await local.delete(key(1, 'png'));
    await local.delete(key(1, 'png')); // already gone: fine
    assert.equal(await local.read(key(1, 'png')), null);
    await assert.rejects(local.save('../evil.jpg', new Uint8Array(), 'image/jpeg'));
    assert.equal(await local.read('../../etc/passwd'), null);
  });

  it('copies photos with rows to another storage (moving to a bucket)', async () => {
    addOrderWithPhoto(key(1));
    addOrderWithPhoto(key(2));
    addOrderWithPhoto(key(3));
    await storage.save(key(1), new Uint8Array([1]), 'image/jpeg');
    await storage.save(key(2), new Uint8Array([2]), 'image/jpeg');
    const target = memoryPhotoStorage();
    await target.save(key(2), new Uint8Array([2]), 'image/jpeg');
    assert.deepEqual(await copyPhotos(db, storage, target), { copied: 1, missing: 1 });
    assert.deepEqual([...target.files.keys()].sort(), [key(1), key(2)]);
  });
});
