import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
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
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, 1)').run(token);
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
    const back = await call('GET', `/payments/${form.headers.get('Location')!.replace('../', '')}`, undefined, false);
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

  it('refuses card orders when no provider is set up', async () => {
    app = createApp(db);
    assert.deepEqual((await call('GET', '/config')).json, { cardPayments: false });
    const res = await call('POST', '/orders', { ...order, paymentMethod: 'card' });
    assert.equal(res.json.error, 'card_unavailable');
  });
});
