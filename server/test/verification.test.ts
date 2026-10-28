import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { openDb, type DB } from '../src/db';
import { resendSender } from '../src/services/email';
import { expoTransport } from '../src/services/push';
import { checkCode, type CodeSender, consumeCode, requestCode, telegramSender } from '../src/services/verification';

let db: DB;
const sender: CodeSender = { channel: 'dev', send: async () => ({}) };
const PHONE = '+37491123456';
const at = (s: number) => new Date(Date.UTC(2026, 9, 26, 10) + s * 1000);

beforeEach(() => {
  db = openDb(':memory:');
});

describe('verification codes', () => {
  it('expires after 5 minutes', async () => {
    const { code } = await requestCode(db, sender, PHONE, at(0));
    assert.doesNotThrow(() => checkCode(db, sender, PHONE, code, at(299)));
    assert.throws(() => checkCode(db, sender, PHONE, code, at(301)), { code: 'code_expired' });
  });

  it('allows a resend after a minute, at most 5 per hour', async () => {
    await requestCode(db, sender, PHONE, at(0));
    await assert.rejects(requestCode(db, sender, PHONE, at(30)), { code: 'code_too_soon' });
    for (let i = 1; i <= 4; i++) await requestCode(db, sender, PHONE, at(i * 60));
    await assert.rejects(requestCode(db, sender, PHONE, at(5 * 60)), { code: 'too_many_codes' });
    await requestCode(db, sender, PHONE, at(3600));
  });

  it('allows at most 10 codes a day', async () => {
    // 5 in the first hour, 5 in the second; then the day is used up although a new hour has started.
    for (let i = 0; i < 5; i++) await requestCode(db, sender, PHONE, at(i * 60));
    for (let i = 0; i < 5; i++) await requestCode(db, sender, PHONE, at(3600 + i * 60));
    await assert.rejects(requestCode(db, sender, PHONE, at(7200)), { code: 'too_many_codes_today' });
    await assert.rejects(requestCode(db, sender, PHONE, at(86_399)), { code: 'too_many_codes_today' });
    await requestCode(db, sender, PHONE, at(86_400));
  });

  it('starts counting the day for phones that asked for codes before the daily cap existed', async () => {
    await requestCode(db, sender, PHONE, at(0));
    db.prepare('UPDATE verification_codes SET day_start = 0, sends_in_day = 0').run();
    for (let i = 1; i <= 4; i++) await requestCode(db, sender, PHONE, at(i * 60));
    const row = db.prepare('SELECT day_start, sends_in_day FROM verification_codes').get();
    assert.deepEqual({ ...(row as object) }, { day_start: Math.floor(at(60).getTime() / 1000), sends_in_day: 4 });
  });

  it('locks the code after 5 wrong attempts', async () => {
    const { code } = await requestCode(db, sender, PHONE, at(0));
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.throws(() => checkCode(db, sender, PHONE, wrong, at(1)), { code: 'invalid_code' });
    assert.throws(() => checkCode(db, sender, PHONE, code, at(1)), { code: 'too_many_attempts' });
  });

  it('sends one code when requests for a phone arrive at the same time', async () => {
    let sends = 0;
    const slow: CodeSender = {
      channel: 'telegram',
      send: () => new Promise((ok) => setTimeout(() => ok({}), 10, sends++)),
    };
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => requestCode(db, slow, PHONE, at(0))));
    assert.equal(sends, 1);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  });

  it('keeps the old code when sending fails', async () => {
    const { code } = await requestCode(db, sender, PHONE, at(0));
    const failing: CodeSender = { channel: 'telegram', send: async () => Promise.reject(new Error('down')) };
    await assert.rejects(requestCode(db, failing, PHONE, at(90)));
    assert.doesNotThrow(() => checkCode(db, sender, PHONE, code, at(91)));
    consumeCode(db, PHONE);
    assert.throws(() => checkCode(db, sender, PHONE, code, at(92)), { code: 'code_expired' });
  });

  it('clears a used code but keeps the send limits', async () => {
    const { code } = await requestCode(db, sender, PHONE, at(0));
    for (let i = 1; i <= 4; i++) await requestCode(db, sender, PHONE, at(i * 60));
    consumeCode(db, PHONE);
    const row = db.prepare('SELECT code_hash, request_id, sends_in_hour, sends_in_day FROM verification_codes').get();
    assert.deepEqual({ ...(row as object) }, { code_hash: '', request_id: null, sends_in_hour: 5, sends_in_day: 5 });
    assert.throws(() => checkCode(db, sender, PHONE, code, at(250)), { code: 'code_expired' });
    // The hour's 5 sends are still counted, and the resend wait still applies.
    await assert.rejects(requestCode(db, sender, PHONE, at(5 * 60)), { code: 'too_many_codes' });
    const next = await requestCode(db, sender, PHONE, at(3600));
    assert.doesNotThrow(() => checkCode(db, sender, PHONE, next.code, at(3601)));
  });
});

describe('outside services that hang', () => {
  // A fetch that never answers, until its abort signal fires (like a stuck connection).
  const hanging = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as typeof fetch;

  it('gives up on Telegram and reports a failed send instead of waiting for minutes', async () => {
    const telegram = telegramSender('token', { fetch: hanging, timeoutMs: 20 });
    await assert.rejects(telegram.send(PHONE, '123456'), { code: 'code_send_failed', status: 502 });
  });

  it('gives up on Resend', async () => {
    const mail = resendSender('key', 'a@b.am', { fetch: hanging, timeoutMs: 20 });
    await assert.rejects(mail.send('x@y.am', 's', 't'), { code: 'email_send_failed', status: 502 });
  });

  it('gives up on Expo', async () => {
    await assert.rejects(expoTransport({ fetch: hanging, timeoutMs: 20 }).receipts(['x']));
  });
});
