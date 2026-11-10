// The price recalculated on site after measuring: the tolerance, the new price and hours, card orders already paid
// (cash extra or a partial refund), the cleaner's ledger, and the panel form.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { BASE_PRICES, serviceFee } from '../../shared/pricing';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { balanceOf, settleOrder } from '../src/services/ledger';
import { addCleaner, createOrder, getClientOrder, updateCleaner } from '../src/services/orders';
import { refunds } from '../src/services/reports';
import { markPartialRefunded, remeasureOrder, withinTolerance } from '../src/services/remeasure';
import { signedIn } from './panel';

let db: DB;
const CLIENT = 1;
// A Wednesday, so no weekend surcharge.
const WED = '2026-11-04T10:00:00+04:00';

function throwsCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: { code?: string }) => err.code === code);
}

/** A 2-room, 70 m² order with a cleaner on it, `status` and paid as `method`. */
function order(status = 'in_progress', method: 'cash' | 'card' = 'cash', areaM2: number | null = 70) {
  const id = createOrder(
    db,
    CLIENT,
    {
      address: 'Abovyan 12, apt 5',
      location: null,
      district: 'kentron',
      city: null,
      scheduledAt: WED,
      apartmentSize: '2',
      areaM2,
      deep: false,
      windows: false,
      notes: '',
      paymentMethod: 'cash',
      repeatEvery: null,
      preferredCleanerId: null,
    },
    new Date('2026-11-01T12:00:00+04:00'),
  );
  const cleaner = addCleaner(db, 'Mariam', '+37491000000');
  updateCleaner(db, cleaner, { name: 'Mariam', phone: '+37491000000', districts: [], schedule: {} });
  db.prepare('UPDATE orders SET status = ?, cleaner_id = ?, payment_method = ?, payment_status = ? WHERE id = ?').run(
    status,
    cleaner,
    method,
    method === 'card' ? 'paid' : 'not_required',
    id,
  );
  return { id, cleaner };
}

const row = (id: number) =>
  db.prepare('SELECT apartment_size, area_m2, hours, total, card_charged FROM orders WHERE id = ?').get(id) as {
    apartment_size: string;
    area_m2: number;
    hours: number;
    total: number;
    card_charged: number | null;
  };

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  db.prepare("INSERT INTO dispatchers (username, password_hash) VALUES ('d', '')").run();
});

describe('the tolerance', () => {
  it('accepts up to 15% off the area with the same rooms', () => {
    const given = { apartmentSize: '2' as const, areaM2: 70 };
    assert.equal(withinTolerance(given, { apartmentSize: '2', areaM2: 80 }), true);
    assert.equal(withinTolerance(given, { apartmentSize: '2', areaM2: 59.5 }), true);
    assert.equal(withinTolerance(given, { apartmentSize: '2', areaM2: 81 }), false);
    assert.equal(withinTolerance(given, { apartmentSize: '3', areaM2: 70 }), false);
    assert.equal(withinTolerance({ apartmentSize: '2', areaM2: null }, { apartmentSize: '2', areaM2: 70 }), false);
    // A picked range (51–75): from 15% under its min to 15% over its max.
    const range = { apartmentSize: '2' as const, areaM2: 75, areaExact: false };
    assert.equal(withinTolerance(range, { apartmentSize: '2', areaM2: 44 }), true);
    assert.equal(withinTolerance(range, { apartmentSize: '2', areaM2: 86 }), true);
    assert.equal(withinTolerance(range, { apartmentSize: '2', areaM2: 87 }), false);
    assert.equal(withinTolerance(range, { apartmentSize: '2', areaM2: 43 }), false);
  });
});

describe('recalculating on site', () => {
  it('refuses a measurement within the tolerance, and orders without a cleaner on site or already settled', () => {
    const { id } = order();
    throwsCode(() => remeasureOrder(db, id, { apartmentSize: '2', areaM2: 78 }, 1), 'within_tolerance');
    const waiting = order('searching').id;
    throwsCode(() => remeasureOrder(db, waiting, { apartmentSize: '2', areaM2: 100 }, 1), 'invalid_transition');
    db.prepare("UPDATE orders SET settled_at = 'x' WHERE id = ?").run(id);
    throwsCode(() => remeasureOrder(db, id, { apartmentSize: '2', areaM2: 100 }, 1), 'invalid_transition');
  });

  it('sets the price and hours by the measurement and records it by the dispatcher', () => {
    const { id } = order();
    assert.deepEqual(remeasureOrder(db, id, { apartmentSize: '2', areaM2: 95 }, 1), {
      from: BASE_PRICES['2'],
      to: BASE_PRICES['3'],
    });
    assert.deepEqual(row(id), { apartment_size: '2', area_m2: 95, hours: 4, total: BASE_PRICES['3'], card_charged: null });
    const event = getClientOrder(db, CLIENT, id).events.at(-1)!;
    assert.equal(event.kind, 'remeasured');
    assert.equal(event.actor, 'team');
    assert.deepEqual(JSON.parse(event.detail!), {
      apartmentSize: ['2', '2'],
      areaM2: ['70', '95'],
      total: [BASE_PRICES['2'], BASE_PRICES['3']],
    });
    // Smaller also counts: the price goes down.
    remeasureOrder(db, id, { apartmentSize: '1', areaM2: 40 }, 1);
    assert.equal(row(id).total, BASE_PRICES['1']);
  });

  it('works for an order booked without an area, and keeps a promo discount in dram', () => {
    const { id } = order('on_the_way', 'cash', null);
    db.prepare("UPDATE orders SET promo_code = 'X', discount = 2000, original_total = total, total = total - 2000 WHERE id = ?").run(id);
    remeasureOrder(db, id, { apartmentSize: '2', areaM2: 70 }, 1);
    assert.equal(row(id).total, 18_700);
    remeasureOrder(db, id, { apartmentSize: '3', areaM2: 95 }, 1);
    const o = getClientOrder(db, CLIENT, id);
    assert.equal(o.total, 23_800);
    assert.deepEqual(o.promo, { code: 'X', discount: 2000, originalTotal: BASE_PRICES['3'] });
  });

  it('on a paid card order: a higher price is cash to the cleaner, and her ledger counts it', () => {
    const { id, cleaner } = order('in_progress', 'card');
    remeasureOrder(db, id, { apartmentSize: '3', areaM2: 95 }, 1);
    assert.equal(row(id).card_charged, BASE_PRICES['2']);
    const o = getClientOrder(db, CLIENT, id);
    assert.equal(o.extraCash, BASE_PRICES['3'] - BASE_PRICES['2']);
    assert.equal(o.refundOwed, 0);
    // A second measurement keeps what the card was charged.
    remeasureOrder(db, id, { apartmentSize: '4plus', areaM2: 120 }, 1);
    assert.equal(row(id).card_charged, BASE_PRICES['2']);
    db.prepare("UPDATE orders SET status = 'done', client_confirmation = 'confirmed' WHERE id = ?").run(id);
    settleOrder(db, id);
    const total = BASE_PRICES['4plus'];
    // Her share, less the cash extra she holds.
    assert.equal(balanceOf(db, cleaner), total - serviceFee(total) - (total - BASE_PRICES['2']));
  });

  it('on a paid card order: a lower price is a refund, listed for the team until marked sent', () => {
    const { id } = order('in_progress', 'card');
    throwsCode(() => markPartialRefunded(db, id, 1), 'not_refund_due');
    remeasureOrder(db, id, { apartmentSize: '1', areaM2: 40 }, 1);
    assert.equal(getClientOrder(db, CLIENT, id).refundOwed, BASE_PRICES['2'] - BASE_PRICES['1']);
    assert.deepEqual(
      refunds(db).partial.map((r) => [r.id, r.total]),
      [[id, BASE_PRICES['2'] - BASE_PRICES['1']]],
    );
    markPartialRefunded(db, id, 1);
    assert.equal(refunds(db).partial.length, 0);
    assert.ok(getClientOrder(db, CLIENT, id).partialRefundedAt);
    throwsCode(() => markPartialRefunded(db, id, 1), 'not_refund_due');
  });

  it('waits for a card payment under way', () => {
    const { id } = order('assigned', 'card');
    db.prepare("UPDATE orders SET payment_status = 'pending' WHERE id = ?").run(id);
    throwsCode(() => remeasureOrder(db, id, { apartmentSize: '3', areaM2: 95 }, 1), 'payment_pending');
  });
});

describe('the panel', () => {
  it('shows the form on the order and recalculates from it, with the errors spelled out', async () => {
    // The panel creates its first dispatcher (admin) only on an empty table.
    db.prepare('DELETE FROM dispatchers').run();
    const app = createApp(db, { adminPassword: 'pw' });
    const p = await signedIn(app);
    const { id } = order();
    const page = await (await p.get(`/admin/orders/${id}`)).text();
    assert.match(page, /Measured on site/);
    const ok = await p.post(`/admin/orders/${id}/remeasure`, { apartmentSize: '2', areaM2: '95' });
    assert.equal(ok.headers.get('Location'), `/admin/orders/${id}`);
    assert.equal(row(id).total, BASE_PRICES['3']);
    assert.match(await (await p.get(`/admin/orders/${id}`)).text(), /Measured on site: .*area 70 m² → 95 m²/);
    const close = await p.post(`/admin/orders/${id}/remeasure`, { apartmentSize: '2', areaM2: '100' });
    assert.equal(close.headers.get('Location'), `/admin/orders/${id}?error=within_tolerance`);
    const bad = await p.post(`/admin/orders/${id}/remeasure`, { apartmentSize: '2', areaM2: '2.5' });
    assert.equal(bad.headers.get('Location'), `/admin/orders/${id}?error=invalid_area`);
  });
});
