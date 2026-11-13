import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { yerevanDateKey } from '../../shared/booking';
import { isAllowedPrice, snapPrice } from '../../shared/pricing';
import { createApp } from '../src/app';
import { hashToken, migrate, openDb, type DB } from '../src/db';
import { assignCleaner, addCleaner } from '../src/services/orders';
import { testProvider, type TestProvider } from '../src/services/payments';
import { createPromo, listPromos, MIN_PAYABLE, type NewPromo } from '../src/services/promo';
import { earnings } from '../src/services/reports';
import { signedIn } from './panel';

let db: DB;
let provider: TestProvider;
let app: ReturnType<typeof createApp>;
let amounts: number[];

const tokens = new Map<number, string>();

function addUser(id: number) {
  db.prepare("INSERT INTO users (id, phone, name, password_hash) VALUES (?, ?, 'U', '')").run(id, `+3749100000${id}`);
  const token = String(id).repeat(64).slice(0, 64);
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hashToken(token), id);
  tokens.set(id, token);
}

async function call(method: string, path: string, body?: unknown, user = 1, key?: string) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${tokens.get(user)}`,
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : text };
}

const order = {
  address: 'Abovyan 1, apt 5',
  scheduledAt: null,
  apartmentSize: '2',
  deep: false,
  windows: false,
  notes: '',
};
const check = (promoCode: string, user = 1) =>
  call('POST', '/orders/promo', { ...order, promoCode }, user);
const book = (promoCode: string | null, user = 1, extra: object = {}, key?: string) =>
  call('POST', '/orders', { ...order, promoCode, ...extra }, user, key);
const promo = (p: Partial<NewPromo> = {}) => createPromo(db, { code: 'WELCOME', kind: 'percent', value: 10, ...p });
const row = (id: number) =>
  db.prepare('SELECT total, original_total AS originalTotal, discount, promo_used AS used FROM orders WHERE id = ?').get(
    id,
  ) as { total: number; originalTotal: number | null; discount: number; used: number };
const uses = (code = 'WELCOME') =>
  (db.prepare('SELECT uses FROM promo_codes WHERE code = ?').get(code) as { uses: number }).uses;

beforeEach(() => {
  db = openDb(':memory:');
  provider = testProvider('http://localhost:3000');
  amounts = [];
  app = createApp(db, {
    payments: { ...provider, create: async (p) => (amounts.push(p.amount), provider.create(p)) },
  });
  tokens.clear();
  addUser(1);
  addUser(2);
});

describe('validating a promo code', () => {
  it('shows the discounted total and the saving, with any letter case', async () => {
    promo();
    const plain = (await call('POST', '/orders', order)).json.total as number;
    const { status, json } = await check(' welcome ');
    assert.equal(status, 200);
    const total = snapPrice(plain - Math.round(plain / 10));
    assert.deepEqual(json, { code: 'WELCOME', discount: plain - total, originalTotal: plain, total });
    assert.ok(isAllowedPrice(total));
  });

  it('takes a fixed amount off, but never below the minimum payable', async () => {
    promo({ code: 'FIVE', kind: 'fixed', value: 5000 });
    promo({ code: 'HUGE', kind: 'fixed', value: 10_000_000 });
    const full = (await check('FIVE')).json.originalTotal as number;
    assert.equal((await check('FIVE')).json.total, snapPrice(full - 5000));
    assert.equal((await check('HUGE')).json.total, MIN_PAYABLE);
    assert.ok(isAllowedPrice(MIN_PAYABLE));
  });

  it('answers each failure with its own code', async () => {
    promo({ code: 'OLD', endsOn: '2020-01-01' });
    promo({ code: 'LATER', startsOn: '2999-01-01' });
    promo({ code: 'OFF' });
    db.prepare("UPDATE promo_codes SET active = 0 WHERE code = 'OFF'").run();
    promo({ code: 'ONCE', maxUses: 1 });
    promo({ code: 'NEWBIE', firstOrderOnly: true });
    const expect = async (code: string, status: number, error: string, user = 1) => {
      const r = await check(code, user);
      assert.deepEqual([r.status, r.json.error], [status, error], code);
    };
    await expect('NOPE', 404, 'promo_unknown');
    await expect('OLD', 409, 'promo_expired');
    await expect('LATER', 409, 'promo_expired');
    await expect('OFF', 409, 'promo_expired');
    assert.equal((await book('ONCE', 1)).status, 201);
    await expect('ONCE', 409, 'promo_used_up', 2);
    await expect('ONCE', 409, 'promo_used_up', 1);
    await expect('NEWBIE', 409, 'promo_not_applicable', 1); // she has an order now
    assert.equal((await check('NEWBIE', 2)).status, 200);
    assert.equal((await call('POST', '/orders/promo', { ...order, promoCode: '' })).status, 400);
  });

  it('refuses a second use by the same client, and allows more when the limit says so', async () => {
    promo({ code: 'ONE' });
    promo({ code: 'THREE', maxPerClient: 3 });
    assert.equal((await book('ONE')).status, 201);
    assert.equal((await check('ONE')).json.error, 'promo_already_used');
    assert.equal((await check('ONE', 2)).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await book('THREE')).status, 201);
    assert.equal((await check('THREE')).json.error, 'promo_already_used');
  });

  it('limits checks per user', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await check('NOPE')).status;
    assert.equal(last, 429);
  });

  it('validates new codes in the service', () => {
    for (const bad of [
      { code: 'ab' },
      { code: 'has space' },
      { value: 51 },
      { value: 0 },
      { startsOn: '2026-02-01', endsOn: '2026-01-01' },
      { maxUses: 0 },
      { maxPerClient: 0 },
    ]) {
      assert.throws(() => promo(bad), { code: 'invalid_input' }, JSON.stringify(bad));
    }
    promo();
    assert.throws(() => promo({ code: 'welcome' }), { code: 'promo_exists' });
  });
});

describe('ordering with a promo code', () => {
  it('stores the code, the discount and the original total; the order total is the discounted one', async () => {
    promo();
    const { status, json } = await book('welcome');
    assert.equal(status, 201);
    const stored = row(json.id);
    assert.equal(json.total, stored.total);
    assert.equal(stored.originalTotal! - stored.discount, stored.total);
    assert.ok(stored.discount > 0);
    assert.deepEqual(json.promo, { code: 'WELCOME', discount: stored.discount, originalTotal: stored.originalTotal });
    assert.equal(uses(), 1);
    // A failing code refuses the order and leaves no order behind.
    const before = (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
    assert.equal((await book('NOPE')).json.error, 'promo_unknown');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, before);
  });

  it('charges the discounted total by card', async () => {
    promo();
    const created = await book('WELCOME', 1, { paymentMethod: 'card' });
    await call('POST', `/orders/${created.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.deepEqual(amounts, [created.json.total]);
    assert.equal(created.json.total, row(created.json.id).total);
  });

  it('counts the discounted total for earnings', async () => {
    promo();
    const created = await book('WELCOME');
    const id = created.json.id as number;
    assignCleaner(db, id, addCleaner(db, 'Anna', '+37491000009'));
    db.prepare("UPDATE orders SET status = 'done', client_confirmation = 'confirmed' WHERE id = ?").run(id);
    const today = yerevanDateKey(new Date()); // not the UTC date: after 20:00 UTC Yerevan is already tomorrow
    const [anna] = earnings(db, today, today);
    assert.equal(anna.total, created.json.total);
    assert.equal(anna.fee, Math.round(created.json.total * 0.2));
  });

  it('does not use a second use for a repeated request with the same Idempotency-Key', async () => {
    promo({ maxUses: 5, maxPerClient: 5 });
    const first = await book('WELCOME', 1, {}, 'k1');
    const second = await book('WELCOME', 1, {}, 'k1');
    assert.equal(second.json.id, first.json.id);
    assert.equal(uses(), 1);
    const burst = await Promise.all([1, 2, 3].map(() => book('WELCOME', 1, {}, 'k2')));
    assert.equal(new Set(burst.map((r) => r.json.id)).size, 1);
    assert.equal(uses(), 2);
  });

  it('never overuses a code under concurrent orders', async () => {
    promo({ maxUses: 2 });
    for (let u = 3; u <= 6; u++) addUser(u);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((u) => book('WELCOME', u)));
    assert.equal(results.filter((r) => r.status === 201).length, 2);
    assert.ok(results.filter((r) => r.status !== 201).every((r) => r.json.error === 'promo_used_up'));
    assert.equal(uses(), 2);
    // The same client racing against her own limit gets one order.
    promo({ code: 'SOLO' });
    const own = await Promise.all([1, 2, 3].map(() => call('POST', '/orders', { ...order, promoCode: 'SOLO' }, 1)));
    assert.equal(own.filter((r) => r.status === 201).length, 1);
    assert.equal(uses('SOLO'), 1);
  });

  it('gives the use back when cancelled before assignment, not after', async () => {
    promo({ maxUses: 5, maxPerClient: 2 });
    const early = await book('WELCOME');
    assert.equal(uses(), 1);
    assert.equal((await call('POST', `/orders/${early.json.id}/cancel`)).status, 200);
    assert.deepEqual([uses(), row(early.json.id).used], [0, 0]);
    // Cancelling again changes nothing.
    await call('POST', `/orders/${early.json.id}/cancel`);
    assert.equal(uses(), 0);

    const late = await book('WELCOME');
    assignCleaner(db, late.json.id, addCleaner(db, 'Anna', '+37491000009'));
    assert.equal((await call('POST', `/orders/${late.json.id}/cancel`)).status, 200);
    assert.deepEqual([uses(), row(late.json.id).used], [1, 1]);
  });

  it('books a first order with a first-order-only code, and refuses it on the next one', async () => {
    promo({ code: 'NEWBIE', firstOrderOnly: true, maxPerClient: 5 });
    assert.equal((await check('NEWBIE')).status, 200);
    const first = await book('NEWBIE');
    assert.equal(first.status, 201);
    assert.ok(row(first.json.id).discount > 0);
    assert.equal(uses('NEWBIE'), 1);
    const second = await book('NEWBIE');
    assert.deepEqual([second.status, second.json.error], [409, 'promo_not_applicable']);
    // A cancelled first order doesn't count: the code works again.
    await call('POST', `/orders/${first.json.id}/cancel`);
    assert.equal((await book('NEWBIE')).status, 201);
  });

  it('leaves orders without a code at their full price', async () => {
    const { json } = await book(null);
    assert.deepEqual([row(json.id).discount, row(json.id).originalTotal, json.promo ?? null], [0, null, null]);
  });
});

describe('the promo page in the panel', () => {
  it('creates a code, shows uses and the orders that used it, and turns it off', async () => {
    const appWithPanel = createApp(db, { adminPassword: 'pw' });
    app = appWithPanel;
    const p = await signedIn(app);
    const made = await p.post('/admin/promo', { code: 'spring', kind: 'fixed', value: '3000', maxUses: '10', note: 'Instagram' });
    assert.equal(made.status, 303);
    assert.equal(made.headers.get('Location'), '/admin/promo');
    assert.equal(listPromos(db)[0].code, 'SPRING');
    const bad = await p.post('/admin/promo', { code: 'SPRING', kind: 'fixed', value: '3000' });
    assert.match(bad.headers.get('Location')!, /error=promo_exists/);

    const created = await book('SPRING');
    const page = await (await p.get(`/admin/promo?id=${listPromos(db)[0].id}`)).text();
    assert.match(page, /SPRING/);
    assert.match(page, new RegExp(`#${created.json.id}`));
    assert.match(page, /1 \/ 10/);
    assert.match(await (await p.get(`/admin/orders/${created.json.id}`)).text(), /SPRING/);

    await p.post(`/admin/promo/${listPromos(db)[0].id}/off`);
    assert.equal((await check('SPRING', 2)).json.error, 'promo_expired');
  });
});

describe('the migration', () => {
  it('upgrades a database that has orders, which keep their totals', () => {
    const before = openDbVersionBeforePromo();
    before.prepare("INSERT INTO users (id, phone, name, password_hash) VALUES (1, '+37491123456', 'A', '')").run();
    before
      .prepare(
        `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, notes, base_price, deep_price, windows_price,
           weekend_surcharge, total, status, payment_method, payment_status)
         VALUES (1, 'x', '2', 3, 0, 0, '', 9000, 0, 0, 0, 9000, 'searching', 'cash', 'not_required')`,
      )
      .run();
    migrate(before);
    const o = before.prepare('SELECT total, discount, original_total AS originalTotal, promo_code AS code, promo_used AS used FROM orders').get();
    assert.deepEqual(o, { total: 9000, discount: 0, originalTotal: null, code: null, used: 0 });
    assert.equal((before.prepare('SELECT COUNT(*) AS n FROM promo_codes').get() as { n: number }).n, 0);
  });
});

/** A database as it was just before the promo migration (found as the last version without the table). */
function openDbVersionBeforePromo() {
  const hasPromo = (v: number) => {
    const probe = new Database(':memory:');
    migrate(probe, v);
    return probe.prepare("SELECT 1 FROM sqlite_master WHERE name = 'promo_codes'").get() !== undefined;
  };
  let v = 1;
  while (!hasPromo(v + 1)) v++;
  const old = new Database(':memory:');
  migrate(old, v);
  return old;
}
