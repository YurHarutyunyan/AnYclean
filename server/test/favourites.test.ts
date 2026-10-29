import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { hashToken, migrate, openDb, type DB } from '../src/db';
import { approveApplication } from '../src/services/cleanerSelf';
import { expireOffers, OFFER_MS } from '../src/services/dispatch';
import { listApplications } from '../src/services/orders';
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

/** The client has had a finished job with her, so she can be made a favourite. */
function workedWith(client: string, cleanerId: number) {
  const { user_id } = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(hashToken(client)) as {
    user_id: number;
  };
  db.prepare(
    `INSERT INTO orders (client_id, cleaner_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
     VALUES (?, ?, 'x', '2', 3, 0, 0, 0, 1, 'done')`,
  ).run(user_id, cleanerId);
}

const favourites = async (client: string) => (await call('GET', '/favourites', client)).json.favourites as { id: number; name: string }[];

const orderFor = (client: string, cleanerId: number | null, time = '10:00') =>
  call('POST', '/orders', client, {
    address: 'Republic Square 1',
    location: SQUARE,
    district: 'kentron',
    scheduledAt: slotToISO(tomorrow, time),
    apartmentSize: '2',
    deep: false,
    windows: false,
    preferredCleanerId: cleanerId,
  });

describe('favourite cleaners', () => {
  it('adds after a finished job, lists, removes, and keeps the count for her own screen only', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit');
    assert.equal((await call('PUT', `/favourites/${anna.id}`, client)).status, 404, 'no job together yet');
    workedWith(client, anna.id);
    assert.equal((await call('PUT', `/favourites/${anna.id}`, client)).status, 200);
    assert.equal((await call('PUT', `/favourites/${anna.id}`, client)).status, 200, 'twice is fine');
    assert.deepEqual((await favourites(client)).map((f) => f.name), ['Anna']);
    assert.deepEqual(Object.keys((await favourites(client))[0]).sort(), ['id', 'name', 'rating']);

    const other = await signUp('Nare');
    assert.deepEqual(await favourites(other), []);
    workedWith(other, anna.id);
    await call('PUT', `/favourites/${anna.id}`, other);
    const self = (await call('GET', '/cleaner', anna.token)).json.cleaner;
    assert.equal(self.favouritedBy, 2);
    assert.ok(!JSON.stringify(self).includes('Lilit'));

    await call('DELETE', `/favourites/${anna.id}`, client);
    assert.deepEqual(await favourites(client), []);
    assert.equal((await call('GET', '/cleaner', anna.token)).json.cleaner.favouritedBy, 1);
  });

  it('allows five favourites at most', async () => {
    const client = await signUp('Lilit');
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      const c = await cleaner(`Cleaner${i}`, { km: 1 + i });
      workedWith(client, c.id);
      ids.push(c.id);
    }
    for (const id of ids.slice(0, 5)) assert.equal((await call('PUT', `/favourites/${id}`, client)).status, 200);
    const full = await call('PUT', `/favourites/${ids[5]}`, client);
    assert.equal(full.status, 409);
    assert.equal(full.json.error, 'favourites_full');
    await call('DELETE', `/favourites/${ids[0]}`, client);
    assert.equal((await call('PUT', `/favourites/${ids[5]}`, client)).status, 200);
  });
});

describe('preferred cleaner', () => {
  it('accepts only one of the client favourites', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit');
    const refused = await orderFor(client, anna.id);
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'not_favourite');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    const ok = await orderFor(client, anna.id);
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(ok.json.preferredCleanerId, anna.id);
    const stranger = await signUp('Nare');
    assert.equal((await orderFor(stranger, anna.id, '15:00')).json.error, 'not_favourite');
  });

  it('is offered first even when farther, with the "asked for you" push; then dispatch goes on', async () => {
    const near = await cleaner('Near', { km: 1 });
    const anna = await cleaner('Anna', { km: 20, pushToken: 'ExpoPushToken[anna]' });
    const client = await signUp('Lilit');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    const id = (await orderFor(client, anna.id)).json.id as number;

    const [first] = await offers(anna.token);
    assert.equal(first.job.id, id);
    assert.equal((await offers(near.token)).length, 0);
    await pushIdle(db);
    assert.ok(push.sent.some((m) => m.to === 'ExpoPushToken[anna]' && m.title === 'A client asked for you'));

    // She declines: the nearest is asked, the client is not blocked.
    await call('POST', `/cleaner/offers/${first.offerId}/decline`, anna.token);
    assert.equal((await offers(near.token)).length, 1);
    assert.deepEqual(offeredTo(id).map((o) => o.name), ['Anna', 'Near']);
  });

  it('passes on when she does not answer in time', async () => {
    const near = await cleaner('Near', { km: 1 });
    const anna = await cleaner('Anna', { km: 5 });
    const client = await signUp('Lilit');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    const id = (await orderFor(client, anna.id)).json.id as number;
    assert.equal((await offers(anna.token)).length, 1);
    expireOffers(db, Date.now() + OFFER_MS.scheduled + 1);
    assert.equal((await offers(near.token)).length, 1);
    assert.deepEqual(offeredTo(id).map((o) => o.status), ['expired', 'pending']);
  });

  it('goes straight to the normal search when she is not free then', async () => {
    const near = await cleaner('Near', { km: 1 });
    const anna = await cleaner('Anna', { km: 5, free: false });
    const client = await signUp('Lilit');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    const id = (await orderFor(client, anna.id)).json.id as number;
    assert.equal((await offers(anna.token)).length, 0);
    assert.equal((await offers(near.token)).length, 1);
    assert.deepEqual(offeredTo(id).map((o) => o.name), ['Near']);
  });

  it('shows only the times she is free, and the plain list for anyone', async () => {
    const anna = await cleaner('Anna', { km: 5 });
    await cleaner('Mariam', { km: 2, free: false });
    const client = await signUp('Lilit');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    // Anna is free 9-18 tomorrow, so a 2-room job at 09:00 fits her and one at 18:00 does not.
    const slots = async (q: string) =>
      (await call('GET', `/slots?date=${tomorrow}&size=2&district=kentron${q}`, client)).json.slots as {
        time: string;
        available: boolean;
      }[];
    const hers = await slots(`&preferred=${anna.id}`);
    assert.equal(hers.find((s) => s.time === '09:00')?.available, true);
    assert.equal(hers.find((s) => s.time === '18:00')?.available, false);
    const stranger = await signUp('Nare');
    const refused = await call('GET', `/slots?date=${tomorrow}&preferred=${anna.id}`, stranger);
    assert.equal(refused.json.error, 'not_favourite');
  });

  it('shows the panel the preferred cleaner', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit');
    workedWith(client, anna.id);
    await call('PUT', `/favourites/${anna.id}`, client);
    const id = (await orderFor(client, anna.id)).json.id as number;
    const row = db.prepare('SELECT preferred_cleaner_id AS p FROM orders WHERE id = ?').get(id) as { p: number };
    assert.equal(row.p, anna.id);
  });
});

describe('favourites migration', () => {
  it('upgrades an existing database and keeps its orders', () => {
    // The newest version without the favourites table.
    let k = 1;
    for (; k < 200; k++) {
      const probe = openDbAt(k);
      const has = probe.prepare("SELECT 1 FROM sqlite_master WHERE name = 'favourite_cleaners'").get();
      if (has) break;
    }
    const old = openDbAt(k - 1);
    old.prepare("INSERT INTO users (id, name, phone, password_hash) VALUES (1, 'A', '+37491111111', '')").run();
    old.prepare(
      `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
       VALUES (1, 'x', '2', 3, 0, 0, 0, 1, 'searching')`,
    ).run();
    migrate(old);
    assert.deepEqual(old.prepare('SELECT preferred_cleaner_id AS p FROM orders').all(), [{ p: null }]);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM favourite_cleaners').get() as { n: number }).n, 0);
  });
});

function openDbAt(version: number): DB {
  const empty = new Database(':memory:');
  empty.pragma('foreign_keys = ON');
  migrate(empty, version);
  return empty;
}
