import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { ApartmentSize } from '../../shared/pricing';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { addCleaner, assignCleaner, cleanerOptions, createOrder, getDispatchOrder } from '../src/services/orders';
import { signedIn } from './panel';

let db: DB;
let app: ReturnType<typeof createApp>;
let client: Awaited<ReturnType<typeof signedIn>>;

const get = (path: string) => client.get(path);
const post = (path: string, form: Record<string, string>, origin?: string) => client.post(path, form, origin);

function addClient() {
  return Number(
    db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', 'x')").run()
      .lastInsertRowid,
  );
}

/** 10:00 Yerevan time, a few days from now. */
const at10 = (daysAhead: number) => {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T10:00:00+04:00`;
};

function order(clientId: number, scheduledAt: string | null = at10(3), apartmentSize: ApartmentSize = '2') {
  return createOrder(db, clientId, {
    address: 'Abovyan 1, apt 5',
    location: { lat: 40.1811, lng: 44.5136 },
    district: 'kentron',
    scheduledAt,
    apartmentSize,
    deep: false,
    windows: false,
    notes: '<script>alert(1)</script>',
    paymentMethod: 'cash',
  });
}

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { adminPassword: 'pw' });
  client = await signedIn(app);
});

describe('dispatcher panel', () => {
  it('is off without a password and needs a login when on', async () => {
    assert.equal((await createApp(db).request('/admin')).status, 404);
    const anonymous = await app.request('/admin');
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('Location'), '/admin/login');
    assert.equal((await get('/admin')).status, 200);
  });

  it('cannot be shown in a frame on another site', async () => {
    const res = await get('/admin');
    assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(res.headers.get('Content-Security-Policy'), "frame-ancestors 'none'");
  });

  it('lists open orders and escapes client text', async () => {
    const clientId = addClient();
    const id = order(clientId);
    const list = await (await get('/admin')).text();
    assert.match(list, /Abovyan 1, apt 5/);
    assert.match(list, /Needs a cleaner/);

    const page = await (await get(`/admin/orders/${id}`)).text();
    assert.ok(!page.includes('<script>alert(1)</script>'));
    assert.match(page, /&lt;script&gt;/);
  });

  it('assigns a cleaner and moves the order to done', async () => {
    const id = order(addClient());
    const cleanerId = addCleaner(db, 'Mariam', '+37491000002');

    const res = await post(`/admin/orders/${id}/assign`, { cleanerId: String(cleanerId) });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('Location'), `/admin/orders/${id}`);
    assert.equal(getDispatchOrder(db, id).cleaner?.name, 'Mariam');

    for (const status of ['on_the_way', 'in_progress', 'done']) {
      assert.equal((await post(`/admin/orders/${id}/status`, { status })).headers.get('Location'), `/admin/orders/${id}`);
    }
    assert.equal(getDispatchOrder(db, id).status, 'done');
  });

  it('reports an impossible change instead of failing', async () => {
    const id = order(addClient());
    const res = await post(`/admin/orders/${id}/status`, { status: 'done' });
    assert.equal(res.headers.get('Location'), `/admin/orders/${id}?error=invalid_transition`);
    assert.match(await (await get(`/admin/orders/${id}?error=invalid_transition`)).text(), /not possible/);
  });

  it('rejects form posts from other sites', async () => {
    const id = order(addClient());
    const res = await post(`/admin/orders/${id}/status`, { status: 'cancelled' }, 'https://evil.example');
    assert.equal(res.status, 403);
    assert.equal(getDispatchOrder(db, id).status, 'searching');
  });

  it('adds cleaners with a normalized phone and deactivates them', async () => {
    assert.equal((await post('/admin/cleaners', { name: 'Lusine', phone: '12' })).headers.get('Location'), '/admin/cleaners?error=invalid_phone');
    await post('/admin/cleaners', { name: 'Lusine', phone: '091 000 003' });
    const page = await (await get('/admin/cleaners')).text();
    assert.match(page, /\+37491000003/);

    await post('/admin/cleaners/1/active', { active: '0' });
    assert.match(await (await get('/admin/cleaners')).text(), /inactive/);
  });
});

describe('cleaner suggestions', () => {
  it('puts cleaners busy at the same time last', () => {
    const clientId = addClient();
    const busyId = addCleaner(db, 'Busy', '+37491000001');
    const freeId = addCleaner(db, 'Free', '+37491000002');
    db.prepare('UPDATE cleaners SET rating = 4 WHERE id = ?').run(freeId);

    const first = order(clientId, at10(3), '3'); // 4 h: 10:00–14:00
    assignCleaner(db, first, busyId);
    const overlapping = order(clientId, at10(3), 'studio'); // 2 h: 10:00–12:00
    const otherDay = order(clientId, at10(4), 'studio');

    const forOverlap = cleanerOptions(db, overlapping);
    assert.deepEqual(forOverlap.map((c) => [c.name, c.conflicts]), [['Free', []], ['Busy', [first]]]);

    // On another day the busy cleaner is free again and ranks first by rating.
    assert.deepEqual(cleanerOptions(db, otherDay).map((c) => c.name), ['Busy', 'Free']);
  });
});

describe('panel bootstrap login', () => {
  it('retries creating the first admin after a failed attempt', async () => {
    const fresh = openDb(':memory:');
    const panelApp = createApp(fresh, { adminPassword: 'a-long-enough-pw' });
    const login = () =>
      panelApp.request('http://localhost/admin/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'admin', password: 'a-long-enough-pw' }).toString(),
      });
    fresh.exec('ALTER TABLE dispatchers RENAME TO dispatchers_away');
    assert.equal((await login()).status, 500);
    fresh.exec('ALTER TABLE dispatchers_away RENAME TO dispatchers');
    assert.equal((await login()).status, 303);
  });
});
