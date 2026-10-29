// Smarter dispatch: reliability-ranked offers, the fairness tie-break and travel time between a cleaner's jobs.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { openDb, type DB } from '../src/db';
import { offerNext, startDispatch } from '../src/services/dispatch';
import { addCleaner, assignCleaner, createOrder, getRow, jobWindow } from '../src/services/orders';
import { cleanerIsFree, freeSlots, openJobs, startingPoint, travelGapMs } from '../src/services/slots';

let db: DB;
let clientId: number;
const day = addDays(yerevanDateKey(), 2);
const NOW = Date.now();

/** Republic Square; a hundredth of a degree of latitude is about 1.1 km. */
const SQUARE = { lat: 40.1777, lng: 44.5126 };
const north = (km: number) => ({ lat: SQUARE.lat + km / 111.2, lng: SQUARE.lng });

/** A cleaner with a home pin `km` north of the square (null: no home pin), working any time. */
function cleaner(name: string, km: number | null, score = 50) {
  const id = addCleaner(db, name, '+37491000000');
  if (km !== null) {
    const home = north(km);
    db.prepare('UPDATE cleaners SET home_lat = ?, home_lng = ? WHERE id = ?').run(home.lat, home.lng, id);
  }
  db.prepare('UPDATE cleaners SET reliability_score = ? WHERE id = ?').run(score, id);
  return id;
}

/** A 3-hour (size 2) order at the Yerevan hour `time` of the test day, at `km` north of the square (null: no pin). */
function order(time: string, km: number | null = 0) {
  return createOrder(db, clientId, {
    address: 'Abovyan 12',
    location: km === null ? null : north(km),
    district: 'kentron',
    scheduledAt: slotToISO(day, time),
    apartmentSize: '2',
    deep: false,
    windows: false,
    notes: '',
    paymentMethod: 'cash',
  });
}

const askedFirst = (orderId: number) =>
  (db.prepare('SELECT cleaner_id FROM job_offers WHERE order_id = ? ORDER BY id').get(orderId) as { cleaner_id: number } | undefined)
    ?.cleaner_id ?? null;

function offerTo(time: string, km = 0) {
  const id = order(time, km);
  startDispatch(db, id, NOW);
  return askedFirst(id);
}

/** Her job, already assigned. */
function giveJob(cleanerId: number, time: string, km: number | null = 0) {
  const id = order(time, km);
  assignCleaner(db, id, cleanerId);
  return id;
}

const free = (cleanerId: number, time: string, km: number | null = 0, hours = 3) => {
  const start = Date.parse(slotToISO(day, time));
  return cleanerIsFree(db, cleanerId, {
    start,
    end: start + hours * 3_600_000,
    district: 'kentron',
    place: km === null ? null : north(km),
  });
};

beforeEach(() => {
  db = openDb(':memory:');
  clientId = Number(db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run().lastInsertRowid);
});

describe('offer order inside a radius round', () => {
  it('stays nearest first while scores are equal', () => {
    const near = cleaner('Near', 1);
    cleaner('Far', 2.5);
    assert.equal(offerTo('10:00'), near);
  });

  it('lets a reliable cleaner go first when she is only a little further', () => {
    cleaner('Near', 1, 50);
    const reliable = cleaner('Reliable', 2.9, 100);
    assert.equal(offerTo('10:00'), reliable);
  });

  it('does not, when she is the same distance but only average', () => {
    const near = cleaner('Near', 1, 50);
    cleaner('Average', 2.9, 50);
    assert.equal(offerTo('10:00'), near);
  });

  it('keeps the radius rounds: a reliable cleaner in a wider ring waits', () => {
    const near = cleaner('Near', 1, 50);
    cleaner('Reliable', 5, 100);
    assert.equal(offerTo('10:00'), near);
  });

  it('puts a flaky cleaner behind one who is a bit further', () => {
    cleaner('Flaky', 1, 0);
    const steady = cleaner('Steady', 2.2, 50);
    assert.equal(offerTo('10:00'), steady);
  });

  it('asks the cleaner with fewer jobs this week when two are close', () => {
    const busy = cleaner('Busy', 1);
    const rested = cleaner('Rested', 1.5);
    giveJob(busy, '09:00');
    giveJob(busy, '13:00');
    giveJob(busy, '16:00');
    assert.equal(offerTo('18:00'), rested);
  });

  it('keeps the nearer one when the difference is more than 3 minutes', () => {
    const busy = cleaner('Busy', 1);
    cleaner('Rested', 3);
    giveJob(busy, '09:00', null);
    giveJob(busy, '13:00', null);
    assert.equal(offerTo('18:00', 0), busy);
  });
});

describe('travel time between jobs', () => {
  it('needs the drive plus 15 minutes between the pins', () => {
    // 10 km straight is 33.6 minutes of driving: 49 minutes with the buffer.
    assert.equal(travelGapMs(SQUARE, north(10)), 49 * 60_000);
    const anna = cleaner('Anna', 1);
    giveJob(anna, '09:00', 0); // ends 12:00
    assert.equal(free(anna, '12:40', 10), false);
    assert.equal(free(anna, '13:00', 10), true);
    // The same time slot is fine across the street from where she was.
    assert.equal(free(anna, '12:20', 0), true);
  });

  it('also holds before her job', () => {
    const anna = cleaner('Anna', 1);
    giveJob(anna, '15:00', 0);
    assert.equal(free(anna, '09:00', 10), true); // ends 12:00, 3 h before
    assert.equal(free(anna, '11:30', 10), false); // ends 14:30, she can't get from 10 km away
    assert.equal(free(anna, '11:30', 0), true);
  });

  it('uses a flat 30 minutes when either job has no pin', () => {
    const anna = cleaner('Anna', 1);
    giveJob(anna, '09:00', null); // ends 12:00
    assert.equal(free(anna, '12:20', 0), false);
    assert.equal(free(anna, '12:30', 0), true);
    const bo = cleaner('Bo', 1);
    giveJob(bo, '09:00', 0);
    assert.equal(free(bo, '12:20', null), false);
    assert.equal(free(bo, '12:30', null), true);
  });

  it('leaves cleaners without a home pin as before: only overlap counts', () => {
    const anna = cleaner('Anna', null);
    giveJob(anna, '09:00', 0);
    assert.equal(free(anna, '12:00', 10), true);
    assert.equal(free(anna, '11:00', 10), false);
  });

  it('does not offer a job she cannot reach in time, and offers it when she can', () => {
    const anna = cleaner('Anna', 19.5);
    giveJob(anna, '09:00', 0); // ends 12:00 at the square
    // 20 km away is 67 minutes of driving, 82 with the buffer: one hour is not enough, two are.
    const tooSoon = order('13:00', 20);
    startDispatch(db, tooSoon, NOW);
    assert.equal(askedFirst(tooSoon), null);
    assert.ok(getRow(db, tooSoon).dispatch_ended);
    assert.equal(offerTo('14:00', 20), anna);
  });

  it('measures her distance from her previous job when it ended within 3 hours, else from home', () => {
    const anna = cleaner('Anna', 8);
    giveJob(anna, '09:00', 0); // ends 12:00 at the square
    const jobs = openJobs(db);
    const home = north(8);
    assert.deepEqual(startingPoint(jobs, anna, Date.parse(slotToISO(day, '14:00')), home), { lat: north(0).lat, lng: north(0).lng });
    assert.deepEqual(startingPoint(jobs, anna, Date.parse(slotToISO(day, '15:30')), home), home);
    assert.deepEqual(startingPoint(jobs, anna, Date.parse(slotToISO(day, '11:00')), home), home);
  });

  it('lets the cleaner who just finished next door be asked first for the next job', () => {
    const home = cleaner('Home', 2);
    const nearby = cleaner('Nearby', 9);
    giveJob(nearby, '09:00', 0);
    // Her home is far, but her last job ended at the square 2 hours before.
    assert.equal(offerTo('14:00', 0), nearby);
  });

  it('keeps the booking slots consistent with the offers', () => {
    const anna = cleaner('Anna', 1);
    giveJob(anna, '09:00', 0); // 09:00-12:00
    const open = (q = {}) =>
      freeSlots(db, { date: day, size: '2', addons: { deep: false, windows: false }, district: 'kentron', ...q }, new Date(NOW))
        .filter((s) => s.available)
        .map((s) => s.time);
    const slots = open();
    // 12:00 is refused (no gap), 13:00 is open.
    assert.ok(!slots.includes('12:00') && !slots.includes('11:00'));
    assert.ok(slots.includes('13:00'));
    // Every slot the client is shown can be offered, and the refused one cannot.
    const shown = order('13:00', 0);
    startDispatch(db, shown, NOW);
    assert.equal(askedFirst(shown), anna);
    const refused = order('12:00', 0);
    startDispatch(db, refused, NOW);
    assert.equal(askedFirst(refused), null);
    assert.ok(getRow(db, refused).dispatch_ended);
  });

  it('keeps those slots open for a cleaner without a home pin', () => {
    const anna = cleaner('Anna', null);
    giveJob(anna, '09:00', 0);
    const slots = freeSlots(db, { date: day, size: '2', addons: { deep: false, windows: false }, district: 'kentron' }, new Date(NOW));
    assert.equal(slots.find((s) => s.time === '12:00')?.available, true);
  });

  it('does not offer an overlapping job twice (offerNext on a taken window)', () => {
    const anna = cleaner('Anna', 1);
    giveJob(anna, '09:00', 0);
    const id = order('10:00', 0);
    startDispatch(db, id, NOW);
    assert.equal(offerNext(db, id, NOW), null);
    const [start, end] = jobWindow(getRow(db, id));
    assert.ok(end > start);
  });
});
