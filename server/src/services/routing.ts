// The cleaner's arrival time while she is on her way. When she taps "On my way" the server asks Yandex's Distance
// Matrix API for the driving time (with traffic) from where she is to the address, stores it on the order, and asks
// again every 5 minutes (scheduler) while the order stays on the way. Only coordinates leave the server.
// Without YANDEX_ROUTING_API_KEY, or when Yandex fails, nothing breaks: the client keeps the straight-line estimate
// (`shared/geo.ts`). The transport is injectable: tests use a fake. Docs: docs/yandex-routing.md.
import type { Location } from '../../../shared/districts';
import { distanceKm, etaMinutes } from '../../../shared/geo';
import type { DB } from '../db';

export type RouteResult = { durationSec: number; distanceM: number };

export type RoutingTransport = {
  /** Driving time and length from `from` to `to`, traffic included. Throws on any failure. */
  drive: (from: Location, to: Location) => Promise<RouteResult>;
};

const DISTANCE_MATRIX = 'https://api.routing.yandex.net/v2/distancematrix';
/** Yandex gets this long to answer. */
export const ROUTING_TIMEOUT_MS = 8000;

type MatrixResponse = {
  rows?: { elements?: { status?: string; distance?: { value?: number }; duration?: { value?: number } }[] }[];
};

/**
 * Yandex Distance Matrix, one origin and one destination. Points are "latitude,longitude"; the default mode is
 * driving and, without `departure_time`, traffic is forecast for the moment of the request. Errors never carry the
 * URL (it contains the key).
 */
export function yandexTransport({
  apiKey,
  fetch: doFetch = globalThis.fetch,
  timeoutMs = ROUTING_TIMEOUT_MS,
}: { apiKey: string; fetch?: typeof globalThis.fetch; timeoutMs?: number }): RoutingTransport {
  const point = (p: Location) => `${p.lat},${p.lng}`;
  return {
    async drive(from, to) {
      const url = new URL(DISTANCE_MATRIX);
      url.searchParams.set('origins', point(from));
      url.searchParams.set('destinations', point(to));
      url.searchParams.set('mode', 'driving');
      url.searchParams.set('apikey', apiKey);
      let res: Response;
      try {
        res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        throw new Error(`Yandex routing: request failed (${(err as Error).name})`);
      }
      if (!res.ok) throw new Error(`Yandex routing: HTTP ${res.status}`);
      const element = ((await res.json()) as MatrixResponse).rows?.[0]?.elements?.[0];
      const durationSec = element?.duration?.value;
      const distanceM = element?.distance?.value;
      if (element?.status !== 'OK' || typeof durationSec !== 'number' || typeof distanceM !== 'number') {
        throw new Error(`Yandex routing: no route (${element?.status ?? 'no element'})`);
      }
      return { durationSec, distanceM };
    },
  };
}

/** The most Yandex calls the server makes in a minute, over all orders. */
export const MAX_CALLS_PER_MINUTE = 30;
/** After this many failures in a row Yandex is left alone for BREAKER_PAUSE_MS. */
export const BREAKER_FAILURES = 5;
export const BREAKER_PAUSE_MS = 5 * 60_000;
/** One order's arrival time is recomputed at most this often (15 s under 5 minutes, so scheduler jitter can't skip a tick). */
export const ETA_EVERY_MS = 5 * 60_000 - 15_000;

type Routing = {
  transport: RoutingTransport;
  /** Calls started in the last minute (ms timestamps), failures in a row, when the breaker lets calls through again. */
  calls: number[];
  failures: number;
  pausedUntil: number;
  /** A failure was already logged, until the next success. */
  warned: boolean;
  /** Orders being computed right now, and the running computations (tests wait for them). */
  busy: Set<number>;
  pending: Set<Promise<void>>;
};

/** The routing per database, set by createApp; none means arrival times come only from the straight-line estimate. */
const routings = new WeakMap<DB, Routing>();

export function setRoutingTransport(db: DB, transport: RoutingTransport | null) {
  if (transport) {
    routings.set(db, { transport, calls: [], failures: 0, pausedUntil: 0, warned: false, busy: new Set(), pending: new Set() });
  } else routings.delete(db);
}

/** Resolves when no arrival time is being computed (for tests). */
export async function routingIdle(db: DB) {
  const r = routings.get(db);
  while (r && r.pending.size) await Promise.all([...r.pending]);
}

/** One call to Yandex, within the per-minute cap and the breaker; null on any failure (logged once until it recovers). */
async function ask(r: Routing, from: Location, to: Location, now: number): Promise<RouteResult | null> {
  if (now < r.pausedUntil) return null;
  r.calls = r.calls.filter((t) => now - t < 60_000);
  if (r.calls.length >= MAX_CALLS_PER_MINUTE) return null;
  r.calls.push(now);
  try {
    const result = await r.transport.drive(from, to);
    r.failures = 0;
    r.warned = false;
    return result;
  } catch (err) {
    r.failures++;
    if (r.failures >= BREAKER_FAILURES) r.pausedUntil = now + BREAKER_PAUSE_MS;
    if (!r.warned) {
      r.warned = true;
      console.warn(`Arrival times fall back to the straight-line estimate: ${(err as Error).message}`);
    }
    return null;
  }
}

type EtaRow = {
  status: string;
  latitude: number | null;
  longitude: number | null;
  cleaner_lat: number | null;
  cleaner_lng: number | null;
  cleaner_position_at: number | null;
  eta_at: number | null;
  home_lat: number | null;
  home_lng: number | null;
};

/** Where she starts from: her phone's latest position (however old), else her home pin. */
function origin(row: EtaRow): { at: Location; kind: 'position' | 'home' } | null {
  if (row.cleaner_lat !== null && row.cleaner_lng !== null && row.cleaner_position_at) {
    return { at: { lat: row.cleaner_lat, lng: row.cleaner_lng }, kind: 'position' };
  }
  if (row.home_lat !== null && row.home_lng !== null) return { at: { lat: row.home_lat, lng: row.home_lng }, kind: 'home' };
  return null;
}

async function compute(db: DB, r: Routing, orderId: number, now: number) {
  const row = db
    .prepare(
      `SELECT orders.status, orders.latitude, orders.longitude, orders.cleaner_lat, orders.cleaner_lng,
         orders.cleaner_position_at, orders.eta_at, cleaners.home_lat, cleaners.home_lng
       FROM orders LEFT JOIN cleaners ON cleaners.id = orders.cleaner_id WHERE orders.id = ?`,
    )
    .get(orderId) as EtaRow | undefined;
  if (!row || row.status !== 'on_the_way' || row.latitude === null || row.longitude === null) return;
  if (row.eta_at !== null && now - row.eta_at < ETA_EVERY_MS) return;
  const from = origin(row);
  if (!from) return;
  const to = { lat: row.latitude, lng: row.longitude };
  const route = await ask(r, from.at, to, now);
  const km = distanceKm(from.at, to);
  const eta = route
    ? { minutes: Math.max(1, Math.ceil(route.durationSec / 60)), distanceM: Math.round(route.distanceM), source: 'yandex' }
    : { minutes: etaMinutes(km), distanceM: Math.round(km * 1000), source: 'estimate' };
  // The order may have moved on while Yandex was thinking: then nothing is stored.
  db.prepare(
    `UPDATE orders SET eta_minutes = ?, eta_distance_m = ?, eta_source = ?, eta_at = ?, eta_origin = ?,
       eta_origin_lat = ?, eta_origin_lng = ? WHERE id = ? AND status = 'on_the_way'`,
  ).run(eta.minutes, eta.distanceM, eta.source, now, from.kind, from.at.lat, from.at.lng, orderId);
}

/**
 * Computes and stores the arrival time of an order that is on the way, unless one was computed less than
 * ETA_EVERY_MS ago (one Yandex call per order per 5 minutes) or one is being computed. Never throws.
 */
export function refreshEta(db: DB, orderId: number, now = Date.now()): Promise<void> {
  const r = routings.get(db);
  if (!r || r.busy.has(orderId)) return Promise.resolve();
  r.busy.add(orderId);
  const job: Promise<void> = compute(db, r, orderId, now)
    .catch((err) => console.error('Arrival time failed', err))
    .finally(() => {
      r.busy.delete(orderId);
      r.pending.delete(job);
    });
  r.pending.add(job);
  return job;
}

/** She just tapped "On my way": compute the first arrival time in the background. Call after the change is committed. */
export function startEta(db: DB, orderId: number) {
  void refreshEta(db, orderId);
}

/** The scheduler's job: refresh the arrival time of every order still on the way (each only when 5 minutes are up). */
export async function refreshEtas(db: DB, now = Date.now()) {
  if (!routings.has(db)) return;
  const ids = db.prepare("SELECT id FROM orders WHERE status = 'on_the_way'").all() as { id: number }[];
  for (const { id } of ids) await refreshEta(db, id, now);
}
