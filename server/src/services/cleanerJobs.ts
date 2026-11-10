import { cashToCollect } from '../../../shared/pricing';
// A cleaner's own jobs in the app: what's assigned to her, confirming or declining, and moving a job along
// (on the way, started, finished). The client's order screen and push notifications follow these changes.
import {
  ALLOWED_TRANSITIONS,
  type CleanerJob,
  type CleanerJobStep,
  type ClientConfirmation,
  type JobConfirmation,
  MAX_WORK_PHOTOS,
  type OrderStatus,
  type WorkPhotoKind,
  type WorkPhotos,
} from '../../../shared/types';
import type { District, Location } from '../../../shared/districts';
import type { ApartmentSize } from '../../../shared/pricing';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { setConfirmation, setStatus } from './orders';

/** Finished jobs stay in her list this long, so she can see what she did lately. */
export const DONE_JOBS_DAYS = 3;

/** She can set off ("On my way") at most this many hours before the booked time. */
export const ON_THE_WAY_HOURS = 3;

export type JobRow = {
  id: number;
  status: OrderStatus;
  scheduled_at: string | null;
  created_at: string;
  hours: number;
  address: string;
  district: District | null;
  latitude: number | null;
  longitude: number | null;
  apartment_size: ApartmentSize;
  area_m2: number | null;
  area_exact: number;
  deep: number;
  windows: number;
  cleaner_confirmation: JobConfirmation | null;
  payment_method: 'cash' | 'card';
  total: number;
  card_charged: number | null;
  started_at: string | null;
  finished_at: string | null;
  client_confirmation: ClientConfirmation | null;
};

/** The approved cleaner of this account (`not_cleaner` otherwise). */
function cleanerId(db: DB, userId: number): number {
  const row = db.prepare("SELECT id FROM cleaners WHERE user_id = ? AND status = 'approved'").get(userId) as
    | { id: number }
    | undefined;
  if (!row) throw new HttpError(404, 'not_cleaner');
  return row.id;
}

export const JOB_COLUMNS = `orders.id, orders.status, orders.scheduled_at, orders.created_at, orders.hours, orders.address,
  orders.district, orders.latitude, orders.longitude, orders.apartment_size, orders.area_m2, orders.area_exact, orders.deep, orders.windows,
  orders.cleaner_confirmation, orders.payment_method, orders.total, orders.card_charged, orders.client_confirmation,
  (SELECT MAX(at) FROM order_events e WHERE e.order_id = orders.id AND e.status = 'in_progress') AS started_at,
  (SELECT MAX(at) FROM order_events e WHERE e.order_id = orders.id AND e.status = 'done') AS finished_at`;

export const toJob = (r: JobRow): CleanerJob => ({
  id: r.id,
  status: r.status,
  scheduledAt: r.scheduled_at,
  hours: r.hours,
  address: r.address,
  district: r.district,
  location: r.latitude !== null && r.longitude !== null ? { lat: r.latitude, lng: r.longitude } : null,
  apartmentSize: r.apartment_size,
  areaM2: r.area_m2,
  areaExact: r.area_exact === 1,
  deep: r.deep === 1,
  windows: r.windows === 1,
  confirmation: r.cleaner_confirmation,
  cashToCollect: cashToCollect({ method: r.payment_method, total: r.total, cardCharged: r.card_charged }),
  total: r.total,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  clientConfirmation: r.client_confirmation,
  photos: { before: [], after: [] },
});

/** Where the app opens a work photo (the routes hand out signed addresses). */
export type WorkPhotoUrl = (id: number, key: string) => string;

/** The jobs with their before/after photos filled in (offers carry none: the work hasn't started). */
export function withWorkPhotos<T extends CleanerJob>(db: DB, jobs: T[], url: WorkPhotoUrl): T[] {
  if (!jobs.length) return jobs;
  const rows = db
    .prepare(
      `SELECT id, order_id, kind, storage_key FROM order_work_photos
       WHERE kind != 'dispute' AND order_id IN (${jobs.map(() => '?').join(', ')}) ORDER BY id`,
    )
    .all(...jobs.map((j) => j.id)) as { id: number; order_id: number; kind: WorkPhotoKind; storage_key: string }[];
  return jobs.map((job) => {
    const photos: WorkPhotos = { before: [], after: [] };
    for (const r of rows) if (r.order_id === job.id) photos[r.kind].push(url(r.id, r.storage_key));
    return { ...job, photos };
  });
}

/** Her open jobs, soonest first, then the ones she finished in the last DONE_JOBS_DAYS days, latest first. */
export function listOwnJobs(db: DB, userId: number, now = new Date()): CleanerJob[] {
  const id = cleanerId(db, userId);
  const open = db
    .prepare(
      `SELECT ${JOB_COLUMNS} FROM orders WHERE cleaner_id = ? AND status IN ('assigned', 'on_the_way', 'in_progress')
       ORDER BY COALESCE(scheduled_at, created_at)`,
    )
    .all(id) as JobRow[];
  const since = new Date(now.getTime() - DONE_JOBS_DAYS * 86_400_000).toISOString();
  const done = (
    db
      .prepare(`SELECT ${JOB_COLUMNS} FROM orders WHERE cleaner_id = ? AND status = 'done' ORDER BY id DESC LIMIT 50`)
      .all(id) as JobRow[]
  ).filter((r) => r.finished_at && new Date(r.finished_at).toISOString() >= since);
  return [...open, ...done].map(toJob);
}

/** One of her jobs (any other order looks missing). */
function ownJob(db: DB, userId: number, orderId: number): JobRow {
  const row = db.prepare(`SELECT ${JOB_COLUMNS}, orders.cleaner_id FROM orders WHERE orders.id = ?`).get(orderId) as
    | (JobRow & { cleaner_id: number | null })
    | undefined;
  if (!row || row.cleaner_id !== cleanerId(db, userId)) throw new HttpError(404, 'not_found');
  return row;
}

const jobOf = (db: DB, userId: number, orderId: number) => toJob(ownJob(db, userId, orderId));

/**
 * Her answer to an assigned job, as with the SMS reply 1/2. Declining ("can't come") sends the order back to
 * automatic dispatch without her and flags it in the panel.
 */
export function answerOwnJob(db: DB, userId: number, orderId: number, answer: Exclude<JobConfirmation, 'pending'>) {
  const job = ownJob(db, userId, orderId);
  setConfirmation(db, orderId, answer);
  // Declining sends the order back to dispatch, so it is no longer hers: she gets the job as it was.
  return answer === 'declined' ? toJob({ ...job, cleaner_confirmation: 'declined' }) : jobOf(db, userId, orderId);
}

/**
 * Moves her job one step: on the way, started, finished. The client is told by push, as when the dispatcher does
 * it. Going on the way confirms the job; a job she declined can't move (`job_declined`).
 */
export function advanceOwnJob(
  db: DB,
  userId: number,
  orderId: number,
  to: CleanerJobStep,
  now = Date.now(),
): CleanerJob {
  const job = ownJob(db, userId, orderId);
  if (!ALLOWED_TRANSITIONS[job.status].includes(to)) throw new HttpError(409, 'invalid_transition');
  if (job.cleaner_confirmation === 'declined') throw new HttpError(409, 'job_declined');
  // A tap days ahead would tell the client "on the way" (and track her) long before the job.
  if (to === 'on_the_way' && job.scheduled_at && Date.parse(job.scheduled_at) - now > ON_THE_WAY_HOURS * 3_600_000) {
    throw new HttpError(409, 'too_early');
  }
  // The result is judged by the client from the photos: finishing needs at least one 'after' photo.
  if (to === 'done' && countWorkPhotos(db, orderId, 'after') === 0) throw new HttpError(409, 'after_photo_required');
  if (to === 'on_the_way' && job.cleaner_confirmation === 'pending') setConfirmation(db, orderId, 'confirmed');
  setStatus(db, orderId, to, null, 'by_cleaner');
  return jobOf(db, userId, orderId);
}

const countWorkPhotos = (db: DB, orderId: number, kind: WorkPhotoKind) =>
  (
    db.prepare('SELECT COUNT(*) AS n FROM order_work_photos WHERE order_id = ? AND kind = ?').get(orderId, kind) as {
      n: number;
    }
  ).n;

/** 'Before' photos are taken when she sets off or starts, 'after' photos while she works, before finishing. */
const PHOTO_STATUSES: Record<WorkPhotoKind, OrderStatus[]> = {
  before: ['on_the_way', 'in_progress'],
  after: ['in_progress'],
};

/**
 * Refuses a work photo for a job that isn't hers (`not_found`), one she declined, one in the wrong status
 * (`wrong_status`) or one that already has MAX_WORK_PHOTOS of that kind (`too_many_photos`).
 */
export function assertCanAddWorkPhoto(db: DB, userId: number, orderId: number, kind: WorkPhotoKind) {
  const job = ownJob(db, userId, orderId);
  if (job.cleaner_confirmation === 'declined') throw new HttpError(409, 'job_declined');
  if (!PHOTO_STATUSES[kind].includes(job.status)) throw new HttpError(409, 'wrong_status');
  if (countWorkPhotos(db, orderId, kind) >= MAX_WORK_PHOTOS) throw new HttpError(400, 'too_many_photos');
}

/** Records a stored work photo (checked again, in case another upload finished meanwhile). Returns the row id. */
export function addWorkPhoto(db: DB, userId: number, orderId: number, kind: WorkPhotoKind, storageKey: string): number {
  return db.transaction(() => {
    assertCanAddWorkPhoto(db, userId, orderId, kind);
    return Number(
      db.prepare('INSERT INTO order_work_photos (order_id, kind, storage_key) VALUES (?, ?, ?)').run(orderId, kind, storageKey)
        .lastInsertRowid,
    );
  })();
}

/** Positions closer together than this are not saved (the app may send more often). */
const POSITION_EVERY_MS = 5_000;

/**
 * Her phone's position while she is on her way, for the client's map and arrival time. Only accepted while one
 * of her jobs is on the way (`not_on_the_way` otherwise: the app stops sending). Returns that job's id.
 */
export function reportOwnPosition(db: DB, userId: number, location: Location, now = Date.now()): number {
  const id = cleanerId(db, userId);
  const job = db
    .prepare("SELECT id, cleaner_position_at FROM orders WHERE cleaner_id = ? AND status = 'on_the_way' ORDER BY id DESC")
    .get(id) as { id: number; cleaner_position_at: number | null } | undefined;
  if (!job) throw new HttpError(409, 'not_on_the_way');
  if (job.cleaner_position_at && now - job.cleaner_position_at < POSITION_EVERY_MS) return job.id;
  db.prepare('UPDATE orders SET cleaner_lat = ?, cleaner_lng = ?, cleaner_position_at = ? WHERE id = ?').run(
    location.lat,
    location.lng,
    now,
    job.id,
  );
  return job.id;
}
