import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import type { EmailSender } from '../src/services/email';
import {
  checkReset,
  MAX_RESET_ATTEMPTS_PER_DAY,
  MAX_RESET_SENDS_PER_DAY,
  requestReset,
  RESET_RESEND_AFTER_S,
} from '../src/services/passwordReset';
import { memoryPhotoStorage } from '../src/services/photoStorage';

let db: DB;
let app: ReturnType<typeof createApp>;
/** Emails "sent", newest last. */
const mails: { to: string; subject: string; text: string }[] = [];
const sender: EmailSender = {
  name: 'dev',
  send: async (to, subject, text) => void mails.push({ to, subject, text }),
};
const lastCode = () => mails.at(-1)!.text.match(/\d{6}/)![0];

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

const anna = { name: 'Anna', email: 'anna@example.com', phone: '091123456', password: 'secret-pass' };
const signUp = async () => (await call('POST', '/auth/password/register', anna)).json.token as string;
const forgot = (email = anna.email, language?: string) => call('POST', '/auth/password/forgot', { email, language });
const reset = (code: string, password = 'brand-new-pass', email = anna.email) =>
  call('POST', '/auth/password/reset', { email, code, password });

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { emailSender: sender, photos: memoryPhotoStorage() });
  mails.length = 0;
});

describe('forgot password', () => {
  it('emails a code; the code sets a new password, signs in and ends the other sessions', async () => {
    const old = await signUp();
    const res = await forgot('Anna@Example.com ', 'en');
    assert.equal(res.status, 200);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'anna@example.com');
    assert.match(mails[0].subject, /AnYclean/);

    const done = await reset(lastCode());
    assert.equal(done.status, 200);
    assert.equal(done.json.user.email, 'anna@example.com');
    assert.equal((await call('GET', '/auth/me', undefined, old)).status, 401);
    assert.equal((await call('GET', '/auth/me', undefined, done.json.token)).status, 200);
    assert.equal((await call('POST', '/auth/password/login', { email: anna.email, password: 'secret-pass' })).status, 401);
    assert.equal((await call('POST', '/auth/password/login', { email: anna.email, password: 'brand-new-pass' })).status, 200);
    // The code is used up.
    assert.equal((await reset(lastCode(), 'yet-another-pass')).json.error, 'code_expired');
  });

  it('answers the same for an email that has no account, and sends nothing', async () => {
    await signUp();
    const known = await forgot();
    const unknown = await forgot('nobody@example.com');
    assert.deepEqual([unknown.status, unknown.json], [known.status, known.json]);
    assert.deepEqual(mails.map((m) => m.to), ['anna@example.com']);
  });

  it('sends nothing to an account that only signs in with Telegram codes', async () => {
    db.prepare("INSERT INTO users (phone, name, password_hash, email) VALUES ('+37491123456', 'Anna', '', 'anna@example.com')").run();
    assert.equal((await forgot()).status, 200);
    assert.equal(mails.length, 0);
  });

  it('refuses a wrong code, locks after 10 tries, and an expired one', async () => {
    await signUp();
    await forgot();
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_RESET_ATTEMPTS_PER_DAY; i++) assert.equal((await reset(wrong)).json.error, 'invalid_code');
    assert.equal((await reset(right)).json.error, 'too_many_attempts');

    // A day after the codes above, which were made with the real clock.
    const t0 = new Date();
    await requestReset(db, sender, anna.email, 'en', new Date(t0.getTime() + 86_400_000));
    const code = lastCode();
    assert.throws(() => checkReset(db, anna.email, code, new Date(t0.getTime() + 86_400_000 + 16 * 60_000)), {
      code: 'code_expired',
    });
  });

  it('limits sends: one a minute and ten a day, quietly', async () => {
    await signUp();
    const t0 = new Date('2026-10-27T10:00:00Z');
    const at = (s: number) => new Date(t0.getTime() + s * 1000);
    for (let i = 0; i < 11; i++) await requestReset(db, sender, anna.email, 'en', at(i * 3600));
    assert.equal(mails.length, MAX_RESET_SENDS_PER_DAY);
    await requestReset(db, sender, anna.email, 'en', at(11 * 3600 + 30));
    assert.equal(mails.length, MAX_RESET_SENDS_PER_DAY);
    await requestReset(db, sender, anna.email, 'en', at(86_400 + 5));
    assert.equal(mails.length, MAX_RESET_SENDS_PER_DAY + 1);
    // Too soon after the last one.
    await requestReset(db, sender, anna.email, 'en', at(86_400 + 5 + RESET_RESEND_AFTER_S - 1));
    assert.equal(mails.length, MAX_RESET_SENDS_PER_DAY + 1);
  });

  it('a new code does not give new tries: wrong codes count over 24 hours', async () => {
    await signUp();
    const t0 = new Date('2026-10-27T10:00:00Z');
    const at = (s: number) => new Date(t0.getTime() + s * 1000);
    const wrongFor = (right: string) => (right === '000000' ? '111111' : '000000');
    let tries = 0;
    for (let send = 0; tries < MAX_RESET_ATTEMPTS_PER_DAY; send++) {
      await requestReset(db, sender, anna.email, 'en', at(send * 120));
      const right = lastCode();
      for (let i = 0; i < 3 && tries < MAX_RESET_ATTEMPTS_PER_DAY; i++, tries++) {
        assert.throws(() => checkReset(db, anna.email, wrongFor(right), at(send * 120 + 1)), { code: 'invalid_code' });
      }
    }
    await requestReset(db, sender, anna.email, 'en', at(3600));
    assert.throws(() => checkReset(db, anna.email, lastCode(), at(3601)), { code: 'too_many_attempts' });
    // The next day's first code gets fresh tries.
    await requestReset(db, sender, anna.email, 'en', at(86_400 + 1));
    assert.doesNotThrow(() => checkReset(db, anna.email, lastCode(), at(86_400 + 2)));
  });

  it('needs a valid email and a long enough new password', async () => {
    await signUp();
    assert.equal((await call('POST', '/auth/password/forgot', { email: 'nope' })).json.error, 'invalid_email');
    await forgot();
    assert.equal((await reset(lastCode(), 'short')).json.error, 'weak_password');
  });

  it('shows the code in the response only in test mode', async () => {
    await signUp();
    assert.equal((await forgot()).json.devCode, undefined);
    db.prepare('UPDATE password_resets SET sent_at = 0').run();
    app = createApp(db, { emailSender: sender, photos: memoryPhotoStorage(), showCodes: true });
    assert.match((await forgot()).json.devCode, /^\d{6}$/);
  });

  it('answers the same when the email service fails, so errors do not reveal which emails have accounts', async () => {
    await signUp();
    app = createApp(db, {
      photos: memoryPhotoStorage(),
      emailSender: { name: 'dev', send: async () => { throw new Error('down'); } },
    });
    const known = await forgot();
    const unknown = await forgot('nobody@example.com');
    assert.deepEqual([known.status, known.json], [unknown.status, unknown.json]);
  });
});
