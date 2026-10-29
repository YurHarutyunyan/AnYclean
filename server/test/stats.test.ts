// The panel's Stats page: computeStats on a seeded database, and the route.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
import { computeStats } from '../src/services/stats';
import { BASE, signedIn } from './panel';

let db: DB;
// 2026-03-10 15:00 Yerevan; Yerevan midnight is 20:00 UTC the evening before.
const NOW = new Date('2026-03-10T11:00:00Z');
let clientId: number;

beforeEach(() => {
  db = openDb(':memory:');
  migrate(db);
  clientId = Number(db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491000001', 'A', '')").run().lastInsertRowid);
});

function order(createdAt: string, o: Record<string, unknown> = {}): number {
  const row = { status: 'searching', total: 10000, ...o };
  const id = Number(
    db
      .prepare(
        `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status, created_at)
         VALUES (?, 'x', 'small', 2, 0, 0, 0, ?, ?, ?)`,
      )
      .run(clientId, row.total, row.status, createdAt).lastInsertRowid,
  );
  const extra = Object.entries(o).filter(([k]) => !['status', 'total'].includes(k));
  for (const [k, v] of extra) db.prepare(`UPDATE orders SET ${k} = ? WHERE id = ?`).run(v as never, id);
  return id;
}
const event = (orderId: number, status: string, at: string, kind: string | null = null) =>
  db.prepare('INSERT INTO order_events (order_id, status, at, kind) VALUES (?, ?, ?, ?)').run(orderId, status, at, kind);

describe('computeStats', () => {
  it('is all zeros on an empty database', () => {
    const s = computeStats(db, NOW, 7);
    assert.equal(s.created, 0);
    assert.equal(s.cancelRate, null);
    assert.equal(s.assignMinutes, null);
    assert.equal(s.averageRating, null);
    assert.equal(s.revenue, 0);
    assert.deepEqual(s.cleaners, { active: 0, onDuty: 0 });
    assert.deepEqual(s.topCleaners, []);
    assert.equal(s.perDay.length, 14);
    assert.equal(s.perDay[13].date, '2026-03-10');
    assert.equal(s.from, '2026-03-04');
  });

  it('counts one of each status, payments, ratings, disputes and refunds', () => {
    const c = Number(db.prepare("INSERT INTO cleaners (name, phone, reliability_score) VALUES ('Lusine', '+1', 80)").run().lastInsertRowid);
    const done = order('2026-03-09T08:00:00Z', { status: 'done', total: 20000, cleaner_id: c, rating: 4 });
    order('2026-03-09T09:00:00Z', { status: 'done', total: 30000, cleaner_id: c, rating: 5, dispute_at: '2026-03-09T12:00:00Z', client_confirmation: 'disputed_upheld' });
    order('2026-03-09T10:00:00Z', { status: 'cancelled', payment_method: 'card', payment_status: 'refund_due' });
    order('2026-03-09T11:00:00Z', { status: 'cancelled', payment_method: 'card', payment_status: 'refunded' });
    order('2026-03-09T12:00:00Z', { status: 'searching', dispatch_ended: '2026-03-09T13:00:00Z' });
    order('2026-03-09T13:00:00Z', { status: 'assigned' });
    event(done, 'assigned', '2026-03-09T08:10:00Z', 'offer_accepted');
    const s = computeStats(db, NOW, 7);
    assert.equal(s.created, 6);
    assert.equal(s.completed, 2);
    assert.equal(s.cancelled, 2);
    assert.equal(s.cancelRate, 33.3);
    assert.equal(s.revenue, 50000);
    assert.deepEqual(s.payments, { cash: 4, card: 2 });
    assert.deepEqual(s.refunds, { due: 1, done: 1 });
    assert.equal(s.averageRating, 4.5);
    assert.deepEqual(s.disputes, { opened: 1, upheld: 1 });
    assert.equal(s.neededDispatcher, 1);
    assert.deepEqual(s.assignedBy, { auto: 1, manual: 0 });
    assert.deepEqual(s.assignMinutes, { median: 10, p90: 10, orders: 1 });
    assert.deepEqual(s.topCleaners, [{ id: c, name: 'Lusine', completed: 2, reliabilityScore: 80 }]);
    assert.equal(s.perDay[12].created, 6);
  });

  it('takes the median and 90th percentile, and splits auto from manual', () => {
    [2, 4, 6, 8, 100].forEach((m, i) => {
      const id = order('2026-03-09T08:00:00Z', { status: 'assigned' });
      const at = new Date(Date.parse('2026-03-09T08:00:00Z') + m * 60_000).toISOString();
      event(id, 'assigned', at, i < 2 ? 'offer_accepted' : null);
      event(id, 'assigned', '2026-03-09T20:00:00Z'); // a later reassignment is ignored
    });
    const s = computeStats(db, NOW, 7);
    assert.deepEqual(s.assignMinutes, { median: 6, p90: 100, orders: 5 });
    assert.deepEqual(s.assignedBy, { auto: 2, manual: 3 });
  });

  it('starts a window at Yerevan midnight', () => {
    order('2026-03-03T19:59:59Z'); // 23:59:59 on 3 March, Yerevan: before the 7-day window
    order('2026-03-03T20:00:00Z'); // 00:00 on 4 March: first instant inside
    order('2026-03-10T11:00:01Z'); // after now
    assert.equal(computeStats(db, NOW, 7).created, 1);
    assert.equal(computeStats(db, NOW, 30).created, 2);
    assert.equal(computeStats(db, NOW, 7).perDay.find((d) => d.date === '2026-03-04')?.created, 1);
  });

  it('counts cleaners active and on duty', () => {
    db.prepare("INSERT INTO cleaners (name, phone, on_duty) VALUES ('A', '1', 1), ('B', '2', 0)").run();
    db.prepare("INSERT INTO cleaners (name, phone, active) VALUES ('C', '3', 0)").run();
    assert.deepEqual(computeStats(db, NOW, 7).cleaners, { active: 2, onDuty: 1 });
  });
});

describe('GET /admin/stats', () => {
  it('requires a login', async () => {
    const res = await createApp(db, { adminPassword: 'pw' }).request(`${BASE}/admin/stats`);
    assert.notEqual(res.status, 200);
  });

  it('renders, and falls back to 30 days for a bad ?days', async () => {
    const p = await signedIn(createApp(db, { adminPassword: 'pw' }));
    const ok = await p.get('/admin/stats?days=90');
    assert.equal(ok.status, 200);
    const body = await ok.text();
    assert.match(body, /<h1>Stats<\/h1>/);
    assert.match(body, /<b>90 days<\/b>/);
    for (const bad of ['', '?days=5', '?days=abc', '?days=-7', '?days=30.5']) {
      const text = await (await p.get(`/admin/stats${bad}`)).text();
      assert.match(text, /<b>30 days<\/b>/, bad);
    }
  });
});
