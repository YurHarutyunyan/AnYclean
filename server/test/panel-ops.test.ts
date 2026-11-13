// Dispatcher panel for daily operations: logins, refunds, filters, the day's schedule, earnings and cash.
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { yerevanDateKey } from '../../shared/booking';
import type { PaymentMethod } from '../../shared/types';
import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
import { MAX_LOGIN_FAILURES, parseFilters } from '../src/admin/routes';
import { addDispatcher } from '../src/services/dispatchers';
import { hashPassword, verifyPassword } from '../src/services/passwords';
import {
  addCleaner,
  assignCleaner,
  createOrder,
  getDispatchOrder,
  searchOrders,
  setStatus,
} from '../src/services/orders';
import { balanceOf, cashOwed, settleOrder } from '../src/services/ledger';
import { daySchedule, earnings } from '../src/services/reports';
import { BASE, panel, signedIn, signIn } from './panel';

let db: DB;
let app: ReturnType<typeof createApp>;

function login(username: string, password: string, headers: Record<string, string> = {}, url = BASE) {
  return app.request(`${url}/admin/login`, {
    method: 'POST',
    headers: { Origin: url, 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams({ username, password }).toString(),
  });
}

let phoneSeq = 0;
function addClient(name = 'Anna') {
  const phone = `+3749111${String(++phoneSeq).padStart(4, '0')}`;
  return Number(
    db.prepare("INSERT INTO users (phone, name, password_hash) VALUES (?, ?, '')").run(phone, name).lastInsertRowid,
  );
}

const inDays = (days: number, time = '10:00') => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${yerevanDateKey(d)}T${time}:00+04:00`;
};

function order(
  clientId: number,
  {
    at = inDays(2),
    address = 'Abovyan 1, apt 5',
    district = 'kentron' as const,
    paymentMethod = 'cash' as PaymentMethod,
  }: { at?: string | null; address?: string; district?: 'kentron' | 'arabkir'; paymentMethod?: PaymentMethod } = {},
) {
  return createOrder(db, clientId, {
    address,
    location: { lat: 40.18, lng: 44.51 },
    district,
    scheduledAt: at,
    apartmentSize: '2',
    deep: false,
    windows: false,
    notes: '',
    paymentMethod,
  });
}

/** Takes the order through to done with the cleaner, then moves its job time to `jobAt` (an ISO time). */
function doneOrder(clientId: number, cleanerId: number, jobAt?: string, paymentMethod: PaymentMethod = 'cash') {
  const id = order(clientId, { paymentMethod });
  if (paymentMethod === 'card') db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = 'pay' WHERE id = ?").run(id);
  assignCleaner(db, id, cleanerId);
  setStatus(db, id, 'on_the_way');
  setStatus(db, id, 'in_progress');
  setStatus(db, id, 'done');
  // Earnings count confirmed jobs only: the client has said it looks good.
  db.prepare("UPDATE orders SET client_confirmation = 'confirmed' WHERE id = ?").run(id);
  if (jobAt) db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(new Date(jobAt).toISOString(), id);
  return id;
}

function refundDueOrder(clientId: number) {
  const id = order(clientId, { paymentMethod: 'card' });
  db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = 'pay_1' WHERE id = ?").run(id);
  setStatus(db, id, 'cancelled');
  return id;
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { adminPassword: 'pw' });
});

describe('panel logins', () => {
  it('makes ADMIN_PASSWORD the first admin login, stored as a scrypt hash', async () => {
    assert.equal((await login('admin', 'wrong')).status, 401);
    assert.equal((await login('admin', 'pw')).status, 303);
    const { password_hash } = db.prepare("SELECT password_hash FROM dispatchers WHERE username = 'admin'").get() as {
      password_hash: string;
    };
    assert.match(password_hash, /^scrypt\$/);
    assert.ok(!password_hash.includes('pw$'));
    assert.equal(await verifyPassword('pw', password_hash), true);
    assert.equal(await verifyPassword('pw2', password_hash), false);
  });

  it('ignores ADMIN_PASSWORD once dispatchers exist', async () => {
    await addDispatcher(db, 'lilit', 'lilit-secret-1');
    assert.equal((await login('admin', 'pw')).status, 401);
    assert.equal((await login('lilit', 'lilit-secret-1')).status, 303);
    assert.equal((await login('LILIT', 'lilit-secret-1')).status, 303);
  });

  it('sets an HttpOnly, SameSite=Strict session cookie, Secure only over HTTPS', async () => {
    const cookie = (await login('admin', 'pw')).headers.get('Set-Cookie') ?? '';
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\/admin/);
    assert.match(cookie, /Max-Age=\d+/);
    assert.doesNotMatch(cookie, /Secure/);
    // The token itself is not what the database keeps.
    const token = cookie.split(';')[0].split('=')[1];
    assert.equal(db.prepare('SELECT 1 FROM dispatcher_sessions WHERE token_hash = ?').get(token), undefined);

    const https = await login('admin', 'pw', {}, 'https://panel.example');
    assert.match(https.headers.get('Set-Cookie') ?? '', /Secure/);

    // Behind the reverse proxy, X-Forwarded-Proto counts only when the proxy is trusted.
    assert.doesNotMatch((await login('admin', 'pw', { 'X-Forwarded-Proto': 'https' })).headers.get('Set-Cookie') ?? '', /Secure/);
    app = createApp(db, { adminPassword: 'pw', trustProxy: true });
    assert.match((await login('admin', 'pw', { 'X-Forwarded-Proto': 'https' })).headers.get('Set-Cookie') ?? '', /Secure/);

    // And when the request came to the https public address (Caddy in front, TRUST_PROXY not set).
    app = createApp(db, { adminPassword: 'pw', publicUrl: 'https://api.havaqarar.am' });
    const viaPublic = await login('admin', 'pw', { Origin: 'https://api.havaqarar.am' }, 'http://api.havaqarar.am');
    assert.equal(viaPublic.status, 303);
    assert.match(viaPublic.headers.get('Set-Cookie') ?? '', /Secure/);
  });

  it('rejects logins and form posts from other sites', async () => {
    assert.equal((await login('admin', 'pw', { Origin: 'https://evil.example' })).status, 403);
    const cookie = await signIn(app);
    const id = order(addClient());
    const res = await panel(app, cookie).post(`/admin/orders/${id}/status`, { status: 'cancelled' }, 'https://evil.example');
    assert.equal(res.status, 403);
    // A post with no Origin at all (and no Sec-Fetch-Site) is refused too.
    const bare = await app.request(`${BASE}/admin/orders/${id}/status`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'status=cancelled',
    });
    assert.equal(bare.status, 403);
    assert.equal(getDispatchOrder(db, id).status, 'searching');
  });

  it('refuses the login form after too many wrong passwords', async () => {
    for (let i = 0; i < MAX_LOGIN_FAILURES; i++) assert.equal((await login('admin', 'nope')).status, 401);
    assert.equal((await login('admin', 'pw')).status, 429);
  });

  it('limits wrong passwords per username too, from any address, for the window only', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T10:00:00Z') });
    app = createApp(db, { adminPassword: 'pw', trustProxy: true });
    const from = (i: number, username = 'admin', password = 'nope') =>
      login(username, password, { 'X-Forwarded-For': `10.0.${i}.1` });
    for (let i = 0; i < MAX_LOGIN_FAILURES; i++) assert.equal((await from(i)).status, 401);
    // A new address, the right password, another letter case: refused the same way as the address limit.
    const byUser = await from(50, ' Admin ', 'pw');
    for (let i = 0; i < MAX_LOGIN_FAILURES; i++) await from(60);
    const byIp = await from(60, 'someone');
    assert.deepEqual([byUser.status, await byUser.text()], [byIp.status, await byIp.text()]);
    assert.equal(byUser.status, 429);
    // Other usernames from fresh addresses still get their answer.
    assert.equal((await from(70, 'lilit')).status, 401);
    // Not locked for good: after the window the right password works.
    t.mock.timers.tick(15 * 60_000);
    assert.equal((await from(80, 'admin', 'pw')).status, 303);
  });

  it('counts wrong passwords sent at the same moment, not only one after another', async () => {
    const answers = await Promise.all(Array.from({ length: 40 }, () => login('admin', 'nope')));
    assert.equal(answers.filter((r) => r.status === 401).length, MAX_LOGIN_FAILURES);
    assert.equal((await login('admin', 'pw')).status, 429);
  });

  it('logs out and forgets the session', async () => {
    const cookie = await signIn(app);
    const client = panel(app, cookie);
    assert.equal((await client.get('/admin')).status, 200);
    assert.equal((await client.post('/admin/logout')).headers.get('Location'), '/admin/login');
    assert.equal((await client.get('/admin')).status, 303);
    const form = await client.get('/admin/login');
    assert.equal(form.status, 200);
    assert.match(await form.text(), /action="\/admin\/login"/);
  });

  it('adds and removes dispatchers; a removed one is signed out and cannot log in', async () => {
    const admin = await signedIn(app);
    assert.equal(
      (await admin.post('/admin/dispatchers', { username: 'lilit', password: 'short' })).headers.get('Location'),
      '/admin/dispatchers?error=weak_password',
    );
    assert.equal(
      (await admin.post('/admin/dispatchers', { username: 'lilit', password: 'lilit-secret-1' })).headers.get('Location'),
      '/admin/dispatchers?done=added',
    );
    assert.equal(
      (await admin.post('/admin/dispatchers', { username: 'Lilit', password: 'lilit-secret-1' })).headers.get('Location'),
      '/admin/dispatchers?error=username_taken',
    );
    const lilit = await signedIn(app, 'lilit', 'lilit-secret-1');
    assert.match(await (await lilit.get('/admin/dispatchers')).text(), /Signed in as <b>lilit<\/b>/);

    const { id: lilitId } = db.prepare("SELECT id FROM dispatchers WHERE username = 'lilit'").get() as { id: number };
    const { id: adminId } = db.prepare("SELECT id FROM dispatchers WHERE username = 'admin'").get() as { id: number };
    assert.equal(
      (await admin.post(`/admin/dispatchers/${adminId}/remove`)).headers.get('Location'),
      '/admin/dispatchers?error=cannot_remove_self',
    );
    await admin.post(`/admin/dispatchers/${lilitId}/remove`);
    assert.equal((await lilit.get('/admin')).status, 303);
    assert.equal((await login('lilit', 'lilit-secret-1')).status, 401);
    assert.doesNotMatch(await (await admin.get('/admin/dispatchers')).text(), /<td>lilit/);
  });

  it('changes the own password and ends the other sessions', async () => {
    const here = await signedIn(app);
    const elsewhere = await signedIn(app);
    assert.equal(
      (await here.post('/admin/password', { current: 'nope', password: 'new-password-1' })).headers.get('Location'),
      '/admin/dispatchers?error=wrong_password',
    );
    assert.equal(
      (await here.post('/admin/password', { current: 'pw', password: 'new-password-1' })).headers.get('Location'),
      '/admin/dispatchers?done=password',
    );
    assert.equal((await here.get('/admin')).status, 200);
    assert.equal((await elsewhere.get('/admin')).status, 303);
    assert.equal((await login('admin', 'new-password-1')).status, 303);
  });

  it('records who assigned and moved each order', async () => {
    await addDispatcher(db, 'lilit', 'lilit-secret-1');
    const lilit = await signedIn(app, 'lilit', 'lilit-secret-1');
    const id = order(addClient());
    const cleanerId = addCleaner(db, 'Mariam', '+37491000002');
    await lilit.post(`/admin/orders/${id}/assign`, { cleanerId: String(cleanerId) });
    await lilit.post(`/admin/orders/${id}/status`, { status: 'on_the_way' });
    const events = getDispatchOrder(db, id).events.map((e) => [e.status, e.by]);
    assert.deepEqual(events, [
      ['searching', null],
      ['assigned', 'lilit'],
      ['on_the_way', 'lilit'],
    ]);
    assert.match(await (await lilit.get(`/admin/orders/${id}`)).text(), /by lilit/);
  });

  it('hashes with a fresh salt each time', async () => {
    assert.notEqual(await hashPassword('same'), await hashPassword('same'));
  });
});

describe('panel: refunds', () => {
  it('lists refunds due and marks one refunded, which the app then shows', async () => {
    const client = await signedIn(app);
    const clientId = addClient('Narine');
    const id = refundDueOrder(clientId);
    order(clientId); // a plain cash order: not a refund

    const page = await (await client.get('/admin/refunds')).text();
    assert.match(page, new RegExp(`/admin/orders/${id}/refunded`));
    assert.match(page, /Narine/);
    assert.match(page, /pay_1/);

    const res = await client.post(`/admin/orders/${id}/refunded`, { from: 'refunds' });
    assert.equal(res.headers.get('Location'), '/admin/refunds');
    const o = getDispatchOrder(db, id);
    assert.equal(o.paymentStatus, 'refunded');
    assert.equal(o.refundedBy, 'admin');
    assert.ok(o.refundedAt);
    assert.match(await (await client.get('/admin/refunds')).text(), /No refunds waiting/);

    // Twice is an error, not a second refund; so is an order that never needed one.
    assert.equal(
      (await client.post(`/admin/orders/${id}/refunded`)).headers.get('Location'),
      `/admin/orders/${id}?error=not_refund_due`,
    );
    assert.match(await (await client.get(`/admin/orders/${id}`)).text(), /refunded .* by admin/);
  });
});

describe('panel: search and filters', () => {
  it('filters by status, district, cleaner, dates and text', async () => {
    const anna = addClient('Anna');
    const gor = addClient('Gor');
    const mariam = addCleaner(db, 'Mariam', '+37491000002');
    const a = order(anna, { at: inDays(1), address: 'Abovyan 1', district: 'kentron' });
    const b = order(gor, { at: inDays(3), address: 'Komitas 20', district: 'arabkir' });
    const c = order(gor, { at: inDays(5), address: 'Komitas 50%', district: 'arabkir' });
    assignCleaner(db, b, mariam);
    setStatus(db, c, 'cancelled');
    const gorPhone = (db.prepare('SELECT phone FROM users WHERE id = ?').get(gor) as { phone: string }).phone;

    const ids = (f: Parameters<typeof searchOrders>[1]) => searchOrders(db, f).map((o) => o.id).sort();
    assert.deepEqual(ids({ status: 'open' }), [a, b]);
    assert.deepEqual(ids({ status: 'cancelled' }), [c]);
    assert.deepEqual(ids({ district: 'arabkir' }), [b, c]);
    assert.deepEqual(ids({ cleaner: mariam }), [b]);
    assert.deepEqual(ids({ cleaner: 'none' }), [a, c]);
    assert.deepEqual(ids({ from: yerevanDateKey(new Date(Date.now() + 2 * 86_400_000)) }), [b, c]);
    assert.deepEqual(ids({ to: yerevanDateKey(new Date(Date.now() + 3 * 86_400_000)) }), [a, b]);
    assert.deepEqual(ids({ q: 'komitas' }), [b, c]);
    // LIKE wildcards are matched literally.
    assert.deepEqual(ids({ q: '50%' }), [c]);
    assert.deepEqual(ids({ q: '%' }), [c]);
    // Phones match however they are typed.
    const local = `0${gorPhone.slice(4, 6)} ${gorPhone.slice(6, 9)} ${gorPhone.slice(9)}`;
    assert.deepEqual(ids({ q: local }), [b, c]);
    assert.deepEqual(ids({ q: gorPhone }), [b, c]);
    assert.deepEqual(ids({ q: '91000002' }), [b]); // the cleaner's phone

    // The page reads the same filters from the query string.
    const client = await signedIn(app);
    const page = await (await client.get(`/admin?status=all&district=arabkir&q=komitas&cleaner=${mariam}`)).text();
    assert.match(page, /Komitas 20/);
    assert.doesNotMatch(page, /Komitas 50/);
    assert.doesNotMatch(page, /Abovyan 1</);
  });

  it('ignores filter values it does not know', () => {
    assert.deepEqual(parseFilters({ status: 'nope', from: '2026-02-30', district: 'mars', cleaner: '-1', q: '  ' }), {
      status: 'open',
      from: undefined,
      to: undefined,
      district: undefined,
      cleaner: undefined,
      q: undefined,
    });
    assert.equal(parseFilters({ show: 'all' }).status, 'all');
    assert.equal(parseFilters({ status: 'done', cleaner: 'none' }).cleaner, 'none');
  });

  it("shows each cleaner's day in time order, and the day's orders without a cleaner", async () => {
    const clientId = addClient();
    const mariam = addCleaner(db, 'Mariam', '+37491000002');
    const lusine = addCleaner(db, 'Lusine', '+37491000003');
    const late = order(clientId, { at: inDays(1, '15:00'), address: 'Late street' });
    const early = order(clientId, { at: inDays(1, '09:00'), address: 'Early street' });
    const open = order(clientId, { at: inDays(1, '12:00'), address: 'Open street' });
    const otherDay = order(clientId, { at: inDays(2, '09:00') });
    for (const id of [late, early, otherDay]) assignCleaner(db, id, mariam);

    const day = yerevanDateKey(new Date(Date.now() + 86_400_000));
    const s = daySchedule(db, day);
    assert.deepEqual(s.unassigned.map((j) => j.id), [open]);
    const byName = Object.fromEntries(s.cleaners.map((c) => [c.name, c.jobs.map((j) => j.id)]));
    assert.deepEqual(byName, { Lusine: [], Mariam: [early, late] });
    assert.ok(lusine);

    const page = await (await (await signedIn(app)).get(`/admin/today?date=${day}`)).text();
    assert.ok(page.indexOf('Early street') < page.indexOf('Late street'));
    assert.match(page, /yandex\.com\/maps/);
    assert.match(page, /tel:\+37491000002/);
    assert.match(page, /Still need a cleaner/);
  });
});

describe('panel: earnings', () => {
  it("counts each cleaner's done jobs in the period with totals and the share", async () => {
    app = createApp(db, { adminPassword: 'pw' });
    const clientId = addClient();
    const mariam = addCleaner(db, 'Mariam', '+37491000002');
    const lusine = addCleaner(db, 'Lusine', '+37491000003');
    const m1 = doneOrder(clientId, mariam, '2026-10-01T10:00:00+04:00');
    doneOrder(clientId, mariam, '2026-10-31T23:30:00+04:00', 'card'); // still October in Yerevan
    doneOrder(clientId, mariam, '2026-11-01T00:30:00+04:00'); // November
    doneOrder(clientId, lusine, '2026-10-15T10:00:00+04:00');
    // Not done: not counted.
    const assigned = order(clientId);
    assignCleaner(db, assigned, lusine);
    db.prepare("UPDATE orders SET scheduled_at = '2026-10-10T06:00:00.000Z' WHERE id = ?").run(assigned);

    const total = (db.prepare('SELECT total FROM orders WHERE id = ?').get(m1) as { total: number }).total;
    const fee = (t: number) => Math.round(t * 0.2);
    const rows = earnings(db, '2026-10-01', '2026-10-31');
    const none = { jobs: 0, total: 0, fee: 0, share: 0 };
    assert.deepEqual(rows, [
      { id: lusine, name: 'Lusine', jobs: 1, total, fee: fee(total), share: total - fee(total), waiting: none, disputed: none },
      { id: mariam, name: 'Mariam', jobs: 2, total: 2 * total, fee: 2 * fee(total), share: 2 * total - 2 * fee(total), waiting: none, disputed: none },
    ]);

    const client = await signedIn(app);
    const page = await (await client.get('/admin/earnings?from=2026-10-01&to=2026-10-31')).text();
    assert.match(page, /Our fee \(20%\)/);
    assert.match(page, /Mariam/);
    assert.match(await (await client.get('/admin/earnings?from=2026-10-31&to=2026-10-01')).text(), /start date/);
  });

});

describe('panel: cash', () => {
  it('shows who owes the fee on cash orders and records a handover in the ledger', async () => {
    const clientId = addClient();
    const mariam = addCleaner(db, 'Mariam', '+37491000002');
    const m1 = doneOrder(clientId, mariam);
    settleOrder(db, m1);
    const total = (db.prepare('SELECT total FROM orders WHERE id = ?').get(m1) as { total: number }).total;
    assert.deepEqual(cashOwed(db).map((c) => [c.name, c.owed]), [['Mariam', Math.round(total * 0.2)]]);

    const client = await signedIn(app);
    assert.match(await (await client.get('/admin/cash')).text(), /Mariam/);
    const res = await client.post(`/admin/cleaners/${mariam}/handover`, { amount: String(Math.round(total * 0.2)), from: 'cash' });
    assert.equal(res.headers.get('Location'), '/admin/cash');
    assert.deepEqual(cashOwed(db), []);
    assert.equal(balanceOf(db, mariam), 0);
    assert.match(await (await client.get('/admin/cash')).text(), /Last handovers/);
    // The order page explains the fee instead of asking for the cash.
    assert.match(await (await client.get(`/admin/orders/${m1}`)).text(), /She keeps the cash/);
    // Bad amounts are refused.
    const bad = await client.post(`/admin/cleaners/${mariam}/handover`, { amount: '-5' });
    assert.equal(bad.headers.get('Location'), `/admin/cleaners/${mariam}?error=invalid_input`);
  });
});

describe('panel migrations', () => {
  it('upgrades an existing database: old events keep working without a dispatcher', () => {
    // Build the database as it was before this change, with an order, then run the new steps.
    const fresh = new Database(':memory:');
    migrate(fresh, 9);
    fresh.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491000000', 'A', '')").run();
    fresh
      .prepare(
        `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
         VALUES (1, 'X', '2', 3, 0, 0, 0, 20000, 'searching')`,
      )
      .run();
    fresh.prepare("INSERT INTO order_events (order_id, status) VALUES (1, 'searching')").run();
    migrate(fresh);
    assert.deepEqual(getDispatchOrder(fresh, 1).events.map((e) => [e.status, e.by]), [['searching', null]]);
    assert.equal(getDispatchOrder(fresh, 1).cashReceivedAt, null);
  });
});
