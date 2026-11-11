// Edge cases of the services that the panel and the scheduler rely on: day and midnight boundaries (Yerevan time),
// earnings and cash views, reminder texts and failures, slot capacity near midnight, push receipt handling.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { PaymentMethod } from '../../shared/types';
import { openDb, type DB } from '../src/db';
import { BASE_PRICES } from '../../shared/pricing';
import { HttpError } from '../src/errors';
import {
  addCleaner,
  assignCleaner,
  createOrder,
  markRefunded,
  setCleanerActive,
  setConfirmation,
  setStatus,
  updateCleaner,
  type WeekSchedule,
} from '../src/services/orders';
import { cashOwed, recentHandovers, recordCashHandover } from '../src/services/ledger';
import { confirmOrder } from '../src/services/quality';
import { serviceFee } from '../../shared/pricing';
import { checkReceipts, RECEIPT_BATCH, RECEIPT_DELAY_MS, type PushTransport } from '../src/services/push';
import { daySchedule, earnings, recentCashReceipts, refunds } from '../src/services/reports';
import { handleReply, reminderText, sendReminders, type CleanerNotifier } from '../src/services/reminders';
import {
  assertSlotAvailable,
  capacityChecker,
  cleanerIsFree,
  freeSlots,
  slotAvailable,
} from '../src/services/slots';

/** What the test orders (size 2, weekdays) cost. */
const PRICE = BASE_PRICES['2'];

let db: DB;
// All times in Yerevan (UTC+4).
const y = (iso: string) => new Date(`${iso}+04:00`);
const CREATED = y('2026-10-01T09:00:00'); // when test orders are booked, long before any time used below

function client(n = 1) {
  db.prepare("INSERT OR IGNORE INTO users (id, phone, name, password_hash) VALUES (?, ?, ?, '')").run(
    n,
    `+3749100000${n}`,
    `Client ${n}`,
  );
  return n;
}

/** An order whose job time is set directly to `at` (a Yerevan time like 2026-10-31T23:30:00), or ASAP when null. */
function order(
  at: string | null,
  { size = '2', paymentMethod = 'cash', deep = false, windows = false, district = 'kentron' as 'kentron' | null } = {} as {
    size?: '2' | '4plus';
    paymentMethod?: PaymentMethod;
    deep?: boolean;
    windows?: boolean;
    district?: 'kentron' | null;
  },
) {
  const id = createOrder(
    db,
    client(),
    {
      address: 'Abovyan 12, apt 5',
      location: { lat: 40.18, lng: 44.51 },
      district,
      scheduledAt: at ? y('2026-10-05T10:00:00').toISOString() : null,
      apartmentSize: size,
      deep,
      windows,
      notes: '',
      paymentMethod,
    },
    CREATED,
  );
  if (at) db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(y(at).toISOString(), id);
  else db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(CREATED.toISOString(), id);
  return id;
}

function done(id: number, cleanerId: number) {
  assignCleaner(db, id, cleanerId);
  setStatus(db, id, 'on_the_way');
  setStatus(db, id, 'in_progress');
  setStatus(db, id, 'done');
  // Earnings count confirmed jobs only: the client has said it looks good.
  db.prepare("UPDATE orders SET client_confirmation = 'confirmed' WHERE id = ?").run(id);
  return id;
}

function cleaner(name = 'Mariam', districts: 'kentron'[] = [], schedule: WeekSchedule = {}, phone = '+37491000002') {
  const id = addCleaner(db, name, phone);
  updateCleaner(db, id, { name, phone, districts, schedule });
  return id;
}

beforeEach(() => {
  db = openDb(':memory:');
});

describe('earnings: Yerevan day boundaries', () => {
  it('counts a job by its Yerevan day, even when UTC says another one', () => {
    const m = cleaner();
    // 23:30 on 31 Oct is 19:30Z: the same UTC day. 00:00 on 1 Nov is 20:00Z on 31 Oct: still the 31st in UTC.
    done(order('2026-10-31T23:30:00'), m);
    done(order('2026-11-01T00:00:00'), m);
    done(order('2026-10-01T00:00:00'), m); // 20:00Z on 30 Sep

    assert.equal(earnings(db, '2026-10-01', '2026-10-31')[0].jobs, 2);
    assert.equal(earnings(db, '2026-11-01', '2026-11-30')[0].jobs, 1);
    assert.equal(earnings(db, '2026-10-31', '2026-10-31')[0].jobs, 1);
    assert.deepEqual(earnings(db, '2026-09-01', '2026-09-30'), []);
  });

  it('splits the fee from each cleaner\'s net in whole dram and ignores jobs that are not done', () => {
    const m = cleaner('Mariam', [], {}, '+37491000002');
    const l = cleaner('Lusine', [], {}, '+37491000003');
    done(order('2026-10-12T10:00:00'), m);
    done(order('2026-10-13T10:00:00'), m);
    done(order('2026-10-14T10:00:00'), l);
    const open = order('2026-10-15T10:00:00');
    assignCleaner(db, open, l);
    order('2026-10-16T10:00:00'); // searching

    const rows = earnings(db, '2026-10-01', '2026-10-31');
    const total = (n: number) => n * PRICE;
    assert.deepEqual(
      rows.map((r) => [r.name, r.jobs, r.total, r.fee, r.share]),
      [
        ['Lusine', 1, total(1), serviceFee(total(1)), total(1) - serviceFee(total(1))],
        ['Mariam', 2, total(2), 2 * serviceFee(total(1)), total(2) - 2 * serviceFee(total(1))],
      ],
    );
  });

  it('uses the creation time for "as soon as possible" jobs', () => {
    const m = cleaner();
    done(order(null), m); // created 1 Oct 09:00
    assert.equal(earnings(db, '2026-10-01', '2026-10-01')[0].jobs, 1);
    assert.deepEqual(earnings(db, '2026-10-02', '2026-10-31'), []);
  });
});

describe('day schedule', () => {
  it('holds a day from Yerevan midnight to midnight, in time order, without cancelled orders', () => {
    const m = cleaner();
    const late = order('2026-11-02T23:59:00');
    const early = order('2026-11-02T00:00:00');
    const nextDay = order('2026-11-03T00:00:00');
    const cancelled = order('2026-11-02T12:00:00');
    const unassigned = order('2026-11-02T09:00:00');
    for (const id of [late, early, nextDay, cancelled]) assignCleaner(db, id, m);
    setStatus(db, cancelled, 'cancelled');

    const day = daySchedule(db, '2026-11-02');
    assert.deepEqual(day.cleaners[0].jobs.map((j) => j.id), [early, late]);
    assert.deepEqual(day.unassigned.map((j) => j.id), [unassigned]);
    assert.deepEqual(daySchedule(db, '2026-11-03').cleaners[0].jobs.map((j) => j.id), [nextDay]);
  });

  it('shows an idle active cleaner, hides an idle inactive one, and shows an inactive one who still has jobs', () => {
    const idle = cleaner('Anna', [], {}, '+37491000001');
    const off = cleaner('Boris', [], {}, '+37491000002');
    const busyOff = cleaner('Carine', [], {}, '+37491000003');
    const job = order('2026-11-02T10:00:00');
    assignCleaner(db, job, busyOff);
    setCleanerActive(db, off, false);
    setCleanerActive(db, busyOff, false);

    const names = daySchedule(db, '2026-11-02').cleaners.map((c) => c.name);
    assert.deepEqual(names, ['Anna', 'Carine']);
    assert.equal(daySchedule(db, '2026-11-02').cleaners[0].id, idle);
  });

  it('puts an "as soon as possible" order on the day it was created, with its client and pin', () => {
    order(null);
    const day = daySchedule(db, '2026-10-01');
    assert.equal(day.unassigned.length, 1);
    assert.equal(day.unassigned[0].scheduledAt, null);
    assert.equal(day.unassigned[0].clientName, 'Client 1');
    assert.deepEqual(day.unassigned[0].location, { lat: 40.18, lng: 44.51 });
    assert.equal(day.unassigned[0].hours, 3);
  });
});

describe('refunds and cash receipts', () => {
  function cancelledCard(at: string) {
    const id = order(at, { paymentMethod: 'card' });
    db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = ? WHERE id = ?").run(`pay-${id}`, id);
    setStatus(db, id, 'cancelled');
    return id;
  }

  beforeEach(() => {
    db.prepare("INSERT INTO dispatchers (username, password_hash) VALUES ('lilit', 'x')").run();
  });

  it('lists refunds oldest first, and the refunded ones newest first up to the limit', () => {
    const a = cancelledCard('2026-11-02T10:00:00');
    const b = cancelledCard('2026-11-03T10:00:00');
    const c = cancelledCard('2026-11-04T10:00:00');
    assert.deepEqual(refunds(db).due.map((r) => r.id), [a, b, c]);
    assert.ok(refunds(db).due[0].cancelledAt);
    assert.equal(refunds(db).due[0].paymentId, `pay-${a}`);

    markRefunded(db, a, 1);
    db.prepare("UPDATE orders SET refunded_at = '2026-11-05T10:00:00.000Z' WHERE id = ?").run(a);
    markRefunded(db, b, 1);
    db.prepare("UPDATE orders SET refunded_at = '2026-11-06T10:00:00.000Z' WHERE id = ?").run(b);
    const r = refunds(db, 1);
    assert.deepEqual(r.due.map((x) => x.id), [c]);
    assert.deepEqual(r.done.map((x) => x.id), [b]); // limit 1: the newest
    assert.equal(r.done[0].refundedBy, 'lilit');
    assert.deepEqual(refunds(db).done.map((x) => x.id), [b, a]);
  });

  it('refuses to mark an order refunded twice or one that is not due', () => {
    const a = cancelledCard('2026-11-02T10:00:00');
    markRefunded(db, a, 1);
    assert.throws(() => markRefunded(db, a, 1), (e) => e instanceof HttpError && e.code === 'not_refund_due');
    const cash = order('2026-11-02T10:00:00');
    assert.throws(() => markRefunded(db, cash, 1), (e) => e instanceof HttpError && e.code === 'not_refund_due');
  });

  it('lists the old per-order cash receipts newest first with who took them, within the limit', () => {
    const m = cleaner();
    const ids = [order('2026-11-02T10:00:00'), order('2026-11-03T10:00:00'), order('2026-11-04T10:00:00')];
    ids.forEach((id, i) => {
      done(id, m);
      db.prepare('UPDATE orders SET cash_received_by = 1, cash_received_at = ? WHERE id = ?').run(`2026-11-10T0${i}:00:00.000Z`, id);
    });
    const receipts = recentCashReceipts(db, 2);
    assert.deepEqual(receipts.map((r) => r.id), [ids[2], ids[1]]);
    assert.equal(receipts[0].receivedBy, 'lilit');
    assert.equal(receipts[0].cleanerName, 'Mariam');
  });

  it('lists the cleaners who owe us, the biggest debt first, and handovers newest first', () => {
    const small = cleaner('Small', [], {}, '+37491000004');
    const big = cleaner('Big', [], {}, '+37491000005');
    const ids = [[order('2026-11-02T10:00:00'), small], [order('2026-11-03T10:00:00'), big], [order('2026-11-04T10:00:00'), big]] as const;
    for (const [id, c] of ids) {
      done(id, c);
      db.prepare("UPDATE orders SET client_confirmation = 'pending' WHERE id = ?").run(id);
      confirmOrder(db, (db.prepare('SELECT client_id FROM orders WHERE id = ?').get(id) as { client_id: number }).client_id, id);
    }
    const fee = serviceFee((db.prepare('SELECT total FROM orders WHERE id = ?').get(ids[0][0]) as { total: number }).total);
    assert.deepEqual(cashOwed(db).map((c) => [c.name, c.owed]), [['Big', 2 * fee], ['Small', fee]]);
    recordCashHandover(db, small, fee, 1);
    recordCashHandover(db, big, 100, 1);
    assert.deepEqual(cashOwed(db).map((c) => [c.name, c.owed]), [['Big', 2 * fee - 100]]);
    assert.deepEqual(recentHandovers(db).map((h) => [h.cleanerName, h.amount, h.by]), [['Big', 100, 'lilit'], ['Small', fee, 'lilit']]);
  });
});

describe('reminders', () => {
  const sent: { phone: string; text: string }[] = [];
  let failFor: string | null = null;
  const notifier: CleanerNotifier = {
    name: 'test',
    send: async (phone, text) => {
      if (phone === failFor) throw new Error('SMS gateway down');
      sent.push({ phone, text });
    },
  };

  beforeEach(() => {
    sent.length = 0;
    failFor = null;
  });

  const row = (over: Partial<Parameters<typeof reminderText>[0]> = {}) => ({
    id: 5,
    address: 'Abovyan 12',
    district: 'kentron' as const,
    latitude: 40.18,
    longitude: 44.51,
    scheduled_at: y('2026-11-02T10:00:00').toISOString(),
    created_at: CREATED.toISOString(),
    apartment_size: '3',
    deep: 0,
    windows: 1,
    cleaner_phone: '+37491000002',
    ...over,
  });

  it('writes today, tomorrow and later dates, by the Yerevan calendar', () => {
    assert.match(reminderText(row(), y('2026-11-02T08:00:00')), /^AnYclean #5: այսօր 10:00, /);
    assert.match(reminderText(row(), y('2026-11-01T23:59:00')), /: վաղը 10:00, /);
    assert.match(reminderText(row(), y('2026-10-30T12:00:00')), /: 02\.11 10:00, /);
    // 00:30 Yerevan on the 2nd is still the 1st in UTC: the day is Yerevan's, so this is "today".
    assert.match(reminderText(row({ scheduled_at: y('2026-11-02T00:30:00').toISOString() }), y('2026-11-02T00:10:00')), /այսօր 00:30/);
  });

  it('describes the job, and leaves out the district and the map link when unknown', () => {
    const full = reminderText(row(), y('2026-11-01T19:00:00'));
    assert.match(full, /\(Կենտրոն\)/);
    assert.match(full, /3 սենյակ, պատուհաններ\./);
    assert.match(full, /yandex\.com\/maps\/\?pt=44\.51,40\.18&z=17/);
    assert.match(full, /Պատասխանեք 1/);

    const bare = reminderText(row({ district: null, latitude: null, longitude: null, windows: 0, deep: 1 }), y('2026-11-01T19:00:00'));
    assert.doesNotMatch(bare, /\(/);
    assert.doesNotMatch(bare, /yandex/);
    assert.match(bare, /3 սենյակ, խորը մաքրում\./);
    assert.match(reminderText(row({ scheduled_at: null }), y('2026-11-01T19:00:00')), /հնարավորինս շուտ/);
  });

  it('leaves a reminder unmarked when the SMS fails, tries again next run, and still texts the others', async () => {
    const a = cleaner('Anna', [], {}, '+37491000001');
    const b = cleaner('Boris', [], {}, '+37491000002');
    const ja = order('2026-11-02T10:00:00');
    const jb = order('2026-11-02T11:00:00');
    assignCleaner(db, ja, a);
    assignCleaner(db, jb, b);

    failFor = '+37491000001';
    const errors = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:00:00')), [jb]);
    } finally {
      console.error = errors;
    }
    failFor = null;
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:05:00')), [ja]);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:10:00')), []);
  });

  it('in the evening reminds up to the end of tomorrow, not the day after', async () => {
    const m = cleaner();
    const tomorrowLate = order('2026-11-02T23:30:00');
    const dayAfter = order('2026-11-03T00:00:00');
    assignCleaner(db, tomorrowLate, m);
    assignCleaner(db, dayAfter, m);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:00:00')), [tomorrowLate]);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-02T19:00:00')), [dayAfter]);
  });

  it('does not text about a job that started more than 12 hours ago, but does about a recent one', async () => {
    const m = cleaner();
    const old = order('2026-11-02T01:00:00');
    const recent = order('2026-11-02T08:00:00');
    assignCleaner(db, old, m);
    assignCleaner(db, recent, m);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-02T14:00:00')), [recent]);
  });

  it('texts nobody for orders that are not assigned or whose cleaner was changed (a new assignment is reminded again)', async () => {
    const a = cleaner('Anna', [], {}, '+37491000001');
    const b = cleaner('Boris', [], {}, '+37491000002');
    order('2026-11-02T10:00:00'); // searching
    const id = order('2026-11-02T11:00:00');
    assignCleaner(db, id, a);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:00:00')), [id]);
    assignCleaner(db, id, b);
    assert.deepEqual(await sendReminders(db, notifier, y('2026-11-01T19:05:00')), [id]);
    assert.deepEqual(sent.map((s) => s.phone), ['+37491000001', '+37491000002']);
  });

  it('ignores replies that are not 1 or 2, from unknown numbers, or when nothing waits for an answer', async () => {
    const m = cleaner();
    const id = order('2026-11-02T10:00:00');
    assignCleaner(db, id, m);
    await sendReminders(db, notifier, y('2026-11-01T19:00:00'));

    assert.equal(handleReply(db, '+37491000002', 'ok'), null);
    assert.equal(handleReply(db, '+37491000002', ''), null);
    for (const text of ['12 minutes late', '2pm?', '2 pm', '2:30', '1.5', '10']) {
      assert.equal(handleReply(db, '+37491000002', text), null, text);
    }
    assert.equal(handleReply(db, '+37499999999', '1'), null);
    assert.equal(handleReply(db, '091000002', ' 1 thanks'), id);
    // Already answered: a second "2" has nothing left to apply to.
    assert.equal(handleReply(db, '091000002', '2'), null);
  });

  it('a confirmed job is not changed by a late "2" once the dispatcher has confirmed it', async () => {
    const m = cleaner();
    const id = order('2026-11-02T10:00:00');
    assignCleaner(db, id, m);
    await sendReminders(db, notifier, y('2026-11-01T19:00:00'));
    setConfirmation(db, id, 'confirmed');
    assert.equal(handleReply(db, '+37491000002', '2'), null);
  });
});

describe('slot capacity around midnight', () => {
  // Monday 2 Nov 2026. A 4+ room job is 5 hours; with deep cleaning and windows it is 8.
  const NOW = y('2026-11-01T12:00:00');
  const free = (q: Partial<Parameters<typeof freeSlots>[1]> = {}, now = NOW) =>
    freeSlots(db, { date: '2026-11-02', size: '4plus', addons: { deep: false, windows: false }, district: 'kentron', ...q }, now)
      .filter((s) => s.available)
      .map((s) => s.time);

  it('needs the whole job inside the cleaner\'s day: a job running past midnight does not fit', () => {
    cleaner('Mariam', [], { 1: [9, 24] });
    // 5 hours: last start 19:00, so 18:00 fits; 8 hours: last start 16:00, and 17:00 or 18:00 would end after midnight.
    assert.ok(free().includes('18:00'));
    assert.deepEqual(free({ addons: { deep: true, windows: true } }).slice(-1), ['16:00']);
  });

  it('takes the weekday from Yerevan time, not UTC', () => {
    // A Tuesday-only cleaner: Tuesday 09:00 Yerevan is 05:00Z, but a job at 00:00 Wednesday Yerevan is Tuesday in UTC.
    cleaner('Mariam', [], { 2: [9, 18] });
    assert.deepEqual(free({ date: '2026-11-02' }), []);
    assert.ok(free({ date: '2026-11-03' }).length > 0);
    assert.deepEqual(free({ date: '2026-11-04' }), []);
  });

  it('after Yerevan midnight, "today" is the new date and yesterday is closed', () => {
    cleaner();
    const afterMidnight = y('2026-11-02T00:30:00'); // 20:30Z on 1 Nov
    assert.deepEqual(free({ date: '2026-11-01' }, afterMidnight), []);
    assert.equal(free({ date: '2026-11-02' }, afterMidnight).length, 10);
  });

  it('at 22:30 Yerevan today is closed and tomorrow opens from 09:00', () => {
    cleaner();
    const evening = y('2026-11-01T22:30:00');
    assert.deepEqual(free({ date: '2026-11-01' }, evening), []);
    assert.equal(free({ date: '2026-11-02' }, evening)[0], '09:00');
  });

  it('an order being moved does not compete with itself', () => {
    const m = cleaner();
    const id = order('2026-11-02T12:00:00', { size: '2' });
    assignCleaner(db, id, m);
    assert.ok(!free({ size: '2' }).includes('12:00'));
    const ignoring = freeSlots(db, { date: '2026-11-02', size: '2', addons: { deep: false, windows: false }, district: 'kentron', exclude: id }, NOW);
    assert.ok(ignoring.find((s) => s.time === '12:00')!.available);
  });

  it('a job that ends exactly when the next starts leaves the cleaner free', () => {
    const m = cleaner();
    const id = order('2026-11-02T12:00:00', { size: '2' }); // 12:00-15:00
    assignCleaner(db, id, m);
    const start = y('2026-11-02T15:00:00').getTime();
    const check = capacityChecker(db)!;
    assert.equal(check(start, start + 3_600_000, 'kentron'), true);
    assert.equal(check(start - 1, start + 3_600_000, 'kentron'), false);
    assert.equal(cleanerIsFree(db, m, { start, end: start + 3_600_000, district: 'kentron' }), true);
    assert.equal(cleanerIsFree(db, m, { start: start - 3_600_000, end: start, district: 'kentron' }), false);
    assert.equal(cleanerIsFree(db, m, { start: start - 3_600_000, end: start, district: 'kentron', exclude: id }), true);
  });

  it('cleanerIsFree is false for an inactive or unknown cleaner', () => {
    const m = cleaner();
    const start = y('2026-11-02T12:00:00').getTime();
    setCleanerActive(db, m, false);
    assert.equal(cleanerIsFree(db, m, { start, end: start + 3_600_000, district: null }), false);
    assert.equal(cleanerIsFree(db, 999, { start, end: start + 3_600_000, district: null }), false);
  });

  it('slotAvailable: always for ASAP and unparseable times, before any cleaner exists, and checked afterwards', () => {
    const job = { scheduledAt: y('2026-11-02T12:00:00').toISOString(), apartmentSize: '2' as const, deep: false, windows: false, district: 'kentron' as const };
    assert.equal(slotAvailable(db, job), true); // no cleaners yet
    cleaner('Mariam', ['kentron' as const]);
    assert.equal(slotAvailable(db, { ...job, scheduledAt: null }), true);
    assert.equal(slotAvailable(db, { ...job, scheduledAt: 'not a time' }), true);
    assert.equal(slotAvailable(db, job), true);
    assert.equal(slotAvailable(db, { ...job, district: null }), true);
    const other = order('2026-11-02T12:00:00', { size: '2' });
    assert.equal(slotAvailable(db, job), false); // her one cleaner is held by the waiting order
    assert.equal(slotAvailable(db, job, { exclude: other }), true);
    assert.throws(() => assertSlotAvailable(db, job), (e) => e instanceof HttpError && e.status === 409 && e.code === 'slot_unavailable');
  });
});

describe('push receipts', () => {
  const insert = (id: string, token: string, sentAt: number) => {
    db.prepare("INSERT OR IGNORE INTO push_tokens (token, user_id, session_hash, language) VALUES (?, 1, 'session', 'en')").run(token);
    db.prepare('INSERT INTO push_receipts (id, token, sent_at) VALUES (?, ?, ?)').run(id, token, sentAt);
  };
  const receiptIds = () => (db.prepare('SELECT id FROM push_receipts ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  const tokens = () => (db.prepare('SELECT token FROM push_tokens ORDER BY token').all() as { token: string }[]).map((t) => t.token);
  const T = 'ExponentPushToken[tttttttttttttttttttttt]';
  const U = 'ExponentPushToken[uuuuuuuuuuuuuuuuuuuuuu]';
  const NOW_MS = Date.parse('2026-11-02T12:00:00Z');

  beforeEach(() => {
    client();
    db.prepare("INSERT INTO sessions (token_hash, user_id) VALUES ('session', 1)").run();
  });

  function transport(answers: Record<string, unknown>) {
    const asked: string[][] = [];
    const t: PushTransport = {
      send: async () => [],
      receipts: async (ids: string[]) => {
        asked.push(ids);
        return Object.fromEntries(ids.filter((id) => answers[id]).map((id) => [id, answers[id]]));
      },
    } as PushTransport;
    return { t, asked };
  }

  it('keeps the token and forgets the receipt after a delivery error that is not "uninstalled"', async () => {
    insert('r1', T, NOW_MS - RECEIPT_DELAY_MS - 1);
    const { t } = transport({ r1: { status: 'error', message: 'too big', details: { error: 'MessageTooBig' } } });
    const errors = console.error;
    console.error = () => {};
    try {
      await checkReceipts(db, t, NOW_MS);
    } finally {
      console.error = errors;
    }
    assert.deepEqual(tokens(), [T]);
    assert.deepEqual(receiptIds(), []);
  });

  it('asks only about receipts that are old enough, exactly 15 minutes counting as old enough', async () => {
    insert('exactly', T, NOW_MS - RECEIPT_DELAY_MS);
    insert('young', U, NOW_MS - RECEIPT_DELAY_MS + 1);
    const { t, asked } = transport({ exactly: { status: 'ok' }, young: { status: 'ok' } });
    await checkReceipts(db, t, NOW_MS);
    assert.deepEqual(asked, [['exactly']]);
    assert.deepEqual(receiptIds(), ['young']);
  });

  it('asks in batches of at most 1000 receipts', async () => {
    for (let i = 0; i < RECEIPT_BATCH + 5; i++) insert(`r${String(i).padStart(5, '0')}`, T, NOW_MS - RECEIPT_DELAY_MS - 5000 + i);
    const { t, asked } = transport({});
    await checkReceipts(db, t, NOW_MS);
    assert.deepEqual(asked.map((a) => a.length), [RECEIPT_BATCH, 5]);
    assert.equal(receiptIds().length, RECEIPT_BATCH + 5); // none answered: all asked again next time
  });

  it('does nothing without a push service', async () => {
    insert('r1', T, NOW_MS - RECEIPT_DELAY_MS - 1);
    await checkReceipts(db, undefined, NOW_MS);
    assert.deepEqual(receiptIds(), ['r1']);
  });

  it('drops a receipt after 24 hours even when it is never answered', async () => {
    insert('stale', T, NOW_MS - 24 * 3_600_000 - 1);
    insert('fresh', U, NOW_MS - 3_600_000);
    const { t, asked } = transport({});
    await checkReceipts(db, t, NOW_MS);
    assert.deepEqual(asked, [['fresh']]);
    assert.deepEqual(receiptIds(), ['fresh']);
  });
});
