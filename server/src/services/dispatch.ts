// Automatic dispatch: a new order is offered to the best free cleaner (by estimated arrival time from her home pin
// or her previous job, adjusted for reliability), one cleaner at a time. She accepts or declines in the app; no
// answer in time counts as a decline. Then the next is asked, widening 3 → 6 → 12 → 25 km. When nobody is left, one
// reserve round asks the reserve cleaners (cleaners.reserve) however far away they are. When that finds nobody too,
// the order waits for the dispatcher, who can assign by hand or start the offers again. The dispatcher can assign by hand at any moment; that withdraws the open offer.
import { distanceKm } from '../../../shared/geo';
import type { JobOffer } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { JOB_COLUMNS, type JobRow, toJob } from './cleanerJobs';
import { addEvent, assignCleaner, getRow, type OrderRow, jobWindow, listCleaners, withdrawOffers } from './orders';
import { alertOrderNeedsDispatcher } from './ownerAlerts';
import { notifyCleaner, notifyOrder } from './push';
import { RANKING, RELIABILITY, rankCandidates, touchReliability } from './reliability';
import { cleanerIsFree, openJobs, startingPoint } from './slots';

/** How far the search widens, in km. Cleaners further than the last step are never asked automatically. */
export const RADIUS_STEPS_KM = [3, 6, 12, 25] as const;
/** Time to answer: short for "as soon as possible", longer for a booked time. */
export const OFFER_MS = { asap: 2 * 60_000, scheduled: 15 * 60_000 };
/** How often expired offers are passed on (index.ts). */
export const DISPATCH_INTERVAL_MS = 15_000;

/** The booked time is already behind us: nobody is asked to take the job ("as soon as possible" has no time). */
export function startHasPassed(r: { scheduled_at: string | null }, now = Date.now()): boolean {
  return r.scheduled_at !== null && Date.parse(r.scheduled_at) < now;
}

/**
 * Starts (or restarts, from the panel) asking cleaners for this order. Does nothing unless the order waits for a
 * cleaner, has a map pin, and is cash or already paid by card. Returns the first offer's id, if any.
 */
export function startDispatch(db: DB, orderId: number, now = Date.now()): number | null {
  const r = getRow(db, orderId);
  if (r.status !== 'searching' || r.latitude === null || r.longitude === null) return null;
  if (startHasPassed(r, now)) return null;
  if (r.payment_method === 'card' && r.payment_status !== 'paid') return null;
  db.transaction(() => {
    withdrawOffers(db, orderId);
    db.prepare('UPDATE orders SET dispatch_round = dispatch_round + 1, dispatch_ended = NULL, reserve_round = 0 WHERE id = ?').run(
      orderId,
    );
  })();
  return offerNext(db, orderId, now);
}

const orderPin = (r: OrderRow) => (r.latitude !== null && r.longitude !== null ? { lat: r.latitude, lng: r.longitude } : null);

const MAX_KM =RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1];
/** The smallest ring (RADIUS_STEPS_KM) that holds this distance. */
const ringOf = (km: number) => RADIUS_STEPS_KM.find((step) => km <= step) ?? MAX_KM;

/** How many jobs each cleaner has had or has coming, started in the last RANKING.fairnessDays days. */
function recentJobCounts(db: DB, now: number): Map<number, number> {
  const since = now - RANKING.fairnessDays * 86_400_000;
  const rows = db
    .prepare(
      `SELECT cleaner_id, scheduled_at, created_at, hours FROM orders
       WHERE cleaner_id IS NOT NULL AND status IN ('assigned', 'on_the_way', 'in_progress', 'done')`,
    )
    .all() as { cleaner_id: number; scheduled_at: string | null; created_at: string; hours: number }[];
  const counts = new Map<number, number>();
  for (const o of rows) {
    if (jobWindow(o)[0] >= since) counts.set(o.cleaner_id, (counts.get(o.cleaner_id) ?? 0) + 1);
  }
  return counts;
}

/** The cleaner to ask next, with her distance in km from where she starts; null when nobody is left. */
function pickCandidate(
  db: DB,
  r: OrderRow,
  place: { lat: number; lng: number },
  start: number,
  end: number,
  asked: Set<number>,
  held: { cleanerId: number; window: [number, number] }[],
  now: number,
  reserve = false,
): { id: number; km: number } | null {
  const jobs = openJobs(db, r.id);
  const scores = new Map(
    (db.prepare('SELECT id, reliability_score FROM cleaners').all() as { id: number; reliability_score: number }[]).map(
      (c) => [c.id, c.reliability_score],
    ),
  );
  const recent = recentJobCounts(db, now);
  const candidates = listCleaners(db)
    .filter((c) =>
      reserve
        ? c.active && c.onDuty && c.reserve && c.userId !== null && !asked.has(c.id)
        : c.active && c.onDuty && c.home && !asked.has(c.id),
    )
    .map((c) => ({
      id: c.id,
      km: distanceKm(startingPoint(jobs, c.id, start, c.home?.location ?? place), place),
      score: scores.get(c.id) ?? RELIABILITY.neutral,
      jobsLately: recent.get(c.id) ?? 0,
    }))
    .filter(({ km }) => reserve || km <= MAX_KM);
  const free = (id: number) =>
    !held.some((h) => h.cleanerId === id && h.window[0] < end && start < h.window[1]) &&
    cleanerIsFree(db, id, { start, end, district: r.district, exclude: r.id, place });
  // The reserve round has no radius: whoever is free, best ranked first. Only cleaners with the app can answer an offer.
  if (reserve) {
    const open = candidates.filter((c) => free(c.id));
    return open.length ? rankCandidates(open)[0] : null;
  }
  for (const step of RADIUS_STEPS_KM) {
    const ring = candidates.filter((c) => ringOf(c.km) === step && free(c.id));
    if (ring.length) return rankCandidates(ring)[0];
  }
  return null;
}

/**
 * The cleaner the client asked for, when she can be offered the job now: approved, active, on duty, with a home pin
 * (she answers in the app), not asked yet this round and free for the whole job with the travel gap. Her distance is
 * ignored (no radius): the client chose her. Null otherwise, and the normal search goes on.
 */
function preferredCandidate(
  db: DB,
  r: OrderRow,
  start: number,
  end: number,
  asked: Set<number>,
  held: { cleanerId: number; window: [number, number] }[],
): { id: number; km: number } | null {
  const id = r.preferred_cleaner_id;
  if (id === null || asked.has(id) || r.latitude === null || r.longitude === null) return null;
  const c = listCleaners(db).find((x) => x.id === id);
  if (!c || c.status !== 'approved' || !c.active || !c.onDuty || !c.home) return null;
  const busy = held.some((h) => h.cleanerId === id && h.window[0] < end && start < h.window[1]);
  const place = { lat: r.latitude, lng: r.longitude };
  if (busy || !cleanerIsFree(db, id, { start, end, district: r.district, exclude: r.id, place })) return null;
  const from = startingPoint(openJobs(db, r.id), id, start, c.home.location);
  return { id, km: distanceKm(from, place) };
}

/**
 * Offers the order to one cleaner not yet asked this round who is approved, active, on duty, has a home pin within
 * the largest radius, works in the order's area and is free then (her free times, no overlapping job or too little
 * time to travel between jobs, no open offer for an overlapping job). The search widens ring by ring (RADIUS_STEPS_KM);
 * inside the first ring with anyone free, candidates are ranked by rankCandidates (arrival minutes, reliability
 * bonus, fairness). A favourite the client asked for goes first, however far she is (preferredCandidate). Distance is measured from where she is coming from: her previous job that day, else home.
 * Nobody left: one reserve round (reserve cleaners, any distance, still one at a time) and then the round ends. Returns the new offer's id.
 */
export function offerNext(db: DB, orderId: number, now = Date.now()): number | null {
  const id = db.transaction(() => {
    const r = getRow(db, orderId);
    if (r.status !== 'searching' || r.dispatch_round === 0 || r.dispatch_ended) return null;
    if (r.latitude === null || r.longitude === null || startHasPassed(r, now)) return null;
    const open = db.prepare("SELECT 1 FROM job_offers WHERE order_id = ? AND status = 'pending'").get(orderId);
    if (open) return null;
    const place = { lat: r.latitude, lng: r.longitude };
    const [start, end] = jobWindow(r);
    const asked = new Set(
      (
        db.prepare('SELECT cleaner_id FROM job_offers WHERE order_id = ? AND round = ?').all(orderId, r.dispatch_round) as {
          cleaner_id: number;
        }[]
      ).map((o) => o.cleaner_id),
    );
    // Open offers for other orders hold their cleaner, so one cleaner isn't offered two jobs at the same time.
    const held = (
      db
        .prepare(
          `SELECT job_offers.cleaner_id, orders.scheduled_at, orders.created_at, orders.hours FROM job_offers
           JOIN orders ON orders.id = job_offers.order_id WHERE job_offers.status = 'pending' AND job_offers.order_id != ?`,
        )
        .all(orderId) as { cleaner_id: number; scheduled_at: string | null; created_at: string; hours: number }[]
    ).map((o) => ({ cleanerId: o.cleaner_id, window: jobWindow(o) }));
    const inReserve = r.reserve_round === 1;
    const preferred = inReserve ? null : preferredCandidate(db, r, start, end, asked, held);
    let chosen = preferred ?? (inReserve ? null : pickCandidate(db, r, place, start, end, asked, held, now));
    // The radius rounds found nobody: one reserve round before the order goes to the dispatcher.
    const startsReserve = !chosen && !inReserve;
    if (!chosen) chosen = pickCandidate(db, r, place, start, end, asked, held, now, true);
    if (!chosen) {
      db.prepare('UPDATE orders SET dispatch_ended = ? WHERE id = ?').run(new Date(now).toISOString(), orderId);
      alertOrderNeedsDispatcher(db, orderId, 'no_cleaner');
      return null;
    }
    if (startsReserve) db.prepare('UPDATE orders SET reserve_round = 1 WHERE id = ?').run(orderId);
    const radius = ringOf(chosen.km);
    const expires = now + (r.scheduled_at ? OFFER_MS.scheduled : OFFER_MS.asap);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, chosen.id, r.dispatch_round, Math.round(chosen.km * 10) / 10, radius, now, expires);
    return { offerId: Number(lastInsertRowid), cleanerId: chosen.id, preferred: preferred !== null, startsReserve };
  })();
  if (!id) return null;
  // Once per search, when the first reserve offer goes out: the client hears that a cleaner from the reserve is coming.
  if (id.startsReserve) notifyOrder(db, orderId, 'no_worker_nearby');
  notifyCleaner(db, id.cleanerId, orderId, id.preferred ? 'job_offer_preferred' : 'job_offer');
  return id.offerId;
}

/**
 * The assigned cleaner can't come: the order goes back to searching and a new round of offers starts, without her.
 * The history says so, and the panel flags the order (ordersNeedingManualAssignment).
 */
export function returnToDispatch(db: DB, orderId: number, now = Date.now()) {
  releaseJob(db, orderId, now);
  restartDispatch(db, orderId, now);
}

/** The database part of returnToDispatch. Callers inside a transaction run restartDispatch after it commits. */
export function releaseJob(db: DB, orderId: number, now = Date.now()) {
  const cleanerId = db.transaction(() => {
    const r = getRow(db, orderId);
    if (r.status !== 'assigned' || r.cleaner_id === null) throw new HttpError(409, 'invalid_transition');
    const c = db.prepare('SELECT name, home_lat, home_lng FROM cleaners WHERE id = ?').get(r.cleaner_id) as {
      name: string;
      home_lat: number | null;
      home_lng: number | null;
    };
    db.prepare(
      "UPDATE orders SET status = 'searching', cleaner_id = NULL, cleaner_confirmation = NULL, reminder_sent_at = NULL, dispatch_round = dispatch_round + 1, dispatch_ended = NULL, reserve_round = 0 WHERE id = ?",
    ).run(orderId);
    withdrawOffers(db, orderId);
    addEvent(db, orderId, 'searching', { kind: 'cleaner_declined', detail: c.name });
    // She counts as having declined this round, so she isn't offered the same order again.
    const km =
      c.home_lat !== null && c.home_lng !== null && r.latitude !== null && r.longitude !== null
        ? distanceKm({ lat: c.home_lat, lng: c.home_lng }, { lat: r.latitude, lng: r.longitude })
        : 0;
    db.prepare(
      `INSERT INTO job_offers (order_id, cleaner_id, round, distance_km, radius_km, offered_at, expires_at, status, answered_at, released)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'declined', ?, 1)`,
    ).run(
      orderId,
      r.cleaner_id,
      r.dispatch_round + 1,
      Math.round(km * 10) / 10,
      RADIUS_STEPS_KM.find((s) => km <= s) ?? RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1],
      now,
      now,
      now,
    );
    return r.cleaner_id;
  })();
  touchReliability(db, cleanerId, now);
}

/** After releaseJob has committed: tells the client and offers the job to the next cleaner. */
export function restartDispatch(db: DB, orderId: number, now = Date.now()) {
  // The client hears that she isn't coming and that a new search has started (the cleaner knows: it's her answer).
  notifyOrder(db, orderId, 'cleaner_cancelled');
  alertOrderNeedsDispatcher(db, orderId, 'cleaner_cancelled');
  const r = getRow(db, orderId);
  if (r.payment_method !== 'card' || r.payment_status === 'paid') offerNext(db, orderId, now);
}

/** Offers waiting for an answer from a cleaner who can no longer take the job are taken back and passed on. */
export function releaseStaleOffers(db: DB, now = Date.now()): number {
  const open = db
    .prepare(
      `SELECT job_offers.id, job_offers.order_id, job_offers.cleaner_id, cleaners.status, cleaners.active, cleaners.on_duty
       FROM job_offers LEFT JOIN cleaners ON cleaners.id = job_offers.cleaner_id WHERE job_offers.status = 'pending'`,
    )
    .all() as { id: number; order_id: number; cleaner_id: number; status: string | null; active: number | null; on_duty: number | null }[];
  let released = 0;
  for (const o of open) {
    let ok = o.status === 'approved' && o.active === 1 && o.on_duty === 1;
    if (ok) {
      const r = getRow(db, o.order_id);
      const [start, end] = jobWindow(r);
      ok = cleanerIsFree(db, o.cleaner_id, { start, end, district: r.district, exclude: r.id, place: orderPin(r) });
    }
    if (ok) continue;
    db.prepare("UPDATE job_offers SET status = 'withdrawn' WHERE id = ? AND status = 'pending'").run(o.id);
    released++;
    try {
      offerNext(db, o.order_id, now);
    } catch (err) {
      console.error(`Dispatch: could not pass on order ${o.order_id}`, err);
    }
  }
  return released;
}

/**
 * Passes on offers nobody answered in time, takes back offers whose cleaner went off duty / was switched off /
 * lost her free time, and picks up rounds a restart left without an open offer. Run every DISPATCH_INTERVAL_MS.
 * Returns how many offers expired.
 */
export function expireOffers(db: DB, now = Date.now()): number {
  const due = db
    .prepare("SELECT id, order_id, cleaner_id FROM job_offers WHERE status = 'pending' AND expires_at <= ?")
    .all(now) as { id: number; order_id: number; cleaner_id: number }[];
  for (const o of due) {
    db.prepare("UPDATE job_offers SET status = 'expired' WHERE id = ? AND status = 'pending'").run(o.id);
    touchReliability(db, o.cleaner_id, now);
    try {
      offerNext(db, o.order_id, now);
    } catch (err) {
      console.error(`Dispatch: could not pass on order ${o.order_id}`, err);
    }
  }
  releaseStaleOffers(db, now);
  // A round that was started but has no open offer and did not end (the server stopped in between).
  const stuck = db
    .prepare(
      `SELECT id FROM orders WHERE status = 'searching' AND dispatch_round > 0 AND dispatch_ended IS NULL
         AND NOT EXISTS (SELECT 1 FROM job_offers WHERE order_id = orders.id AND status = 'pending')`,
    )
    .all() as { id: number }[];
  for (const o of stuck) {
    try {
      offerNext(db, o.id, now);
    } catch (err) {
      console.error(`Dispatch: could not resume order ${o.id}`, err);
    }
  }
  return due.length;
}

function approvedCleanerId(db: DB, userId: number): number {
  const row = db.prepare("SELECT id FROM cleaners WHERE user_id = ? AND status = 'approved'").get(userId) as
    | { id: number }
    | undefined;
  if (!row) throw new HttpError(404, 'not_cleaner');
  return row.id;
}

/** Offers waiting for her answer, soonest to expire first. */
export function listOwnOffers(db: DB, userId: number, now = Date.now()): JobOffer[] {
  const cleanerId = approvedCleanerId(db, userId);
  const rows = db
    .prepare(
      `SELECT ${JOB_COLUMNS}, job_offers.id AS offer_id, job_offers.expires_at AS offer_expires,
         job_offers.distance_km AS offer_km
       FROM job_offers JOIN orders ON orders.id = job_offers.order_id
       JOIN cleaners ON cleaners.id = job_offers.cleaner_id AND cleaners.active = 1 AND cleaners.on_duty = 1
       WHERE job_offers.cleaner_id = ? AND job_offers.status = 'pending' AND job_offers.expires_at > ?
         AND EXISTS (SELECT 1 FROM cleaners WHERE id = job_offers.cleaner_id AND active = 1 AND on_duty = 1)
       ORDER BY job_offers.expires_at`,
    )
    .all(cleanerId, now) as (JobRow & { offer_id: number; offer_expires: number; offer_km: number })[];
  return rows.map((r) => ({
    offerId: r.offer_id,
    expiresAt: new Date(r.offer_expires).toISOString(),
    distanceKm: r.offer_km,
    job: toJob(r),
  }));
}

type OfferRow = { id: number; order_id: number; cleaner_id: number; status: string; expires_at: number; distance_km: number };

/**
 * Her answer to an offer. Accepting assigns the job to her, already confirmed (`offer_gone` if it was taken
 * meanwhile or she is no longer free; `offer_expired` if too late). Declining asks the next nearest cleaner.
 */
export function answerOffer(db: DB, userId: number, offerId: number, accept: boolean, now = Date.now()) {
  const cleanerId = approvedCleanerId(db, userId);
  const offer = db.prepare('SELECT * FROM job_offers WHERE id = ? AND cleaner_id = ?').get(offerId, cleanerId) as
    | OfferRow
    | undefined;
  if (!offer) throw new HttpError(404, 'not_found');
  if (offer.status !== 'pending') throw new HttpError(409, offer.status === 'expired' ? 'offer_expired' : 'offer_gone');
  // Normally taken back when she goes off duty; this covers an answer racing with that.
  const working = db.prepare('SELECT 1 FROM cleaners WHERE id = ? AND active = 1 AND on_duty = 1').get(cleanerId);
  if (!working) throw new HttpError(409, 'offer_gone');
  if (offer.expires_at <= now) {
    expireOffers(db, now);
    throw new HttpError(409, 'offer_expired');
  }
  const close = (status: 'accepted' | 'declined' | 'withdrawn') =>
    db.prepare('UPDATE job_offers SET status = ?, answered_at = ? WHERE id = ? AND status = ?').run(status, now, offerId, 'pending');
  if (!accept) {
    close('declined');
    touchReliability(db, cleanerId, now);
    offerNext(db, offer.order_id, now);
    return;
  }
  // One transaction: the offer is only marked accepted together with the assignment (the database runs one
  // statement at a time, so of two cleaners accepting at once the second sees the order already taken).
  const taken = db.transaction(() => {
    const r = getRow(db, offer.order_id);
    const [start, end] = jobWindow(r);
    const c = db.prepare('SELECT active, on_duty FROM cleaners WHERE id = ?').get(cleanerId) as {
      active: number;
      on_duty: number;
    };
    const can =
      r.status === 'searching' &&
      c.active === 1 &&
      c.on_duty === 1 &&
      cleanerIsFree(db, cleanerId, { start, end, district: r.district, exclude: r.id, place: orderPin(r) });
    if (!can) {
      close('withdrawn');
      return false;
    }
    if (!close('accepted').changes) return false;
    assignCleaner(db, offer.order_id, cleanerId, null, { distanceKm: offer.distance_km });
    return true;
  })();
  if (taken) touchReliability(db, cleanerId, now);
  if (!taken) {
    offerNext(db, offer.order_id, now);
    throw new HttpError(409, 'offer_gone');
  }
}

export type OfferHistory = {
  cleaner: string;
  distanceKm: number;
  radiusKm: number;
  offeredAt: number;
  status: string;
  round: number;
};

/** The offers of the order's latest round, for the panel. */
export function offerHistory(db: DB, orderId: number): OfferHistory[] {
  return db
    .prepare(
      `SELECT cleaners.name AS cleaner, distance_km AS distanceKm, radius_km AS radiusKm, offered_at AS offeredAt,
         job_offers.status, round
       FROM job_offers JOIN cleaners ON cleaners.id = job_offers.cleaner_id
       WHERE order_id = ? AND round = (SELECT dispatch_round FROM orders WHERE id = ?) ORDER BY job_offers.id`,
    )
    .all(orderId, orderId) as OfferHistory[];
}
