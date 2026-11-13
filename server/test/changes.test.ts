import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { calculatePrice } from '../../shared/pricing';
import type { RepeatEvery } from '../../shared/policy';
import { createApp } from '../src/app';
import { createSession } from '../src/auth';
import { openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import { deleteAccount } from '../src/services/account';
import {
  addCleaner,
  assignCleaner,
  cancelOrder,
  createOrder,
  getClientOrder,
  getDispatchOrder,
  setStatus,
  updateCleaner,
  type WeekSchedule,
} from '../src/services/orders';
import { createRepeatOrders, stopRepeat } from '../src/services/repeats';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { startPayment } from '../src/services/payments';
import { createPromo } from '../src/services/promo';
import { rescheduleOrder } from '../src/services/reschedule';
import { signedIn } from './panel';

let db: DB;
// NOW is Sunday 1 Nov 2026 at noon, Yerevan time (UTC+4).
const NOW = new Date('2026-11-01T12:00:00+04:00');
const at = (date: string, hour: number) => `${date}T${String(hour).padStart(2, '0')}:00:00+04:00`;
const iso = (s: string) => new Date(s).toISOString();
const MON = '2026-11-02';
const TUE = '2026-11-03';
const SAT = '2026-11-07';
const CLIENT = 1;

function cleaner(schedule: WeekSchedule = {}) {
  const id = addCleaner(db, 'Mariam', '+37491000000');
  updateCleaner(db, id, { name: 'Mariam', phone: '+37491000000', districts: [], schedule });
  return id;
}

/** A size-2 (3-hour) cash order in Kentron. */
function order(
  scheduledAt: string | null,
  { clientId = CLIENT, repeatEvery = null, paymentMethod = 'cash', now = NOW } = {} as {
    clientId?: number;
    repeatEvery?: RepeatEvery | null;
    paymentMethod?: 'cash' | 'card';
    now?: Date;
  },
) {
  return createOrder(
    db,
    clientId,
    {
      address: 'Abovyan 12, apt 5',
      location: null,
      district: 'kentron',
      scheduledAt,
      apartmentSize: '2',
      deep: false,
      windows: false,
      notes: 'Dog',
      paymentMethod,
      repeatEvery,
    },
    now,
  );
}

const row = (id: number) =>
  db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as {
    status: string;
    scheduled_at: string | null;
    cleaner_id: number | null;
    cleaner_confirmation: string | null;
    reminder_sent_at: string | null;
    late_change: string | null;
    total: number;
    weekend_surcharge: number;
    repeat_id: number | null;
    repeat_no_capacity: number;
  };

const lastEvent = (id: number) => getClientOrder(db, CLIENT, id).events.at(-1)!;

function throwsCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: { code?: string }) => err.code === code);
}

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491654321', 'Aram', '')").run();
});

describe('bookable times', () => {
  it('accepts only the booking slots, in Yerevan time, at least MIN_LEAD_HOURS ahead', () => {
    order(at(TUE, 9));
    order('2026-11-03T14:00:00Z'); // 18:00 in Yerevan, written in UTC
    order(at('2026-11-01', 14)); // two hours from now
    order(null); // "as soon as possible"
    const bad = [
      at(TUE, 8), // before the first slot
      at(TUE, 19), // after the last
      '2026-11-03T15:00:00Z', // 19:00 in Yerevan
      `${TUE}T10:30:00+04:00`,
      `${TUE}T10:00:30+04:00`,
      at('2026-11-01', 13), // too soon
      at('2026-11-01', 10), // past
    ];
    for (const time of bad) throwsCode(() => order(time), 'invalid_time');
  });

  it('accepts exactly the days the booking form offers: today and the next 13', () => {
    // NOW is 1 Nov; the form's last day is 14 Nov.
    order(at('2026-11-14', 18));
    throwsCode(() => order(at('2026-11-15', 9)), 'invalid_time');
    throwsCode(() => order(at('2026-11-15', 10)), 'invalid_time');
  });
});

describe('rescheduling', () => {
  it('moves an order waiting for a cleaner and records where it was', () => {
    const id = order(at(TUE, 10));
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 14), NOW), 'searching');
    assert.equal(row(id).scheduled_at, iso(at(TUE, 14)));
    assert.deepEqual(
      { ...lastEvent(id), at: undefined },
      { status: 'searching', kind: 'rescheduled', detail: iso(at(TUE, 10)), at: undefined, actor: 'client' },
    );
    assert.equal(row(id).late_change, null);
    // Same time again: nothing happens.
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 14), NOW), 'unchanged');
  });

  it('reprices for the new day (weekend surcharge on or off)', () => {
    const id = order(at(TUE, 10));
    const noAddons = { deep: false, windows: false };
    const price = (scheduledAt: string) => calculatePrice({ size: '2', addons: noAddons, scheduledAt, now: NOW });
    assert.equal(row(id).total, price(at(TUE, 10)).total);
    rescheduleOrder(db, CLIENT, id, at(SAT, 10), NOW);
    assert.equal(row(id).weekend_surcharge, price(at(SAT, 10)).weekendSurcharge);
    assert.equal(row(id).total, price(at(SAT, 10)).total);
    assert.ok(row(id).weekend_surcharge > 0);
  });

  it('keeps a promo discount: the same total on a day that costs the same, the discount off a new price', () => {
    createPromo(db, { code: 'MINUS', kind: 'fixed', value: 3000, maxPerClient: 2 });
    const promoOrder = (paymentMethod: 'cash' | 'card') =>
      createOrder(
        db,
        CLIENT,
        {
          address: 'Abovyan 12, apt 5',
          location: null,
          district: 'kentron',
          scheduledAt: at(TUE, 10),
          apartmentSize: '2',
          deep: false,
          windows: false,
          notes: '',
          paymentMethod,
          repeatEvery: null,
          promoCode: 'MINUS',
        },
        NOW,
      );
    const prices = (id: number) =>
      db.prepare('SELECT total, original_total AS original, discount FROM orders WHERE id = ?').get(id) as {
        total: number;
        original: number;
        discount: number;
      };
    const full = (scheduledAt: string) =>
      calculatePrice({ size: '2', addons: { deep: false, windows: false }, scheduledAt, now: NOW }).total;

    const cash = promoOrder('cash');
    const booked = prices(cash);
    assert.equal(booked.discount, 3000);
    rescheduleOrder(db, CLIENT, cash, at(TUE, 14), NOW);
    assert.deepEqual(prices(cash), booked);
    rescheduleOrder(db, CLIENT, cash, at(SAT, 10), NOW);
    assert.deepEqual(prices(cash), { total: full(at(SAT, 10)) - 3000, original: full(at(SAT, 10)), discount: 3000 });
    rescheduleOrder(db, CLIENT, cash, at(TUE, 11), NOW);
    assert.deepEqual(prices(cash), booked);

    // A paid card order with a promo can move to a time that costs the same.
    const card = promoOrder('card');
    db.prepare("UPDATE orders SET payment_id = 'p2', payment_status = 'paid' WHERE id = ?").run(card);
    rescheduleOrder(db, CLIENT, card, at(TUE, 15), NOW);
    assert.deepEqual(prices(card), booked);
    throwsCode(() => rescheduleOrder(db, CLIENT, card, at(SAT, 12), NOW), 'card_price_change');
  });

  it('uses the booking capacity rules, without the order competing with itself', () => {
    cleaner({ 2: [9, 18] }); // Tuesdays only
    const id = order(at(TUE, 10));
    // Overlaps its own old time: fine, the order doesn't hold the cleaner against itself.
    rescheduleOrder(db, CLIENT, id, at(TUE, 11), NOW);
    // Outside her hours, or a day she doesn't work.
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(TUE, 16), NOW), 'slot_unavailable');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(MON, 10), NOW), 'slot_unavailable');
    assert.equal(row(id).scheduled_at, iso(at(TUE, 11)));
    // Taken by another client's waiting order.
    const other = order(at(TUE, 14), { clientId: 2 });
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(TUE, 13), NOW), 'slot_unavailable');
    setStatus(db, other, 'cancelled');
    rescheduleOrder(db, CLIENT, id, at(TUE, 13), NOW);
  });

  it('keeps the cleaner when she is free at the new time, asking her to confirm again', () => {
    const mariam = cleaner();
    const id = order(at(TUE, 10));
    assignCleaner(db, id, mariam);
    db.prepare("UPDATE orders SET cleaner_confirmation = 'confirmed', reminder_sent_at = ? WHERE id = ?").run(
      NOW.toISOString(),
      id,
    );
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 15), NOW), 'kept_cleaner');
    const r = row(id);
    assert.equal(r.status, 'assigned');
    assert.equal(r.cleaner_id, mariam);
    assert.equal(r.cleaner_confirmation, 'pending');
    assert.equal(r.reminder_sent_at, null);
    assert.equal(lastEvent(id).kind, 'rescheduled');
    assert.equal(lastEvent(id).status, 'assigned');
  });

  it('goes back to finding a cleaner when hers is busy, if someone else is free', () => {
    const mariam = cleaner();
    const id = order(at(TUE, 10));
    assignCleaner(db, id, mariam);
    const busy = order(at(TUE, 14), { clientId: 2 });
    assignCleaner(db, busy, mariam);
    // Only Mariam exists and she's busy at 15:00: refused, nothing changes.
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(TUE, 15), NOW), 'slot_unavailable');
    assert.equal(row(id).cleaner_id, mariam);
    // With a second cleaner the move goes through, back to "searching".
    cleaner();
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 15), NOW), 'searching');
    const r = row(id);
    assert.equal(r.status, 'searching');
    assert.equal(r.cleaner_id, null);
    assert.equal(r.cleaner_confirmation, null);
    assert.equal(lastEvent(id).status, 'searching');
  });

  it("doesn't keep her at a time a waiting order needs her for", () => {
    const mariam = cleaner(); // the only cleaner
    const a = order(at(TUE, 10));
    assignCleaner(db, a, mariam);
    const b = order(at(TUE, 15), { clientId: 2 }); // still waiting: Mariam is its only option
    // She has no job at 15:00, but taking A there would leave B with nobody.
    throwsCode(() => rescheduleOrder(db, CLIENT, a, at(TUE, 15), NOW), 'slot_unavailable');
    assert.equal(row(a).scheduled_at, iso(at(TUE, 10)));
    assert.equal(row(a).cleaner_id, mariam);
    // A second cleaner covers B, so Mariam can keep A at 15:00.
    cleaner();
    assert.equal(rescheduleOrder(db, CLIENT, a, at(TUE, 15), NOW), 'kept_cleaner');
    assert.equal(row(b).status, 'searching');
  });

  it('keeps her when she works at the new time but not when it is outside her hours', () => {
    const mariam = cleaner({ 2: [9, 14] });
    cleaner(); // works any time
    const id = order(at(TUE, 9));
    assignCleaner(db, id, mariam);
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 11), NOW), 'kept_cleaner');
    assert.equal(rescheduleOrder(db, CLIENT, id, at(TUE, 12), NOW), 'searching');
  });

  it('only while searching or assigned, only for the owner, only bookable times', () => {
    const id = order(at(TUE, 10));
    throwsCode(() => rescheduleOrder(db, 2, id, at(TUE, 12), NOW), 'not_found');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at('2026-10-31', 12), NOW), 'invalid_time');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at('2026-12-01', 12), NOW), 'invalid_time');
    // Not one of the form's slots (Yerevan time), or too soon.
    throwsCode(() => rescheduleOrder(db, CLIENT, id, `${TUE}T10:30:00+04:00`, NOW), 'invalid_time');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(TUE, 19), NOW), 'invalid_time');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at('2026-11-01', 13), NOW), 'invalid_time');
    assignCleaner(db, id, cleaner());
    setStatus(db, id, 'on_the_way');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(TUE, 12), NOW), 'invalid_transition');
  });

  it('moves only this cleaning of a repeat: the repeat keeps its weekday and time', () => {
    const id = order(at(TUE, 10), { repeatEvery: 7 });
    rescheduleOrder(db, CLIENT, id, at('2026-11-05', 15), NOW);
    assert.equal(getClientOrder(db, CLIENT, id).repeat?.nextAt, iso(at('2026-11-10', 10)));
    const [next] = createRepeatOrders(db, new Date(at(TUE, 10)));
    assert.equal(row(next).scheduled_at, iso(at('2026-11-10', 10)));
  });

  it('moves an "as soon as possible" order to a time', () => {
    const id = order(null);
    rescheduleOrder(db, CLIENT, id, at(TUE, 12), NOW);
    assert.equal(row(id).scheduled_at, iso(at(TUE, 12)));
    assert.equal(lastEvent(id).detail, null);
    assert.equal(row(id).late_change, null); // nobody had been sent yet
  });

  it('flags a move less than 24 hours before the start', () => {
    const id = order(at(MON, 10)); // 22 hours away
    rescheduleOrder(db, CLIENT, id, at(TUE, 10), NOW);
    assert.equal(row(id).late_change, 'moved');
    assert.equal(getDispatchOrder(db, id).lateChange, 'moved');
  });

  it("doesn't change the price of a card payment already made or started", () => {
    const id = order(at(TUE, 10), { paymentMethod: 'card' });
    // Not started yet: the price may change.
    rescheduleOrder(db, CLIENT, id, at(SAT, 10), NOW);
    rescheduleOrder(db, CLIENT, id, at(TUE, 10), NOW);
    db.prepare("UPDATE orders SET payment_id = 'p1', payment_status = 'paid' WHERE id = ?").run(id);
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(SAT, 10), NOW), 'card_price_change');
    // Same price (another weekday) is fine.
    const paid = row(id).total;
    rescheduleOrder(db, CLIENT, id, at(MON, 15), NOW);
    assert.equal(row(id).total, paid);
  });
});

describe('moving a card order while its payment page is being created', () => {
  it("doesn't change the price the payment was created for", async () => {
    const id = order(at(TUE, 10), { paymentMethod: 'card' });
    let amount = 0;
    const slow = {
      name: 'slow',
      create: async (p: { amount: number }) => {
        amount = p.amount;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { paymentId: 'p1', url: 'http://pay/p1' };
      },
      status: async () => 'pending' as const,
    };
    const paying = startPayment(db, slow, CLIENT, id, 'havaqarar://x', 'http://localhost/r');
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(SAT, 10), NOW), 'card_price_change');
    await paying;
    assert.equal(amount, row(id).total);
    // Once the payment exists, the rule for started payments applies.
    throwsCode(() => rescheduleOrder(db, CLIENT, id, at(SAT, 10), NOW), 'card_price_change');
  });
});

describe('cancelling', () => {
  it('is free until 24 hours before the start, flagged late after that', () => {
    const early = order(at(TUE, 10));
    cancelOrder(db, CLIENT, early, NOW);
    assert.equal(row(early).late_change, null);
    assert.equal(lastEvent(early).kind, null);

    const late = order(at(MON, 10));
    cancelOrder(db, CLIENT, late, NOW);
    assert.equal(row(late).status, 'cancelled');
    assert.equal(row(late).late_change, 'cancelled');
    assert.deepEqual([lastEvent(late).status, lastEvent(late).kind], ['cancelled', 'late_cancel']);
  });

  it('"as soon as possible": free while searching, late once a cleaner is assigned', () => {
    const searching = order(null);
    cancelOrder(db, CLIENT, searching, NOW);
    assert.equal(row(searching).late_change, null);
    const assigned = order(null);
    assignCleaner(db, assigned, cleaner());
    cancelOrder(db, CLIENT, assigned, NOW);
    assert.equal(row(assigned).late_change, 'cancelled');
  });
});

describe('repeat bookings', () => {
  it('saves the repeat with the order; the next cleaning is one interval later', () => {
    const id = order(at(TUE, 10), { repeatEvery: 14 });
    const { repeat } = getClientOrder(db, CLIENT, id);
    assert.ok(repeat);
    assert.equal(repeat.everyDays, 14);
    assert.equal(repeat.nextAt, iso(at('2026-11-17', 10)));
    assert.equal(repeat.active, true);
    assert.equal(getClientOrder(db, CLIENT, order(at(TUE, 15))).repeat, null);
  });

  it('needs a scheduled time', () => {
    throwsCode(() => order(null, { repeatEvery: 7 }), 'repeat_needs_time');
  });

  it('creates the next order 7 days ahead, once, and moves on', () => {
    const first = order(at(TUE, 10), { repeatEvery: 7 });
    // Next cleaning is Tue 10 Nov; 7 days ahead of it is Tue 3 Nov 10:00.
    assert.deepEqual(createRepeatOrders(db, new Date(at(TUE, 9))), []);
    const [next] = createRepeatOrders(db, new Date(at(TUE, 10)));
    assert.ok(next);
    assert.deepEqual(createRepeatOrders(db, new Date(at(TUE, 10))), []);
    const r = row(next);
    assert.equal(r.scheduled_at, iso(at('2026-11-10', 10)));
    assert.equal(r.status, 'searching');
    assert.equal(r.repeat_id, row(first).repeat_id);
    assert.equal(r.repeat_no_capacity, 0);
    const detail = getClientOrder(db, CLIENT, next);
    assert.equal(detail.notes, 'Dog');
    assert.equal(detail.events[0].kind, 'repeat');
    assert.equal(detail.repeat?.nextAt, iso(at('2026-11-17', 10)));
  });

  it("runs in the server's 5-minute tick, before the reminders", async () => {
    order(at(TUE, 10), { repeatEvery: 7 });
    const silent = { name: 'test', send: async () => {} };
    const tick = scheduler({ db, notifier: silent, photos: memoryPhotoStorage() });
    await tick(new Date(at(TUE, 10)).getTime());
    const created = db.prepare('SELECT scheduled_at FROM orders WHERE repeat_id IS NOT NULL ORDER BY id').all();
    assert.deepEqual(created.at(-1), { scheduled_at: iso(at('2026-11-10', 10)) });
  });

  it('creates a card repeat as card when payments are on, as cash with a note when they are off', () => {
    order(at(TUE, 10), { repeatEvery: 7, paymentMethod: 'card' });
    const [card] = createRepeatOrders(db, new Date(at(TUE, 10)), { cardPayments: true });
    const paid = getClientOrder(db, CLIENT, card);
    assert.deepEqual([paid.paymentMethod, paid.paymentStatus], ['card', 'pending']);
    assert.equal(paid.events[0].detail, String(row(card).repeat_id));

    const [cash] = createRepeatOrders(db, new Date(at('2026-11-10', 10)), { cardPayments: false });
    const unpaid = getClientOrder(db, CLIENT, cash);
    assert.deepEqual([unpaid.paymentMethod, unpaid.paymentStatus], ['cash', 'not_required']);
    assert.equal(unpaid.events[0].kind, 'repeat');
    assert.match(unpaid.events[0].detail ?? '', /^\d+: Card payments are off/);
  });

  it('creates the order even without a free cleaner, flagged for the dispatcher', () => {
    cleaner({ 1: [9, 18] }); // Mondays only
    order(at(TUE, 10), { repeatEvery: 7 });
    const [next] = createRepeatOrders(db, new Date(at(TUE, 10)));
    assert.equal(row(next).repeat_no_capacity, 1);
    assert.equal(getClientOrder(db, CLIENT, next).events[0].kind, 'repeat_no_capacity');
    assert.equal(getDispatchOrder(db, next).repeatNoCapacity, true);
  });

  it('skips cleanings missed while the server was down', () => {
    order(at(TUE, 10), { repeatEvery: 7 });
    // Three weeks later: the 10th and 17th are past, the 24th is created.
    const [next] = createRepeatOrders(db, new Date(at('2026-11-24', 8)));
    assert.equal(row(next).scheduled_at, iso(at('2026-11-24', 10)));
  });

  it("doesn't count against the open-order limit", () => {
    order(at(TUE, 10), { repeatEvery: 7 });
    for (let h = 11; h < 15; h++) order(at(TUE, h));
    assert.equal(createRepeatOrders(db, new Date(at(TUE, 10))).length, 1);
  });

  it('stops by itself when the client cancels the first booking before any repeat was created', () => {
    const first = order(at(TUE, 10), { repeatEvery: 7 });
    const repeat = row(first).repeat_id;
    cancelOrder(db, CLIENT, first, NOW);
    assert.equal(getClientOrder(db, CLIENT, first).repeat?.active, false);
    assert.deepEqual(createRepeatOrders(db, new Date(at(TUE, 10))), []);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE repeat_id = ?').get(repeat) as { n: number };
    assert.equal(n, 1);
  });

  it('keeps going when a cleaning of the repeat was already created, or when a later one is cancelled', () => {
    const first = order(at(TUE, 10), { repeatEvery: 7 });
    const [next] = createRepeatOrders(db, new Date(at(TUE, 10)));
    cancelOrder(db, CLIENT, first, NOW);
    assert.equal(getClientOrder(db, CLIENT, first).repeat?.active, true);
    cancelOrder(db, CLIENT, next, NOW);
    assert.equal(getClientOrder(db, CLIENT, next).repeat?.active, true);
  });

  it('stops: no more orders, and the ones already created stay', () => {
    const first = order(at(TUE, 10), { repeatEvery: 7 });
    const [next] = createRepeatOrders(db, new Date(at(TUE, 10)));
    throwsCode(() => stopRepeat(db, 2, next), 'not_found');
    throwsCode(() => stopRepeat(db, CLIENT, order(at(TUE, 15))), 'not_found');
    stopRepeat(db, CLIENT, next);
    stopRepeat(db, CLIENT, first); // twice is fine
    assert.equal(getClientOrder(db, CLIENT, first).repeat?.active, false);
    assert.deepEqual(createRepeatOrders(db, new Date(at('2026-11-10', 10))), []);
    assert.equal(row(next).status, 'searching');
  });

  it('is deleted with the account', async () => {
    order(at(TUE, 10), { repeatEvery: 7 });
    await deleteAccount(db, CLIENT, memoryPhotoStorage());
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM repeat_schedules').get() as { n: number }).n, 0);
    assert.deepEqual(createRepeatOrders(db, new Date(at(TUE, 10))), []);
  });
});

describe('API', () => {
  let app: ReturnType<typeof createApp>;
  let token: string;
  // Real clock here: a weekday 10:00 three to four days ahead (Yerevan), and the next weekday after it.
  const day = (offset: number) => {
    let d = new Date(Date.now() + 4 * 3_600_000 + offset * 86_400_000);
    while ([0, 6].includes(d.getUTCDay())) d = new Date(d.getTime() + 86_400_000);
    return d.toISOString().slice(0, 10);
  };
  const D1 = day(3);

  async function call(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  }
  const newOrder = (extra: object = {}) => ({
    address: 'Yerevan, Abovyan 1, apt 5',
    district: 'kentron',
    scheduledAt: at(D1, 10),
    apartmentSize: '2',
    deep: false,
    windows: false,
    ...extra,
  });

  beforeEach(() => {
    app = createApp(db, { adminPassword: 'pw' });
    token = createSession(db, CLIENT);
  });

  it('books with a repeat, moves, stops the repeat and cancels', async () => {
    const created = await call('POST', '/orders', newOrder({ repeatEvery: 7 }));
    assert.equal(created.status, 201);
    assert.equal(created.json.repeat.everyDays, 7);
    const id = created.json.id;

    const moved = await call('POST', `/orders/${id}/reschedule`, { scheduledAt: at(D1, 15) });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.scheduledAt, iso(at(D1, 15)));
    assert.equal(moved.json.events.at(-1).kind, 'rescheduled');

    const stopped = await call('POST', `/orders/${id}/repeat/stop`);
    assert.equal(stopped.json.repeat.active, false);

    assert.equal((await call('POST', `/orders/${id}/cancel`)).json.status, 'cancelled');
    assert.equal((await call('POST', `/orders/${id}/reschedule`, { scheduledAt: at(D1, 12) })).json.error, 'invalid_transition');
  });

  it('checks the input', async () => {
    assert.equal((await call('POST', '/orders', newOrder({ repeatEvery: 5 }))).json.error, 'invalid_input');
    assert.equal(
      (await call('POST', '/orders', newOrder({ repeatEvery: 7, scheduledAt: null }))).json.error,
      'repeat_needs_time',
    );
    const { json } = await call('POST', '/orders', newOrder());
    assert.equal((await call('POST', `/orders/${json.id}/reschedule`, { scheduledAt: 'soon' })).json.error, 'invalid_input');
    assert.equal((await call('POST', `/orders/${json.id}/repeat/stop`)).status, 404);
  });

  it('leaves the order being moved out of the free slots, only for its owner', async () => {
    cleaner();
    const { json } = await call('POST', '/orders', newOrder());
    const free = async (q = '') =>
      (await call('GET', `/slots?date=${D1}&size=2&district=kentron${q}`)).json.slots
        .filter((s: { available: boolean }) => s.available)
        .map((s: { time: string }) => s.time);
    // The only cleaner is held from 10:00 to 13:00 (3-hour jobs overlap from 08:00).
    assert.ok(!(await free()).includes('11:00'));
    assert.ok((await free(`&exclude=${json.id}`)).includes('11:00'));
    const other = order(at(D1, 15), { clientId: 2, now: new Date() });
    assert.equal((await call('GET', `/slots?date=${D1}&exclude=${other}`)).status, 404);
  });

  it('shows late changes and repeats to the dispatcher', async () => {
    const id = order(at(day(5), 10), { repeatEvery: 7, now: new Date() });
    db.prepare("UPDATE orders SET late_change = 'cancelled', status = 'cancelled' WHERE id = ?").run(id);
    const client = await signedIn(app);
    const list = await (await client.get('/admin?status=all')).text();
    assert.match(list, /Late cancellation/);
    assert.match(list, /Repeat booking/);
    const page = await (await client.get(`/admin/orders/${id}`)).text();
    assert.match(page, /Every week/);
    assert.match(page, /Late cancellation \(less than 24 h before\)/);
  });

  it('shows who changed the order and what the client moved in the history', async () => {
    const id = order(at(day(5), 10), { now: new Date() });
    rescheduleOrder(db, CLIENT, id, at(day(5), 15));
    const client = await signedIn(app);
    assert.equal((await client.post(`/admin/orders/${id}/status`, { status: 'cancelled' })).status, 303);
    const page = await (await client.get(`/admin/orders/${id}`)).text();
    assert.match(page, /Moved by the client from .*: needs a cleaner again/);
    assert.match(page, /Cancelled <span class="muted">· [^<]* · by admin/);
  });
});
