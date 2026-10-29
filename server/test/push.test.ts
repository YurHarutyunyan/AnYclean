import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { hashToken, openDb, type DB } from '../src/db';
import { deleteAccount } from '../src/services/account';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { addCleaner, assignCleaner, revertToAssigned, setConfirmation, setStatus } from '../src/services/orders';
import { testProvider, type TestProvider } from '../src/services/payments';
import { createRepeatOrders } from '../src/services/repeats';
import { rescheduleOrder } from '../src/services/reschedule';
import {
  checkReceipts,
  expoTransport,
  type PushMessage,
  type PushReceipt,
  type PushTicket,
  type PushTransport,
  pushIdle,
  RECEIPT_DELAY_MS,
  sendMessages,
} from '../src/services/push';

/** A fake Expo push service: records what was sent and answers with scripted tickets and receipts. */
class FakePush implements PushTransport {
  batches: PushMessage[][] = [];
  /** Per token: the ticket error to answer with (e.g. DeviceNotRegistered); otherwise ok. */
  ticketErrors = new Map<string, string>();
  receiptAnswers: Record<string, PushReceipt> = {};
  receiptRequests: string[][] = [];
  private next = 0;

  get sent() {
    return this.batches.flat();
  }

  send = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    this.batches.push(messages);
    return messages.map((m) => {
      const error = this.ticketErrors.get(m.to);
      return error
        ? { status: 'error', message: error, details: { error } }
        : { status: 'ok', id: `ticket-${++this.next}` };
    });
  };

  receipts = async (ids: string[]) => {
    this.receiptRequests.push(ids);
    return Object.fromEntries(ids.filter((id) => this.receiptAnswers[id]).map((id) => [id, this.receiptAnswers[id]]));
  };
}

let db: DB;
let push: FakePush;
let provider: TestProvider;
let app: ReturnType<typeof createApp>;

const PHONE_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const PHONE_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

const order = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '' };

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : text };
}

/** A client with a session; returns the session token. */
function client(phone: string, name: string, session: string): string {
  const { lastInsertRowid } = db
    .prepare("INSERT INTO users (phone, name, password_hash) VALUES (?, ?, '')")
    .run(phone, name);
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hashToken(session), lastInsertRowid);
  return session;
}

const anna = 'a'.repeat(64);
const anna2 = 'c'.repeat(64);
const boris = 'b'.repeat(64);

function addSession(userId: number, session: string) {
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hashToken(session), userId);
  return session;
}

const tokens = () =>
  db.prepare('SELECT token, user_id AS userId, language FROM push_tokens ORDER BY token').all() as {
    token: string;
    userId: number;
    language: string;
  }[];

async function newOrder(session = anna, extra: object = {}) {
  const res = await call('POST', '/orders', session, { ...order, ...extra });
  assert.equal(res.status, 201);
  return res.json.id as number;
}

/** What the fake received since the last call. */
async function delivered() {
  await pushIdle(db);
  const sent = push.sent;
  push.batches = [];
  return sent;
}

beforeEach(() => {
  db = openDb(':memory:');
  push = new FakePush();
  provider = testProvider('http://localhost:3000');
  app = createApp(db, { push, payments: provider });
  client('+37491123456', 'Anna', anna);
  client('+37491654321', 'Boris', boris);
});

describe('push token registration', () => {
  it('registers a token with the app language, and updates it when registered again', async () => {
    assert.equal((await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'ru' })).status, 204);
    assert.deepEqual(tokens(), [{ token: PHONE_A, userId: 1, language: 'ru' }]);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'en' });
    assert.deepEqual(tokens(), [{ token: PHONE_A, userId: 1, language: 'en' }]);
  });

  it('refuses bad tokens, unknown languages and signed-out requests', async () => {
    assert.equal((await call('POST', '/push/tokens', anna, { token: 'hello', language: 'ru' })).status, 400);
    assert.equal((await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'de' })).status, 400);
    assert.equal((await call('POST', '/push/tokens', null, { token: PHONE_A, language: 'ru' })).status, 401);
    assert.deepEqual(tokens(), []);
  });

  it('moves a phone to whoever signed in on it last', async () => {
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'hy' });
    await call('POST', '/push/tokens', boris, { token: PHONE_A, language: 'hy' });
    assert.deepEqual(tokens(), [{ token: PHONE_A, userId: 2, language: 'hy' }]);
  });

  it('unregisters only the client’s own token', async () => {
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'hy' });
    assert.equal((await call('DELETE', '/push/tokens', boris, { token: PHONE_A })).status, 204);
    assert.equal(tokens().length, 1);
    assert.equal((await call('DELETE', '/push/tokens', anna, { token: PHONE_A })).status, 204);
    assert.deepEqual(tokens(), []);
  });

  it('drops the phone’s token when that session signs out, keeping the other phones', async () => {
    addSession(1, anna2);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'hy' });
    await call('POST', '/push/tokens', anna2, { token: PHONE_B, language: 'hy' });
    assert.equal((await call('POST', '/auth/logout', anna)).status, 204);
    assert.deepEqual(
      tokens().map((t) => t.token),
      [PHONE_B],
    );
  });

  it('drops every token when the account is deleted', async () => {
    addSession(1, anna2);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'hy' });
    await call('POST', '/push/tokens', anna2, { token: PHONE_B, language: 'hy' });
    await deleteAccount(db, 1, memoryPhotoStorage());
    assert.deepEqual(tokens(), []);
  });
});

describe('notifications on order changes', () => {
  beforeEach(async () => {
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'en' });
  });

  it('tells the client about each step, opening the order screen', async () => {
    const id = await newOrder();
    assert.deepEqual(await delivered(), [], 'placing an order sends nothing');
    const cleaner = addCleaner(db, 'Mariam', '+37493000000');

    assignCleaner(db, id, cleaner);
    const [assigned] = await delivered();
    assert.deepEqual(assigned, {
      to: PHONE_A,
      title: 'Cleaner assigned',
      body: `Mariam will clean your home (order #${id}).`,
      data: { url: `/order/${id}`, orderId: id },
      sound: 'default',
      channelId: 'orders',
      priority: 'high',
    });

    const steps = [
      ['on_the_way', 'Your cleaner is on the way'],
      ['in_progress', 'Cleaning has started'],
      ['done', 'Please check the result'],
    ] as const;
    for (const [status, title] of steps) {
      setStatus(db, id, status);
      const sent = await delivered();
      assert.deepEqual(
        sent.map((m) => m.title),
        [title],
        status,
      );
    }
  });

  it('tells the client when the dispatcher takes "on the way" back', async () => {
    const id = await newOrder();
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37493000000'));
    setStatus(db, id, 'on_the_way');
    await delivered();
    revertToAssigned(db, id);
    const [msg] = await delivered();
    assert.equal(msg.title, 'Your cleaner has not left yet');
    assert.match(msg.body, new RegExp(`#${id}`));
  });

  it('asks the client to check the result when the cleaning is done', async () => {
    const id = await newOrder();
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37493000000'));
    setStatus(db, id, 'on_the_way');
    setStatus(db, id, 'in_progress');
    await delivered();
    setStatus(db, id, 'done');
    assert.match((await delivered())[0].body, /Look at the photos, confirm and rate it/);
  });

  it('names the new cleaner when the order is reassigned', async () => {
    const id = await newOrder();
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37493000000'));
    assignCleaner(db, id, addCleaner(db, 'Lilit', '+37493000001'));
    assert.deepEqual(
      (await delivered()).map((m) => m.body),
      [`Mariam will clean your home (order #${id}).`, `Lilit will clean your home (order #${id}).`],
    );
  });

  it('tells the client when we cancel, but not when they cancel themselves', async () => {
    const ours = await newOrder();
    setStatus(db, ours, 'cancelled');
    const [cancelled] = await delivered();
    assert.equal(cancelled.title, 'Order cancelled');
    assert.equal(cancelled.body, `We had to cancel order #${ours}. You can book again at any time.`);

    const theirs = await newOrder();
    assert.equal((await call('POST', `/orders/${theirs}/cancel`, anna)).status, 200);
    assert.deepEqual(await delivered(), []);
  });

  it('says whether the cleaner stays when the client moves the order', async () => {
    // A booking slot (10:00 Yerevan time) a few days from now.
    const later = (days: number) => slotToISO(addDays(yerevanDateKey(), days), '10:00');
    const kept = await newOrder();
    assignCleaner(db, kept, addCleaner(db, 'Mariam', '+37493000000'));
    const moving = await newOrder();
    await delivered();

    rescheduleOrder(db, 1, kept, later(3));
    rescheduleOrder(db, 1, moving, later(4));
    assert.deepEqual(
      (await delivered()).map((m) => [m.title, m.body]),
      [
        ['Time changed', `Order #${kept}: Mariam will come at the new time.`],
        ['Time changed', `Order #${moving}: we're finding a cleaner for the new time.`],
      ],
    );
  });

  it('asks the client to pay when a repeat creates the next card order, not for cash', async () => {
    const first = slotToISO(addDays(yerevanDateKey(), 3), '10:00');
    await newOrder(anna, { scheduledAt: first, paymentMethod: 'card', repeatEvery: 7 });
    const cash = slotToISO(addDays(yerevanDateKey(), 3), '15:00');
    await newOrder(anna, { scheduledAt: cash, repeatEvery: 7 });
    await delivered();
    // A week before the next cleanings (10 days from now) the scheduler creates them.
    const created = createRepeatOrders(db, new Date(cash), { cardPayments: true });
    assert.equal(created.length, 2);
    const [y, m, d] = addDays(yerevanDateKey(), 10).split('-');
    assert.deepEqual(
      (await delivered()).map((msg) => [msg.title, msg.body, msg.data.orderId]),
      [['Next cleaning booked', `Order #${created[0]} on ${d}.${m}.${y} 10:00. Please pay by card in the app.`, created[0]]],
    );
  });

  it('promises a refund when a paid order is cancelled', async () => {
    const id = await newOrder(anna, { paymentMethod: 'card' });
    const pay = await call('POST', `/orders/${id}/pay`, anna, { returnUrl: 'havaqarar://order' });
    provider.complete(pay.json.url.split('/').pop(), true);
    await call('GET', `/orders/${id}`, anna);
    await delivered();
    setStatus(db, id, 'cancelled');
    assert.match((await delivered())[0].body, /We'll refund your card payment/);
  });

  it('tells the client the card payment went through, once', async () => {
    const id = await newOrder(anna, { paymentMethod: 'card' });
    const pay = await call('POST', `/orders/${id}/pay`, anna, { returnUrl: 'havaqarar://order' });
    const paymentId = pay.json.url.split('/').pop();
    provider.complete(paymentId, true);
    // The return page and the provider's notice both check the payment.
    await call('GET', `/payments/return/${paymentId}`, null);
    await call('POST', '/payments/notify', null, { paymentId });
    await call('GET', `/orders/${id}`, anna);
    const sent = await delivered();
    assert.deepEqual(
      sent.map((m) => [m.title, m.body]),
      [['Payment received', `Order #${id} is paid by card. Thank you!`]],
    );
  });

  it('tells the client when the card payment failed', async () => {
    const id = await newOrder(anna, { paymentMethod: 'card' });
    const pay = await call('POST', `/orders/${id}/pay`, anna, { returnUrl: 'havaqarar://order' });
    provider.complete(pay.json.url.split('/').pop(), false);
    await call('GET', `/orders/${id}`, anna);
    const [failed] = await delivered();
    assert.equal(failed.title, "Payment didn't go through");
  });

  it('sends nothing to other clients or to expired sessions', async () => {
    await call('POST', '/push/tokens', boris, { token: PHONE_B, language: 'en' });
    // Anna's session is older than the 180 days a session lasts.
    db.prepare("UPDATE sessions SET created_at = '2000-01-01T00:00:00.000Z' WHERE user_id = 1").run();
    db.prepare("INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, base_price, weekend_surcharge, total, status) VALUES (1, 'x', '2', 3, 0, 0, 1, 0, 1, 'searching')").run();
    setStatus(db, 1, 'cancelled');
    assert.deepEqual(await delivered(), []);
  });

  it('does nothing without a push service', async () => {
    app = createApp(db, { push: null, payments: provider });
    const id = await newOrder();
    setStatus(db, id, 'cancelled');
    assert.deepEqual(await delivered(), []);
  });
});

describe('cleaner cancels', () => {
  it('tells the client, in their language, that another cleaner is being found', async () => {
    addSession(1, anna2);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'en' });
    await call('POST', '/push/tokens', anna2, { token: PHONE_B, language: 'ru' });
    const id = await newOrder();
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37493000000'));
    await delivered();

    setConfirmation(db, id, 'declined');
    const sent = Object.fromEntries((await delivered()).map((m) => [m.to, m]));
    assert.equal(sent[PHONE_A].title, 'Finding you another cleaner');
    assert.ok(sent[PHONE_A].body.includes('an operator may call you'));
    assert.deepEqual(sent[PHONE_A].data, { url: `/order/${id}`, orderId: id });
    assert.equal(sent[PHONE_B].title, 'Ищем другого клинера');
    assert.equal(Object.keys(sent).length, 2);
  });
});

describe('notification language', () => {
  it('writes to each phone in the language its app was using', async () => {
    addSession(1, anna2);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'hy' });
    await call('POST', '/push/tokens', anna2, { token: PHONE_B, language: 'ru' });
    const id = await newOrder();
    assignCleaner(db, id, addCleaner(db, 'Mariam', '+37493000000'));
    const sent = await delivered();
    const by = Object.fromEntries(sent.map((m) => [m.to, m]));
    assert.equal(by[PHONE_A].title, 'Հավաքարարը նշանակված է');
    assert.equal(by[PHONE_A].body, `Ձեր հավաքարարը՝ Mariam (պատվեր #${id})։`);
    assert.equal(by[PHONE_B].title, 'Клинер назначен');
    assert.equal(by[PHONE_B].body, `Ваш клинер: Mariam (заказ №${id}).`);

    setStatus(db, id, 'cancelled');
    const cancelled = Object.fromEntries((await delivered()).map((m) => [m.to, m.title]));
    assert.deepEqual(cancelled, { [PHONE_A]: 'Պատվերը չեղարկված է', [PHONE_B]: 'Заказ отменён' });
  });
});

describe('token cleanup', () => {
  beforeEach(async () => {
    addSession(1, anna2);
    await call('POST', '/push/tokens', anna, { token: PHONE_A, language: 'en' });
    await call('POST', '/push/tokens', anna2, { token: PHONE_B, language: 'en' });
  });

  it('drops a token Expo rejects as DeviceNotRegistered right away', async () => {
    push.ticketErrors.set(PHONE_A, 'DeviceNotRegistered');
    const id = await newOrder();
    setStatus(db, id, 'cancelled');
    await delivered();
    assert.deepEqual(
      tokens().map((t) => t.token),
      [PHONE_B],
    );
  });

  it('keeps a token after other errors', async () => {
    push.ticketErrors.set(PHONE_A, 'MessageRateExceeded');
    const id = await newOrder();
    setStatus(db, id, 'cancelled');
    await delivered();
    assert.equal(tokens().length, 2);
  });

  it('checks receipts after 15 minutes and drops uninstalled phones', async () => {
    const id = await newOrder();
    setStatus(db, id, 'cancelled');
    await delivered();
    const receipts = db.prepare('SELECT id, token FROM push_receipts ORDER BY id').all() as { id: string; token: string }[];
    assert.equal(receipts.length, 2);

    // Too early: nothing asked.
    await checkReceipts(db);
    assert.deepEqual(push.receiptRequests, []);

    const later = Date.now() + RECEIPT_DELAY_MS + 1000;
    const a = receipts.find((r) => r.token === PHONE_A)!;
    const b = receipts.find((r) => r.token === PHONE_B)!;
    push.receiptAnswers[a.id] = { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } };
    // B's receipt isn't ready yet: it stays to be asked again.
    await checkReceipts(db, undefined, later);
    assert.deepEqual(
      tokens().map((t) => t.token),
      [PHONE_B],
    );
    assert.deepEqual(
      (db.prepare('SELECT id FROM push_receipts').all() as { id: string }[]).map((r) => r.id),
      [b.id],
    );

    push.receiptAnswers[b.id] = { status: 'ok' };
    await checkReceipts(db, undefined, later);
    assert.equal(tokens().length, 1);
    assert.deepEqual(db.prepare('SELECT id FROM push_receipts').all(), []);
  });

  it('forgets receipts Expo no longer keeps', async () => {
    const id = await newOrder();
    setStatus(db, id, 'cancelled');
    await delivered();
    await checkReceipts(db, undefined, Date.now() + 25 * 3_600_000);
    assert.deepEqual(push.receiptRequests, []);
    assert.deepEqual(db.prepare('SELECT id FROM push_receipts').all(), []);
  });
});

describe('sending', () => {
  it('sends in batches of 100', async () => {
    const messages = Array.from({ length: 250 }, (_, i): PushMessage => ({
      to: `ExponentPushToken[t${i}]`,
      title: 't',
      body: 'b',
      data: { url: '/order/1', orderId: 1 },
      sound: 'default',
      channelId: 'orders',
      priority: 'high',
    }));
    await sendMessages(db, push, messages);
    assert.deepEqual(
      push.batches.map((b) => b.length),
      [100, 100, 50],
    );
  });

  it('talks to the Expo push API with the access token and retries server errors', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    let failures = 1;
    const fetch = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      if (failures-- > 0) return new Response('busy', { status: 503 });
      return Response.json({ data: [{ status: 'ok', id: 'r1' }] });
    }) as unknown as typeof globalThis.fetch;
    const transport = expoTransport({ accessToken: 'secret', fetch, retryDelayMs: 1 });
    const tickets = await transport.send([
      {
        to: PHONE_A,
        title: 't',
        body: 'b',
        data: { url: '/order/1', orderId: 1 },
        sound: 'default',
        channelId: 'orders',
        priority: 'high',
      },
    ]);
    assert.deepEqual(tickets, [{ status: 'ok', id: 'r1' }]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, 'https://exp.host/--/api/v2/push/send');
    assert.equal((requests[1].init.headers as Record<string, string>).Authorization, 'Bearer secret');
    assert.equal(JSON.parse(requests[1].init.body as string)[0].to, PHONE_A);
  });

  it('does not retry a rejected request', async () => {
    let calls = 0;
    const fetch = (async () => {
      calls++;
      return new Response('bad', { status: 400 });
    }) as unknown as typeof globalThis.fetch;
    await assert.rejects(expoTransport({ fetch, retryDelayMs: 1 }).receipts(['x']));
    assert.equal(calls, 1);
  });
});
