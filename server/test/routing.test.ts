import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { scheduler } from '../src/scheduler';
import { approveApplication } from '../src/services/cleanerSelf';
import { assignCleaner, listApplications } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import {
  BREAKER_FAILURES,
  ETA_EVERY_MS,
  MAX_CALLS_PER_MINUTE,
  type RouteResult,
  type RoutingTransport,
  refreshEta,
  refreshEtas,
  routingIdle,
  setRoutingTransport,
  yandexTransport,
} from '../src/services/routing';
import type { Location } from '../../shared/districts';

/** Records every call; answers with `result`, or fails while `failing`. */
class FakeRouting implements RoutingTransport {
  calls: { from: Location; to: Location }[] = [];
  failing = false;
  result: RouteResult = { durationSec: 421, distanceM: 6300 };
  drive = async (from: Location, to: Location) => {
    this.calls.push({ from, to });
    if (this.failing) throw new Error('Yandex routing: HTTP 500');
    return this.result;
  };
}

const HOME = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const SPOT = { lat: 40.2261, lng: 44.5136 };

let db: DB;
let routing: FakeRouting;
let app: ReturnType<typeof createApp>;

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

async function signUp(phone: string, name: string) {
  const res = await call('POST', '/auth/password/register', null, { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  return res.json.token as string;
}

async function cleaner(phone: string, name: string) {
  const token = await signUp(phone, name);
  await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about: '' });
  for (const kind of ['selfie', 'id_front', 'kit']) {
    const form = new FormData();
    form.append('photo', new File([new Uint8Array([1])], 'p.jpg', { type: 'image/jpeg' }));
    await call('PUT', `/cleaner/documents/${kind}`, token, form);
  }
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db).find((a) => a.name === name)!.id;
  approveApplication(db, id);
  return { token, id };
}

/** An assigned order with a pin; returns who and which. */
async function assigned() {
  const client = await signUp('091000001', 'Lilit');
  const anna = await cleaner('091000002', 'Anna');
  const body = { address: 'Abovyan 1', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '', location: SPOT };
  const id = (await call('POST', '/orders', client, body)).json.id as number;
  assignCleaner(db, id, anna.id);
  return { client, anna, id };
}

const goOnTheWay = async (anna: { token: string }, id: number) => {
  await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
  await routingIdle(db);
};
const eta = async (client: string, id: number) => (await call('GET', `/orders/${id}`, client)).json.eta;

beforeEach(() => {
  db = openDb(':memory:');
  routing = new FakeRouting();
  app = createApp(db, { routing, photos: memoryPhotoStorage() });
});

describe('arrival time from Yandex', () => {
  it('is computed right after she taps On my way, from her home pin, and shown to the client', async () => {
    const { client, anna, id } = await assigned();
    assert.equal(await eta(client, id), null);
    await goOnTheWay(anna, id);
    assert.equal(routing.calls.length, 1);
    assert.deepEqual(routing.calls[0].from, HOME.location);
    assert.deepEqual(routing.calls[0].to, SPOT);
    const got = await eta(client, id);
    assert.equal(got.minutes, 8); // 421 s rounded up
    assert.equal(got.distanceM, 6300);
    assert.equal(got.source, 'yandex');
    assert.ok(Math.abs(Date.now() - new Date(got.updatedAt).getTime()) < 5000);
    assert.deepEqual(
      db.prepare('SELECT eta_origin AS o FROM orders WHERE id = ?').get(id),
      { o: 'home' },
    );
  });

  it('uses her phone position once she has reported one, at the next refresh', async () => {
    const { client, anna, id } = await assigned();
    await goOnTheWay(anna, id);
    const at = { lat: 40.21, lng: 44.5 };
    await call('POST', '/cleaner/position', anna.token, at);
    const later = Date.now() + 5 * 60_000;
    await refreshEtas(db, later);
    assert.equal(routing.calls.length, 2);
    assert.deepEqual(routing.calls[1].from, at);
    assert.equal((await eta(client, id)).updatedAt, new Date(later).toISOString());
    assert.deepEqual(db.prepare('SELECT eta_origin AS o FROM orders WHERE id = ?').get(id), { o: 'position' });
  });

  it('does not make the status change wait for Yandex', async () => {
    const { anna, id } = await assigned();
    let release!: () => void;
    routing.drive = () => new Promise((resolve) => (release = () => resolve({ durationSec: 60, distanceM: 500 })));
    setRoutingTransport(db, routing);
    const res = await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    assert.equal(res.status, 200);
    assert.equal(res.json.job.status, 'on_the_way');
    release();
    await routingIdle(db);
    assert.equal((db.prepare('SELECT eta_minutes AS m FROM orders WHERE id = ?').get(id) as { m: number }).m, 1);
  });

  it('falls back to the straight-line estimate when Yandex fails, and the status change still works', async () => {
    routing.failing = true;
    const { client, anna, id } = await assigned();
    await goOnTheWay(anna, id);
    const got = await eta(client, id);
    assert.equal(got.source, 'estimate');
    // 5 km x 1.4 at 25 km/h is 17 minutes.
    assert.equal(got.minutes, 17);
    assert.equal((await call('GET', `/orders/${id}`, client)).json.status, 'on_the_way');
  });

  it('does nothing without a transport (no key): no stored time, the old estimate stays', async () => {
    app = createApp(db, { photos: memoryPhotoStorage() });
    const { client, anna, id } = await assigned();
    await goOnTheWay(anna, id);
    const order = (await call('GET', `/orders/${id}`, client)).json;
    assert.equal(order.eta, null);
    assert.equal(order.cleanerEstimate.basis, 'home');
  });

  it('asks Yandex at most once per order per 5 minutes', async () => {
    const { anna, id } = await assigned();
    await goOnTheWay(anna, id);
    const t = Date.now();
    await refreshEtas(db, t + 60_000);
    await refreshEta(db, id, t + 2 * 60_000);
    await refreshEtas(db, t + 4 * 60_000);
    assert.equal(routing.calls.length, 1);
    await refreshEtas(db, t + ETA_EVERY_MS + 1000);
    assert.equal(routing.calls.length, 2);
    // Two refreshes at once make one call.
    const later = t + 20 * 60_000;
    await Promise.all([refreshEta(db, id, later), refreshEta(db, id, later)]);
    assert.equal(routing.calls.length, 3);
  });

  it("is recomputed in the scheduler's tick while on the way, and forgotten afterwards", async () => {
    const { client, anna, id } = await assigned();
    await goOnTheWay(anna, id);
    routing.result = { durationSec: 125, distanceM: 900 };
    const tick = scheduler({ db, notifier: { name: 'test', send: async () => {} }, photos: memoryPhotoStorage() });
    await tick(Date.now() + 5 * 60_000);
    const got = await eta(client, id);
    assert.deepEqual([got.minutes, got.distanceM], [3, 900]);

    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'in_progress' });
    assert.equal(await eta(client, id), null);
    assert.deepEqual(
      db.prepare('SELECT eta_minutes, eta_distance_m, eta_source, eta_at, eta_origin, eta_origin_lat FROM orders WHERE id = ?').get(id),
      { eta_minutes: null, eta_distance_m: null, eta_source: null, eta_at: null, eta_origin: null, eta_origin_lat: null },
    );
    // Not on the way any more: the tick leaves it alone.
    const calls = routing.calls.length;
    await tick(Date.now() + 15 * 60_000);
    assert.equal(routing.calls.length, calls);
  });

  it('is picked up after a restart: nothing stored yet gets computed at the first tick, a stored one is kept', async () => {
    const { client, anna, id } = await assigned();
    routing.failing = true;
    // The server died before the first computation finished: no arrival time yet.
    setRoutingTransport(db, null);
    await call('POST', `/cleaner/jobs/${id}/status`, anna.token, { to: 'on_the_way' });
    assert.equal(await eta(client, id), null);

    routing.failing = false;
    const t = Date.now();
    setRoutingTransport(db, routing); // the new process
    await refreshEtas(db, t);
    assert.equal((await eta(client, id)).source, 'yandex');
    assert.equal(routing.calls.length, 1);

    // Another restart a minute later: the stored time is still fresh, so no second call.
    setRoutingTransport(db, routing);
    await refreshEtas(db, t + 60_000);
    assert.equal(routing.calls.length, 1);
  });

  it('stops calling Yandex after repeated failures (circuit breaker) and caps calls per minute', async () => {
    const { anna, id } = await assigned();
    await goOnTheWay(anna, id);
    routing.failing = true;
    let t = Date.now();
    for (let i = 0; i < BREAKER_FAILURES + 1; i++) {
      t += ETA_EVERY_MS + 1000;
      await refreshEta(db, id, t);
    }
    // 1 successful first call + BREAKER_FAILURES failures, then the pause.
    assert.equal(routing.calls.length, 1 + BREAKER_FAILURES);

    setRoutingTransport(db, routing);
    routing.failing = false;
    routing.calls = [];
    for (let i = 0; i < MAX_CALLS_PER_MINUTE + 5; i++) {
      db.prepare('UPDATE orders SET eta_at = NULL WHERE id = ?').run(id);
      await refreshEta(db, id, t + 10 * 60_000);
    }
    assert.equal(routing.calls.length, MAX_CALLS_PER_MINUTE);
  });
});

describe('the Yandex transport', () => {
  const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

  it('sends only coordinates, latitude first, and reads duration and distance', async () => {
    let seen!: URL;
    const transport = yandexTransport({
      apiKey: 'KEY123',
      fetch: async (url) => {
        seen = new URL(String(url));
        return new Response(JSON.stringify({ rows: [{ elements: [{ status: 'OK', distance: { value: 6300 }, duration: { value: 421 } }] }] }));
      },
    });
    assert.deepEqual(await transport.drive({ lat: 40.1, lng: 44.4 }, { lat: 40.2, lng: 44.5 }), { durationSec: 421, distanceM: 6300 });
    assert.equal(seen.origin + seen.pathname, 'https://api.routing.yandex.net/v2/distancematrix');
    assert.equal(seen.searchParams.get('origins'), '40.1,44.4');
    assert.equal(seen.searchParams.get('destinations'), '40.2,44.5');
    assert.equal(seen.searchParams.get('mode'), 'driving');
    assert.equal(seen.searchParams.get('apikey'), 'KEY123');
  });

  it('fails without leaking the key on an HTTP error, an unusable answer or a network error', async () => {
    const from = { lat: 40.1, lng: 44.4 };
    for (const fetch of [
      answer({ errors: ['bad'] }, 401),
      answer({ rows: [{ elements: [{ status: 'FAIL' }] }] }),
      async () => {
        throw new TypeError('fetch failed https://api.routing.yandex.net/?apikey=KEY123');
      },
    ]) {
      await assert.rejects(yandexTransport({ apiKey: 'KEY123', fetch }).drive(from, from), (err: Error) => !err.message.includes('KEY123'));
    }
  });
});
