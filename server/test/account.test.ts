import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { CodeSender } from '../src/services/verification';

import { FREE_CANCEL_HOURS, REPEAT_CREATE_DAYS_AHEAD } from '../../shared/policy';
import { createApp } from '../src/app';
import { hashToken, openDb } from '../src/db';
import { DELETED_USER_PHONE } from '../src/services/account';
import { addCleaner, assignCleaner, setStatus } from '../src/services/orders';
import { localPhotoStorage } from '../src/services/photoStorage';
import { imageFile } from './images';

// Photos land in a temporary folder.
const UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'havaqarar-uploads-'));

let db: ReturnType<typeof openDb>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test rows are read loosely
type Row = Record<string, any>;
const one = (sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Row;
const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Row[];
let app: ReturnType<typeof createApp>;

const sent = new Map<string, string>();
const sender: CodeSender = {
  channel: 'telegram',
  send: async (phone, code) => {
    sent.set(phone, code);
    return {};
  },
};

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
  return { status: res.status, text, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
}

async function register(phone = '091123456', name = 'Anna') {
  await call('POST', '/auth/code', { phone });
  const res = await call('POST', '/auth/verify', { phone, code: sent.get(`+374${phone.slice(-8)}`), name });
  assert.equal(res.status, 200);
  return res.json.token as string;
}

const order = {
  address: 'Yerevan, Abovyan 1, apt 5',
  location: { lat: 40.18, lng: 44.51 },
  scheduledAt: null,
  apartmentSize: '2',
  deep: false,
  windows: false,
  notes: 'Door code 1234',
};

async function placeOrder(token: string) {
  const res = await call('POST', '/orders', order, token);
  assert.equal(res.status, 201);
  return res.json.id as number;
}

async function uploadPhoto(token: string, orderId: number) {
  const form = new FormData();
  form.append('photo', imageFile());
  const res = await app.request(`/orders/${orderId}/photos`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(res.status, 201);
  const { path } = (await res.json()) as { path: string };
  const id = Number(path.match(/^\/photos\/(\d+)\?/)?.[1]);
  const { storage_key } = one('SELECT storage_key FROM order_photos WHERE id = ?', id);
  return join(UPLOAD_DIR, storage_key);
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { codeSender: sender, photos: localPhotoStorage(UPLOAD_DIR) });
  sent.clear();
});

describe('account deletion', () => {
  it('removes personal data, photos and sessions, and keeps anonymised orders', async () => {
    const token = await register();
    const other = await register('093000000', 'Bob');
    const done = await placeOrder(token);
    const photo = await uploadPhoto(token, done);
    const cleaner = addCleaner(db, 'Mariam', '+37477000000');
    assignCleaner(db, done, cleaner);
    setStatus(db, done, 'on_the_way');
    setStatus(db, done, 'in_progress');
    setStatus(db, done, 'done');
    await call('POST', `/orders/${done}/rating`, { stars: 5, comment: 'Thanks Anna here' }, token);
    const waiting = await placeOrder(token);
    const othersOrder = await placeOrder(other);
    await call('POST', '/auth/code', { phone: '091123456' }); // a pending sign-in code
    assert.ok(existsSync(photo));

    const res = await call('DELETE', '/auth/account', undefined, token);
    assert.equal(res.status, 204);

    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
    assert.equal(one("SELECT COUNT(*) AS n FROM users WHERE phone = '+37491123456'").n, 0);
    assert.equal(one("SELECT COUNT(*) AS n FROM verification_codes WHERE phone = '+37491123456'").n, 0);
    assert.equal(one('SELECT COUNT(*) AS n FROM order_photos').n, 0);
    assert.equal(existsSync(photo), false);

    const placeholder = one('SELECT id, name FROM users WHERE phone = ?', DELETED_USER_PHONE);
    const kept = all('SELECT * FROM orders WHERE id IN (?, ?) ORDER BY id', done, waiting);
    assert.equal(kept.length, 2);
    for (const o of kept) {
      assert.equal(o.client_id, placeholder.id);
      assert.deepEqual([o.address, o.notes, o.latitude, o.longitude, o.rating_comment], ['', '', null, null, null]);
      assert.ok(o.total > 0);
    }
    assert.equal(kept[0].rating, 5);
    // Still waiting for a cleaner: cancelled, since nobody is left to clean for.
    assert.equal(kept[1].status, 'cancelled');

    // Someone else's data is untouched, and the same number can sign up again as a new account.
    const theirs = await call('GET', `/orders/${othersOrder}`, undefined, other);
    assert.equal(theirs.json.address, order.address);
    const again = await register('091123456', 'Anna');
    assert.deepEqual((await call('GET', '/orders', undefined, again)).json, []);
  });

  it('refuses while a cleaner is assigned or working', async () => {
    const token = await register();
    const id = await placeOrder(token);
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37477000000'));
    const refused = await call('DELETE', '/auth/account', undefined, token);
    assert.deepEqual([refused.status, refused.json.error], [409, 'active_order']);
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 200);

    setStatus(db, id, 'on_the_way');
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).json.error, 'active_order');
    setStatus(db, id, 'in_progress');
    setStatus(db, id, 'done');
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
  });

  describe('of a cleaner', () => {
    async function cleanerAccount() {
      const token = await register('091000009', 'Mariam');
      const { id: userId } = one("SELECT id FROM users WHERE name = 'Mariam'");
      const cleaner = addCleaner(db, 'Mariam', '+37491000009');
      db.prepare("UPDATE cleaners SET user_id = ?, status = 'approved', active = 1 WHERE id = ?").run(userId, cleaner);
      return { token, cleaner };
    }

    it('gives her assigned jobs back to dispatch', async () => {
      const { token, cleaner } = await cleanerAccount();
      const client = await register();
      const id = await placeOrder(client);
      assignCleaner(db, id, cleaner);
      assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);

      const row = one('SELECT status, cleaner_id, cleaner_confirmation FROM orders WHERE id = ?', id);
      assert.deepEqual([row.status, row.cleaner_id, row.cleaner_confirmation], ['searching', null, null]);
      assert.equal(one('SELECT kind FROM order_events WHERE order_id = ? ORDER BY id DESC', id).kind, 'cleaner_declined');
      // She is not offered it again, and she is switched off.
      assert.equal(one('SELECT active FROM cleaners WHERE id = ?', cleaner).active, 0);
      assert.equal(all("SELECT 1 FROM job_offers WHERE order_id = ? AND status = 'pending'", id).length, 0);
    });

    it('tells the client and offers the job only after the deletion is committed', async () => {
      const { token, cleaner } = await cleanerAccount();
      const client = await register();
      const id = await placeOrder(client);
      assignCleaner(db, id, cleaner);
      const duringTransaction: boolean[] = [];
      app = createApp(db, {
        codeSender: sender,
        photos: localPhotoStorage(UPLOAD_DIR),
        push: {
          send: async (messages) => {
            duringTransaction.push(db.inTransaction);
            return messages.map((_, i) => ({ status: 'ok' as const, id: `t${i}` }));
          },
          receipts: async () => ({}),
        },
      });
      db.prepare("INSERT INTO push_tokens (token, user_id, session_hash, language) VALUES ('ExpoPushToken[c]', ?, ?, 'en')").run(
        one("SELECT id FROM users WHERE name = 'Anna'").id,
        hashToken(client),
      );
      assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
      assert.deepEqual(duringTransaction, [false]);
    });

    it('is refused while she is on the way or working', async () => {
      const { token, cleaner } = await cleanerAccount();
      const client = await register();
      const id = await placeOrder(client);
      assignCleaner(db, id, cleaner);
      setStatus(db, id, 'on_the_way');
      const refused = await call('DELETE', '/auth/account', undefined, token);
      assert.deepEqual([refused.status, refused.json.error], [409, 'active_job']);
      assert.equal(one('SELECT status FROM orders WHERE id = ?', id).status, 'on_the_way');
      assert.equal((await call('GET', '/auth/me', undefined, token)).status, 200);

      setStatus(db, id, 'in_progress');
      assert.equal((await call('DELETE', '/auth/account', undefined, token)).json.error, 'active_job');
      setStatus(db, id, 'done');
      assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
    });
  });

  it('marks a card payment for refund when deleting cancels a paid order', async () => {
    const token = await register();
    const id = await placeOrder(token);
    db.prepare("UPDATE orders SET payment_method = 'card', payment_status = 'paid' WHERE id = ?").run(id);
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
    const row = one('SELECT status, payment_status FROM orders WHERE id = ?', id);
    assert.deepEqual([row.status, row.payment_status], ['cancelled', 'refund_due']);
  });

  it('two deleted accounts share one placeholder, which can never sign in', async () => {
    const a = await register();
    const b = await register('093000000', 'Bob');
    await placeOrder(a);
    await placeOrder(b);
    await call('DELETE', '/auth/account', undefined, a);
    await call('DELETE', '/auth/account', undefined, b);
    assert.equal(one('SELECT COUNT(*) AS n FROM users').n, 1);
    assert.equal(one('SELECT COUNT(DISTINCT client_id) AS n FROM orders').n, 1);
    const res = await call('POST', '/auth/code', { phone: DELETED_USER_PHONE });
    assert.equal(res.json.error, 'invalid_phone');
  });

  it('needs a signed-in user', async () => {
    assert.equal((await call('DELETE', '/auth/account')).status, 401);
  });
});

describe('legal pages', () => {
  it('serves the privacy policy and terms in each language, Armenian by default', async () => {
    const hy = await call('GET', '/legal/privacy');
    assert.equal(hy.status, 200);
    assert.match(hy.text, /<html lang="hy">/);
    assert.match(hy.text, /Գաղտնիության քաղաքականություն/);
    assert.match((await call('GET', '/legal/terms?lang=ru')).text, /Условия использования/);
    const en = await call('GET', '/legal/terms?lang=en');
    assert.match(en.text, /Terms of service/);
    assert.match(en.text, /Draft/);
    // Placeholders still to be filled in stand out.
    assert.match(en.text, /<mark>\[legal name, tax ID, address\]<\/mark>/);
    // The cancellation rule and the repeat lead time come from shared/policy.ts.
    assert.match(en.text, /<h2>Repeat bookings<\/h2>/);
    assert.match(en.text, new RegExp(`free until ${FREE_CANCEL_HOURS} hours before the start`));
    assert.match(en.text, new RegExp(`${REPEAT_CREATE_DAYS_AHEAD} days before it`));
    assert.match(
      (await call('GET', '/legal/terms?lang=ru')).text,
      new RegExp(`за ${FREE_CANCEL_HOURS} час(а|ов)? до начала`),
    );
    const privacyEn = (await call('GET', '/legal/privacy?lang=en')).text;
    assert.match(privacyEn, /<h2>Photos<\/h2>/);
    assert.match(privacyEn, /Expo push service/);
    assert.match(privacyEn, /up to 7 days/);
    assert.match((await call('GET', '/legal/privacy?lang=xx')).text, /<html lang="hy">/);
    assert.equal((await call('GET', '/legal/cookies')).status, 404);
  });

  it('escapes the query in links', async () => {
    const res = await call('GET', '/legal/privacy?lang=%22%3E%3Cscript%3E');
    assert.doesNotMatch(res.text, /<script>/);
  });
});

describe('support page', () => {
  const KEYS = ['SUPPORT_EMAIL', 'SUPPORT_PHONE', 'SUPPORT_HOURS'] as const;
  const saved = KEYS.map((k) => process.env[k]);
  const reset = () => KEYS.forEach((k) => delete process.env[k]);
  afterEach(() => KEYS.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]))));

  it('is served in each language, by ?lang= or Accept-Language, at /support and /legal/support', async () => {
    reset();
    assert.match((await call('GET', '/support')).text, /<html lang="hy">/);
    assert.match((await call('GET', '/support?lang=ru')).text, /Помощь и контакты/);
    assert.match((await call('GET', '/legal/support?lang=en')).text, /Help and contact/);
    const res = await app.request('/support', { headers: { 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' } });
    assert.match(await res.text(), /<html lang="ru">/);
    const en = (await call('GET', '/support?lang=en')).text;
    assert.match(en, /Deleting your account/);
    assert.match(en, /href="\/legal\/privacy\?lang=en"/);
  });

  it('shows the contact fallback when nothing is set', async () => {
    reset();
    const en = (await call('GET', '/support?lang=en')).text;
    assert.match(en, /coming soon/);
    assert.doesNotMatch(en, /mailto:|tel:/);
  });

  it('shows only the contact details that are set', async () => {
    reset();
    process.env.SUPPORT_EMAIL = 'help@example.am';
    const en = (await call('GET', '/support?lang=en')).text;
    assert.match(en, /href="mailto:help@example\.am"/);
    assert.doesNotMatch(en, /coming soon|Phone:|Hours:/);
    process.env.SUPPORT_PHONE = '+374 91 000 000';
    process.env.SUPPORT_HOURS = 'Mon-Sat 10:00-19:00';
    const both = (await call('GET', '/support?lang=en')).text;
    assert.match(both, /href="tel:\+37491000000"/);
    assert.match(both, /Mon-Sat 10:00-19:00/);
  });

  it('escapes the values from the environment', async () => {
    reset();
    process.env.SUPPORT_EMAIL = '"><script>alert(1)</script>';
    process.env.SUPPORT_HOURS = '<img src=x onerror=alert(1)>';
    const text = (await call('GET', '/support?lang=en')).text;
    assert.doesNotMatch(text, /<script>|<img/);
    assert.match(text, /&lt;script&gt;/);
  });

  it('is linked from the legal pages', async () => {
    assert.match((await call('GET', '/legal/terms?lang=ru')).text, /href="\/support\?lang=ru"/);
  });
});
