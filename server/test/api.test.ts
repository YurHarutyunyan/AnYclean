import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { calculatePrice } from '../../shared/pricing';
import { createApp } from '../src/app';
import {
  CODES_PER_IP_PER_HOUR,
  PASSWORD_TRIES_PER_EMAIL_PER_HOUR,
  PASSWORD_TRIES_PER_IP_PER_HOUR,
} from '../src/routes/auth';
import { migrate, openDb, type DB } from '../src/db';
import {
  addCleaner,
  addPhoto,
  assignCleaner,
  MAX_OPEN_ORDERS_PER_CLIENT,
  MAX_PHOTOS_PER_ORDER,
  setStatus,
} from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import type { CodeSender } from '../src/services/verification';
import { imageFile } from './images';

let db: DB;
let app: ReturnType<typeof createApp>;

/** Codes "delivered" by the fake Telegram, by phone. */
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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Signs in through the code flow (creating the account if needed) and returns the token. */
async function register(phone = '091123456', name = 'Anna') {
  assert.equal((await call('POST', '/auth/code', { phone })).status, 200);
  const normalized = `+374${phone.replace(/\D/g, '').slice(-8)}`;
  const res = await call('POST', '/auth/verify', { phone, code: sent.get(normalized), name });
  assert.equal(res.status, 200);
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
  app = createApp(db, { codeSender: sender, photos: memoryPhotoStorage() });
  sent.clear();
});

describe('email + password sign-in', () => {
  const login = (body: object) => call('POST', '/auth/password/login', body);
  const signUp = (body: object) => call('POST', '/auth/password/register', body);
  const anna = { name: 'Anna', email: 'Anna@Example.com', phone: '091123456', password: 'secret-pass' };

  it('registers with name, email, phone and password, then signs in with email + password', async () => {
    const up = await signUp(anna);
    assert.equal(up.status, 201);
    assert.deepEqual(up.json.user, { id: 1, name: 'Anna', username: null, phone: '+37491123456', email: 'anna@example.com', hasPassword: true });
    const again = await login({ email: ' ANNA@example.com ', password: 'secret-pass' });
    assert.equal(again.status, 200);
    assert.equal((await call('GET', '/auth/me', undefined, again.json.token)).json.user.name, 'Anna');
    const wrong = await login({ email: 'anna@example.com', password: 'not-the-one' });
    assert.deepEqual([wrong.status, wrong.json.error], [401, 'wrong_password']);
  });

  it('says when an email has no account, or is taken', async () => {
    const none = await login({ email: 'anna@example.com', password: 'secret-pass' });
    assert.deepEqual([none.status, none.json.error], [401, 'wrong_password']);
    await signUp(anna);
    const twice = await signUp({ ...anna, phone: '091654321' });
    assert.deepEqual([twice.status, twice.json.error], [409, 'email_taken']);
    const samePhone = await signUp({ ...anna, email: 'other@example.com' });
    assert.deepEqual([samePhone.status, samePhone.json.error], [409, 'phone_taken']);
  });

  it('needs a name, a real email and a long enough password to register', async () => {
    const short = await signUp({ ...anna, password: 'short' });
    assert.deepEqual([short.status, short.json.error], [400, 'weak_password']);
    const noName = await signUp({ ...anna, name: '  ' });
    assert.deepEqual([noName.status, noName.json.error], [400, 'name_required']);
    const badEmail = await signUp({ ...anna, email: 'anna-at-example' });
    assert.deepEqual([badEmail.status, badEmail.json.error], [400, 'invalid_email']);
    const badPhone = await signUp({ ...anna, phone: '12345' });
    assert.deepEqual([badPhone.status, badPhone.json.error], [400, 'invalid_phone']);
  });

  it("can't take a phone that signed up with a code", async () => {
    await register();
    const res = await signUp(anna);
    assert.deepEqual([res.status, res.json.error], [409, 'phone_taken']);
  });

  it('lets a code user add an email and a password, ending their other sessions', async () => {
    const first = await register();
    await call('POST', '/auth/code', { phone: '091123456' }).catch(() => {});
    db.prepare('UPDATE verification_codes SET sent_at = 0').run();
    const second = await register();
    const noEmail = await call('POST', '/auth/password', { password: 'secret-pass' }, second);
    assert.deepEqual([noEmail.status, noEmail.json.error], [400, 'email_required']);
    const set = await call('POST', '/auth/password', { password: 'secret-pass', email: 'Anna@Example.com' }, second);
    assert.deepEqual([set.json.user.email, set.json.user.hasPassword], ['anna@example.com', true]);
    assert.equal((await call('GET', '/auth/me', undefined, first)).status, 401);
    assert.equal((await call('GET', '/auth/me', undefined, second)).status, 200);
    assert.equal((await login({ email: 'anna@example.com', password: 'secret-pass' })).status, 200);
    // Changing only the password keeps the email.
    const change = await call('POST', '/auth/password', { password: 'another-pass' }, second);
    assert.equal(change.json.user.email, 'anna@example.com');
  });

  it("refuses an email another account has", async () => {
    await signUp(anna);
    const token = await register('091654321', 'Mariam');
    const res = await call('POST', '/auth/password', { password: 'secret-pass', email: 'anna@example.com' }, token);
    assert.deepEqual([res.status, res.json.error], [409, 'email_taken']);
  });

  it("gives the account to the phone's owner when they enter a code, email and all", async () => {
    const squatter = (await signUp(anna)).json.token;
    await register('091123456', 'Anna');
    assert.equal((await call('GET', '/auth/me', undefined, squatter)).status, 401);
    const res = await login({ email: 'anna@example.com', password: 'secret-pass' });
    assert.deepEqual([res.status, res.json.error], [401, 'wrong_password']);
    assert.deepEqual(db.prepare('SELECT email FROM users').get(), { email: null });
  });

  it('limits wrong passwords per email', async () => {
    await signUp(anna);
    for (let i = 0; i < PASSWORD_TRIES_PER_EMAIL_PER_HOUR; i++) {
      assert.equal((await login({ email: 'anna@example.com', password: `wrong-${i}-pass` })).status, 401);
    }
    const res = await login({ email: 'anna@example.com', password: 'secret-pass' });
    assert.deepEqual([res.status, res.json.error], [429, 'too_many_password_tries']);
  });

  it('counts wrong passwords sent at the same moment, not only one after another', async () => {
    await signUp(anna);
    const answers = await Promise.all(
      Array.from({ length: 40 }, (_, i) => login({ email: 'anna@example.com', password: `wrong-${i}-pass` })),
    );
    assert.equal(answers.filter((r) => r.status === 401).length, PASSWORD_TRIES_PER_EMAIL_PER_HOUR);
    assert.equal((await login({ email: 'anna@example.com', password: 'secret-pass' })).status, 429);
  });

  it('counts attempts for an email with no account toward the per-email limit', async () => {
    for (let i = 0; i < PASSWORD_TRIES_PER_EMAIL_PER_HOUR; i++) {
      const res = await login({ email: 'nobody@example.com', password: `wrong-${i}-pass` });
      assert.deepEqual([res.status, res.json.error], [401, 'wrong_password']);
    }
    const res = await login({ email: 'nobody@example.com', password: 'secret-pass' });
    assert.deepEqual([res.status, res.json.error], [429, 'too_many_password_tries']);
  });

  it('counts attempts for emails with no account toward the per-IP limit', async () => {
    for (let i = 0; i < PASSWORD_TRIES_PER_IP_PER_HOUR; i++) {
      assert.equal((await login({ email: `nobody${i}@example.com`, password: 'secret-pass' })).status, 401);
    }
    const res = await login({ email: 'someone-else@example.com', password: 'secret-pass' });
    assert.deepEqual([res.status, res.json.error], [429, 'too_many_password_tries']);
  });
});

describe('auth', () => {
  it('signs up with a code, then signs in again without a name', async () => {
    const token = await register('+374 91 12-34-56');
    const me = await call('GET', '/auth/me', undefined, token);
    assert.deepEqual(me.json.user, { id: 1, name: 'Anna', username: null, phone: '+37491123456', email: null, hasPassword: false });

    // The code is used up after signing in.
    const reused = await call('POST', '/auth/verify', { phone: '091123456', code: sent.get('+37491123456') });
    assert.equal(reused.json.error, 'code_expired');
  });

  it('asks a new phone for a name without using up the code', async () => {
    await call('POST', '/auth/code', { phone: '091123456' });
    const code = sent.get('+37491123456');
    const noName = await call('POST', '/auth/verify', { phone: '091123456', code });
    assert.deepEqual([noName.status, noName.json.error], [409, 'name_required']);
    const withName = await call('POST', '/auth/verify', { phone: '091123456', code, name: 'Anna' });
    assert.equal(withName.status, 200);
  });

  it('rejects a bad phone, a wrong code and a too-early resend', async () => {
    const bad = await call('POST', '/auth/code', { phone: '12345' });
    assert.deepEqual([bad.status, bad.json.error], [400, 'invalid_phone']);
    await call('POST', '/auth/code', { phone: '091123456' });
    const again = await call('POST', '/auth/code', { phone: '091123456' });
    assert.deepEqual([again.status, again.json.error], [429, 'code_too_soon']);
    const wrongCode = sent.get('+37491123456') === '000000' ? '111111' : '000000';
    const wrong = await call('POST', '/auth/verify', { phone: '091123456', code: wrongCode, name: 'A' });
    assert.equal(wrong.json.error, 'invalid_code');
  });

  it('shows the code in the response only in test mode', async () => {
    assert.equal((await call('POST', '/auth/code', { phone: '091123456' })).json.devCode, undefined);
    app = createApp(db, { codeSender: sender, showCodes: true });
    const res = await call('POST', '/auth/code', { phone: '093000000' });
    assert.equal(res.json.devCode, sent.get('+37493000000'));
  });

  it('limits how many codes one address can send to different phones', async () => {
    const from = (ip: string, phone: string) =>
      app.request(
        '/auth/code',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) },
        { incoming: { socket: { remoteAddress: ip } } },
      );
    const phone = (i: number) => `0910${String(i).padStart(5, '0')}`;
    for (let i = 0; i < CODES_PER_IP_PER_HOUR; i++) assert.equal((await from('10.0.0.1', phone(i))).status, 200);
    const blocked = await from('10.0.0.1', phone(999));
    assert.deepEqual([blocked.status, ((await blocked.json()) as { error: string }).error], [429, 'too_many_codes']);
    assert.equal((await from('10.0.0.2', phone(999))).status, 200);

    // Behind a proxy the address comes from the proxy's X-Forwarded-For entry, not the client-supplied ones.
    app = createApp(db, { codeSender: sender, trustProxy: true });
    const viaProxy = (i: number) =>
      app.request('/auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `${i}.1.1.1, 10.0.0.3` },
        body: JSON.stringify({ phone: phone(1000 + i) }),
      });
    for (let i = 0; i < CODES_PER_IP_PER_HOUR; i++) assert.equal((await viaProxy(i)).status, 200);
    assert.equal((await viaProxy(99)).status, 429);
  });

  it('counts all addresses of one IPv6 /64 as one client', async () => {
    app = createApp(db, { codeSender: sender, trustProxy: true });
    // One home connection owns a whole /64: 2^64 addresses it can rotate through.
    const viaProxy = (ip: string, i: number) =>
      app.request('/auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({ phone: `0910${String(i).padStart(5, '0')}` }),
      });
    for (let i = 0; i < CODES_PER_IP_PER_HOUR; i++) assert.equal((await viaProxy(`2001:db8:1:2::${i + 1}`, i)).status, 200);
    assert.equal((await viaProxy('2001:0db8:0001:0002:abcd:ef01:2345:6789', 500)).status, 429);
    // Another /64, and an IPv4-mapped address (which is just IPv4), are other clients.
    assert.equal((await viaProxy('2001:db8:1:3::1', 501)).status, 200);
    assert.equal((await viaProxy('::ffff:10.0.0.9', 502)).status, 200);
  });

  it('ends sessions after 180 days', async () => {
    const token = await register();
    db.prepare("UPDATE sessions SET created_at = '2020-01-01T00:00:00.000Z'").run();
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
  });

  it('stores only a hash of the session token, and logging out ends the session', async () => {
    const token = await register();
    const { token_hash } = db.prepare('SELECT token_hash FROM sessions').get() as { token_hash: string };
    assert.notEqual(token_hash, token);
    assert.equal(token_hash, createHash('sha256').update(token).digest('hex'));
    // The stored value itself is not a working token.
    assert.equal((await call('GET', '/auth/me', undefined, token_hash)).status, 401);
    assert.equal((await call('POST', '/auth/logout', undefined, token)).status, 204);
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
  });

  it('keeps everyone signed in when existing session tokens are hashed', async () => {
    // A database as it was before the hashing migration (version 8), with a plain token.
    const old = new Database(':memory:');
    migrate(old, 8);
    old.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
    const fresh = 'b'.repeat(64);
    const expired = 'c'.repeat(64);
    old.prepare('INSERT INTO sessions (token, user_id) VALUES (?, 1)').run(fresh);
    old.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, 1, '2020-01-01T00:00:00.000Z')").run(expired);
    migrate(old);
    const stored = old.prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
    assert.ok(stored.every((s) => s.token_hash !== fresh && s.token_hash !== expired));
    app = createApp(old, { codeSender: sender });
    const me = await call('GET', '/auth/me', undefined, fresh);
    assert.deepEqual([me.status, me.json.user.id], [200, 1]);
    // The sign-in date survives the migration, so the 180-day expiry still applies.
    assert.equal((await call('GET', '/auth/me', undefined, expired)).status, 401);
  });

  it('refuses oversized request bodies before reading them', async () => {
    const big = await call('POST', '/auth/code', { phone: '091123456', pad: 'x'.repeat(100_000) });
    assert.deepEqual([big.status, big.json.error], [413, 'too_large']);
  });

  it('logout invalidates the token', async () => {
    const token = await register();
    assert.equal((await call('POST', '/auth/logout', undefined, token)).status, 204);
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
  });
});

describe('orders', () => {
  it('requires auth', async () => {
    assert.equal((await call('GET', '/orders')).status, 401);
  });

  it("keeps the town the map found, also for the repeat's next orders", async () => {
    const token = await register();
    const body = { ...order, district: 'kotayk', city: 'Abovyan', scheduledAt: nextWednesdayAt10(), repeatEvery: 7 };
    const res = await call('POST', '/orders', body, token);
    assert.equal(res.status, 201);
    assert.deepEqual(db.prepare('SELECT city FROM orders WHERE id = ?').get(res.json.id), { city: 'Abovyan' });
    assert.deepEqual(db.prepare('SELECT city FROM repeat_schedules').get(), { city: 'Abovyan' });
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
    const price = calculatePrice({
      size: '2',
      addons: { deep: false, windows: true },
      scheduledAt: nextWednesdayAt10(),
    });
    assert.deepEqual(
      [res.json.basePrice, res.json.windowsPrice, res.json.total, res.json.hours, res.json.paymentMethod],
      [price.base, price.windows, price.total, 4, 'cash'],
    );
    assert.deepEqual([price.base, price.windows, price.total], [20_700, 4_700, 25_300]);
    assert.deepEqual(
      res.json.events.map((e: { status: string }) => e.status),
      ['searching'],
    );
    const list = await call('GET', '/orders', undefined, token);
    assert.equal(list.json.length, 1);
  });

  it('stores the map pin and district, and rejects a pin outside Armenia', async () => {
    const token = await register();
    const pinned = { ...order, location: { lat: 40.1811, lng: 44.5136 }, district: 'kentron' };
    const res = await call('POST', '/orders', pinned, token);
    assert.deepEqual([res.json.location, res.json.district], [pinned.location, 'kentron']);
    const plain = await call('POST', '/orders', order, token);
    assert.deepEqual([plain.json.location, plain.json.district], [null, null]);
    const far = await call('POST', '/orders', { ...order, location: { lat: 48.85, lng: 2.35 } }, token);
    assert.deepEqual([far.status, far.json.error], [400, 'invalid_location']);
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
    form.append('photo', imageFile());
    const res = await app.request(`/orders/${json.id}/photos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(res.status, 201);
    const { path } = (await res.json()) as { path: string };
    const served = await app.request(path);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('allows at most 5 open orders per client', async () => {
    const token = await register();
    const ids: number[] = [];
    for (let i = 0; i < MAX_OPEN_ORDERS_PER_CLIENT; i++) {
      const res = await call('POST', '/orders', order, token);
      assert.equal(res.status, 201);
      ids.push(res.json.id);
    }
    const refused = await call('POST', '/orders', order, token);
    assert.deepEqual([refused.status, refused.json.error], [409, 'too_many_open_orders']);
    // Another client is not affected.
    assert.equal((await call('POST', '/orders', order, await register('091999999', 'Mariam'))).status, 201);
    // Cancelled and finished orders free a place.
    await call('POST', `/orders/${ids[0]}/cancel`, undefined, token);
    assert.equal((await call('POST', '/orders', order, token)).status, 201);
    addCleaner(db, 'Lusine', '+37491000000');
    assignCleaner(db, ids[1], 1);
    setStatus(db, ids[1], 'on_the_way');
    setStatus(db, ids[1], 'in_progress');
    setStatus(db, ids[1], 'done');
    assert.equal((await call('POST', '/orders', order, token)).status, 201);
    assert.equal((await call('POST', '/orders', order, token)).json.error, 'too_many_open_orders');
  });

  it('allows at most 30 photos per order, and none on a closed order', async () => {
    const token = await register();
    const { json } = await call('POST', '/orders', order, token);
    for (let i = 0; i < MAX_PHOTOS_PER_ORDER; i++) addPhoto(db, 1, json.id, `/uploads/${i}.jpg`);
    assert.throws(() => addPhoto(db, 1, json.id, '/uploads/x.jpg'), { code: 'too_many_photos' });
    const other = await call('POST', '/orders', order, token);
    await call('POST', `/orders/${other.json.id}/cancel`, undefined, token);
    assert.throws(() => addPhoto(db, 1, other.json.id, '/uploads/y.jpg'), { code: 'order_closed' });
  });

  it('refuses a photo over 10 MB without reading it', async () => {
    const token = await register();
    const { json } = await call('POST', '/orders', order, token);
    const res = await app.request(`/orders/${json.id}/photos`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'multipart/form-data; boundary=x',
        'Content-Length': String(11 * 1024 * 1024),
      },
      body: 'x',
    });
    assert.deepEqual([res.status, await res.json()], [413, { error: 'photo_too_large' }]);
  });
});
