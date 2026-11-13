// The service fee and the cleaner ledger: settling on confirmation, balance and pending, payouts, the panel's Payouts
// page, cash handovers, and the migration on a database that already has settled orders.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { MIN_PAYOUT, SERVICE_FEE, serviceFee } from '../../shared/pricing';
import { createApp } from '../src/app';
import { type DB, migrate, openDb } from '../src/db';
import { approveApplication } from '../src/services/cleanerSelf';
import {
  addAdjustment,
  balanceOf,
  cashOwed,
  maskIban,
  normalizeIban,
  pendingOf,
  recordCashHandover,
  reverseSettlement,
  settleOrder,
} from '../src/services/ledger';
import { addCleaner, assignCleaner, listApplications, markRefunded } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';
import { autoConfirmDue } from '../src/services/quality';
import { imageFile } from './images';
import { signedIn } from './panel';
import { undoAreaMigration, undoAreaRangeMigration, undoRemeasureMigration, undoDraftReminderMigration, undoReserveMigration, undoSavedCardMigration, undoSettlementMigration, undoOrderPaymentsMigration } from './rollback';

class FakePush implements PushTransport {
  sent: PushMessage[] = [];
  send = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    this.sent.push(...messages);
    return messages.map((_, i) => ({ status: 'ok', id: `t${this.sent.length}-${i}` }));
  };
  receipts = async () => ({});
}

let db: DB;
let app: ReturnType<typeof createApp>;
let push: FakePush;

const HOME = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const ORDER = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '' };
const IBAN = 'AM123456789012345678';

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const photoForm = () => {
  const f = new FormData();
  f.append('photo', imageFile());
  return f;
};

async function signUp(phone: string, name: string, pushToken: string) {
  const res = await call('POST', '/auth/password/register', null, { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  const token = res.json.token as string;
  await call('POST', '/push/tokens', token, { token: pushToken, language: 'en' });
  return token;
}

async function cleaner(phone: string, name: string, pushToken: string) {
  const token = await signUp(phone, name, pushToken);
  await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about: '' });
  for (const kind of ['selfie', 'id_front', 'kit']) await call('PUT', `/cleaner/documents/${kind}`, token, photoForm());
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db).find((a) => a.name === name)!.id;
  approveApplication(db, id);
  return { token, id };
}

const step = (token: string, orderId: number, to: string) => call('POST', `/cleaner/jobs/${orderId}/status`, token, { to });

/** A finished order (waiting for the client) of Anna's, paid by `method`; `total` overrides the stored price. */
async function finished(anna: { token: string; id: number }, client: string, method: 'cash' | 'card' = 'cash', total?: number) {
  const orderId = (await call('POST', '/orders', client, ORDER)).json.id as number;
  if (method === 'card') db.prepare("UPDATE orders SET payment_method = 'card', payment_status = 'paid', payment_id = 'p' WHERE id = ?").run(orderId);
  if (total !== undefined) db.prepare('UPDATE orders SET total = ? WHERE id = ?').run(total, orderId);
  assignCleaner(db, orderId, anna.id);
  await step(anna.token, orderId, 'on_the_way');
  await step(anna.token, orderId, 'in_progress');
  await call('PUT', `/cleaner/jobs/${orderId}/photos/after`, anna.token, photoForm());
  await step(anna.token, orderId, 'done');
  return orderId;
}

const row = (id: number) =>
  db.prepare('SELECT total, fee_amount AS fee, cleaner_amount AS share, settled_at AS settledAt FROM orders WHERE id = ?').get(id) as {
    total: number;
    fee: number | null;
    share: number | null;
    settledAt: string | null;
  };
const entries = (cleanerId: number) =>
  db.prepare('SELECT kind, amount, order_id AS orderId FROM cleaner_ledger WHERE cleaner_id = ? ORDER BY id').all(cleanerId) as {
    kind: string;
    amount: number;
    orderId: number | null;
  }[];

async function setup() {
  const client = await signUp('091000001', 'Lilit', 'ExpoPushToken[client]');
  const anna = await cleaner('091000002', 'Anna', 'ExpoPushToken[anna]');
  return { client, anna };
}

beforeEach(async () => {
  db = openDb(':memory:');
  push = new FakePush();
  app = createApp(db, { push, photos: memoryPhotoStorage(), adminPassword: 'pw' });
  await signedIn(app); // creates the first dispatcher (id 1) that manual entries refer to
});

describe('the fee maths', () => {
  it('is 20% of the price in whole dram, rounded, never snapped', () => {
    assert.equal(SERVICE_FEE, 0.2);
    assert.equal(serviceFee(20_000), 4_000);
    assert.equal(serviceFee(16_300), 3_260);
    assert.equal(serviceFee(10_008), 2_002); // 2001.6 rounds up
    assert.equal(serviceFee(7), 1);
    assert.equal(serviceFee(0), 0);
    for (const total of [1, 99, 12_345, 18_333, 29_999]) {
      assert.equal(serviceFee(total) + (total - serviceFee(total)), total);
    }
  });

  it('is taken from the stored, promo-discounted total', async () => {
    const { client, anna } = await setup();
    const id = await finished(anna, client, 'card', 13_370); // e.g. 15 730 minus a promo
    await call('POST', `/orders/${id}/confirm`, client, {});
    assert.deepEqual(row(id), { total: 13_370, fee: 2_674, share: 10_696, settledAt: row(id).settledAt });
    assert.ok(row(id).settledAt);
  });
});

describe('settling on confirmation', () => {
  it('posts a card credit and a cash fee with the right signs', async () => {
    const { client, anna } = await setup();
    const card = await finished(anna, client, 'card', 20_000);
    const cash = await finished(anna, client, 'cash', 20_000);
    assert.deepEqual(entries(anna.id), []); // nothing before the client answers
    await call('POST', `/orders/${card}/confirm`, client, {});
    await call('POST', `/orders/${cash}/confirm`, client, {});
    assert.deepEqual(entries(anna.id), [
      { kind: 'card_credit', amount: 16_000, orderId: card },
      { kind: 'cash_fee', amount: -4_000, orderId: cash },
    ]);
    assert.equal(balanceOf(db, anna.id), 12_000);
  });

  it('posts once on each path: client, timeout and the dispatcher deciding for the cleaner', async () => {
    const { client, anna } = await setup();
    const byClient = await finished(anna, client, 'card', 20_000);
    const byTimeout = await finished(anna, client, 'card', 20_000);
    await call('POST', `/orders/${byClient}/confirm`, client, {});
    assert.equal((await call('POST', `/orders/${byClient}/confirm`, client, {})).status, 409); // one answer only
    assert.deepEqual(autoConfirmDue(db, Date.now() + 25 * 3_600_000), [byTimeout]);
    // The dispatcher deciding for the cleaner: a reported order is settled when she is right.
    const disputed = await finished(anna, client, 'card', 20_000);
    const form = new FormData();
    form.append('text', 'It was not clean enough');
    await call('POST', `/orders/${disputed}/dispute`, client, form);
    assert.equal(entries(anna.id).filter((e) => e.orderId === disputed).length, 0);
    const panel = await signedIn(app);
    await panel.post(`/admin/orders/${disputed}/resolve`, { outcome: 'cleaner_right', note: 'Photos are fine' });
    for (const id of [byClient, byTimeout, disputed]) {
      assert.equal(entries(anna.id).filter((e) => e.orderId === id && e.kind === 'card_credit').length, 1, `order ${id}`);
    }
    // Settling again changes nothing.
    settleOrder(db, byClient);
    assert.equal(entries(anna.id).length, 3);
    assert.equal(balanceOf(db, anna.id), 3 * 16_000);
  });

  it('posts nothing when the client wins, and takes a posting back once if it was already made', async () => {
    const { client, anna } = await setup();
    const lost = await finished(anna, client, 'card', 20_000);
    const form = new FormData();
    form.append('text', 'It was not clean enough');
    await call('POST', `/orders/${lost}/dispute`, client, form);
    const panel = await signedIn(app);
    await panel.post(`/admin/orders/${lost}/resolve`, { outcome: 'client_right', note: 'Sorry' });
    assert.deepEqual(entries(anna.id), []);
    assert.equal(row(lost).settledAt, null);

    // A card order refunded after it was settled comes off her balance, once.
    const refunded = await finished(anna, client, 'card', 20_000);
    await call('POST', `/orders/${refunded}/confirm`, client, {});
    assert.equal(balanceOf(db, anna.id), 16_000);
    db.prepare("UPDATE orders SET payment_status = 'refund_due' WHERE id = ?").run(refunded);
    markRefunded(db, refunded, 1);
    assert.equal(balanceOf(db, anna.id), 0);
    reverseSettlement(db, refunded);
    assert.deepEqual(entries(anna.id).map((e) => [e.kind, e.amount]), [['card_credit', 16_000], ['adjustment', -16_000]]);
  });

  it('shows done-but-unconfirmed orders as pending, apart from the balance', async () => {
    const { client, anna } = await setup();
    await finished(anna, client, 'card', 20_000);
    await finished(anna, client, 'cash', 20_000);
    assert.equal(balanceOf(db, anna.id), 0);
    assert.equal(pendingOf(db, anna.id), 16_000 - 4_000);
    const res = await call('GET', '/cleaner/balance', anna.token);
    assert.deepEqual([res.json.balance, res.json.pending, res.json.minPayout, res.json.canWithdraw], [0, 12_000, MIN_PAYOUT, false]);
  });

  it('keeps a cash-only cleaner negative until she pays in, and handles a cleaner without an app account', async () => {
    const { client, anna } = await setup();
    const id = await finished(anna, client, 'cash', 20_000);
    await call('POST', `/orders/${id}/confirm`, client, {});
    assert.deepEqual(cashOwed(db).map((c) => [c.id, c.owed]), [[anna.id, 4_000]]);
    const res = await call('GET', '/cleaner/balance', anna.token);
    assert.equal(res.json.balance, -4_000);
    recordCashHandover(db, anna.id, 4_000, 1, 'cash');
    assert.equal(balanceOf(db, anna.id), 0);

    const manual = addCleaner(db, 'Lusine', '+37491000009');
    addAdjustment(db, manual, 6_000, 'bonus', 1);
    assert.equal(balanceOf(db, manual), 6_000);
    assert.equal(pendingOf(db, manual), 0);
    const panel = await signedIn(app);
    assert.equal((await panel.get(`/admin/cleaners/${manual}`)).status, 200);
    assert.equal((await panel.get('/admin/payouts')).status, 200);
  });
});

describe('the payout account', () => {
  it('normalises and masks a valid IBAN and refuses the rest', async () => {
    assert.equal(normalizeIban(' am12 3456 7890 1234 5678 '), IBAN);
    assert.equal(normalizeIban('AM12345'), null);
    assert.equal(normalizeIban('GB123456789012345678'), null);
    assert.equal(maskIban(IBAN), 'AM**************5678');
    const { anna } = await setup();
    const bad = await call('PUT', '/cleaner/payout-account', anna.token, { iban: 'AM12' });
    assert.deepEqual([bad.status, bad.json.error], [400, 'invalid_iban']);
    const ok = await call('PUT', '/cleaner/payout-account', anna.token, { iban: ' am12 3456 7890 1234 5678' });
    assert.equal(ok.json.payoutAccount, 'AM**************5678');
    assert.equal((db.prepare('SELECT payout_iban AS i FROM cleaners WHERE id = ?').get(anna.id) as { i: string }).i, IBAN);
    assert.equal((await call('PUT', '/cleaner/payout-account', null, { iban: IBAN })).status, 401);
  });

  it('is only for cleaners', async () => {
    const plain = await signUp('091000007', 'Plain', 'ExpoPushToken[plain]');
    assert.equal((await call('GET', '/cleaner/balance', plain)).status, 404);
    assert.equal((await call('POST', '/cleaner/payouts', plain, {})).status, 404);
  });
});

describe('payout requests', () => {
  const payoutError = async (token: string) => {
    const res = await call('POST', '/cleaner/payouts', token, {});
    return [res.status, res.json.error];
  };

  it('is refused without an account, below the minimum, with a debt and while one is open', async () => {
    const { anna } = await setup();
    addAdjustment(db, anna.id, MIN_PAYOUT - 1, 'x', 1);
    assert.deepEqual(await payoutError(anna.token), [409, 'no_payout_account']);
    await call('PUT', '/cleaner/payout-account', anna.token, { iban: IBAN });
    assert.deepEqual(await payoutError(anna.token), [409, 'below_minimum']);
    addAdjustment(db, anna.id, 1, 'x', 1);
    const ok = await call('POST', '/cleaner/payouts', anna.token, {});
    assert.equal(ok.status, 201);
    assert.deepEqual([ok.json.payout.amount, ok.json.balance, ok.json.canWithdraw], [MIN_PAYOUT, 0, false]);
    assert.deepEqual(await payoutError(anna.token), [409, 'payout_pending']);

    const debtor = await cleaner('091000003', 'Bea', 'ExpoPushToken[bea]');
    await call('PUT', '/cleaner/payout-account', debtor.token, { iban: IBAN });
    addAdjustment(db, debtor.id, -100, 'fee', 1);
    assert.deepEqual(await payoutError(debtor.token), [409, 'negative_balance']);
  });

  it('withdraws the whole balance atomically: a double request makes one payout and one debit', async () => {
    const { anna } = await setup();
    await call('PUT', '/cleaner/payout-account', anna.token, { iban: IBAN });
    addAdjustment(db, anna.id, 12_345, 'x', 1);
    const [a, b] = await Promise.all([call('POST', '/cleaner/payouts', anna.token, {}), call('POST', '/cleaner/payouts', anna.token, {})]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM payouts').get() as { n: number }).n, 1);
    assert.equal(balanceOf(db, anna.id), 0);
    assert.deepEqual(entries(anna.id).map((e) => [e.kind, e.amount]), [['adjustment', 12_345], ['payout', -12_345]]);
    const balance = (await call('GET', '/cleaner/balance', anna.token)).json;
    assert.equal(balance.entries[0].kind, 'payout');
    assert.equal(balance.entries.length, 2);
  });

  it('is rate limited', async () => {
    const { anna } = await setup();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call('POST', '/cleaner/payouts', anna.token, {})).status;
    assert.equal(last, 429);
  });
});

describe('the Payouts page', () => {
  async function requested(amount = 20_000) {
    const { anna } = await setup();
    await call('PUT', '/cleaner/payout-account', anna.token, { iban: IBAN });
    addAdjustment(db, anna.id, amount, 'x', 1);
    const id = (await call('POST', '/cleaner/payouts', anna.token, {})).json.payout.id as number;
    return { anna, id, panel: await signedIn(app) };
  }

  it('lists the request with the full IBAN, counts it in the nav and marks it paid with a push', async () => {
    const { anna, id, panel } = await requested();
    const page = await (await panel.get('/admin/payouts')).text();
    assert.match(page, /Anna/);
    assert.match(page, new RegExp(IBAN));
    assert.match(page, /Payouts<span class="badge">1<\/span>/);
    assert.match(await (await panel.get('/admin')).text(), /Payouts<span class="badge">1<\/span>/);

    // A reference is required.
    assert.equal((await panel.post(`/admin/payouts/${id}/paid`, { text: ' ' })).headers.get('Location'), '/admin/payouts?error=invalid_input');
    assert.equal((await panel.post(`/admin/payouts/${id}/paid`, { text: 'TRX-77' })).headers.get('Location'), '/admin/payouts');
    const p = db.prepare('SELECT status, reference, resolved_by AS by FROM payouts WHERE id = ?').get(id) as any;
    assert.deepEqual([p.status, p.reference], ['paid', 'TRX-77']);
    assert.ok(p.by);
    assert.equal(balanceOf(db, anna.id), 0);
    assert.doesNotMatch(await (await panel.get('/admin')).text(), /badge">1/);
    await pushIdle(db);
    assert.ok(push.sent.some((m) => m.to === 'ExpoPushToken[anna]' && m.title === 'Payout sent' && m.body.includes('20 000')));
    // Resolving twice is refused.
    assert.equal((await panel.post(`/admin/payouts/${id}/rejected`, { text: 'late' })).headers.get('Location'), '/admin/payouts?error=payout_not_open');
    // She can ask again once the balance has money.
    addAdjustment(db, anna.id, MIN_PAYOUT, 'x', 1);
    assert.equal((await call('POST', '/cleaner/payouts', anna.token, {})).status, 201);
  });

  it('rejects with a reason, puts the money back once and tells her', async () => {
    const { anna, id, panel } = await requested(30_000);
    assert.equal(balanceOf(db, anna.id), 0);
    await panel.post(`/admin/payouts/${id}/rejected`, { text: 'Wrong account' });
    assert.equal(balanceOf(db, anna.id), 30_000);
    assert.deepEqual(entries(anna.id).map((e) => e.kind), ['adjustment', 'payout', 'payout_reversal']);
    await panel.post(`/admin/payouts/${id}/rejected`, { text: 'Again' });
    assert.equal(balanceOf(db, anna.id), 30_000);
    await pushIdle(db);
    assert.ok(push.sent.some((m) => m.to === 'ExpoPushToken[anna]' && m.title === 'Payout rejected'));
    assert.match(await (await panel.get('/admin/payouts')).text(), /Wrong account/);
  });
});

describe('the cleaner page', () => {
  it('shows a negative balance in red with a minus, entries, and takes an audited adjustment and a handover', async () => {
    const { client, anna } = await setup();
    const id = await finished(anna, client, 'cash', 20_000);
    await call('POST', `/orders/${id}/confirm`, client, {});
    const panel = await signedIn(app);
    const page = await (await panel.get(`/admin/cleaners/${anna.id}`)).text();
    assert.match(page, /<b class="busy">-4 000 ֏<\/b>/);
    assert.match(page, /Cash order fee/);
    assert.match(page, /price 20 000 ֏, fee 4 000 ֏, her share 16 000 ֏/);

    // The note is required, zero is refused.
    const noNote = await panel.post(`/admin/cleaners/${anna.id}/adjustment`, { amount: '500', note: '' });
    assert.equal(noNote.headers.get('Location'), `/admin/cleaners/${anna.id}?error=invalid_input`);
    await panel.post(`/admin/cleaners/${anna.id}/adjustment`, { amount: '-500', note: 'Broke a vase' });
    await panel.post(`/admin/cleaners/${anna.id}/handover`, { amount: '4500', note: 'In the office' });
    assert.equal(balanceOf(db, anna.id), 0);
    const rows = db.prepare('SELECT kind, amount, note, created_by AS by FROM cleaner_ledger WHERE order_id IS NULL ORDER BY id').all() as any[];
    assert.deepEqual(rows.map((r) => [r.kind, r.amount, r.note]), [['adjustment', -500, 'Broke a vase'], ['cash_handover', 4_500, 'In the office']]);
    assert.ok(rows.every((r) => r.by));
    assert.match(await (await panel.get(`/admin/cleaners/${anna.id}`)).text(), /Broke a vase/);
  });
});

describe('earnings and stats', () => {
  it('splits revenue into platform fees and cleaner shares', async () => {
    const { client, anna } = await setup();
    const id = await finished(anna, client, 'card', 20_000);
    await call('POST', `/orders/${id}/confirm`, client, {});
    const panel = await signedIn(app);
    const page = await (await panel.get('/admin/stats')).text();
    assert.match(page, /of which platform fees<\/td><td>4 000 ֏/);
    assert.match(page, /of which cleaner shares<\/td><td>16 000 ֏/);
  });
});

describe('the migration on an existing database', () => {
  it('marks orders confirmed before it as settled with their amounts, without ledger entries', () => {
    const old = openDb(':memory:');
    undoOrderPaymentsMigration(old);
    undoAreaRangeMigration(old);
    undoRemeasureMigration(old);
    undoAreaMigration(old);
    undoDraftReminderMigration(old);
    undoReserveMigration(old);
    undoSavedCardMigration(old);
    undoSettlementMigration(old);
    old.prepare("INSERT INTO users (id, name, phone, password_hash) VALUES (1, 'A', '+37491111111', '')").run();
    old.prepare("INSERT INTO cleaners (id, name, phone) VALUES (1, 'C', '+37491222222')").run();
    const insert = old.prepare(
      `INSERT INTO orders (client_id, cleaner_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status, client_confirmation, payment_method)
       VALUES (1, 1, 'x', '2', 3, 0, 0, 0, ?, 'done', ?, ?)`,
    );
    insert.run(20_000, 'confirmed', 'card');
    insert.run(10_010, 'pending', 'cash');
    migrate(old);
    const rows = old.prepare('SELECT fee_amount AS fee, cleaner_amount AS share, settled_at AS at FROM orders ORDER BY id').all() as any[];
    assert.deepEqual([rows[0].fee, rows[0].share], [3_000, 17_000]);
    assert.ok(rows[0].at);
    assert.deepEqual([rows[1].fee, rows[1].share, rows[1].at], [null, null, null]);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM cleaner_ledger').get() as { n: number }).n, 0);
    // The pending one settles later with entries, the settled one never does.
    old.prepare("UPDATE orders SET client_confirmation = 'confirmed'").run();
    settleOrder(old, 1);
    settleOrder(old, 2);
    assert.deepEqual(old.prepare('SELECT order_id AS o, kind, amount FROM cleaner_ledger').all(), [{ o: 2, kind: 'cash_fee', amount: -2_002 }]);
  });
});
