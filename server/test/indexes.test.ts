import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openDb } from '../src/db';

describe('indexes', () => {
  it('serve the lookups made for every order page and the scheduler', () => {
    const db = openDb(':memory:');
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join('; ');
    assert.match(plan('SELECT * FROM order_events WHERE order_id = 1'), /USING (COVERING )?INDEX/);
    assert.match(plan('SELECT * FROM order_photos WHERE order_id = 1'), /USING (COVERING )?INDEX/);
    assert.match(plan("SELECT id FROM orders WHERE status = 'on_the_way'"), /USING (COVERING )?INDEX/);
    assert.match(
      plan("SELECT id FROM orders WHERE cleaner_id = 1 AND status IN ('assigned', 'on_the_way')"),
      /USING (COVERING )?INDEX orders_cleaner_status/,
    );
  });
});
