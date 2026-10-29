// Reliability of a cleaner, 0-100, from her last jobs and offers; it nudges the order in which automatic dispatch
// asks cleaners (rankCandidates). The score is stored on the cleaner and recomputed when a job ends, an offer is
// answered or expires, a rating arrives, and nightly.
import { travelMinutes } from '../../../shared/geo';
import type { DB } from '../db';

/** The tuning, all in one place. */
export const RELIABILITY = {
  /** How many of her latest jobs, and of her latest answered offers, count. */
  window: 50,
  /** Fewer jobs than this (done or dropped after being assigned) and the score is `neutral`. */
  minJobs: 5,
  neutral: 50,
  /** Weights of the four parts; a part with no data is left out and the rest are scaled up. */
  weights: { completion: 40, acceptance: 20, rating: 25, punctuality: 15 },
  /** "On the way" tapped up to this long after the scheduled start still counts as on time. */
  lateGraceMinutes: 5,
} as const;

/** Ranking of candidates inside a radius round. */
export const RANKING = {
  /** A score of 100 (or 0) moves a cleaner this many minutes closer (or further) than she really is. */
  bonusMinutes: 8,
  /** Candidates within this many minutes of the best are equal enough for the fairness tie-break. */
  tieMinutes: 3,
  /** The fairness tie-break counts jobs started within this many days. */
  fairnessDays: 7,
} as const;

/** What the score is made of: counts from her last jobs and offers; `ratings` are the stars of her rated jobs. */
export type ReliabilityInput = {
  done: number;
  /** Assigned to her, then she said she can't come. */
  released: number;
  accepted: number;
  declined: number;
  expired: number;
  ratings: number[];
  /** Booked jobs with an "on the way" time recorded, and how many of them started late. */
  timed: number;
  late: number;
};

export type Reliability = {
  score: number;
  jobs: number;
  /** Share 0-1 of each part; null where there is nothing to measure. */
  completion: number | null;
  acceptance: number | null;
  rating: number | null;
  punctuality: number | null;
  /** Average stars, for display. */
  stars: number | null;
};

const share = (good: number, total: number) => (total > 0 ? good / total : null);

/** Pure: the score and its parts. Fewer than RELIABILITY.minJobs jobs gives the neutral score. */
export function scoreReliability(i: ReliabilityInput): Reliability {
  const jobs = i.done + i.released;
  const offers = i.accepted + i.declined + i.expired;
  const stars = i.ratings.length ? i.ratings.reduce((a, b) => a + b, 0) / i.ratings.length : null;
  const parts = {
    completion: share(i.done, jobs),
    acceptance: share(i.accepted, offers),
    rating: stars === null ? null : (stars - 1) / 4,
    punctuality: share(i.timed - i.late, i.timed),
  };
  const shown = { jobs, ...parts, stars };
  if (jobs < RELIABILITY.minJobs) return { score: RELIABILITY.neutral, ...shown };
  let sum = 0;
  let weight = 0;
  for (const k of Object.keys(parts) as (keyof typeof parts)[]) {
    const v = parts[k];
    if (v === null) continue;
    sum += v * RELIABILITY.weights[k];
    weight += RELIABILITY.weights[k];
  }
  return { score: Math.round((sum / weight) * 100), ...shown };
}

/** Reads her last jobs and offers. */
export function reliabilityInput(db: DB, cleanerId: number): ReliabilityInput {
  const jobs = db
    .prepare(
      `SELECT * FROM (
         SELECT orders.id AS id, 'done' AS kind, orders.rating AS rating, orders.scheduled_at AS scheduled_at,
           (SELECT MAX(at) FROM order_events WHERE order_id = orders.id AND status = 'done') AS at
         FROM orders WHERE cleaner_id = ? AND status = 'done'
         UNION ALL
         SELECT order_id, 'released', NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', answered_at / 1000.0, 'unixepoch')
         FROM job_offers WHERE cleaner_id = ? AND released = 1
       ) ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(cleanerId, cleanerId, RELIABILITY.window) as {
    id: number;
    kind: 'done' | 'released';
    rating: number | null;
    scheduled_at: string | null;
  }[];
  const offers = db
    .prepare(
      `SELECT status FROM job_offers WHERE cleaner_id = ? AND released = 0
         AND status IN ('accepted', 'declined', 'expired') ORDER BY id DESC LIMIT ?`,
    )
    .all(cleanerId, RELIABILITY.window) as { status: 'accepted' | 'declined' | 'expired' }[];
  const input: ReliabilityInput = { done: 0, released: 0, accepted: 0, declined: 0, expired: 0, ratings: [], timed: 0, late: 0 };
  const onTheWay = db.prepare("SELECT MIN(at) AS at FROM order_events WHERE order_id = ? AND status = 'on_the_way'");
  for (const j of jobs) {
    if (j.kind === 'released') {
      input.released++;
      continue;
    }
    input.done++;
    if (j.rating !== null) input.ratings.push(j.rating);
    if (j.scheduled_at === null) continue; // "As soon as possible" has no time to be late for.
    const left = (onTheWay.get(j.id) as { at: string | null }).at;
    if (left === null) continue;
    input.timed++;
    if (Date.parse(left) > Date.parse(j.scheduled_at) + RELIABILITY.lateGraceMinutes * 60_000) input.late++;
  }
  for (const o of offers) input[o.status]++;
  return input;
}

/** Her score and parts, read live. */
export function reliabilityOf(db: DB, cleanerId: number): Reliability {
  return scoreReliability(reliabilityInput(db, cleanerId));
}

/** Recomputes and stores her score. */
export function refreshReliability(db: DB, cleanerId: number, now = Date.now()): Reliability {
  const r = reliabilityOf(db, cleanerId);
  db.prepare('UPDATE cleaners SET reliability_score = ?, reliability_jobs = ?, reliability_updated_at = ? WHERE id = ?').run(
    r.score,
    r.jobs,
    new Date(now).toISOString(),
    cleanerId,
  );
  return r;
}

/** The nightly refresh: everyone, so a change nobody triggered is picked up too. */
export function refreshAllReliability(db: DB, now = Date.now()): number {
  const ids = db.prepare('SELECT id FROM cleaners').all() as { id: number }[];
  for (const { id } of ids) refreshReliability(db, id, now);
  return ids.length;
}

/** Refreshes after a job or offer event; no cleaner (null) is ignored. */
export function touchReliability(db: DB, cleanerId: number | null, now = Date.now()) {
  if (cleanerId !== null) refreshReliability(db, cleanerId, now);
}

export type Candidate = { id: number; km: number; score: number; jobsLately: number };

/** Estimated minutes to arrive, less a bonus (or plus a penalty) of up to RANKING.bonusMinutes by reliability. */
export const rankMinutes = (c: Pick<Candidate, 'km' | 'score'>) =>
  travelMinutes(c.km) - ((c.score - RELIABILITY.neutral) / RELIABILITY.neutral) * RANKING.bonusMinutes;

/**
 * Orders candidates: fewest adjusted minutes first (ties: nearer, then lower id). Then the fairness guard: among
 * those within RANKING.tieMinutes of the best, the one with the fewest recent jobs goes first.
 */
export function rankCandidates<T extends Candidate>(candidates: T[]): T[] {
  const sorted = [...candidates].sort((a, b) => rankMinutes(a) - rankMinutes(b) || a.km - b.km || a.id - b.id);
  if (sorted.length < 2) return sorted;
  const limit = rankMinutes(sorted[0]) + RANKING.tieMinutes;
  const pick = sorted.filter((c) => rankMinutes(c) <= limit).reduce((best, c) => (c.jobsLately < best.jobsLately ? c : best));
  return [pick, ...sorted.filter((c) => c !== pick)];
}
