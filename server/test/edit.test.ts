import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { createSession } from '../src/auth';
import { openDb, type DB } from '../src/db';
import { editOrder } from '../src/services/edit';
import {
  addCleaner,
  assignCleaner,
  createOrder,
  eventActor,
  getClientOrder,
  setStatus,
  updateCleaner,
} from '../src/services/orders';

let db: DB;
// NOW is Sunday 1 Nov 2026 at noon, Yerevan time (UTC+4).
const NOW = new Date('2026-11-01T12:00:00+04:00');
const at = (date: string, hour: number) => `${date}T${String(hour).padStart(2, '0')}:00:00+04:00`;
const TUE = '2026-11-03';
const CLIENT = 1;

function cleaner() {
  const id = addCleaner(db, 'Mariam', '+37491000000');
  updateCleaner(db, id, { name: 'Mariam', phone: '+37491000000', districts: [], schedule: {} });
  return id;
}

/** A size-2 (3-hour) cash order in Kentron. */
function order(scheduledAt: string | null, clientId = CLIENT) {
  return createOrder(
    db,
    clientId,
    {
      address: 'Abovyan 12, apt 5',
      location: null,
      district: 'kentron',
      city: null,
      scheduledAt,
      apartmentSize: '2',
      deep: false,
      windows: false,
      notes: 'Dog',
      paymentMethod: 'cash',
      repeatEvery: null,
      preferredCleanerId: null,
    },
    NOW,
  );
}

const row = (id: number) =>
  db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as {
    status: string;
    address: string;
    notes: string;
    contact_phone: string | null;
    apartment_size: string;
    windows: number;
    hours: number;
    total: number;
    cleaner_id: number | null;
  };

const lastEvent = (id: number) => getClientOrder(db, CLIENT, id).events.at(-1)!;
const changesOf = (id: number) => JSON.parse(lastEvent(id).detail ?? '{}');

function throwsCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: { code?: string }) => err.code === code);
}

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491654321', 'Aram', '')").run();
});

describe('editing an order', () => {
  it('changes the address, notes and phone and records old and new values as the client', () => {
    const id = order(at(TUE, 10));
    const edit = { address: 'Abovyan 12, apt 7', notes: 'Dog, ring twice', phone: '+374 91 111 222' };
    assert.equal(editOrder(db, CLIENT, id, edit, NOW), 'edited');
    const r = row(id);
    assert.equal(r.address, 'Abovyan 12, apt 7');
    assert.equal(r.notes, 'Dog, ring twice');
    assert.equal(r.contact_phone, '+37491111222');
    const e = lastEvent(id);
    assert.equal(e.kind, 'edited');
    assert.equal(e.actor, 'client');
    assert.equal(e.status, 'searching');
    assert.deepEqual(changesOf(id), {
      address: ['Abovyan 12, apt 5', 'Abovyan 12, apt 7'],
      notes: ['Dog', 'Dog, ring twice'],
      phone: ['+37491123456', '+37491111222'],
    });
    // The same values again: nothing is recorded.
    const events = getClientOrder(db, CLIENT, id).events.length;
    assert.equal(editOrder(db, CLIENT, id, edit, NOW), 'unchanged');
    assert.equal(getClientOrder(db, CLIENT, id).events.length, events);
  });

  it('lets the details change while the cleaner is on the way or working, but not the size', () => {
    const id = order(at(TUE, 10));
    assignCleaner(db, id, cleaner());
    setStatus(db, id, 'on_the_way');
    assert.equal(editOrder(db, CLIENT, id, { notes: 'Door code 45' }, NOW), 'edited');
    throwsCode(() => editOrder(db, CLIENT, id, { apartmentSize: '3' }, NOW), 'invalid_transition');
    setStatus(db, id, 'in_progress');
    assert.equal(editOrder(db, CLIENT, id, { notes: 'Door code 46' }, NOW), 'edited');
    assert.equal(row(id).status, 'in_progress');
    setStatus(db, id, 'done');
    throwsCode(() => editOrder(db, CLIENT, id, { notes: 'Too late' }, NOW), 'invalid_transition');
  });

  it('reprices a new size or window washing and keeps a free cleaner', () => {
    const mariam = cleaner();
    const id = order(at(TUE, 10));
    const before = row(id);
    assignCleaner(db, id, mariam);
    assert.equal(editOrder(db, CLIENT, id, { apartmentSize: '3', windows: true }, NOW), 'kept_cleaner');
    const r = row(id);
    assert.equal(r.apartment_size, '3');
    assert.equal(r.windows, 1);
    assert.ok(r.total > before.total);
    assert.ok(r.hours > before.hours);
    assert.equal(r.status, 'assigned');
    assert.equal(r.cleaner_id, mariam);
    assert.deepEqual(changesOf(id), { apartmentSize: ['2', '3'], windows: [false, true] });
  });

  it('goes back to finding a cleaner when hers is busy for the longer job', () => {
    const mariam = cleaner();
    const id = order(at(TUE, 10));
    assignCleaner(db, id, mariam);
    const next = order(at(TUE, 14), 2);
    assignCleaner(db, next, mariam);
    cleaner(); // someone else is free, so the capacity check passes
    assert.equal(editOrder(db, CLIENT, id, { apartmentSize: '4plus' }, NOW), 'searching');
    const r = row(id);
    assert.equal(r.status, 'searching');
    assert.equal(r.cleaner_id, null);
    assert.equal(lastEvent(id).status, 'searching');
  });

  it('refuses a new price on a card payment already made, or on a promo order', () => {
    const id = order(at(TUE, 10));
    db.prepare("UPDATE orders SET payment_method = 'card', payment_status = 'paid', payment_id = 'p1' WHERE id = ?").run(id);
    throwsCode(() => editOrder(db, CLIENT, id, { windows: true }, NOW), 'card_price_change');
    // Details still change.
    assert.equal(editOrder(db, CLIENT, id, { notes: 'Cat' }, NOW), 'edited');
    const promo = order(at(TUE, 15));
    db.prepare("UPDATE orders SET promo_code = 'HELLO' WHERE id = ?").run(promo);
    throwsCode(() => editOrder(db, CLIENT, promo, { apartmentSize: '3' }, NOW), 'promo_price_change');
  });

  it("refuses another account's phone and other clients' orders", () => {
    const id = order(at(TUE, 10));
    throwsCode(() => editOrder(db, CLIENT, id, { phone: '+37491654321' }, NOW), 'phone_taken');
    assert.equal(row(id).contact_phone, '+37491123456');
    throwsCode(() => editOrder(db, CLIENT, id, { phone: '12' }, NOW), 'invalid_phone');
    throwsCode(() => editOrder(db, 2, id, { notes: 'x' }, NOW), 'not_found');
  });
});

describe('who made each change', () => {
  it('tells the client, the team, the cleaner and the server apart', () => {
    assert.equal(eventActor({ status: 'searching', kind: null }, null), 'client');
    assert.equal(eventActor({ status: 'cancelled', kind: null }, null), 'client');
    assert.equal(eventActor({ status: 'cancelled', kind: null }, 3), 'team');
    assert.equal(eventActor({ status: 'assigned', kind: null }, 3), 'team');
    assert.equal(eventActor({ status: 'done', kind: 'dispute_resolved' }, null), 'team');
    assert.equal(eventActor({ status: 'on_the_way', kind: 'by_cleaner' }, null), 'cleaner');
    assert.equal(eventActor({ status: 'assigned', kind: 'offer_accepted' }, null), 'cleaner');
    assert.equal(eventActor({ status: 'cancelled', kind: 'expired' }, null), 'system');
    assert.equal(eventActor({ status: 'searching', kind: 'repeat' }, null), 'system');
    assert.equal(eventActor({ status: 'assigned', kind: 'rescheduled' }, null), 'client');
    assert.equal(eventActor({ status: 'assigned', kind: 'edited' }, null), 'client');
    assert.equal(eventActor({ status: 'on_the_way', kind: null }, null), 'system');
  });

  it('sends the actor with every event of the client order', () => {
    const id = order(at(TUE, 10));
    assignCleaner(db, id, cleaner());
    setStatus(db, id, 'on_the_way', null, 'by_cleaner');
    const actors = getClientOrder(db, CLIENT, id).events.map((e) => e.actor);
    assert.deepEqual(actors, ['client', 'system', 'cleaner']);
  });
});

describe('POST /orders/:id/edit', () => {
  it('edits, answers with the order and its history, and checks the input', async () => {
    const app = createApp(db, { adminPassword: 'pw' });
    const token = createSession(db, CLIENT);
    const call = async (path: string, body: unknown) => {
      const res = await app.request(path, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    };
    const id = order(null);
    const edited = await call(`/orders/${id}/edit`, { notes: 'Bring a ladder' });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.notes, 'Bring a ladder');
    assert.equal(edited.json.events.at(-1).kind, 'edited');
    assert.equal(edited.json.events.at(-1).actor, 'client');
    assert.equal((await call(`/orders/${id}/edit`, { status: 'done' })).json.error, 'invalid_input');
    assert.equal((await call(`/orders/${id}/edit`, { address: 'x' })).json.error, 'invalid_input');
  });
});

describe('the apartment area', () => {
  const app = () => createApp(db, { adminPassword: 'pw' });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app().request(path, {
      method,
      headers: { Authorization: `Bearer ${createSession(db, CLIENT)}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: await res.json() };
  };
  const booking = (areaM2?: number) => ({
    address: 'Abovyan 12, apt 5',
    scheduledAt: null,
    apartmentSize: '2',
    deep: false,
    windows: false,
    phone: '091 12 34 56',
    ...(areaM2 === undefined ? {} : { areaM2 }),
  });

  it('is saved with the order, and a larger area than the rooms sets the price and hours', async () => {
    const fits = await call('POST', '/orders', booking(70));
    assert.equal(fits.status, 201);
    assert.equal(fits.json.areaM2, 70);
    assert.equal(fits.json.basePrice, 20_700);
    const larger = await call('POST', '/orders', booking(92));
    assert.equal(larger.json.basePrice, 25_800); // priced as 3 rooms
    assert.equal(larger.json.hours, 4);
    // Older app builds send no area: priced by the rooms.
    const older = await call('POST', '/orders', booking());
    assert.equal(older.json.areaM2, null);
    assert.equal(older.json.basePrice, 20_700);
    assert.equal((await call('POST', '/orders', booking(5))).json.error, 'invalid_input');
    assert.equal((await call('POST', '/orders', { ...booking(), areaM2: 60.5 })).json.error, 'invalid_input');
  });

  it('can be edited before the job starts, with the new price and the change in the history', () => {
    const id = order(at(TUE, 10));
    assert.equal(editOrder(db, CLIENT, id, { areaM2: 95 }, NOW), 'searching');
    assert.equal(row(id).total, 25_800);
    assert.equal(row(id).hours, 4);
    assert.deepEqual(changesOf(id), { areaM2: [null, '95'] });
    assert.equal(editOrder(db, CLIENT, id, { areaM2: 95 }, NOW), 'unchanged');
    setStatus(db, id, 'cancelled');
    throwsCode(() => editOrder(db, CLIENT, id, { areaM2: 60 }, NOW), 'invalid_transition');
  });

  it('takes a picked range as its max, and refuses a range that is not one', async () => {
    const range = await call('POST', '/orders', { ...booking(100), areaExact: false });
    assert.equal(range.status, 201);
    assert.equal(range.json.areaExact, false);
    assert.equal(range.json.basePrice, 25_800); // the 76–100 range prices as 3 rooms
    assert.equal((await call('POST', '/orders', { ...booking(90), areaExact: false })).json.error, 'invalid_input');
    // Editing to an exact figure is a change, shown as text in the history.
    const id = range.json.id as number;
    assert.equal(editOrder(db, CLIENT, id, { areaM2: 100 }, NOW), 'searching');
    assert.deepEqual(changesOf(id), { areaM2: ['76–100', '100'] });
  });

  it('makes the slot query ask for the longer job', async () => {
    const res = await app().request(`/slots?date=${TUE}&size=2&area=92`);
    assert.equal((await res.json()).hours, 4);
  });
});
