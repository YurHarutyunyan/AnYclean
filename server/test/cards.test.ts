import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { hashToken, migrate, openDb, type DB } from '../src/db';
import { CARD_TRIES_PER_USER_PER_HOUR } from '../src/routes/cards';
import { cardBrand } from '../src/services/cards';
import { testProvider, type TestProvider } from '../src/services/payments';

let db: DB;
let provider: TestProvider;
let app: ReturnType<typeof createApp>;
let token: string;

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') || text.startsWith('{') ? JSON.parse(text) : text };
}

const year = new Date().getFullYear() + 3;
const good = { number: '4242 4242 4242 4242', expMonth: 8, expYear: year, cvc: '123' };
const order = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '' };

beforeEach(() => {
  db = openDb(':memory:');
  provider = testProvider('http://localhost:3000');
  app = createApp(db, { payments: provider, log: true });
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  token = 'a'.repeat(64);
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, 1)').run(hashToken(token));
});

describe('saved card (mock)', () => {
  it('has no card at first, saves a test card and returns only brand, last4 and expiry', async () => {
    assert.deepEqual((await call('GET', '/me/card')).json, { card: null });
    const saved = await call('PUT', '/me/card', good);
    assert.deepEqual(saved.json, { brand: 'visa', last4: '4242', expMonth: 8, expYear: year });
    assert.deepEqual((await call('GET', '/me/card')).json, { card: saved.json });
    // Replacing keeps one card per account.
    const mc = await call('PUT', '/me/card', { ...good, number: '5555555555554444' });
    assert.equal(mc.json.brand, 'mastercard');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM saved_cards').get() as { n: number }).n, 1);
    assert.equal((await call('PUT', '/me/card', { ...good, number: '9051 1111 1111 1112' })).json.brand, 'arca');
    assert.equal(cardBrand('6011111111111117'), 'other');
    assert.equal((await call('GET', '/me/card', undefined, false)).status, 401);
  });

  it('validates the number, expiry and CVC', async () => {
    const err = async (patch: object) => {
      app = createApp(db, { payments: provider }); // a fresh rate limit for each try
      return (await call('PUT', '/me/card', { ...good, ...patch })).json.error;
    };
    assert.equal(await err({ number: '4242 4242 4242 4241' }), 'invalid_card'); // Luhn
    assert.equal(await err({ number: 'abcd' }), 'invalid_card');
    assert.equal(await err({ expMonth: 13 }), 'invalid_card_expiry');
    assert.equal(await err({ expMonth: 0 }), 'invalid_card_expiry');
    assert.equal(await err({ expYear: 2020 }), 'card_expired');
    const now = new Date();
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    assert.equal(await err({ expMonth: lastMonth.getMonth() + 1, expYear: lastMonth.getFullYear() }), 'card_expired');
    // The current month still counts.
    assert.equal(await err({ expMonth: now.getMonth() + 1, expYear: now.getFullYear() }), undefined);
    assert.equal(await err({ cvc: '12' }), 'invalid_card_cvc');
    assert.equal(await err({ cvc: '12345' }), 'invalid_card_cvc');
    assert.equal(await err({ cvc: '12a' }), 'invalid_card_cvc');
    app = createApp(db, { payments: provider });
    assert.equal((await call('PUT', '/me/card', { number: 5 })).json.error, 'invalid_card');
  });

  it('refuses any number that is not a test card, even a valid real-looking one', async () => {
    // These pass the Luhn check but are not the test numbers.
    for (const number of ['4111 1111 1111 1111', '378282246310005', '6011111111111117']) {
      const res = await call('PUT', '/me/card', { ...good, number });
      assert.deepEqual([res.status, res.json.error], [400, 'card_test_only']);
    }
    assert.deepEqual((await call('GET', '/me/card')).json, { card: null });
  });

  it('stores and logs only the last four digits, never the number or CVC', async () => {
    const lines: string[] = [];
    const orig = [console.log, console.error, console.warn];
    console.log = console.error = console.warn = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
    try {
      await call('PUT', '/me/card', { ...good, cvc: '987' });
      await call('PUT', '/me/card', { ...good, number: '4111111111111111', cvc: '654' });
    } finally {
      [console.log, console.error, console.warn] = orig;
    }
    const row = db.prepare('SELECT * FROM saved_cards').get() as Record<string, unknown>;
    assert.deepEqual(Object.keys(row).sort(), ['brand', 'created_at', 'exp_month', 'exp_year', 'last4', 'provider_token', 'user_id']);
    assert.equal(row.last4, '4242');
    assert.match(String(row.provider_token), /^tok_test_/);
    const dump = JSON.stringify(db.prepare('SELECT * FROM saved_cards').all()) + lines.join('\n');
    assert.ok(lines.length > 0);
    for (const secret of ['4242424242424242', '4242 4242 4242 4242', '4111', '987', '654']) {
      assert.ok(!dump.includes(secret), `leaked ${secret}`);
    }
  });

  it('removes the card, and account deletion removes it too', async () => {
    await call('PUT', '/me/card', good);
    assert.equal((await call('DELETE', '/me/card')).status, 204);
    assert.deepEqual((await call('GET', '/me/card')).json, { card: null });
    await call('PUT', '/me/card', good);
    assert.equal((await call('DELETE', '/auth/account')).status, 204);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM saved_cards').get() as { n: number }).n, 0);
  });

  it('rate limits card tries', async () => {
    for (let i = 0; i < CARD_TRIES_PER_USER_PER_HOUR; i++) await call('PUT', '/me/card', { ...good, cvc: '1' });
    const res = await call('PUT', '/me/card', good);
    assert.deepEqual([res.status, res.json.error], [429, 'too_many_card_tries']);
  });

  it('refuses the card when the provider cannot tokenize', async () => {
    const plain = createApp(db, { payments: { ...provider, tokenizeCard: undefined } });
    const res = await plain.request('/me/card', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(good),
    });
    assert.equal(res.status, 400);
  });

  it('pays a card order in one call with the saved card, once, and a refund works as usual', async () => {
    const created = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const none = await call('POST', `/orders/${created.json.id}/pay`, { useSavedCard: true });
    assert.equal(none.json.error, 'no_saved_card');
    await call('PUT', '/me/card', good);
    const pay = await call('POST', `/orders/${created.json.id}/pay`, { useSavedCard: true });
    assert.deepEqual([pay.status, pay.json.url, pay.json.paymentStatus], [200, null, 'paid']);
    assert.equal((await call('GET', `/orders/${created.json.id}`)).json.paymentStatus, 'paid');
    // Paid already: a second tap does not charge again.
    const again = await call('POST', `/orders/${created.json.id}/pay`, { useSavedCard: true });
    assert.equal(again.json.error, 'nothing_to_pay');
    assert.equal((db.prepare('SELECT payment_attempts AS n FROM orders').get() as { n: number }).n, 1);
    const cancelled = await call('POST', `/orders/${created.json.id}/cancel`);
    assert.equal(cancelled.json.paymentStatus, 'refund_due');
  });

  it('keeps the hosted page flow without a saved card', async () => {
    const created = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const pay = await call('POST', `/orders/${created.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.match(pay.json.url, /\/payments\/test\//);
  });

  it('adds the table to an existing database without touching its data', () => {
    const old = new Database(':memory:');
    let first = 0;
    for (let v = 1; !first; v++) {
      if (v > 200) throw new Error('migration not found');
      migrate(old, v);
      if (old.prepare("SELECT 1 FROM sqlite_master WHERE name = 'saved_cards'").get()) first = v;
      else old.prepare("INSERT OR IGNORE INTO users (phone, name, password_hash) VALUES ('+37400000000', 'Old', '')").run();
    }
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 1);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM saved_cards').get() as { n: number }).n, 0);
  });
});
