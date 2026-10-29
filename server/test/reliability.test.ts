import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import { releaseJob } from '../src/services/dispatch';
import { addCleaner, assignCleaner, createOrder, rateOrder, setStatus } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import {
  rankCandidates,
  RANKING,
  refreshAllReliability,
  reliabilityOf,
  type ReliabilityInput,
  scoreReliability,
} from '../src/services/reliability';
import { signedIn } from './panel';

const base: ReliabilityInput = { done: 0, released: 0, accepted: 0, declined: 0, expired: 0, ratings: [], timed: 0, late: 0 };

describe('scoreReliability', () => {
  it('is neutral below 5 jobs, however good they were', () => {
    const r = scoreReliability({ ...base, done: 4, accepted: 4, ratings: [5, 5, 5, 5], timed: 4 });
    assert.equal(r.score, 50);
    assert.equal(r.jobs, 4);
    assert.equal(scoreReliability(base).score, 50);
  });

  it('gives a perfect cleaner 100', () => {
    const r = scoreReliability({ ...base, done: 20, accepted: 20, ratings: [5, 5, 5], timed: 10 });
    assert.equal(r.score, 100);
    assert.equal(r.acceptance, 1);
  });

  it('marks down a flaky one: declines, expiries, lateness and middling stars', () => {
    const r = scoreReliability({
      done: 10,
      released: 0,
      accepted: 4,
      declined: 3,
      expired: 3,
      ratings: [3, 4, 3, 4],
      timed: 10,
      late: 5,
    });
    // completion 1 (40) + acceptance .4 (8) + rating .625 (15.6) + punctuality .5 (7.5) = 71.1 of 100
    assert.equal(r.score, 71);
    assert.equal(r.acceptance, 0.4);
  });

  it('counts a job dropped after being assigned against her completion rate', () => {
    const r = scoreReliability({ ...base, done: 6, released: 4, accepted: 10, ratings: [5, 5, 5, 5, 5, 5], timed: 6 });
    assert.equal(r.completion, 0.6);
    // 24 + 20 + 25 + 15 = 84
    assert.equal(r.score, 84);
    assert.ok(r.score < scoreReliability({ ...base, done: 10, accepted: 10, ratings: [5, 5, 5, 5, 5, 5], timed: 6 }).score);
  });

  it('leaves out parts with no data and scales the rest', () => {
    // Only completion is known: 8 of 10 done.
    assert.equal(scoreReliability({ ...base, done: 8, released: 2 }).score, 80);
  });
});

describe('rankCandidates', () => {
  const c = (id: number, km: number, score = 50, jobsLately = 0) => ({ id, km, score, jobsLately });

  it('is nearest first when scores are equal, then by id', () => {
    assert.deepEqual(rankCandidates([c(2, 5), c(1, 1), c(3, 1)]).map((x) => x.id), [1, 3, 2]);
  });

  it('lets a reliable cleaner win only when the distance difference is small', () => {
    // 1 km is 3.4 minutes; a score of 100 is worth 8.
    assert.equal(rankCandidates([c(1, 1, 50), c(2, 2.5, 100)])[0].id, 2); // 2.5 km = 8.4 min - 8 = 0.4 min < 3.4
    assert.equal(rankCandidates([c(1, 1, 50), c(2, 6, 100)])[0].id, 1); // 6 km = 20 min - 8 > 3.4
  });

  it('penalises an unreliable cleaner by the same amount', () => {
    assert.equal(rankCandidates([c(1, 2, 0), c(2, 3.5, 50)])[0].id, 2);
  });

  it('prefers the one with fewer recent jobs when two are within 3 minutes', () => {
    // 0.5 km apart is 1.7 minutes.
    assert.equal(rankCandidates([c(1, 1, 50, 6), c(2, 1.5, 50, 1)])[0].id, 2);
    // 2 km apart is 6.7 minutes: the nearer one stays first.
    assert.equal(rankCandidates([c(1, 1, 50, 6), c(2, 3, 50, 1)])[0].id, 1);
    assert.equal(RANKING.tieMinutes, 3);
  });
});

let db: DB;
let clientId: number;

beforeEach(() => {
  db = openDb(':memory:');
  clientId = Number(db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run().lastInsertRowid);
});

const input = (scheduledAt: string | null) => ({
  address: 'Abovyan 12',
  location: { lat: 40.18, lng: 44.51 },
  district: 'kentron' as const,
  scheduledAt,
  apartmentSize: '1' as const,
  deep: false,
  windows: false,
  notes: '',
  paymentMethod: 'cash' as const,
});

const stored = (id: number) =>
  db.prepare('SELECT reliability_score AS score, reliability_jobs AS jobs, reliability_updated_at AS at FROM cleaners WHERE id = ?').get(id) as {
    score: number;
    jobs: number;
    at: string | null;
  };

/** A finished job of hers. */
function finishJob(cleanerId: number, stars: number | null = null) {
  const id = createOrder(db, clientId, input(null));
  assignCleaner(db, id, cleanerId);
  setStatus(db, id, 'on_the_way');
  setStatus(db, id, 'in_progress');
  setStatus(db, id, 'done');
  if (stars !== null) rateOrder(db, clientId, id, stars, null);
  return id;
}

describe('recomputing the score', () => {
  it('starts neutral and updates when a job ends and when a rating arrives', () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    assert.deepEqual(stored(cleaner), { score: 50, jobs: 0, at: null });
    for (let i = 0; i < 5; i++) finishJob(cleaner);
    const afterJobs = stored(cleaner);
    assert.equal(afterJobs.jobs, 5);
    assert.ok(afterJobs.at);
    assert.equal(afterJobs.score, 100); // completion is the only part with data
    const last = finishJob(cleaner);
    db.prepare('UPDATE cleaners SET reliability_score = 0 WHERE id = ?').run(cleaner);
    rateOrder(db, clientId, last, 1, 'late and rude');
    assert.equal(stored(cleaner).score, Math.round(((40 + 0) / 65) * 100)); // completion 1, stars 1 -> rating part 0
  });

  it('counts a job she dropped after being assigned, and not as a declined offer', () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    for (let i = 0; i < 4; i++) finishJob(cleaner);
    const id = createOrder(db, clientId, input(null));
    assignCleaner(db, id, cleaner);
    releaseJob(db, id);
    const r = reliabilityOf(db, cleaner);
    assert.equal(r.completion, 0.8);
    assert.equal(r.acceptance, null);
    assert.equal(stored(cleaner).score, 80);
    assert.equal(stored(cleaner).jobs, 5);
  });

  it('counts answered and expired offers', () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    const insert = db.prepare(
      `INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at, status, answered_at)
       VALUES (?, ?, 1, 1, 3, 0, 0, ?, 0)`,
    );
    const order = createOrder(db, clientId, input(null));
    for (const status of ['accepted', 'declined', 'expired', 'expired']) insert.run(order, cleaner, status);
    assert.equal(reliabilityOf(db, cleaner).acceptance, 0.25);
  });

  it('only looks at her last 50 jobs', () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    for (let i = 0; i < 55; i++) finishJob(cleaner);
    assert.equal(reliabilityOf(db, cleaner).jobs, 50);
  });

  it('judges lateness from the on-the-way time of booked jobs', () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    const at = slotToISO(addDays(yerevanDateKey(), 1), '10:00');
    for (let i = 0; i < 5; i++) {
      const id = createOrder(db, clientId, input(at), new Date());
      assignCleaner(db, id, cleaner);
      setStatus(db, id, 'on_the_way');
      setStatus(db, id, 'in_progress');
      setStatus(db, id, 'done');
      // She left half an hour after the start on every other job.
      const left = new Date(Date.parse(at) + (i % 2 ? 30 : -10) * 60_000).toISOString();
      db.prepare("UPDATE order_events SET at = ? WHERE order_id = ? AND status = 'on_the_way'").run(left, id);
    }
    const r = reliabilityOf(db, cleaner);
    assert.equal(r.punctuality, 0.6);
  });

  it('is refreshed for everyone by the nightly job, once a day', async () => {
    const a = addCleaner(db, 'Mariam', '+37491000001');
    const b = addCleaner(db, 'Lusine', '+37491000002');
    const silent = { name: 'test', send: async () => {} };
    const tick = scheduler({ db, notifier: silent, photos: memoryPhotoStorage() });
    const now = Date.parse('2026-11-01T03:00:00Z');
    await tick(now);
    assert.equal(stored(a).at, new Date(now).toISOString());
    assert.equal(stored(b).at, new Date(now).toISOString());
    await tick(now + 5 * 60_000);
    assert.equal(stored(a).at, new Date(now).toISOString());
    assert.equal(refreshAllReliability(db, now + 1000), 2);
  });
});

describe('the Cleaners page', () => {
  it('shows the score, jobs, acceptance and stars, and a breakdown per cleaner', async () => {
    const app = createApp(db, { adminPassword: 'pw' });
    const p = await signedIn(app, 'admin', 'pw');
    const cleaner = addCleaner(db, 'Mariam', '+37491000001');
    for (let i = 0; i < 4; i++) finishJob(cleaner, 5);
    finishJob(cleaner, 4);
    const order = createOrder(db, clientId, input(null));
    const insert = db.prepare(
      `INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at, status, answered_at)
       VALUES (?, ?, 1, 1, 3, 0, 0, ?, 0)`,
    );
    for (const status of ['accepted', 'accepted', 'accepted', 'declined']) insert.run(order, cleaner, status);
    refreshAllReliability(db);
    const list = await (await p.get('/admin/cleaners')).text();
    assert.match(list, /Reliability 93 · 5 jobs · accepts 75% · 4\.8★/);
    const page = await (await p.get(`/admin/cleaners/${cleaner}`)).text();
    assert.match(page, /Reliability 93 · 5 jobs · accepts 75% · 4\.8★ · completes 100% · on time –/);
  });
});

describe('the migration', () => {
  it('adds the columns to an existing database and marks old released rows', () => {
    const old = openDb(':memory:');
    // Without the favourites migration, which comes after the one under test.
    old.exec('DROP TABLE favourite_cleaners; ALTER TABLE orders DROP COLUMN preferred_cleaner_id');
    old.prepare("INSERT INTO users (id, phone, name, password_hash) VALUES (1, '+37491123456', 'Anna', '')").run();
    old.prepare("INSERT INTO cleaners (id, name, phone) VALUES (1, 'Mariam', '+37491000001')").run();
    createOrder(old, 1, input(null));
    old.exec('ALTER TABLE job_offers DROP COLUMN released');
    // The quality loop's migration came after it.
    old.exec('DROP INDEX orders_client_confirmation; DROP TABLE order_work_photos');
    for (const column of [
      'client_confirmation',
      'confirmation_due_at',
      'confirmation_reminded_at',
      'dispute_text',
      'dispute_at',
      'resolution_outcome',
      'resolution_note',
      'resolution_adjustment',
      'resolved_by',
      'resolved_at',
    ]) {
      old.exec(`ALTER TABLE orders DROP COLUMN ${column}`);
    }
    for (const column of ['reliability_score', 'reliability_jobs', 'reliability_updated_at']) {
      old.exec(`ALTER TABLE cleaners DROP COLUMN ${column}`);
    }
    old.pragma(`user_version = ${(old.pragma('user_version', { simple: true }) as number) - 3}`);
    const offer = old.prepare(
      `INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at, status, answered_at)
       VALUES (1, 1, 1, 1, 3, ?, ?, 'declined', ?)`,
    );
    offer.run(1000, 1000, 1000); // written by releaseJob
    offer.run(1000, 61000, 5000); // a real decline
    migrate(old);
    assert.deepEqual(old.prepare('SELECT reliability_score AS s, reliability_jobs AS j FROM cleaners').get(), { s: 50, j: 0 });
    assert.deepEqual(old.prepare('SELECT released FROM job_offers ORDER BY id').all(), [{ released: 1 }, { released: 0 }]);
  });
});
