import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, slotToISO, yerevanDateKey } from '../../shared/booking';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { approveApplication } from '../src/services/cleanerSelf';
import { distanceKm } from '../../shared/geo';
import { expireOffers, OFFER_MS, offerNext } from '../src/services/dispatch';
import { ensureBootstrapAdmin } from '../src/services/dispatchers';
import { assignCleaner, listApplications } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';
import { signedIn } from './panel';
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

describe('automatic dispatch', () => {
  it('measures straight-line distance', () => {
    assert.ok(Math.abs(distanceKm(SQUARE, north(5)) - 5) < 0.05);
  });

  it('asks the nearest first, then the next on a decline or no answer, widening up to 25 km', async () => {
    const anna = await cleaner('Anna', { km: 1, pushToken: 'ExpoPushToken[anna]' });
    const mariam = await cleaner('Mariam', { km: 5 });
    const lusine = await cleaner('Lusine', { km: 20 });
    await cleaner('Far', { km: 40 });
    const client = await signUp('Lilit');
    const id = await order(client);

    const [first] = await offers(anna.token);
    assert.equal(first.job.id, id);
    assert.ok(Math.abs(first.distanceKm - 1) < 0.1);
    await pushIdle(db);
    assert.ok(push.sent.some((m) => m.to === 'ExpoPushToken[anna]' && m.title === 'Job offer'));

    await call('POST', `/cleaner/offers/${first.offerId}/decline`, anna.token);
    assert.equal((await offers(mariam.token)).length, 1);
    // Mariam doesn't answer in time.
    expireOffers(db, Date.now() + OFFER_MS.scheduled + 1);
    const [third] = await offers(lusine.token);
    await call('POST', `/cleaner/offers/${third.offerId}/decline`, lusine.token);

    assert.deepEqual(offeredTo(id), [
      { name: 'Anna', status: 'declined', radius: 3 },
      { name: 'Mariam', status: 'expired', radius: 6 },
      { name: 'Lusine', status: 'declined', radius: 25 },
    ]);
    // Nobody left within 25 km: the order waits for the dispatcher.
    const row = db.prepare('SELECT status, dispatch_ended FROM orders WHERE id = ?').get(id) as {
      status: string;
      dispatch_ended: string | null;
    };
    assert.equal(row.status, 'searching');
    assert.ok(row.dispatch_ended);

    // The panel says so and can start again from the nearest.
    await ensureBootstrapAdmin(db, 'pw');
    const { get, post } = await signedIn(app);
    assert.match(await (await get(`/admin/orders/${id}`)).text(), /Nobody free within 25 km took it/);
    await post(`/admin/orders/${id}/dispatch`);
    const [again] = await offers(anna.token);
    const accepted = await call('POST', `/cleaner/offers/${again.offerId}/accept`, anna.token);
    assert.equal(accepted.json.jobs[0].id, id);
    assert.equal(accepted.json.jobs[0].confirmation, 'confirmed');
    assert.match(await (await get(`/admin/orders/${id}`)).text(), /Assigned automatically: she accepted the offer \(1\.0 km away\)/);

    await pushIdle(db);
    // She isn't told about the job she just took.
    assert.equal(push.sent.filter((m) => m.to === 'ExpoPushToken[anna]' && m.title === 'New job').length, 0);
  });

  it('skips cleaners who are off duty, elsewhere, not free then, or busy', async () => {
    await cleaner('Off duty', { km: 1, onDuty: false });
    await cleaner('Other area', { km: 1, districts: ['erebuni'] });
    await cleaner('Not free', { km: 1, free: false });
    const busy = await cleaner('Busy', { km: 2 });
    const ok = await cleaner('Free', { km: 8 });
    const client = await signUp('Lilit');
    // Busy already has a job at that time.
    const earlier = await order(client, '10:00', null);
    assignCleaner(db, earlier, busy.id);
    const id = await order(client, '11:00');
    assert.deepEqual(offeredTo(id).map((o) => o.name), ['Free']);
    assert.equal((await offers(ok.token)).length, 1);
  });

  it('holds a cleaner with an open offer for a job at the same time', async () => {
    await cleaner('Anna', { km: 1 });
    await cleaner('Mariam', { km: 3 });
    const client = await signUp('Lilit');
    const first = await order(client, '10:00');
    const second = await order(client, '11:00');
    assert.deepEqual(offeredTo(first).map((o) => o.name), ['Anna']);
    assert.deepEqual(offeredTo(second).map((o) => o.name), ['Mariam']);
  });

  it('takes the offer back when the dispatcher assigns or the client cancels', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const mariam = await cleaner('Mariam', { km: 3 });
    const client = await signUp('Lilit');
    const id = await order(client);
    const [offer] = await offers(anna.token);
    assignCleaner(db, id, mariam.id);
    const late = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
    assert.deepEqual([late.status, late.json.error], [409, 'offer_gone']);

    // Mariam finishes at 13:00 at the same square, so for the 15:00 job she is closer than Anna's home.
    const other = await order(client, '15:00');
    assert.equal((await offers(mariam.token)).length, 1);
    await call('POST', `/orders/${other}/cancel`, client);
    assert.deepEqual(await offers(mariam.token), []);
  });

  it('refuses an answer after the time is up', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit');
    await order(client);
    const [offer] = await offers(anna.token);
    db.prepare('UPDATE job_offers SET expires_at = ?').run(Date.now() - 1);
    const res = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
    assert.deepEqual([res.status, res.json.error], [409, 'offer_expired']);
  });

  it('asks nobody for an order without a map pin', async () => {
    await cleaner('Anna', { km: 1 });
    const client = await signUp('Lilit');
    const id = await order(client, '10:00', null);
    assert.deepEqual(offeredTo(id), []);
    assert.deepEqual(db.prepare('SELECT dispatch_round FROM orders WHERE id = ?').get(id), { dispatch_round: 0 });
  });

  it('takes open offers back when the cleaner goes off duty or is deactivated, and passes them on', async () => {
    const anna = await cleaner('Anna', { km: 1 });
    const mariam = await cleaner('Mariam', { km: 3 });
    const client = await signUp('Lilit');
    const id = await order(client);
    const [offer] = await offers(anna.token);
    await call('PUT', '/cleaner/duty', anna.token, { onDuty: false });
    assert.deepEqual(await offers(anna.token), []);
    const late = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
    assert.equal(late.status, 409);
    assert.equal((await offers(mariam.token)).length, 1);

    // Deactivated in the panel: the same.
    await ensureBootstrapAdmin(db, 'pw');
    const { post } = await signedIn(app);
    await post(`/admin/cleaners/${mariam.id}/active`, { active: '0' });
    assert.deepEqual(await offers(mariam.token), []);
    assert.deepEqual(offeredTo(id).map((o) => o.status), ['withdrawn', 'withdrawn']);
  });

  describe('while an offer is open', () => {
    /** Anna (nearest) holds the offer, Mariam is next. */
    async function setup() {
      const anna = await cleaner('Anna', { km: 1 });
      const mariam = await cleaner('Mariam', { km: 3 });
      const client = await signUp('Lilit');
      const id = await order(client);
      assert.equal((await offers(anna.token)).length, 1);
      return { anna, mariam, client, id };
    }
    const ended = (id: number) =>
      (db.prepare('SELECT dispatch_ended FROM orders WHERE id = ?').get(id) as { dispatch_ended: string | null }).dispatch_ended;

    it('passes the order on when she goes off duty, and refuses her late answer', async () => {
      const { anna, mariam, id } = await setup();
      const [offer] = await offers(anna.token);
      await call('PUT', '/cleaner/duty', anna.token, { onDuty: false });
      assert.deepEqual(await offers(anna.token), []);
      assert.equal((await offers(mariam.token)).length, 1);
      const res = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
      assert.deepEqual([res.status, res.json.error], [409, 'offer_gone']);
      assert.deepEqual(offeredTo(id).map((o) => o.status), ['withdrawn', 'pending']);
    });

    it('passes the order on when she is switched off, rejected, deletes her account or loses her free time', async () => {
      const { anna, mariam, id, client: first } = await setup();
      // Switched off by the dispatcher.
      db.prepare('UPDATE cleaners SET active = 0 WHERE id = ?').run(anna.id);
      expireOffers(db);
      assert.deepEqual(offeredTo(id).map((o) => o.name), ['Anna', 'Mariam']);
      // Mariam's free period is removed.
      const period = db.prepare('SELECT id FROM cleaner_periods WHERE cleaner_id = ?').get(mariam.id) as { id: number };
      const removed = await call('DELETE', `/cleaner/periods/${period.id}`, mariam.token);
      assert.equal(removed.status, 200);
      assert.deepEqual(await offers(mariam.token), []);
      // Nobody is left: the round ends.
      assert.ok(ended(id));
      assert.deepEqual(offeredTo(id).map((o) => o.status), ['withdrawn', 'withdrawn']);

      // Deleted and rejected accounts.
      await call('POST', `/orders/${id}/cancel`, first);
      const lusine = await cleaner('Lusine', { km: 2 });
      const client = first;
      const other = await order(client, '12:00');
      assert.equal((await offers(lusine.token)).length, 1);
      assert.equal((await call('DELETE', '/auth/account', lusine.token)).status, 204);
      assert.equal(offeredTo(other).at(-1)!.status, 'withdrawn');
      const sara = await cleaner('Sara', { km: 2 });
      await call('POST', `/orders/${other}/cancel`, client);
      const third = await order(client, '14:00');
      assert.equal((await offers(sara.token)).length, 1);
      db.prepare("UPDATE cleaners SET status = 'rejected', active = 0 WHERE id = ?").run(sara.id);
      expireOffers(db);
      assert.equal(offeredTo(third).at(-1)!.status, 'withdrawn');
    });

    it('refuses her answer when the client moves or cancels the order', async () => {
      const { anna, mariam, client, id } = await setup();
      const [offer] = await offers(anna.token);
      const moved = await call('POST', `/orders/${id}/reschedule`, client, { scheduledAt: slotToISO(tomorrow, '15:00') });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
      const old = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
      assert.deepEqual([old.status, old.json.error], [409, 'offer_gone']);
      // The moved order is offered again, from the nearest.
      const [again] = await offers(anna.token);
      assert.notEqual(again.offerId, offer.offerId);
      await call('POST', `/orders/${id}/cancel`, client);
      const cancelled = await call('POST', `/cleaner/offers/${again.offerId}/accept`, anna.token);
      assert.deepEqual([cancelled.status, cancelled.json.error], [409, 'offer_gone']);
      assert.equal((db.prepare('SELECT status FROM orders WHERE id = ?').get(id) as { status: string }).status, 'cancelled');
      assert.deepEqual(await offers(mariam.token), []);
    });

    it('gives the job to only one of two cleaners who accept, and keeps one open offer per order', async () => {
      const { anna, mariam, id } = await setup();
      const [offer] = await offers(anna.token);
      // A second open offer, as a race would leave.
      db.prepare(
        'INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at) VALUES (?, ?, 1, 3, 3, ?, ?)',
      ).run(id, mariam.id, Date.now(), Date.now() + 60_000);
      const [second] = await offers(mariam.token);
      const a = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
      const m = await call('POST', `/cleaner/offers/${second.offerId}/accept`, mariam.token);
      assert.equal(a.status, 200);
      assert.deepEqual([m.status, m.json.error], [409, 'offer_gone']);
      assert.equal((db.prepare('SELECT cleaner_id FROM orders WHERE id = ?').get(id) as { cleaner_id: number }).cleaner_id, anna.id);
      const twice = await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token);
      assert.equal(twice.status, 409);
      assert.equal(offerNext(db, id), null);
    });

    it('does not ask the same cleaner twice in a round', async () => {
      const { anna, id } = await setup();
      const [offer] = await offers(anna.token);
      await call('POST', `/cleaner/offers/${offer.offerId}/decline`, anna.token);
      assert.equal(offerNext(db, id), null);
      assert.equal(offeredTo(id).filter((o) => o.name === 'Anna').length, 1);
    });

    it('tells the dispatcher and the client when the offers have run out', async () => {
      const { anna, mariam, client, id } = await setup();
      const status = async () => (await call('GET', `/orders/${id}`, client)).json.searchingManually;
      assert.equal(await status(), false);
      const { get } = await signedIn(app);
      const orders = async () => (await get('/admin')).text();
      assert.ok(!(await orders()).includes('need a dispatcher'));
      for (const c of [anna, mariam]) {
        const [o] = await offers(c.token);
        await call('POST', `/cleaner/offers/${o.offerId}/decline`, c.token);
      }
      assert.equal(await status(), true);
      const html = await orders();
      assert.ok(html.includes('1 order needs a dispatcher'));
      assert.ok(html.includes(`/admin/orders/${id}`));
      // Assigning by hand clears it.
      assignCleaner(db, id, anna.id);
      assert.equal(await status(), false);
      assert.ok(!(await orders()).includes('need a dispatcher'));
    });

    it("sends the order back to dispatch when the assigned cleaner can't come", async () => {
      const { anna, mariam, client, id } = await setup();
      const [offer] = await offers(anna.token);
      assert.equal((await call('POST', `/cleaner/offers/${offer.offerId}/accept`, anna.token)).status, 200);
      const jobs = async () => (await call('GET', '/cleaner/jobs', anna.token)).json.jobs as { id: number }[];
      assert.equal((await jobs()).length, 1);

      const res = await call('POST', `/cleaner/jobs/${id}/answer`, anna.token, { answer: 'declined' });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      // Back to searching, no longer hers, offered to Mariam but not to Anna again.
      const row = db.prepare('SELECT status, cleaner_id, dispatch_round FROM orders WHERE id = ?').get(id);
      assert.deepEqual(row, { status: 'searching', cleaner_id: null, dispatch_round: 2 });
      assert.deepEqual(await jobs(), []);
      assert.equal((await offers(mariam.token)).length, 1);
      assert.deepEqual(await offers(anna.token), []);
      assert.equal((await call('GET', `/orders/${id}`, client)).json.status, 'searching');

      // The dispatcher sees it flagged, and the history says why.
      const { get } = await signedIn(app);
      const html = await (await get('/admin')).text();
      assert.ok(html.includes('1 order needs a dispatcher') && /the cleaner can(&#39;|')t come/.test(html));
      assert.ok((await (await get(`/admin/orders/${id}`)).text()).includes('Anna can'));

      // Nobody else takes it: she is never asked again, the round ends, the dispatcher assigns by hand.
      const [m] = await offers(mariam.token);
      await call('POST', `/cleaner/offers/${m.offerId}/decline`, mariam.token);
      assert.deepEqual(offeredTo(id).filter((o) => o.name === 'Anna').map((o) => o.status), ['accepted', 'declined']);
      assert.ok(ended(id));
      assignCleaner(db, id, mariam.id);
      assert.ok(!(await (await get('/admin')).text()).includes('need a dispatcher'));
    });

    it('picks up a round a restart left without an open offer', async () => {
      const { anna, id } = await setup();
      // The server stopped after the round began but before the first offer.
      db.prepare('DELETE FROM job_offers').run();
      assert.deepEqual(await offers(anna.token), []);
      expireOffers(db);
      assert.equal((await offers(anna.token)).length, 1);
      // An offer left open across a restart expires normally and goes on to the next cleaner.
      assert.equal(expireOffers(db, Date.now() + OFFER_MS.scheduled + 1), 1);
      assert.deepEqual(offeredTo(id).map((o) => o.status), ['expired', 'pending']);
    });
  });
});
