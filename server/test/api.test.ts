import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { addCleaner, assignCleaner, setStatus } from '../src/services/orders';

let db: DB;
let app: ReturnType<typeof createApp>;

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

async function register(phone = '091123456', name = 'Anna') {
  const res = await call('POST', '/auth/register', { name, phone, password: 'secret1' });
  assert.equal(res.status, 201);
  return res.json.token as string;
}

const order = {
  address: 'Yerevan, Abovyan 1, apt 5',
  scheduledAt: null,
  apartmentSize: '2',
  deep: false,
  windows: false,
  notes: '',
};

/** 10:00 Yerevan time on the next Wednesday at least a day away. */
function nextWednesdayAt10() {
  const d = new Date(Date.now() + 86_400_000);
  while (d.getUTCDay() !== 3) d.setUTCDate(d.getUTCDate() + 1);
  return `${d.toISOString().slice(0, 10)}T10:00:00+04:00`;
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

describe('auth', () => {
  it('registers, normalizes the phone and logs in', async () => {
    const token = await register('+374 91 12-34-56');
    const me = await call('GET', '/auth/me', undefined, token);
    assert.deepEqual(me.json.user, { id: 1, name: 'Anna', phone: '+37491123456' });

    const login = await call('POST', '/auth/login', { phone: '091123456', password: 'secret1' });
    assert.equal(login.status, 200);
    assert.ok(login.json.token);
  });

  it('rejects a wrong password, a taken phone and a bad phone', async () => {
    await register();
    assert.equal((await call('POST', '/auth/login', { phone: '091123456', password: 'nope' })).status, 401);
    const dup = await call('POST', '/auth/register', { name: 'B', phone: '+37491123456', password: 'secret1' });
    assert.deepEqual([dup.status, dup.json.error], [409, 'phone_taken']);
    const bad = await call('POST', '/auth/register', { name: 'B', phone: '12345', password: 'secret1' });
    assert.deepEqual([bad.status, bad.json.error], [400, 'invalid_phone']);
  });

  it('logout invalidates the token', async () => {
    const token = await register();
    assert.equal((await call('POST', '/auth/logout', undefined, token)).status, 204);
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
  });
});

describe('mock auth', () => {
  it('is off unless enabled', async () => {
    assert.equal((await call('POST', '/auth/mock', {})).status, 404);
  });

  it('signs in with anything and reuses the account for the same phone', async () => {
    app = createApp(db, { mockAuth: true });
    const empty = await call('POST', '/auth/mock', { name: '', phone: '' });
    assert.equal(empty.status, 200);
    assert.equal(empty.json.user.name, 'Demo');
    const first = await call('POST', '/auth/mock', { name: 'Anna', phone: '091 12 34 56' });
    const again = await call('POST', '/auth/mock', { phone: '+37491123456' });
    assert.equal(again.json.user.id, first.json.user.id);
    assert.equal((await call('GET', '/orders', undefined, again.json.token)).status, 200);
  });
});

describe('orders', () => {
  it('requires auth', async () => {
    assert.equal((await call('GET', '/orders')).status, 401);
  });

  it('computes the price on the server and lists the order', async () => {
    const token = await register();
    // A client-sent total is ignored: 2 rooms with windows on a weekday.
    const res = await call(
      'POST',
      '/orders',
      { ...order, windows: true, scheduledAt: nextWednesdayAt10(), total: 1 },
      token,
    );
    assert.equal(res.status, 201);
    assert.equal(res.json.status, 'searching');
    assert.deepEqual(
      [res.json.basePrice, res.json.windowsPrice, res.json.total, res.json.hours, res.json.paymentMethod],
      [20000, 5000, 25000, 4, 'cash'],
    );
    assert.deepEqual(
      res.json.events.map((e: { status: string }) => e.status),
      ['searching'],
    );
    const list = await call('GET', '/orders', undefined, token);
    assert.equal(list.json.length, 1);
  });

  it('rejects an unknown apartment size and past times', async () => {
    const token = await register();
    assert.equal((await call('POST', '/orders', { ...order, apartmentSize: '9' }, token)).status, 400);
    assert.equal((await call('POST', '/orders', { ...order, scheduledAt: '2020-01-01T10:00:00Z' }, token)).status, 400);
  });

  it("hides other clients' orders", async () => {
    const anna = await register();
    const bob = await register('093000000', 'Bob');
    const { json } = await call('POST', '/orders', order, anna);
    assert.equal((await call('GET', `/orders/${json.id}`, undefined, bob)).status, 404);
    assert.equal((await call('POST', `/orders/${json.id}/cancel`, undefined, bob)).status, 404);
  });

  it('goes through the dispatcher flow, then accepts one rating', async () => {
    const token = await register();
    const { json } = await call('POST', '/orders', order, token);
    const cleanerId = addCleaner(db, 'Mariam', '+37491000002');

    assert.equal((await call('POST', `/orders/${json.id}/rating`, { stars: 5 }, token)).status, 409);
    assert.throws(() => setStatus(db, json.id, 'done'), /invalid_transition/);

    assignCleaner(db, json.id, cleanerId);
    setStatus(db, json.id, 'on_the_way');
    // Too late to cancel once the cleaner is on the way.
    assert.equal((await call('POST', `/orders/${json.id}/cancel`, undefined, token)).status, 409);
    setStatus(db, json.id, 'in_progress');
    setStatus(db, json.id, 'done');

    const detail = await call('GET', `/orders/${json.id}`, undefined, token);
    assert.equal(detail.json.cleaner.name, 'Mariam');
    assert.equal(detail.json.events.length, 5);

    const rated = await call('POST', `/orders/${json.id}/rating`, { stars: 4, comment: 'Good' }, token);
    assert.equal(rated.json.rating, 4);
    assert.equal(rated.json.cleaner.rating, 4);
    assert.equal((await call('POST', `/orders/${json.id}/rating`, { stars: 5 }, token)).status, 409);
  });

  it('lets the client cancel while searching', async () => {
    const token = await register();
    const { json } = await call('POST', '/orders', order, token);
    const res = await call('POST', `/orders/${json.id}/cancel`, undefined, token);
    assert.equal(res.json.status, 'cancelled');
  });

  it('accepts a photo upload', async () => {
    const token = await register();
    const { json } = await call('POST', '/orders', order, token);
    const form = new FormData();
    form.append('photo', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }));
    const res = await app.request(`/orders/${json.id}/photos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(res.status, 201);
    const { path } = (await res.json()) as { path: string };
    assert.equal((await app.request(path)).status, 200);
  });
});
