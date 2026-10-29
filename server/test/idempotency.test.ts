import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { type DB, openDb } from '../src/db';
import { IDEMPOTENCY_TTL_MS, purgeIdempotencyKeys } from '../src/services/idempotency';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import type { CodeSender } from '../src/services/verification';

let db: DB;
let app: ReturnType<typeof createApp>;
const sent = new Map<string, string>();
const sender: CodeSender = {
  channel: 'telegram',
  send: async (phone, code) => {
    sent.set(phone, code);
    return {};
  },
};

async function call(method: string, path: string, body: unknown, token: string, key?: string) {
  const res = await app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function register(phone: string) {
  await app.request('/auth/code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  const res = await app.request('/auth/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code: sent.get(`+374${phone.slice(-8)}`), name: 'Anna' }),
  });
  return ((await res.json()) as { token: string }).token;
}

function nextWednesdayAt10() {
  const d = new Date(Date.now() + 86_400_000);
  while (d.getUTCDay() !== 3) d.setUTCDate(d.getUTCDate() + 1);
  return `${d.toISOString().slice(0, 10)}T10:00:00+04:00`;
}

const order = () => ({
  address: 'Yerevan, Abovyan 1, apt 5',
  scheduledAt: nextWednesdayAt10(),
  apartmentSize: '2',
  deep: false,
  windows: false,
  notes: '',
});
const count = () => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { codeSender: sender, photos: memoryPhotoStorage() });
  sent.clear();
});

describe('POST /orders with an Idempotency-Key', () => {
  it('returns the first order again for a repeated key', async () => {
    const token = await register('091123456');
    const first = await call('POST', '/orders', order(), token, 'k1');
    const second = await call('POST', '/orders', order(), token, 'k1');
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.json.id, first.json.id);
    assert.equal(count(), 1);
  });

  it('returns the original even when the body differs', async () => {
    const token = await register('091123456');
    const first = await call('POST', '/orders', order(), token, 'k1');
    const second = await call('POST', '/orders', { ...order(), apartmentSize: '3', notes: 'other' }, token, 'k1');
    assert.equal(second.json.id, first.json.id);
    assert.equal(second.json.notes, '');
    assert.equal(count(), 1);
  });

  it('creates one order for concurrent requests with the same key', async () => {
    const token = await register('091123456');
    const results = await Promise.all([1, 2, 3].map(() => call('POST', '/orders', order(), token, 'k1')));
    assert.equal(new Set(results.map((r) => r.json.id)).size, 1);
    assert.deepEqual(results.map((r) => r.status), [201, 201, 201]);
    assert.equal(count(), 1);
  });

  it('keeps keys apart per user', async () => {
    const anna = await register('091123456');
    const mariam = await register('091999999');
    const a = await call('POST', '/orders', order(), anna, 'k1');
    const m = await call('POST', '/orders', order(), mariam, 'k1');
    assert.notEqual(a.json.id, m.json.id);
    assert.equal(count(), 2);
  });

  it('creates a new order for a key older than the TTL, and purges old keys', async () => {
    const token = await register('091123456');
    const first = await call('POST', '/orders', order(), token, 'k1');
    db.prepare('UPDATE order_idempotency SET created_at = ?').run(Date.now() - IDEMPOTENCY_TTL_MS - 1000);
    const second = await call('POST', '/orders', order(), token, 'k1');
    assert.notEqual(second.json.id, first.json.id);
    assert.equal(count(), 2);
    db.prepare('UPDATE order_idempotency SET created_at = ? WHERE order_id = ?').run(0, second.json.id);
    assert.equal(purgeIdempotencyKeys(db), 1);
    assert.equal(purgeIdempotencyKeys(db), 0);
  });

  it('still creates a new order every time without a key', async () => {
    const token = await register('091123456');
    const a = await call('POST', '/orders', order(), token);
    const b = await call('POST', '/orders', order(), token);
    assert.notEqual(a.json.id, b.json.id);
  });

  it('refuses an oversized key', async () => {
    const token = await register('091123456');
    const res = await call('POST', '/orders', order(), token, 'x'.repeat(201));
    assert.equal(res.status, 400);
  });
});
