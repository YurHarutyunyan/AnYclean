import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { createSession } from '../src/auth';
import { openDb, type DB } from '../src/db';
import {
  addCleaner,
  assignCleaner,
  createOrder,
  setCleanerActive,
  setStatus,
  updateCleaner,
  type WeekSchedule,
} from '../src/services/orders';
import { freeSlots, type SlotQuery } from '../src/services/slots';

let db: DB;
// Monday 2026-11-02; NOW is the Sunday before at noon, Yerevan time.
const MONDAY = '2026-11-02';
const NOW = new Date('2026-11-01T12:00:00+04:00');
const NONE = { deep: false, windows: false };

/** Size 2 without add-ons is a 3-hour job. */
function free(q: Partial<SlotQuery> = {}, now = NOW) {
  return freeSlots(db, { date: MONDAY, size: '2', addons: NONE, district: 'kentron', ...q }, now)
    .filter((s) => s.available)
    .map((s) => s.time);
}

const ALL = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];

function cleaner(districts: ('kentron' | 'arabkir')[] = [], schedule: WeekSchedule = {}) {
  const id = addCleaner(db, `Cleaner ${Math.random()}`, '+37491000000');
  updateCleaner(db, id, { name: 'Mariam', phone: '+37491000000', districts, schedule });
  return id;
}

/** A size-2 (3-hour) order on Monday at the given Yerevan hour. */
function order(hour: number, district: 'kentron' | 'arabkir' | null = 'kentron') {
  return createOrder(
    db,
    1,
    {
      address: 'Abovyan 12, apt 5',
      location: null,
      district,
      scheduledAt: `${MONDAY}T${String(hour).padStart(2, '0')}:00:00+04:00`,
      apartmentSize: '2',
      deep: false,
      windows: false,
      notes: '',
      paymentMethod: 'cash',
    },
    NOW,
  );
}

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
});

describe('free slots', () => {
  it('opens every slot while there are no cleaners at all', () => {
    assert.deepEqual(free(), ALL);
  });

  it('still closes slots that are too soon, in Yerevan time', () => {
    // 10:30 Monday in Yerevan: 12:00 is the first slot.
    assert.deepEqual(free({}, new Date('2026-11-02T06:30:00Z')), ALL.slice(3));
  });

  it("follows the cleaner's hours: the whole job must fit", () => {
    cleaner([], { 1: [9, 15] });
    assert.deepEqual(free(), ['09:00', '10:00', '11:00', '12:00']);
    // A longer job (3 + 2 deep + 1 windows = 6 hours) fits only at 9:00.
    assert.deepEqual(free({ addons: { deep: true, windows: true } }), ['09:00']);
    // Day off on Sunday.
    assert.deepEqual(free({ date: '2026-11-08' }), []);
  });

  it('counts a cleaner without hours as always available', () => {
    cleaner([]);
    assert.deepEqual(free(), ALL);
  });

  it('checks districts: none set covers all, no district on the order means any cleaner', () => {
    cleaner(['arabkir']);
    assert.deepEqual(free(), []);
    assert.deepEqual(free({ district: 'arabkir' }), ALL);
    assert.deepEqual(free({ district: null }), ALL);
    cleaner([]);
    assert.deepEqual(free(), ALL);
  });

  it('ignores inactive cleaners, but having cleaners still means checking', () => {
    setCleanerActive(db, cleaner(), false);
    assert.deepEqual(free(), []);
  });

  it("closes the times that overlap the cleaner's assigned job", () => {
    const id = cleaner();
    assignCleaner(db, order(12), id); // 12:00–15:00
    // A 3-hour job must end by 12:00 or start at 15:00.
    assert.deepEqual(free(), ['09:00', '15:00', '16:00', '17:00', '18:00']);
    // A finished or cancelled job frees the time again.
    setStatus(db, 1, 'cancelled');
    assert.deepEqual(free(), ALL);
  });

  it('lets an order waiting for a cleaner hold one free cleaner', () => {
    cleaner();
    order(12);
    assert.deepEqual(free(), ['09:00', '15:00', '16:00', '17:00', '18:00']);
    cleaner();
    assert.deepEqual(free(), ALL);
  });

  it("doesn't let a waiting order elsewhere hold a cleaner who can't take it", () => {
    cleaner(['kentron']);
    order(12, 'arabkir');
    assert.deepEqual(free(), ALL);
  });
});

describe('slots API', () => {
  let app: ReturnType<typeof createApp>;
  let token: string;
  // A Monday at least a week away, so no slot is too soon.
  const date = (() => {
    let d = addDays(yerevanDateKey(), 7);
    while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1);
    return d;
  })();

  async function call(method: string, path: string, body?: unknown, auth = true) {
    const res = await app.request(path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  }

  const newOrder = (scheduledAt: string | null, district = 'kentron') => ({
    address: 'Yerevan, Abovyan 1, apt 5',
    district,
    scheduledAt,
    apartmentSize: '2',
    deep: false,
    windows: false,
    notes: '',
  });

  beforeEach(() => {
    app = createApp(db);
    token = createSession(db, 1);
  });

  it('is open to guests (but not for their own orders or favourites) and needs a real date', async () => {
    assert.equal((await call('GET', `/slots?date=${date}`, undefined, false)).status, 200);
    assert.equal((await call('GET', `/slots?date=${date}&exclude=1`, undefined, false)).status, 401);
    assert.equal((await call('GET', `/slots?date=${date}&preferred=1`, undefined, false)).status, 401);
    assert.equal((await call('GET', '/slots?date=2026-02-30')).json.error, 'invalid_input');
    assert.equal((await call('GET', `/slots?date=${date}&size=huge`)).json.error, 'invalid_input');
    assert.equal((await call('GET', `/slots?date=${date}&district=nowhere`)).json.error, 'invalid_input');
  });

  it('returns the day with the job length and each start time', async () => {
    cleaner([], { 1: [9, 15] });
    const res = await call('GET', `/slots?date=${date}&size=2&deep=1&windows=0&district=kentron`);
    assert.equal(res.status, 200);
    assert.equal(res.json.date, date);
    assert.equal(res.json.hours, 5);
    assert.deepEqual(
      res.json.slots.filter((s: { available: boolean }) => s.available).map((s: { time: string }) => s.time),
      ['09:00', '10:00'],
    );
    assert.equal(res.json.slots.length, 10);
  });

  it('assumes the shortest job before a size is chosen', async () => {
    const res = await call('GET', `/slots?date=${date}&district=`);
    assert.equal(res.json.hours, 2);
  });

  it('refuses an order for a time without a free cleaner, once there are cleaners', async () => {
    const at = `${date}T10:00:00+04:00`;
    // No cleaners yet: anything goes.
    assert.equal((await call('POST', '/orders', newOrder(at))).status, 201);

    cleaner(['kentron'], { 1: [9, 18] });
    // The only cleaner is held by the first order.
    const taken = await call('POST', '/orders', newOrder(at));
    assert.equal(taken.status, 409);
    assert.equal(taken.json.error, 'slot_unavailable');
    // Outside her hours or district.
    assert.equal((await call('POST', '/orders', newOrder(`${date}T17:00:00+04:00`))).json.error, 'slot_unavailable');
    assert.equal((await call('POST', '/orders', newOrder(`${date}T14:00:00+04:00`, 'arabkir'))).json.error, 'slot_unavailable');
    // A free time works, and "as soon as possible" is always accepted.
    assert.equal((await call('POST', '/orders', newOrder(`${date}T14:00:00+04:00`))).status, 201);
    assert.equal((await call('POST', '/orders', newOrder(null))).status, 201);
  });
});
