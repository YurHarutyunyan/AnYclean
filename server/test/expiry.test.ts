// Orders nobody will take or pay for are closed by the scheduler instead of staying open forever.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { hashToken, openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import { startDispatch } from '../src/services/dispatch';
import { testProvider } from '../src/services/payments';
import { expireOrders, UNPAID_CARD_MINUTES } from '../src/services/expiry';
import { createOrder } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { signedIn } from './panel';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';

class FakePush implements PushTransport {
  sent: PushMessage[] = [];
  send = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    this.sent.push(...messages);
    return messages.map((_, i) => ({ status: 'ok', id: `t${this.sent.length}-${i}` }));
  };
  receipts = async () => ({});
}

let db: DB;
let push: FakePush;
const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const inDays = (days: number) => `${yerevanDateKey(new Date(NOW + days * 86_400_000))}T10:00:00+04:00`;

function order(paymentMethod: 'cash' | 'card' = 'cash', scheduledAt: string | null = inDays(2)) {
  return createOrder(db, 1, {
    address: 'Abovyan 1',
    location: { lat: 40.18, lng: 44.51 },
    district: 'kentron',
    scheduledAt,
    apartmentSize: '2',
    deep: false,
    windows: false,
    notes: '',
    paymentMethod,
  });
}

const state = (id: number) =>
  db.prepare('SELECT status, payment_status, dispatch_round FROM orders WHERE id = ?').get(id) as {
    status: string;
    payment_status: string;
    dispatch_round: number;
  };
const setCreated = (id: number, at: string) => db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(at, id);
const setStart = (id: number, at: string) => db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(at, id);
const lastEvent = (id: number) =>
  db.prepare('SELECT status, kind, detail FROM order_events WHERE order_id = ? ORDER BY id DESC').get(id);

beforeEach(() => {
  db = openDb(':memory:');
  push = new FakePush();
  createApp(db, { push });
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, 1)').run(hashToken('a'.repeat(64)));
  db.prepare("INSERT INTO push_tokens (token, user_id, session_hash, language) VALUES (?, 1, ?, 'en')").run(
    'ExpoPushToken[client]',
    hashToken('a'.repeat(64)),
  );
});

describe('card orders nobody paid for', () => {
  it(`are cancelled after ${UNPAID_CARD_MINUTES} minutes, and the client is told`, async () => {
    const stale = order('card');
    const fresh = order('card');
    const paid = order('card');
    const cash = order('cash');
    setCreated(stale, minutesAgo(31));
    setCreated(fresh, minutesAgo(10));
    setCreated(paid, minutesAgo(60));
    setCreated(cash, minutesAgo(60));
    db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = 'p1' WHERE id = ?").run(paid);

    assert.deepEqual(expireOrders(db, NOW), [stale]);
    assert.equal(state(stale).status, 'cancelled');
    assert.deepEqual(lastEvent(stale), { status: 'cancelled', kind: 'expired', detail: 'unpaid' });
    for (const id of [fresh, paid, cash]) assert.equal(state(id).status, 'searching');

    await pushIdle(db);
    assert.deepEqual(push.sent.map((m) => m.title), ['Order cancelled: not paid']);
    assert.equal(push.sent[0].data.orderId, stale);
  });

  it('are also cancelled when the payment failed, but not when a repeat made them for later', () => {
    const failed = order('card');
    const repeat = order('card');
    for (const id of [failed, repeat]) setCreated(id, minutesAgo(120));
    db.prepare("UPDATE orders SET payment_status = 'failed', payment_id = 'p1' WHERE id = ?").run(failed);
    db.prepare("INSERT INTO order_events (order_id, status, kind, detail) VALUES (?, 'searching', 'repeat', '1')").run(repeat);
    assert.deepEqual(expireOrders(db, NOW), [failed]);
    assert.equal(state(repeat).status, 'searching');
  });
});

describe('orders whose time has passed', () => {
  it('are cancelled when still waiting for a cleaner, and the client is told', async () => {
    const past = order();
    const future = order();
    const asap = order('cash', null);
    const assigned = order();
    setStart(past, new Date(NOW - 3_600_000).toISOString());
    setStart(assigned, new Date(NOW - 3_600_000).toISOString());
    db.prepare("UPDATE orders SET status = 'assigned' WHERE id = ?").run(assigned);

    assert.deepEqual(expireOrders(db, NOW), [past]);
    assert.deepEqual(lastEvent(past), { status: 'cancelled', kind: 'expired', detail: 'no_cleaner' });
    for (const id of [future, asap]) assert.equal(state(id).status, 'searching');
    assert.equal(state(assigned).status, 'assigned');

    await pushIdle(db);
    assert.deepEqual(push.sent.map((m) => m.title), ['No cleaner found']);
  });

  it('owe the client a refund when paid by card', () => {
    const id = order('card');
    db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = 'p1' WHERE id = ?").run(id);
    setStart(id, new Date(NOW - 3_600_000).toISOString());
    expireOrders(db, NOW);
    assert.deepEqual([state(id).status, state(id).payment_status], ['cancelled', 'refund_due']);
  });

  it('are not offered to cleaners', () => {
    const past = order();
    const future = order();
    setStart(past, new Date(NOW - 3_600_000).toISOString());
    assert.equal(startDispatch(db, past, NOW), null);
    assert.equal(state(past).dispatch_round, 0);
    startDispatch(db, future, NOW);
    assert.equal(state(future).dispatch_round, 1);
  });
});

describe('the panel', () => {
  it("won't offer an order again once its time has passed, and says why", async () => {
    const id = order();
    setStart(id, new Date(NOW - 3_600_000).toISOString());
    const p = await signedIn(createApp(db, { adminPassword: 'pw' }));
    const res = await p.post(`/admin/orders/${id}/dispatch`);
    assert.equal(res.headers.get('Location'), `/admin/orders/${id}?error=start_passed`);
    assert.equal(state(id).dispatch_round, 0);
  });
});

describe('the scheduler', () => {
  it('closes them in its run', async () => {
    const id = order('card');
    setCreated(id, minutesAgo(45));
    const silent = { name: 'test', send: async () => {} };
    await scheduler({ db, notifier: silent, photos: memoryPhotoStorage() })(NOW);
    assert.equal(state(id).status, 'cancelled');
  });

  it('does not call a card order unpaid when the payment check failed', async () => {
    const id = order('card');
    setCreated(id, minutesAgo(45));
    db.prepare("UPDATE orders SET payment_id = 'p1', payment_status = 'pending' WHERE id = ?").run(id);
    const silent = { name: 'test', send: async () => {} };
    const down = {
      name: 'test',
      create: async () => ({ paymentId: 'x', url: 'x' }),
      status: async (): Promise<'paid'> => {
        throw new Error('bank down');
      },
    };
    await scheduler({ db, notifier: silent, photos: memoryPhotoStorage(), payments: down, reportError: () => {} })(NOW);
    assert.equal(state(id).status, 'searching');
  });

  it('leaves an order whose payment page was opened a few minutes ago, and closes the page of one it cancels', async () => {
    const provider = testProvider('http://localhost:3000');
    const opening = order('card');
    const idle = order('card');
    setCreated(opening, minutesAgo(45));
    setCreated(idle, minutesAgo(45));
    const pay = (id: number) => provider.create({ orderId: id, amount: 1, description: '', returnBase: 'x', idempotencyKey: `k-${id}` });
    const a = await pay(opening);
    const b = await pay(idle);
    const set = db.prepare("UPDATE orders SET payment_id = ?, payment_status = 'pending', payment_started_at = ? WHERE id = ?");
    set.run(a.paymentId, minutesAgo(5), opening);
    set.run(b.paymentId, minutesAgo(15), idle);
    const silent = { name: 'test', send: async () => {} };
    await scheduler({ db, notifier: silent, photos: memoryPhotoStorage(), payments: provider })(NOW);
    assert.equal(state(opening).status, 'searching');
    assert.equal(provider.get(a.paymentId)?.status, 'pending');
    assert.equal(state(idle).status, 'cancelled');
    assert.equal(provider.get(b.paymentId)?.status, 'failed');
  });
});
