import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { hashToken, openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import { setStatus } from '../src/services/orders';
import { ownerAlertsIdle } from '../src/services/ownerAlerts';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { isAllowedReturnUrl, startPayment, sweepPayments, testProvider, type TestProvider } from '../src/services/payments';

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
  return { status: res.status, headers: res.headers, json: text.startsWith('{') ? JSON.parse(text) : text };
}

const order = {
  address: 'Abovyan 1, apt 5',
  scheduledAt: null,
  apartmentSize: '2',
  deep: false,
  windows: false,
  notes: '',
};

beforeEach(() => {
  db = openDb(':memory:');
  provider = testProvider('http://localhost:3000');
  app = createApp(db, { payments: provider });
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  token = 'a'.repeat(64);
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, 1)').run(hashToken(token));
});

describe('card payments', () => {
  it('pays a card order through the payment page and returns to the app', async () => {
    assert.deepEqual((await call('GET', '/config')).json, { cardPayments: true });
    const created = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    assert.deepEqual([created.json.paymentMethod, created.json.paymentStatus], ['card', 'pending']);

    const pay = await call('POST', `/orders/${created.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    const paymentId = pay.json.url.split('/').pop();
    assert.match(pay.json.url, /^http:\/\/localhost:3000\/payments\/test\/test_/);

    // The client presses "Pay" on the test page and is sent back to the app.
    const form = await app.request(`/payments/test/${paymentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'result=paid',
    });
    // The provider was given this server's return address, not the app link.
    assert.equal(form.headers.get('Location'), `http://localhost/payments/return/${paymentId}`);
    const back = await call('GET', `/payments/return/${paymentId}`, undefined, false);
    assert.equal(back.headers.get('Location'), 'havaqarar://order/1');
    assert.equal((await call('GET', `/orders/${created.json.id}`)).json.paymentStatus, 'paid');

    const again = await call('POST', `/orders/${created.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(again.json.error, 'nothing_to_pay');
  });

  it('marks a cancelled payment as failed and allows a retry', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const first = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    provider.complete(first.json.url.split('/').pop(), false);
    assert.equal((await call('GET', `/orders/${json.id}`)).json.paymentStatus, 'failed');
    const retry = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(retry.status, 200);
  });

  it('does not start a second payment when the open one was already paid', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const first = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    // Paid at the provider, but neither the return nor the notice reached us.
    provider.complete(first.json.url.split('/').pop(), true);
    const second = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(second.json.error, 'nothing_to_pay');
    assert.equal((await call('GET', `/orders/${json.id}`)).json.paymentStatus, 'paid');
  });

  it('does not take payment for a cancelled order', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    await call('POST', `/orders/${json.id}/cancel`);
    const pay = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(pay.json.error, 'nothing_to_pay');
  });

  it('keeps cash orders out of payments and refuses other sites as return address', async () => {
    const cash = await call('POST', '/orders', order);
    assert.deepEqual([cash.json.paymentMethod, cash.json.paymentStatus], ['cash', 'not_required']);
    assert.equal((await call('POST', `/orders/${cash.json.id}/pay`, { returnUrl: 'havaqarar://x' })).json.error, 'nothing_to_pay');
    const card = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const evil = await call('POST', `/orders/${card.json.id}/pay`, { returnUrl: 'https://evil.example/' });
    assert.equal(evil.status, 400);
  });

  it('reopens the open payment instead of starting a second one', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const first = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    const second = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/2' });
    assert.equal(second.json.url, first.json.url);

    const paymentId = first.json.url.split('/').pop();
    provider.complete(paymentId, true);
    const back = await call('GET', `/payments/return/${paymentId}`, undefined, false);
    assert.equal(back.headers.get('Location'), 'havaqarar://order/2'); // the latest app link
    assert.equal((await call('GET', `/orders/${json.id}`)).json.paymentStatus, 'paid');
  });

  it('gives providers the public return address when one is set', async () => {
    let returnBase = '';
    app = createApp(db, {
      payments: { ...provider, create: async (p) => ((returnBase = p.returnBase), provider.create(p)) },
      publicUrl: 'https://api.havaqarar.am',
    });
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(returnBase, 'https://api.havaqarar.am/payments/return');
  });

  it('marks money for a cancelled order as refund due', async () => {
    // Paid, then cancelled.
    const paid = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const pay = await call('POST', `/orders/${paid.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    provider.complete(pay.json.url.split('/').pop(), true);
    assert.equal((await call('GET', `/orders/${paid.json.id}`)).json.paymentStatus, 'paid');
    const cancelled = await call('POST', `/orders/${paid.json.id}/cancel`);
    assert.deepEqual([cancelled.json.status, cancelled.json.paymentStatus], ['cancelled', 'refund_due']);

    // Cancelled while the payment page was open, then paid anyway.
    const late = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const latePay = await call('POST', `/orders/${late.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    await call('POST', `/orders/${late.json.id}/cancel`);
    const paymentId = latePay.json.url.split('/').pop();
    provider.complete(paymentId, true);
    await call('GET', `/payments/return/${paymentId}`, undefined, false);
    assert.equal((await call('GET', `/orders/${late.json.id}`)).json.paymentStatus, 'refund_due');
    const again = await call('POST', `/orders/${late.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal(again.json.error, 'nothing_to_pay');

    // Cancelled by the dispatcher.
    const byDispatcher = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const dPay = await call('POST', `/orders/${byDispatcher.json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    provider.complete(dPay.json.url.split('/').pop(), true);
    await call('GET', `/orders/${byDispatcher.json.id}`);
    setStatus(db, byDispatcher.json.id, 'cancelled');
    assert.equal((await call('GET', `/orders/${byDispatcher.json.id}`)).json.paymentStatus, 'refund_due');
  });

  it('starts only one payment when two Pay requests arrive together', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    let created = 0;
    const slow = {
      ...provider,
      create: async (p: Parameters<typeof provider.create>[0]) => {
        created++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return provider.create(p);
      },
    };
    const start = () => startPayment(db, slow, 1, json.id, 'havaqarar://order/1', 'http://localhost/payments/return');
    const results = await Promise.allSettled([start(), start()]);
    assert.equal(created, 1);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    // The one payment on record is the one the client was given.
    const url = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<string>).value;
    const saved = db.prepare('SELECT payment_id, payment_url FROM orders WHERE id = ?').get(json.id) as {
      payment_id: string;
      payment_url: string;
    };
    assert.equal(saved.payment_url, url);
    assert.equal(url.split('/').pop(), saved.payment_id);
  });

  it('lets the client pay again after the provider failed to create a payment', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const broken = {
      ...provider,
      create: async (): Promise<{ paymentId: string; url: string }> => {
        throw new Error('bank down');
      },
    };
    await assert.rejects(startPayment(db, broken, 1, json.id, 'havaqarar://x', 'http://localhost/r'));
    const url = await startPayment(db, provider, 1, json.id, 'havaqarar://x', 'http://localhost/r');
    assert.match(url ?? '', /\/payments\/test\//);
  });

  it('gives the provider a key per attempt, the same one again if the first answer was lost', async () => {
    const keys: (string | undefined)[] = [];
    let lose = true;
    app = createApp(db, {
      payments: {
        ...provider,
        create: async (p) => {
          keys.push(p.idempotencyKey);
          const created = await provider.create(p);
          if (lose) {
            lose = false;
            throw new Error('connection lost after the bank created it');
          }
          return created;
        },
      },
    });
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const pay = () => call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    assert.equal((await pay()).status, 500);
    const paid = await pay();
    assert.equal(paid.status, 200);
    // The payment failed: the next attempt is a new payment, with a new key.
    provider.complete(paid.json.url.split('/').pop(), false);
    await pay();
    assert.deepEqual(keys, [`order-${json.id}-1`, `order-${json.id}-1`, `order-${json.id}-2`]);
  });

  it('asks the provider at most once per 15 seconds while the app polls', async () => {
    let checks = 0;
    app = createApp(db, { payments: { ...provider, status: async (id) => (checks++, provider.status(id)) } });
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'havaqarar://order/1' });
    checks = 0;
    for (let i = 0; i < 5; i++) await call('GET', `/orders/${json.id}`);
    assert.equal(checks, 1);
  });

  it('refuses card orders when no provider is set up', async () => {
    app = createApp(db);
    assert.deepEqual((await call('GET', '/config')).json, { cardPayments: false });
    const res = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    assert.equal(res.json.error, 'card_unavailable');
  });
});

describe('sweeping open payments', () => {
  const silent = { name: 'test', send: async () => {} };
  const sweep = () => scheduler({ db, notifier: silent, photos: memoryPhotoStorage(), payments: provider })();
  const payUrl = async (id: number) =>
    (await call('POST', `/orders/${id}/pay`, { returnUrl: 'havaqarar://order/1' })).json.url.split('/').pop() as string;
  const state = (id: number) =>
    db.prepare('SELECT status, payment_status FROM orders WHERE id = ?').get(id) as {
      status: string;
      payment_status: string;
    };

  it('records a payment made while the app was closed', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    provider.complete(await payUrl(json.id), true);
    await sweep();
    assert.equal(state(json.id).payment_status, 'paid');
  });

  it('marks money that arrived for a cancelled order as refund due', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const paymentId = await payUrl(json.id);
    await call('POST', `/orders/${json.id}/cancel`);
    provider.complete(paymentId, true);
    await sweep();
    assert.deepEqual(state(json.id), { status: 'cancelled', payment_status: 'refund_due' });
  });

  it('closes the payment page of a cancelled order so it can no longer be paid', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const paymentId = await payUrl(json.id);
    await call('POST', `/orders/${json.id}/cancel`);
    await sweep();
    assert.equal(provider.get(paymentId)?.status, 'failed');
    assert.equal(state(json.id).payment_status, 'failed');
  });

  it('rechecks a failed payment of a recently cancelled order, which may settle late', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const paymentId = await payUrl(json.id);
    await call('POST', `/orders/${json.id}/cancel`);
    await sweep(); // closes the page: failed
    assert.equal(state(json.id).payment_status, 'failed');
    (provider.get(paymentId) as { status: string }).status = 'paid'; // the bank settles late
    await sweep();
    assert.deepEqual(state(json.id), { status: 'cancelled', payment_status: 'refund_due' });
  });

  it('stops rechecking failed payments of orders cancelled more than 48 hours ago', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const paymentId = await payUrl(json.id);
    await call('POST', `/orders/${json.id}/cancel`);
    await sweep();
    db.prepare("UPDATE order_events SET at = '2020-01-01T00:00:00.000Z' WHERE order_id = ? AND status = 'cancelled'").run(json.id);
    (provider.get(paymentId) as { status: string }).status = 'paid';
    await sweep();
    assert.equal(state(json.id).payment_status, 'failed');
  });

  it('gives up on a provider call that hangs, and still checks the other orders', async () => {
    const first = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const second = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const hungId = await payUrl(first.json.id);
    provider.complete(await payUrl(second.json.id), true);
    const hanging = {
      ...provider,
      status: (id: string) => (id === hungId ? new Promise<never>(() => {}) : provider.status(id)),
    };
    await assert.rejects(sweepPayments(db, hanging, Date.now(), 50), /timed out/);
    assert.equal(state(second.json.id).payment_status, 'paid');
  });

  it('keeps going and reports when the provider fails for one order', async () => {
    const first = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const second = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    await payUrl(first.json.id);
    provider.complete(await payUrl(second.json.id), true);
    const reported: unknown[] = [];
    let calls = 0;
    const flaky = {
      ...provider,
      status: async (id: string) => {
        if (calls++ === 0) throw new Error('bank down');
        return provider.status(id);
      },
    };
    await scheduler({ db, notifier: silent, photos: memoryPhotoStorage(), payments: flaky, reportError: (e) => reported.push(e) })();
    assert.equal(reported.length, 1);
    assert.equal(state(second.json.id).payment_status, 'paid');
  });
});

describe('replacing a payment', () => {
  const card = { number: '4242 4242 4242 4242', expMonth: 8, expYear: new Date().getFullYear() + 3, cvc: '123' };
  const pay = (id: number, body: object = { returnUrl: 'havaqarar://order/1' }) => call('POST', `/orders/${id}/pay`, body);
  const pageId = async (id: number) => (await pay(id)).json.url.split('/').pop() as string;
  const saved = (id: number) =>
    db.prepare('SELECT payment_id, payment_status FROM orders WHERE id = ?').get(id) as {
      payment_id: string;
      payment_status: string;
    };
  let charges: number;
  let alerts: string[];
  beforeEach(() => {
    charges = 0;
    alerts = [];
    app = createApp(db, {
      payments: { ...provider, chargeToken: async (p) => (charges++, provider.chargeToken!(p)) },
      ownerAlerts: { send: async (text) => void alerts.push(text) },
    });
  });

  it('closes the open page before charging the saved card, so the client pays once', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const oldId = await pageId(json.id);
    await call('PUT', '/me/card', card);
    const res = await pay(json.id, { useSavedCard: true });
    assert.deepEqual([res.status, res.json.paymentStatus, charges], [200, 'paid', 1]);
    // The old page can no longer be paid.
    provider.complete(oldId, true);
    assert.equal(provider.get(oldId)?.status, 'failed');
  });

  it('does not charge the saved card when the open page was paid meanwhile', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const oldId = await pageId(json.id);
    await call('PUT', '/me/card', card);
    provider.complete(oldId, true); // paid at the bank, the notice not here yet
    const res = await pay(json.id, { useSavedCard: true });
    assert.equal(res.json.error, 'nothing_to_pay');
    assert.deepEqual([charges, saved(json.id)], [0, { payment_id: oldId, payment_status: 'paid' }]);
  });

  it('refuses a new payment while the open page cannot be closed', async () => {
    app = createApp(db, { payments: { ...provider, cancel: async () => Promise.reject(new Error('bank down')) } });
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const oldId = await pageId(json.id);
    await call('PUT', '/me/card', card);
    const res = await pay(json.id, { useSavedCard: true });
    assert.deepEqual([res.status, res.json.error], [409, 'payment_still_open']);
    assert.deepEqual(saved(json.id), { payment_id: oldId, payment_status: 'pending' });
  });

  it('records an earlier payment that went through after a newer one paid the order, and flags the refund', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const oldId = await pageId(json.id);
    provider.complete(oldId, false);
    const newId = await pageId(json.id);
    provider.complete(newId, true);
    await call('GET', `/payments/return/${newId}`, undefined, false);
    (provider.get(oldId) as { status: string }).status = 'paid'; // the bank settles the first one after all
    const back = await call('GET', `/payments/return/${oldId}`, undefined, false);
    assert.equal(back.headers.get('Location'), 'havaqarar://order/1');
    await call('POST', '/payments/notify', { paymentId: oldId }, false); // a second notice flags it only once
    await ownerAlertsIdle(db);
    assert.deepEqual(saved(json.id), { payment_id: newId, payment_status: 'paid' });
    const flagged = db.prepare('SELECT extra_paid_at FROM order_payments WHERE payment_id = ?').get(oldId) as {
      extra_paid_at: string | null;
    };
    assert.ok(flagged.extra_paid_at);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], new RegExp(`Order #${json.id} was paid twice: refund the earlier payment ${oldId}`));
  });

  it('notices a failed payment that settles late, and closes the newer page instead of losing the money', async () => {
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const oldId = await pageId(json.id);
    provider.complete(oldId, false);
    assert.equal((await call('GET', `/orders/${json.id}`)).json.paymentStatus, 'failed');
    const newId = await pageId(json.id);
    (provider.get(oldId) as { status: string }).status = 'paid';
    await sweepPayments(db, provider);
    assert.deepEqual(saved(json.id), { payment_id: oldId, payment_status: 'paid' });
    assert.equal(provider.get(newId)?.status, 'failed');
    await ownerAlertsIdle(db);
    assert.equal(alerts.length, 0);
  });
});

describe('payment return addresses', () => {
  const origins = ['https://havaqarar.am', 'http://192.168.15.81:8081/'];

  it('allows app links, localhost and the configured web origins', () => {
    for (const url of [
      'havaqarar://order/1',
      'exp://192.168.15.81:8081/--/order/1',
      'http://localhost:8081/order/1',
      'http://127.0.0.1/order/1',
      'https://havaqarar.am/order/1',
      'https://havaqarar.am',
      'http://192.168.15.81:8081/order/1',
    ]) {
      assert.equal(isAllowedReturnUrl(url, origins), true, url);
    }
  });

  it('refuses other sites, including look-alikes', () => {
    for (const url of [
      'https://evil.example/',
      'https://havaqarar.am@evil.com/',
      'https://havaqarar.am.evil.com/order/1',
      'http://havaqarar.am/order/1', // wrong scheme
      'https://havaqarar.am:444/order/1', // wrong port
      'http://192.168.15.81:8082/order/1',
      'https://user@havaqarar.am/order/1',
      'javascript:alert(1)',
      'not a url',
    ]) {
      assert.equal(isAllowedReturnUrl(url, origins), false, url);
    }
    assert.equal(isAllowedReturnUrl('https://havaqarar.am/order/1'), false); // nothing configured
  });

  it('takes the web origins from the app options', async () => {
    app = createApp(db, { payments: provider, webOrigins: ['https://havaqarar.am'] });
    const { json } = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    const ok = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'https://havaqarar.am/order/1' });
    assert.equal(ok.status, 200);
    const evil = await call('POST', `/orders/${json.id}/pay`, { returnUrl: 'https://havaqarar.am.evil.com/' });
    assert.equal(evil.status, 400);
  });
});
