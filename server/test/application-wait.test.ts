import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cleanersPage, waitingLabel } from '../src/admin/views';
import { openDb } from '../src/db';
import { listApplications } from '../src/services/orders';

const NOW = Date.parse('2026-03-05T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;

describe('how long an application has waited', () => {
  it('says minutes, hours or days', () => {
    assert.equal(waitingLabel(ago(20 * 60_000), NOW), 'waiting 20 min');
    assert.equal(waitingLabel(ago(3 * HOUR + 5 * 60_000), NOW), 'waiting 3 h');
    assert.equal(waitingLabel(ago(47 * HOUR), NOW), 'waiting 47 h');
    assert.equal(waitingLabel(ago(72 * HOUR), NOW), 'waiting 3 d');
  });

  it('lists the oldest submission first and marks the ones waiting more than 24 hours', () => {
    const db = openDb(':memory:');
    const add = (name: string, submittedAt: string) =>
      db
        .prepare(
          `INSERT INTO cleaners (name, phone, districts, status, active, applied_at, submitted_at)
           VALUES (?, '+37491000000', '["kentron"]', 'pending', 0, ?, ?)`,
        )
        .run(name, submittedAt, submittedAt);
    add('Newest', ago(2 * HOUR));
    add('Oldest', ago(30 * HOUR));
    add('Middle', ago(10 * HOUR));
    assert.deepEqual(
      listApplications(db).map((a) => a.name),
      ['Oldest', 'Middle', 'Newest'],
    );
    const page = String(cleanersPage([], listApplications(db), new Map(), undefined, NOW));
    assert.ok(page.indexOf('Oldest') < page.indexOf('Middle') && page.indexOf('Middle') < page.indexOf('Newest'));
    assert.match(page, /waiting 30 h/);
    assert.match(page, /waiting 2 h/);
    assert.equal(page.match(/class="option overdue"/g)?.length, 1);
  });
});
