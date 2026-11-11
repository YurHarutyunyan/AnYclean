import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { approveApplication, rejectApplication } from '../src/services/cleanerSelf';
import { assignCleaner, listApplications } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';
import { imageFile } from './images';

/** Records what was sent; every ticket is ok. */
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

/** A cleaner's work photo for her job (the finish needs an 'after' one). */
async function upload(token: string, orderId: number, kind: 'before' | 'after') {
  const form = new FormData();
  form.set('photo', imageFile());
  return call('PUT', `/cleaner/jobs/${orderId}/photos/${kind}`, token, form);
}

async function signUp(phone: string, name: string, pushToken?: string) {
  const res = await call('POST', '/auth/password/register', null, { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  const token = res.json.token as string;
  if (pushToken) await call('POST', '/push/tokens', token, { token: pushToken, language: 'en' });
  return token;
}

/** Signs up, applies, sends the verification photos and gets approved; returns her token and cleaner id. */
async function cleaner(phone: string, name: string, pushToken?: string) {
  const token = await signUp(phone, name, pushToken);
  await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about: '' });
  for (const kind of ['selfie', 'id_front', 'kit']) {
    const form = new FormData();
    form.append('photo', imageFile());
    await call('PUT', `/cleaner/documents/${kind}`, token, form);
  }
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db).find((a) => a.name === name)!.id;
  approveApplication(db, id);
  return { token, id };
}

const order = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: 'Door 412' };

const titles = (to: string) => push.sent.filter((m) => m.to === to).map((m) => m.title);

const HOME = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const CLIENT_PHONE = 'ExpoPushToken[client]';
const CLEANER_PHONE = 'ExpoPushToken[cleaner]';

beforeEach(() => {
  db = openDb(':memory:');
  push = new FakePush();
  app = createApp(db, { push, photos: memoryPhotoStorage() });
});

describe("a cleaner's jobs in the app", () => {
  it('confirms, goes, starts and finishes a job; the client hears each step', async () => {
    const client = await signUp('091000001', 'Lilit', CLIENT_PHONE);
    const anna = await cleaner('091000002', 'Anna', CLEANER_PHONE);
    const created = await call('POST', '/orders', client, order);
    const orderId = created.json.id as number;
    assignCleaner(db, orderId, anna.id);

    const [job] = (await call('GET', '/cleaner/jobs', anna.token)).json.jobs;
    assert.equal(job.id, orderId);
    assert.equal(job.confirmation, 'pending');
    assert.equal(job.cashToCollect, created.json.total);
    assert.equal(job.total, created.json.total);
    // Not the client's name, phone or notes.
    assert.equal(JSON.stringify(job).includes('Lilit'), false);
    assert.equal(JSON.stringify(job).includes('Door'), false);

    const confirmed = await call('POST', `/cleaner/jobs/${orderId}/answer`, anna.token, { answer: 'confirmed' });
    assert.equal(confirmed.json.job.confirmation, 'confirmed');
    for (const to of ['on_the_way', 'in_progress', 'done']) {
      if (to === 'done') await upload(anna.token, orderId, 'after');
      const res = await call('POST', `/cleaner/jobs/${orderId}/status`, anna.token, { to });
      assert.equal(res.json.job.status, to);
    }
    const done = (await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0];
    assert.ok(done.startedAt && done.finishedAt);
    const again = await call('POST', `/cleaner/jobs/${orderId}/status`, anna.token, { to: 'done' });
    assert.deepEqual([again.status, again.json.error], [409, 'invalid_transition']);

    // The client's order follows, and the panel history says the cleaner did it.
    assert.equal((await call('GET', `/orders/${orderId}`, client)).json.status, 'done');
    const kinds = db.prepare('SELECT kind FROM order_events WHERE order_id = ? AND status = ?').all(orderId, 'done');
    assert.deepEqual(kinds, [{ kind: 'by_cleaner' }]);

    await pushIdle(db);
    assert.deepEqual(titles(CLEANER_PHONE), ['Welcome to AnYclean', 'New job']);
    assert.deepEqual(titles(CLIENT_PHONE), ['Cleaner assigned', 'Your cleaner is on the way', 'Cleaning has started', 'Please check the result']);
    assert.equal(push.sent.find((m) => m.to === CLEANER_PHONE && m.title === 'New job')!.data.url, '/cleaner');
  });

  it("sends the order back to searching when she can't come, and she is not told about it again", async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna', CLEANER_PHONE);
    const first = (await call('POST', '/orders', client, order)).json.id as number;
    assignCleaner(db, first, anna.id);
    const answered = await call('POST', `/cleaner/jobs/${first}/answer`, anna.token, { answer: 'declined' });
    assert.equal(answered.status, 200);
    const moved = await call('POST', `/cleaner/jobs/${first}/status`, anna.token, { to: 'on_the_way' });
    assert.deepEqual([moved.status, moved.json.error], [404, 'not_found']);
    assert.equal((await call('GET', `/orders/${first}`, client)).json.status, 'searching');
    await call('POST', `/orders/${first}/cancel`, client);
    await pushIdle(db);
    assert.deepEqual(titles(CLEANER_PHONE), ['Welcome to AnYclean', 'New job']);
  });

  it('hears when the dispatcher gives her job to someone else', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna', CLEANER_PHONE);
    const mariam = await cleaner('091000003', 'Mariam');
    const id = (await call('POST', '/orders', client, order)).json.id as number;
    assignCleaner(db, id, anna.id);
    assignCleaner(db, id, mariam.id);
    await pushIdle(db);
    assert.deepEqual(titles(CLEANER_PHONE), ['Welcome to AnYclean', 'New job', 'Job taken off your list']);
  });

  it("going on the way confirms the job", async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const id = (await call('POST', '/orders', client, order)).json.id as number;
    assignCleaner(db, id, anna.id);
    const res = await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    assert.equal(res.json.job.confirmation, 'confirmed');
  });

  it("won't let her set off many hours before the booked time", async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const id = (await call('POST', '/orders', client, order)).json.id as number;
    assignCleaner(db, id, anna.id);
    const go = () => call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    const at = (hours: number) =>
      db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(new Date(Date.now() + hours * 3_600_000).toISOString(), id);

    at(26);
    const early = await go();
    assert.deepEqual([early.status, early.json.error], [409, 'too_early']);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.status, 'assigned');
    at(2); // within the window (also late jobs, as the time has passed)
    assert.equal((await go()).json.job.status, 'on_the_way');
  });

  it("keeps other cleaners' jobs and non-cleaners out", async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const mariam = await cleaner('091000003', 'Mariam');
    const id = (await call('POST', '/orders', client, order)).json.id as number;
    assignCleaner(db, id, anna.id);
    assert.deepEqual((await call('GET', '/cleaner/jobs', mariam.token)).json.jobs, []);
    const theirs = await call('POST', `/cleaner/jobs/${id}/status`, mariam.token, { to: 'on_the_way' });
    assert.equal(theirs.status, 404);
    assert.equal((await call('GET', '/cleaner/jobs', client)).json.error, 'not_cleaner');
  });

  it('tells an applicant about a rejection', async () => {
    const token = await signUp('091000002', 'Anna', CLEANER_PHONE);
    await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about: '' });
    const form = new FormData();
    for (const kind of ['selfie', 'id_front']) {
      form.set('photo', imageFile());
      await call('PUT', `/cleaner/documents/${kind}`, token, form);
    }
    await call('POST', '/cleaner/submit', token, {});
    rejectApplication(db, listApplications(db)[0].id);
    await pushIdle(db);
    assert.deepEqual(titles(CLEANER_PHONE), ['About your application']);
  });
});

describe("the cleaner's position on the way", () => {
  const position = (token: string, lat: number, lng: number) => call('POST', '/cleaner/position', token, { lat, lng });

  it('shows the client where she is and when she will arrive, only while on the way', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const at = { lat: 40.1811, lng: 44.5136 };
    const id = (await call('POST', '/orders', client, { ...order, location: at, district: 'kentron' })).json.id as number;
    assignCleaner(db, id, anna.id);

    // Not on the way yet: the phone is told to stop sending.
    assert.deepEqual((await position(anna.token, 40.2, 44.5)).json, { error: 'not_on_the_way' });
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    assert.equal((await call('GET', `/orders/${id}`, client)).json.cleanerOnTheWay, null);

    // About 5 km north of the address.
    assert.deepEqual((await position(anna.token, at.lat + 0.045, at.lng)).json, { orderId: id });
    const seen = (await call('GET', `/orders/${id}`, client)).json.cleanerOnTheWay;
    assert.deepEqual(seen.location, { lat: at.lat + 0.045, lng: at.lng });
    assert.equal(seen.distanceKm, 5);
    // 5 km × 1.4 at 25 km/h ≈ 17 minutes.
    assert.equal(seen.etaMinutes, 17);

    // Started: the position is forgotten and no longer accepted.
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'in_progress' });
    assert.equal((await call('GET', `/orders/${id}`, client)).json.cleanerOnTheWay, null);
    assert.deepEqual(db.prepare('SELECT cleaner_lat FROM orders WHERE id = ?').get(id), { cleaner_lat: null });
    assert.equal((await position(anna.token, 40.2, 44.5)).status, 409);
  });

  it('refuses a position outside Armenia', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const id = (await call('POST', '/orders', client, { ...order, location: { lat: 40.18, lng: 44.51 } })).json.id as number;
    assignCleaner(db, id, anna.id);
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    assert.equal((await position(anna.token, 48.85, 2.35)).json.error, 'invalid_location');
  });

  it('a fresh position is not flagged stale and has no estimate', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const id = (await call('POST', '/orders', client, { ...order, location: { lat: 40.18, lng: 44.51 } })).json.id as number;
    assignCleaner(db, id, anna.id);
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    await position(anna.token, 40.2, 44.5);
    const got = (await call('GET', `/orders/${id}`, client)).json;
    assert.equal(got.cleanerOnTheWay.stale, false);
    assert.equal(got.cleanerOnTheWay.positionAt, got.cleanerOnTheWay.updatedAt);
    assert.equal(got.cleanerEstimate, null);
  });

  it('keeps the last position, flagged stale, after her phone stops reporting', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const id = (await call('POST', '/orders', client, { ...order, location: { lat: 40.18, lng: 44.51 } })).json.id as number;
    assignCleaner(db, id, anna.id);
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    await position(anna.token, 40.2, 44.5);
    const at = Date.now() - 16 * 60_000;
    db.prepare('UPDATE orders SET cleaner_position_at = ?').run(at);
    const got = (await call('GET', `/orders/${id}`, client)).json;
    assert.equal(got.cleanerOnTheWay.stale, true);
    assert.deepEqual(got.cleanerOnTheWay.location, { lat: 40.2, lng: 44.5 });
    assert.equal(got.cleanerOnTheWay.updatedAt, new Date(at).toISOString());
    assert.ok(got.cleanerOnTheWay.etaMinutes > 0);
    assert.equal(got.cleanerEstimate, null);
    // It is forgotten once the job moves on.
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'in_progress' });
    const after = (await call('GET', `/orders/${id}`, client)).json;
    assert.equal(after.cleanerOnTheWay, null);
    assert.equal(after.cleanerEstimate, null);
  });

  it('estimates from her home pin when her phone never reported, else from the booked time', async () => {
    const client = await signUp('091000001', 'Lilit');
    const anna = await cleaner('091000002', 'Anna');
    const spot = { lat: HOME.location.lat + 0.045, lng: HOME.location.lng };
    const scheduledAt = new Date(Date.now() + 3600_000).toISOString();
    const id = (await call('POST', '/orders', client, { ...order, location: spot })).json.id as number;
    db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(scheduledAt, id);
    assignCleaner(db, id, anna.id);
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    const got = (await call('GET', `/orders/${id}`, client)).json;
    assert.equal(got.cleanerOnTheWay, null);
    assert.equal(got.cleanerEstimate.basis, 'home');
    assert.equal(got.cleanerEstimate.distanceKm, 5);
    assert.equal(got.cleanerEstimate.etaMinutes, 17);
    assert.equal(got.cleanerEstimate.expectedAt, scheduledAt);
    // The exact home pin is not given away.
    assert.deepEqual(got.cleanerEstimate.start, { lat: 40.18, lng: 44.51 });

    // Without a home pin: only the booked time.
    db.prepare('UPDATE cleaners SET home_lat = NULL, home_lng = NULL WHERE id = ?').run(anna.id);
    const noHome = (await call('GET', `/orders/${id}`, client)).json.cleanerEstimate;
    assert.equal(noHome.basis, 'schedule');
    assert.equal(noHome.start, null);
    assert.equal(noHome.expectedAt, scheduledAt);
    // An as-soon-as-possible order has nothing to say.
    db.prepare('UPDATE orders SET scheduled_at = NULL WHERE id = ?').run(id);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.cleanerEstimate.basis, 'none');
  });
});
