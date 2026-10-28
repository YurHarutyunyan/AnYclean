// Orders that are on the way or in progress must not be able to stay open forever: the dispatcher can cancel them
// or take an "on the way" back, and the cleaner can't set off many hours early.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { addDispatcher } from '../src/services/dispatchers';
import { addCleaner, assignCleaner, createOrder, getDispatchOrder, revertToAssigned, setStatus } from '../src/services/orders';
import { signedIn } from './panel';

let db: DB;

const inDays = (days: number, time = '10:00') => `${yerevanDateKey(new Date(Date.now() + days * 86_400_000))}T${time}:00+04:00`;

function throwsCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: { code?: string }) => err.code === code);
}

function assigned(paymentMethod: 'cash' | 'card' = 'cash') {
  const cleaner = addCleaner(db, 'Mariam', '+37491000000');
  const id = createOrder(db, 1, {
    address: 'Abovyan 1',
    location: { lat: 40.18, lng: 44.51 },
    district: 'kentron',
    scheduledAt: inDays(2),
    apartmentSize: '2',
    deep: false,
    windows: false,
    notes: '',
    paymentMethod,
  });
  if (paymentMethod === 'card') db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = 'p1' WHERE id = ?").run(id);
  assignCleaner(db, id, cleaner);
  return id;
}

const state = (id: number) =>
  db.prepare('SELECT status, cleaner_id, payment_status FROM orders WHERE id = ?').get(id) as {
    status: string;
    cleaner_id: number | null;
    payment_status: string;
  };

beforeEach(async () => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  await addDispatcher(db, 'lilit', 'lilit-secret-1');
});

describe('a job that never finishes', () => {
  it('can be cancelled by the dispatcher while the cleaner is on the way or working', () => {
    const onTheWay = assigned();
    setStatus(db, onTheWay, 'on_the_way');
    setStatus(db, onTheWay, 'cancelled', 1);
    assert.equal(state(onTheWay).status, 'cancelled');

    const working = assigned();
    setStatus(db, working, 'on_the_way');
    setStatus(db, working, 'in_progress');
    setStatus(db, working, 'cancelled', 1);
    assert.equal(state(working).status, 'cancelled');
    assert.equal(getDispatchOrder(db, working).events.at(-1)?.status, 'cancelled');
  });

  it('frees a paid card order for a refund when cancelled', () => {
    const id = assigned('card');
    setStatus(db, id, 'on_the_way');
    setStatus(db, id, 'cancelled', 1);
    assert.equal(state(id).payment_status, 'refund_due');
  });

  it('can go from on the way back to assigned, keeping the cleaner', () => {
    const id = assigned();
    const cleaner = state(id).cleaner_id;
    setStatus(db, id, 'on_the_way');
    revertToAssigned(db, id, 1);
    assert.deepEqual([state(id).status, state(id).cleaner_id], ['assigned', cleaner]);
    assert.equal(getDispatchOrder(db, id).events.at(-1)?.status, 'assigned');
    throwsCode(() => revertToAssigned(db, id, 1), 'invalid_transition');
    setStatus(db, id, 'on_the_way');
    setStatus(db, id, 'in_progress');
    throwsCode(() => revertToAssigned(db, id, 1), 'invalid_transition');
  });

  it('is cancelled or taken back from the panel, which no longer offers to assign it to someone else', async () => {
    const id = assigned();
    setStatus(db, id, 'on_the_way');
    const app = createApp(db, { adminPassword: 'pw' });
    const p = await signedIn(app, 'lilit', 'lilit-secret-1');
    const page = await (await p.get(`/admin/orders/${id}`)).text();
    assert.match(page, /Cancel order/);
    assert.match(page, /Back to assigned/);
    assert.doesNotMatch(page, /Reassign/);

    assert.equal((await p.post(`/admin/orders/${id}/status`, { status: 'assigned' })).status, 303);
    assert.equal(state(id).status, 'assigned');
    setStatus(db, id, 'on_the_way');
    await p.post(`/admin/orders/${id}/status`, { status: 'cancelled' });
    assert.equal(state(id).status, 'cancelled');
  });
});
