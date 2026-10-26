// Which start times can be booked, from the cleaners' hours, districts and jobs already taken.
import { isTooSoon, slotToISO, TIME_SLOTS } from '../../../shared/booking';
import type { District } from '../../../shared/districts';
import { type Addons, type ApartmentSize, estimatedHours } from '../../../shared/pricing';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { type CleanerProfile, fitsHours, jobWindow, listCleaners } from './orders';

type OpenJob = { cleaner_id: number | null; district: District | null; scheduled_at: string | null; created_at: string; hours: number };

/**
 * She works in the district (no districts set = everywhere; no district on the order = any) and is free then
 * (inside one of her periods if she uses the app, else her weekly hours).
 */
const canWork = (c: CleanerProfile, start: number, end: number, district: District | null) =>
  (!district || c.districts.length === 0 || c.districts.includes(district)) &&
  fitsHours(c, start, end) !== false;

/** Open orders with their job windows; `exclude` leaves one order out (the one being moved). */
function openJobs(db: DB, exclude?: number) {
  const open = db
    .prepare(
      `SELECT cleaner_id, district, scheduled_at, created_at, hours FROM orders
       WHERE status IN ('searching', 'assigned', 'on_the_way', 'in_progress') AND id != ?`,
    )
    .all(exclude ?? 0) as OpenJob[];
  return open.map((o) => ({ ...o, window: jobWindow(o) }));
}

/**
 * Answers "is a cleaner free for [start, end) in this district?" from one read of the cleaners and open orders.
 * A cleaner counts when she is active and on duty, works in the district (no districts set = everywhere; no district on the
 * order = any cleaner), works those hours that weekday (no hours set = always) and has no overlapping job.
 * Orders still waiting for a cleaner hold one such cleaner each, so a slot isn't sold twice before dispatching.
 * `exclude` leaves out one order, so an order being moved doesn't compete with itself.
 * Returns null when there are no cleaners at all yet: then every slot is open, so the app works before the owner
 * adds cleaners.
 */
export function capacityChecker(
  db: DB,
  { exclude }: { exclude?: number } = {},
): ((start: number, end: number, district: District | null) => boolean) | null {
  const cleaners = listCleaners(db);
  if (cleaners.length === 0) return null;
  // Off duty: she isn't taking new jobs (her switch in the app).
  const active = cleaners.filter((c) => c.active && c.onDuty);
  const windows = openJobs(db, exclude);

  return (start, end, district) => {
    const overlapping = windows.filter(({ window: [s, e] }) => s < end && start < e);
    const free = active.filter(
      (c) => canWork(c, start, end, district) && !overlapping.some((o) => o.cleaner_id === c.id),
    );
    // Waiting orders that one of these free cleaners could take (in their district, at their own times).
    const waiting = overlapping.filter(
      (o) =>
        o.cleaner_id === null &&
        free.some((c) => canWork(c, o.window[0], o.window[1], o.district)),
    ).length;
    return free.length > waiting;
  };
}

/**
 * Whether this cleaner can do [start, end) in the district: active, works there at those hours, and no other job
 * of hers overlaps (`exclude` is the order being moved).
 */
export function cleanerIsFree(
  db: DB,
  cleanerId: number,
  { start, end, district, exclude }: { start: number; end: number; district: District | null; exclude?: number },
): boolean {
  const cleaner = listCleaners(db).find((c) => c.id === cleanerId);
  if (!cleaner?.active || !canWork(cleaner, start, end, district)) return false;
  return !openJobs(db, exclude).some(
    ({ cleaner_id, window: [s, e] }) => cleaner_id === cleanerId && s < end && start < e,
  );
}

export type SlotQuery = {
  date: string;
  size: ApartmentSize;
  addons: Addons;
  district: District | null;
  /** An order being moved: it doesn't hold a cleaner against itself. */
  exclude?: number;
};

/** The day's start times; a slot is available when it isn't too soon and a cleaner is free for the whole job. */
export function freeSlots(db: DB, q: SlotQuery, now = new Date()): { time: string; available: boolean }[] {
  const hasCleaner = capacityChecker(db, { exclude: q.exclude });
  const ms = estimatedHours(q.size, q.addons) * 3_600_000;
  return TIME_SLOTS.map((time) => {
    const start = Date.parse(slotToISO(q.date, time));
    const available = !isTooSoon(q.date, time, now) && (!hasCleaner || hasCleaner(start, start + ms, q.district));
    return { time, available };
  });
}

type SlotOrder = {
  scheduledAt: string | null;
  apartmentSize: ApartmentSize;
  deep: boolean;
  windows: boolean;
  district: District | null;
};

/** Whether a cleaner is free for the order; always for "as soon as possible", and while there are no cleaners yet. */
export function slotAvailable(db: DB, o: SlotOrder, { exclude }: { exclude?: number } = {}): boolean {
  if (!o.scheduledAt) return true; // "As soon as possible" is always open; the dispatcher finds someone.
  const hasCleaner = capacityChecker(db, { exclude });
  if (!hasCleaner) return true;
  const start = new Date(o.scheduledAt).getTime();
  if (Number.isNaN(start)) return true; // createOrder answers invalid_time.
  const end = start + estimatedHours(o.apartmentSize, { deep: o.deep, windows: o.windows }) * 3_600_000;
  return hasCleaner(start, end, o.district);
}

/** Refuses a scheduled order when no cleaner is free for it (only once there are cleaners). */
export function assertSlotAvailable(db: DB, o: SlotOrder, opts: { exclude?: number } = {}) {
  if (!slotAvailable(db, o, opts)) throw new HttpError(409, 'slot_unavailable');
}
