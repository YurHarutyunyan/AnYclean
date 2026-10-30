import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { openDb, type DB } from '../src/db';
import { submitOwnApplication } from '../src/services/cleanerSelf';
import {
  ALERTS_PER_MINUTE,
  alertDisputeOpened,
  alertOrderNeedsDispatcher,
  alertOwner,
  alertPayoutRequested,
  type AlertTransport,
  ownerAlertsIdle,
  setOwnerAlerts,
  telegramAlertTransport,
} from '../src/services/ownerAlerts';

const TOKEN = '123456:SECRET-bot-token';
const PUBLIC = 'https://api.example.am';

let db: DB;
let sent: string[];
let logs: string[];
const realLog = console.log;
const realError = console.error;

const transport: AlertTransport = { send: async (text) => void sent.push(text) };

/** A pending applicant with both required photos. */
function applicant(userPhone = '+37491123456') {
  const user = db.prepare("INSERT INTO users (phone, name, password_hash) VALUES (?, 'Anna Hakobyan', '')").run(userPhone);
  const cleaner = db
    .prepare(
      `INSERT INTO cleaners (name, phone, districts, user_id, status, active, applied_at)
       VALUES ('Anna Hakobyan', ?, '["kentron","arabkir"]', ?, 'pending', 0, '2026-03-02T06:00:00Z')`,
    )
    .run(userPhone, user.lastInsertRowid);
  const id = Number(cleaner.lastInsertRowid);
  db.prepare("INSERT INTO cleaner_documents (cleaner_id, kind, storage_key) VALUES (?, 'selfie', 'a'), (?, 'id_front', 'b')").run(id, id);
  return { id, userId: Number(user.lastInsertRowid) };
}

beforeEach(() => {
  db = openDb(':memory:');
  sent = [];
  logs = [];
  console.log = (...args: unknown[]) => void logs.push(args.join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.join(' '));
  setOwnerAlerts(db, transport, `${PUBLIC}/`);
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
});

describe('owner alerts', () => {
  it('tells about a submitted application with first name, district, phone end and the queue, and nothing more', async () => {
    const { userId } = applicant();
    submitOwnApplication(db, userId);
    await ownerAlertsIdle(db);
    assert.deepEqual(sent, [
      `New cleaner application: Anna, Kentron, phone ends ...456, 1 waiting.\n${PUBLIC}/admin/cleaners`,
    ]);
    assert.doesNotMatch(sent[0], /Hakobyan|37491|123456/);
  });

  it('sends each event once: needs a dispatcher (both reasons), dispute, payout', async () => {
    const { id } = applicant();
    alertOrderNeedsDispatcher(db, 7, 'no_cleaner');
    alertOrderNeedsDispatcher(db, 8, 'cleaner_cancelled');
    alertDisputeOpened(db, 9);
    alertPayoutRequested(db, id, 12000);
    await ownerAlertsIdle(db);
    assert.deepEqual(sent, [
      `Order #7 needs a dispatcher: no cleaner is available.\n${PUBLIC}/admin/orders/7`,
      `Order #8 needs a dispatcher: the cleaner cancelled.\n${PUBLIC}/admin/orders/8`,
      `Dispute opened on order #9.\n${PUBLIC}/admin/disputes`,
      `Payout requested: 12 000 AMD by Anna, phone ends ...456.\n${PUBLIC}/admin/payouts`,
    ]);
  });

  it('only logs one line when no transport is set up', async () => {
    setOwnerAlerts(db, null, PUBLIC);
    alertDisputeOpened(db, 9);
    await ownerAlertsIdle(db);
    assert.deepEqual(sent, []);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /Dispute opened on order #9/);
  });

  it('swallows a failing transport, and a missing cleaner', async () => {
    setOwnerAlerts(db, { send: async () => Promise.reject(new Error('boom')) }, PUBLIC);
    assert.doesNotThrow(() => alertDisputeOpened(db, 9));
    assert.doesNotThrow(() => alertPayoutRequested(db, 999, 5000));
    await ownerAlertsIdle(db);
    assert.ok(logs.some((l) => l.includes('Owner alert failed: boom')));
  });

  it('holds back alerts over the minute cap and says so once', async () => {
    const t0 = Date.parse('2026-03-02T06:00:00Z');
    for (let i = 0; i < ALERTS_PER_MINUTE + 10; i++) alertOwner(db, `alert ${i}`, t0 + i * 100);
    await ownerAlertsIdle(db);
    assert.equal(sent.length, ALERTS_PER_MINUTE);
    assert.match(sent[ALERTS_PER_MINUTE - 1], /Too many alerts/);
    assert.equal(sent.filter((s) => s.startsWith('Too many')).length, 1);
    // A minute later alerts flow again.
    alertOwner(db, 'later', t0 + 61_000);
    await ownerAlertsIdle(db);
    assert.equal(sent.at(-1), 'later');
  });
});

describe('the Telegram transport', () => {
  it('posts plain text to the bot API with a timeout', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    await telegramAlertTransport(TOKEN, '42', { fetch }).send('hello');
    assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(calls[0].init.method, 'POST');
    assert.ok(calls[0].init.signal);
    assert.equal(JSON.parse(calls[0].init.body as string).text, 'hello');
    assert.equal(JSON.parse(calls[0].init.body as string).chat_id, '42');
  });

  it('never puts the token in an error or a log line', async () => {
    const failures = [
      (async () => {
        throw new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`);
      }) as unknown as typeof globalThis.fetch,
      (async () => new Response(`bad bot${TOKEN}`, { status: 401 })) as unknown as typeof globalThis.fetch,
    ];
    for (const fetch of failures) {
      setOwnerAlerts(db, telegramAlertTransport(TOKEN, '42', { fetch }), PUBLIC);
      alertDisputeOpened(db, 9);
      await ownerAlertsIdle(db);
    }
    assert.equal(logs.length, 2);
    assert.ok(logs.every((l) => l.includes('Owner alert failed') && !l.includes('SECRET') && !l.includes('api.telegram.org')));
  });
});
