import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { approveApplication } from '../src/services/cleanerSelf';
import { expireOffers, OFFER_MS, startDispatch } from '../src/services/dispatch';
import { addCleaner, listApplications } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';
import { imageFile } from './images';

class FakePush implements PushTransport {
  sent: PushMessage[] = [];
  send = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    this.sent.push(...messages);
    return messages.map((_, i) => ({ status: 'ok', id: `t${this.sent.length}-${i}` }));
  };
  receipts = async () => ({});
}

let db: DB;
let app: ReturnType<typeof createApp>;
let push: FakePush;

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

let phones = 0;
async function signUp(name: string, pushToken?: string) {
  const phone = `0910000${String(++phones).padStart(2, '0')}`;
  const res = await call('POST', '/auth/password/register', null, { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  const token = res.json.token as string;
  if (pushToken) await call('POST', '/push/tokens', token, { token: pushToken, language: 'en' });
  return token;
}

/** Republic Square; one hundredth of a degree of latitude is about 1.1 km. */
const SQUARE = { lat: 40.1777, lng: 44.5126 };
const north = (km: number) => ({ lat: SQUARE.lat + km / 111.2, lng: SQUARE.lng });
const tomorrow = addDays(yerevanDateKey(), 1);

type CleanerSetup = { km: number; districts?: string[]; free?: boolean; onDuty?: boolean; pushToken?: string };

/** An approved cleaner `km` north of the square, free tomorrow 9–18 unless `free: false`. */
async function cleaner(name: string, { km, districts = ['kentron'], free = true, onDuty = true, pushToken }: CleanerSetup) {
  const token = await signUp(name, pushToken);
  await call('POST', '/cleaner/apply', token, { districts, home: { location: north(km), address: '' }, about: '' });
  for (const kind of ['selfie', 'id_front', 'kit']) {
    const form = new FormData();
    form.append('photo', imageFile());
    await call('PUT', `/cleaner/documents/${kind}`, token, form);
  }
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db).find((a) => a.name === name)!.id;
  approveApplication(db, id);
  if (free) await call('POST', '/cleaner/periods', token, { dates: [tomorrow], from: 9, to: 18 });
  if (!onDuty) await call('PUT', '/cleaner/duty', token, { onDuty: false });
  return { token, id };
}

/** A cash order at the square, tomorrow at `time`. */
async function order(client: string, time = '10:00', location: { lat: number; lng: number } | null = SQUARE) {
  const res = await call('POST', '/orders', client, {
    address: 'Republic Square 1',
    location,
    district: 'kentron',
    scheduledAt: slotToISO(tomorrow, time),
    apartmentSize: '2',
    deep: false,
    windows: false,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.id as number;
}

const offers = async (token: string) => (await call('GET', '/cleaner/offers', token)).json.offers as { offerId: number; distanceKm: number; job: { id: number } }[];
const offeredTo = (orderId: number) =>
  db
    .prepare(
      `SELECT cleaners.name, job_offers.status, job_offers.radius_km AS radius FROM job_offers
       JOIN cleaners ON cleaners.id = job_offers.cleaner_id WHERE order_id = ? ORDER BY job_offers.id`,
    )
    .all(orderId) as { name: string; status: string; radius: number }[];

beforeEach(() => {
  db = openDb(':memory:');
  push = new FakePush();
  app = createApp(db, { push, photos: memoryPhotoStorage(), adminPassword: 'pw' });
  phones = 0;
});

const reserveOf = (id: number) => db.prepare('UPDATE cleaners SET reserve = 1 WHERE id = ?').run(id);
const roundOf = (orderId: number) =>
  db.prepare('SELECT reserve_round AS reserve, dispatch_ended AS ended FROM orders WHERE id = ?').get(orderId) as {
    reserve: number;
    ended: string | null;
  };
const decline = async (c: { token: string }) => {
  const [o] = await offers(c.token);
  await call('POST', `/cleaner/offers/${o.offerId}/decline`, c.token);
};

describe('reserve round', () => {
  it('starts only after the radius rounds, and a far reserve cleaner gets the offer', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const rita = await cleaner('Rita', { km: 40 });
    reserveOf(rita.id);
    const id = await order(await signUp('Lilit'));

    assert.equal((await offers(rita.token)).length, 0);
    assert.equal(roundOf(id).reserve, 0);
    await decline(anna);

    assert.equal((await offers(rita.token)).length, 1);
    assert.deepEqual(roundOf(id), { reserve: 1, ended: null });
    assert.deepEqual(offeredTo(id), [
      { name: 'Anna', status: 'declined', radius: 3 },
      { name: 'Rita', status: 'pending', radius: 25 },
    ]);
  });

  it('never asks a far cleaner who is not a reserve: the old flow ends the dispatch', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    await cleaner('Far', { km: 40 });
    const id = await order(await signUp('Lilit'));
    await decline(anna);
    assert.equal(offeredTo(id).length, 1);
    const row = roundOf(id);
    assert.equal(row.reserve, 0);
    assert.ok(row.ended);
  });

  for (const how of ['declines', 'does not answer in time']) {
    it(`ends the dispatch when the reserve cleaner ${how}`, async () => {
      const rita = await cleaner('Rita', { km: 40 });
      reserveOf(rita.id);
      const id = await order(await signUp('Lilit'));
      assert.equal((await offers(rita.token)).length, 1);
      if (how === 'declines') await decline(rita);
      else expireOffers(db, Date.now() + OFFER_MS.scheduled + 1);
      const row = roundOf(id);
      assert.equal(row.reserve, 1);
      assert.ok(row.ended);
      assert.equal(offeredTo(id).length, 1);
    });
  }

  it('does not ask a reserve cleaner twice, nor one who is off duty, inactive, busy or without the app', async () => {
    const near = await cleaner('Near', { km: 1 });
    reserveOf(near.id);
    const off = await cleaner('Off', { km: 30, onDuty: false });
    const busy = await cleaner('Busy', { km: 30, free: false });
    reserveOf(off.id);
    reserveOf(busy.id);
    const panelOnly = addCleaner(db, 'Panel', '+37491000099');
    reserveOf(panelOnly);
    const id = await order(await signUp('Lilit'));
    await decline(near);
    assert.deepEqual(offeredTo(id).map((o) => o.name), ['Near']);
    assert.ok(roundOf(id).ended);
    assert.equal((await offers(off.token)).length + (await offers(busy.token)).length, 0);
  });

  it('starts from the nearest again when the dispatcher offers again', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const rita = await cleaner('Rita', { km: 40 });
    reserveOf(rita.id);
    const id = await order(await signUp('Lilit'));
    await decline(anna);
    await decline(rita);
    assert.ok(roundOf(id).ended);
    startDispatch(db, id);
    assert.deepEqual(roundOf(id), { reserve: 0, ended: null });
    assert.equal((await offers(anna.token)).length, 1);
  });

  it('is withdrawn when the reserve cleaner goes off duty, and passed on', async () => {
    const rita = await cleaner('Rita', { km: 40 });
    const sona = await cleaner('Sona', { km: 45 });
    reserveOf(rita.id);
    reserveOf(sona.id);
    const id = await order(await signUp('Lilit'));
    const first = (await offers(rita.token)).length ? rita : sona;
    const other = first === rita ? sona : rita;
    await call('PUT', '/cleaner/duty', first.token, { onDuty: false });
    assert.equal((await offers(other.token)).length, 1);
    assert.equal(roundOf(id).reserve, 1);
  });

  it('tells the client once, in her language, when the reserve round starts', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const rita = await cleaner('Rita', { km: 40 });
    const sona = await cleaner('Sona', { km: 45 });
    reserveOf(rita.id);
    reserveOf(sona.id);
    const client = await signUp('Lilit', 'ExpoPushToken[lilit]');
    await call('POST', '/push/tokens', client, { token: 'ExpoPushToken[lilit]', language: 'ru' });
    const id = await order(client);
    await decline(anna);
    await pushIdle(db);
    const told = () => push.sent.filter((m) => m.to === 'ExpoPushToken[lilit]' && m.body.includes('резерва'));
    assert.equal(told().length, 1);
    assert.equal(told()[0].title, 'Рядом с вами клинер не найден');
    assert.deepEqual(told()[0].data, { url: `/order/${id}`, orderId: id });
    // The next reserve cleaner is asked without telling her again.
    await decline(rita.id < sona.id && (await offers(rita.token)).length ? rita : sona);
    await pushIdle(db);
    assert.equal(told().length, 1);
  });

  it('sends nothing when there is no reserve cleaner to ask', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit', 'ExpoPushToken[lilit]');
    const id = await order(client);
    await decline(anna);
    await pushIdle(db);
    assert.ok(roundOf(id).ended);
    assert.equal(push.sent.filter((m) => m.to === 'ExpoPushToken[lilit]' && m.title.includes('No cleaner')).length, 0);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.fromReserve, false);
  });

  it('flags fromReserve while the reserve round runs and after a reserve cleaner took it, not when it ended', async () => {
    const rita = await cleaner('Rita', { km: 40 });
    reserveOf(rita.id);
    const client = await signUp('Lilit');
    const id = await order(client);
    const flag = async () => (await call('GET', `/orders/${id}`, client)).json.fromReserve;
    assert.equal(await flag(), true);
    const [o] = await offers(rita.token);
    await call('POST', `/cleaner/offers/${o.offerId}/accept`, rita.token);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.status, 'assigned');
    assert.equal(await flag(), true);

  });

  it('does not flag fromReserve once the reserve round found nobody', async () => {
    const rita = await cleaner('Rita', { km: 40 });
    reserveOf(rita.id);
    const client = await signUp('Lilit');
    const id = await order(client);
    await decline(rita);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.fromReserve, false);
  });
});
