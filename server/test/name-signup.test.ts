import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { createApp } from '../src/app';
import { PASSWORD_TRIES_PER_EMAIL_PER_HOUR } from '../src/routes/auth';
import { PHONE_TAKEN_PER_USER_PER_HOUR } from '../src/routes/orders';
import { migrate, openDb, type DB } from '../src/db';
import { findClient } from '../src/services/clients';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import type { CodeSender } from '../src/services/verification';
import { signedIn } from './panel';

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
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : null, text };
}

const signUp = (name: string, password = 'secret-pass') => call('POST', '/auth/password/register', { name, password });
const login = (loginName: string, password = 'secret-pass') =>
  call('POST', '/auth/password/login', { login: loginName, password });

/** Signs in with a Telegram code (making the account if needed). */
async function viaCode(phone: string, name = 'Code User') {
  await call('POST', '/auth/code', { phone });
  const res = await call('POST', '/auth/verify', { phone, code: sent.get(phone), name });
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
const book = (token: string, extra: object = {}) => call('POST', '/orders', { ...order, ...extra }, token);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { codeSender: sender, adminPassword: 'pw', photos: memoryPhotoStorage() });
  sent.clear();
});

describe('signing up with a name and a password', () => {
  it('makes an account with no phone and no email, and logs in by name in any case', async () => {
    const up = await signUp('  Anna   Petrosyan ');
    assert.equal(up.status, 201);
    assert.deepEqual(up.json.user, {
      id: 1,
      name: 'Anna Petrosyan',
      username: 'Anna Petrosyan',
      phone: null,
      email: null,
      hasPassword: true,
    });
    const again = await login('anna petrosyan');
    assert.equal(again.status, 200);
    assert.equal((await call('GET', '/auth/me', undefined, again.json.token)).json.user.username, 'Anna Petrosyan');
    const wrong = await login('Anna Petrosyan', 'not-the-one');
    assert.deepEqual([wrong.status, wrong.json.error], [401, 'wrong_password']);
    assert.deepEqual([(await login('nobody')).status, (await login('nobody')).json.error], [401, 'wrong_password']);
  });

  it('answers an unknown login, a code-only account and a wrong password alike', async () => {
    await signUp('Anna');
    await viaCode('+37491123456');
    db.prepare("UPDATE users SET email = 'code@example.com' WHERE phone = '+37491123456'").run();
    const answers = [await login('Anna', 'not-the-one'), await login('nobody'), await login('code@example.com')];
    for (const res of answers) assert.deepEqual([res.status, res.json], [401, { error: 'wrong_password' }]);
  });

  it('refuses a taken name in any case and any Unicode form', async () => {
    assert.equal((await signUp('Anna')).status, 201);
    for (const twin of ['anna', ' ANNA ']) {
      const res = await signUp(twin);
      assert.deepEqual([res.status, res.json.error], [409, 'name_taken']);
    }
    assert.equal((await signUp('Աննա')).status, 201);
    assert.equal((await signUp('ԱՆՆԱ')).json.error, 'name_taken');
    assert.equal((await signUp('Анна')).status, 201);
    assert.equal((await signUp('АННА')).json.error, 'name_taken');
    assert.equal((await signUp('Zo\u00e9')).status, 201);
    assert.equal((await signUp('ZOE\u0301'.replace('ZOE', 'Zoe'))).json.error, 'name_taken'); // e + combining acute
    assert.equal((await login('ԱՆՆԱ')).status, 200);
  });

  it('checks the name, the password and the shape', async () => {
    for (const bad of ['A', 'x'.repeat(41), 'a@b.am', 'bad<name>', '   ']) {
      const res = await signUp(bad);
      assert.equal(res.status, 400, bad);
    }
    assert.equal((await signUp('Valid', 'short')).json.error, 'weak_password');
    // Older builds: name, email, phone and password in one body; the name is only a display name.
    const old = await call('POST', '/auth/password/register', {
      name: 'Old Anna!',
      email: 'old@example.com',
      phone: '091123456',
      password: 'secret-pass',
    });
    assert.equal(old.status, 201);
    assert.equal(old.json.user.username, null);
    assert.equal((await login('OLD@example.com')).status, 200);
    const oldLogin = await call('POST', '/auth/password/login', { email: 'old@example.com', password: 'secret-pass' });
    assert.equal(oldLogin.status, 200);
    const half = await call('POST', '/auth/password/register', { name: 'Half', email: 'h@example.com', password: 'secret-pass' });
    assert.equal(half.status, 400);
  });

  it('limits wrong passwords per login name', async () => {
    await signUp('Anna');
    for (let i = 0; i < PASSWORD_TRIES_PER_EMAIL_PER_HOUR; i++) assert.equal((await login('Anna', 'wrong-pass-1')).status, 401);
    assert.equal((await login('anna', 'secret-pass')).json.error, 'too_many_password_tries');
  });

  it('lets a code user choose a login name', async () => {
    await signUp('Taken');
    const token = await viaCode('+37491123456');
    const taken = await call('POST', '/auth/username', { name: 'taken' }, token);
    assert.deepEqual([taken.status, taken.json.error], [409, 'name_taken']);
    assert.equal((await call('POST', '/auth/username', { name: 'a@b' }, token)).status, 400);
    const ok = await call('POST', '/auth/username', { name: 'Code Anna' }, token);
    assert.equal(ok.json.user.username, 'Code Anna');
    // With a password set (no email needed) the name signs in.
    assert.equal((await call('POST', '/auth/password', { password: 'secret-pass' }, token)).status, 200);
    assert.equal((await login('code anna')).status, 200);
  });

  it('gives the account to the phone\'s owner who enters a code, login name and all', async () => {
    const token = (await signUp('Squatter')).json.token;
    assert.equal((await book(token, { phone: '091999999' })).status, 201);
    await viaCode('+37491999999', 'Owner');
    assert.equal((await login('Squatter')).json.error, 'wrong_password');
  });
});

describe('the phone when ordering', () => {
  it('is required for an account without one, then saved to it', async () => {
    const token = (await signUp('Anna')).json.token;
    const none = await book(token);
    assert.deepEqual([none.status, none.json.error], [400, 'phone_required']);
    assert.equal((await book(token, { phone: '12345' })).json.error, 'invalid_phone');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, 0);
    const ok = await book(token, { phone: '091 12 34 56' });
    assert.equal(ok.status, 201);
    assert.equal((await call('GET', '/auth/me', undefined, token)).json.user.phone, '+37491123456');
    // Saved: the next order needs no phone.
    assert.equal((await book(token)).status, 201);
    assert.equal(findClient(db, 'anna')!.phone, '+37491123456');
  });

  it('refuses orders and edits sending a phone after too many phone_taken answers in an hour', async () => {
    await viaCode('+37491123456');
    const token = (await signUp('Anna')).json.token;
    const first = await book(token, { phone: '091555555' });
    assert.equal(first.status, 201);
    for (let i = 0; i < PHONE_TAKEN_PER_USER_PER_HOUR; i++) {
      assert.equal((await book(token, { phone: '091123456' })).json.error, 'phone_taken');
    }
    const tooMany = await book(token, { phone: '091123456' });
    assert.deepEqual([tooMany.status, tooMany.json.error], [429, 'too_many_requests']);
    assert.equal((await book(token, { phone: '091777777' })).status, 429);
    const edit = await call('POST', `/orders/${first.json.id}/edit`, { phone: '091777777' }, token);
    assert.deepEqual([edit.status, edit.json.error], [429, 'too_many_requests']);
    // Without a phone the account still books and edits.
    assert.equal((await book(token)).status, 201);
    assert.equal((await call('POST', `/orders/${first.json.id}/edit`, { notes: 'Gate code 12' }, token)).status, 200);
  });

  it('refuses a number of another account and creates nothing', async () => {
    await viaCode('+37491123456');
    const token = (await signUp('Anna')).json.token;
    const res = await book(token, { phone: '091123456' });
    assert.deepEqual([res.status, res.json.error], [409, 'phone_taken']);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n, 0);
    assert.equal((await call('GET', '/auth/me', undefined, token)).json.user.phone, null);
  });

  it('leaves a code account its sign-in phone and keeps the other number on the order', async () => {
    const token = await viaCode('+37491123456');
    assert.equal((await book(token)).status, 201); // no phone needed: the account has one
    const res = await book(token, { phone: '077 000 111' });
    assert.equal(res.status, 201);
    assert.equal((await call('GET', '/auth/me', undefined, token)).json.user.phone, '+37491123456');
    const { get } = await signedIn(app);
    assert.match(await (await get(`/admin/orders/${res.json.id}`)).text(), /\+37477000111/);
  });
});

describe('accounts without a phone', () => {
  it('show in the panel, can have a password set and can be deleted', async () => {
    const token = (await signUp('Nameonly')).json.token;
    const { get, post } = await signedIn(app);
    const page = await (await get('/admin/clients?phone=nameonly')).text();
    assert.match(page, /Nameonly/);
    assert.match(page, /no phone/);
    assert.equal(findClient(db, 'NAMEONLY')!.phone, null);
    const { id } = findClient(db, 'nameonly')!;
    const set = await post(`/admin/clients/${id}/password`, { password: 'new-password', phone: 'nameonly' });
    assert.match(set.headers.get('Location')!, /done=client_password/);
    assert.equal((await call('GET', '/auth/me', undefined, token)).status, 401);
    assert.equal((await login('nameonly', 'new-password')).status, 200);
  });

  it('can have orders with no phone anywhere (old data) without breaking the panel, and be deleted', async () => {
    const token = (await signUp('Nophone')).json.token;
    const created = await book(token, { phone: '091777777' });
    db.prepare('UPDATE orders SET contact_phone = NULL').run();
    db.prepare('UPDATE users SET phone = NULL').run();
    const { get } = await signedIn(app);
    for (const path of ['/admin', '/admin?status=all', `/admin/orders/${created.json.id}`, '/admin/today', '/admin/cash', '/admin/stats', '/admin/promo']) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.doesNotMatch(await res.text(), />null</, path);
    }
    assert.equal((await get('/admin?status=all&q=091777')).status, 200);
    const gone = await call('DELETE', '/auth/account', undefined, token);
    assert.equal(gone.status, 204);
  });
});

describe('the users migration on an existing database', () => {
  it('keeps users, orders, sessions and cleaners, and allows a missing phone', () => {
    const latest = openDb(':memory:').pragma('user_version', { simple: true }) as number;
    const old = new Database(':memory:');
    old.pragma('foreign_keys = ON');
    migrate(old, latest - 3);
    old.prepare("INSERT INTO users (id, name, phone, password_hash, email, phone_verified) VALUES (1, 'A', '+37491111111', 'h', 'a@x.am', 0)").run();
    old.prepare("INSERT INTO users (id, name, phone, password_hash) VALUES (2, 'B', '+37492222222', '')").run();
    old.prepare("INSERT INTO sessions (token_hash, user_id) VALUES ('t1', 1)").run();
    old.prepare("INSERT INTO cleaners (id, name, phone, user_id) VALUES (1, 'C', '+37493333333', 2)").run();
    old.prepare(
      `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
       VALUES (1, 'x', '2', 3, 0, 0, 0, 1, 'searching')`,
    ).run();
    old.prepare('INSERT INTO favourite_cleaners (client_id, cleaner_id) VALUES (1, 1)').run();

    migrate(old);
    assert.equal(old.pragma('user_version', { simple: true }), latest);
    assert.equal(old.pragma('foreign_keys', { simple: true }), 1);
    assert.deepEqual(old.pragma('foreign_key_check'), []);
    assert.deepEqual(old.prepare('SELECT id, phone, email, phone_verified AS v, username FROM users ORDER BY id').all(), [
      { id: 1, phone: '+37491111111', email: 'a@x.am', v: 0, username: null },
      { id: 2, phone: '+37492222222', email: null, v: 1, username: null },
    ]);
    for (const [table, n] of [['sessions', 1], ['cleaners', 1], ['orders', 1], ['favourite_cleaners', 1]] as const) {
      assert.equal((old.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, n, table);
    }
    // Foreign keys still point at users: an order of a missing user is refused.
    assert.throws(() => old.prepare("INSERT INTO sessions (token_hash, user_id) VALUES ('t2', 99)").run());
    // Phones may be missing now (several), but are still unique; so are emails and login names.
    const add = old.prepare('INSERT INTO users (name, phone, password_hash, username, username_key) VALUES (?, ?, \'\', ?, ?)');
    add.run('N1', null, 'N1', 'n1');
    add.run('N2', null, null, null);
    assert.throws(() => add.run('N3', '+37491111111', null, null));
    assert.throws(() => add.run('N4', null, 'n1', 'n1'));
    assert.throws(() => old.prepare("INSERT INTO users (name, phone, password_hash, email) VALUES ('E', NULL, '', 'A@X.am')").run());
  });
});
