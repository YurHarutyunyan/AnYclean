// Which start times can be booked, from the cleaners' hours, districts and jobs already taken.
import { isTooSoon, slotToISO, TIME_SLOTS } from '../../../shared/booking';
import type { District, Location } from '../../../shared/districts';
import { distanceKm, travelMinutes } from '../../../shared/geo';
import { type Addons, type ApartmentSize, estimatedHours } from '../../../shared/pricing';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { type CleanerProfile, fitsHours, jobWindow, listCleaners } from './orders';

type OpenJob = {
  cleaner_id: number | null;
  district: District | null;
  scheduled_at: string | null;
  created_at: string;
  hours: number;
  latitude: number | null;
  longitude: number | null;
};

/** Travel between two jobs of one cleaner (cleaners with a home pin, i.e. the ones dispatch offers jobs to). */
export const TRAVEL = {
  /** Slack after the drive: parking, the stairs, a late finish. */
  bufferMinutes: 15,
  /** The gap needed when either job has no map pin. */
  flatGapMinutes: 30,
  /** Her previous job is her starting point for the next when it ended at most this long before. */
  startFromPreviousHours: 3,
} as const;

const pinOf = (o: { latitude: number | null; longitude: number | null }): Location | null =>
  o.latitude !== null && o.longitude !== null ? { lat: o.latitude, lng: o.longitude } : null;

/** The time she needs between the end of one job and the start of the next: the drive plus a buffer. */
export function travelGapMs(a: Location | null, b: Location | null): number {
  const minutes = a && b ? travelMinutes(distanceKm(a, b)) + TRAVEL.bufferMinutes : TRAVEL.flatGapMinutes;
  return Math.ceil(minutes) * 60_000;
}

/** Whether her job `o` is too close to a new one at [start, end) at `place`: overlapping, or without the travel gap. */
function clashes(o: OpenJob & { window: [number, number] }, start: number, end: number, place: Location | null, gapped: boolean) {
  const gap = gapped ? travelGapMs(pinOf(o), place) : 0;
  return o.window[0] < end + gap && start < o.window[1] + gap;
}

/**
 * She works in the district (no districts set = everywhere; no district on the order = any) and is free then
 * (inside one of her periods if she uses the app, else her weekly hours).
 */
const canWork = (c: CleanerProfile, start: number, end: number, district: District | null) =>
  (!district || c.districts.length === 0 || c.districts.includes(district)) &&
  fitsHours(c, start, end) !== false;

/** Open orders with their job windows; `exclude` leaves one order out (the one being moved). */
export function openJobs(db: DB, exclude?: number) {
  const open = db
    .prepare(
      `SELECT cleaner_id, district, scheduled_at, created_at, hours, latitude, longitude FROM orders
       WHERE status IN ('searching', 'assigned', 'on_the_way', 'in_progress') AND id != ?`,
    )
    .all(exclude ?? 0) as OpenJob[];
  return open.map((o) => ({ ...o, window: jobWindow(o) }));
}

/**
 * Answers "is a cleaner free for [start, end) in this district?" from one read of the cleaners and open orders.
 * A cleaner counts when she is active and on duty, works in the district (no districts set = everywhere; no district on the
 * order = any cleaner), works those hours that weekday (no hours set = always) and has no overlapping job.
 * A cleaner with a home pin also needs the travel gap (travelGapMs) after and before her other jobs; `place` is the
 * new job's pin, and without one (the slot list is shown before the client picks an address) the flat gap applies.
 * Orders still waiting for a cleaner hold one such cleaner each, so a slot isn't sold twice before dispatching.
 * `exclude` leaves out one order, so an order being moved doesn't compete with itself.
 * Returns null when there are no cleaners at all yet: then every slot is open, so the app works before the owner
 * adds cleaners.
 */
export function capacityChecker(
  db: DB,
  { exclude }: { exclude?: number } = {},
): ((start: number, end: number, district: District | null, place?: Location | null) => boolean) | null {
  const cleaners = listCleaners(db);
  if (cleaners.length === 0) return null;
  // Off duty: she isn't taking new jobs (her switch in the app).
  const active = cleaners.filter((c) => c.active && c.onDuty);
  const windows = openJobs(db, exclude);

  return (start, end, district, place = null) => {
    const overlapping = windows.filter(({ window: [s, e] }) => s < end && start < e);
    const free = active.filter(
      (c) =>
        canWork(c, start, end, district) &&
        !windows.some((o) => o.cleaner_id === c.id && clashes(o, start, end, place, c.home !== null)),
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
 * of hers overlaps or leaves too little time to get there (travelGapMs between the pins, `place` being the new
 * job's; only for cleaners with a home pin). `exclude` is the order being moved.
 */
export function cleanerIsFree(
  db: DB,
  cleanerId: number,
  {
    start,
    end,
    district,
    exclude,
    place = null,
  }: { start: number; end: number; district: District | null; exclude?: number; place?: Location | null },
): boolean {
  const cleaner = listCleaners(db).find((c) => c.id === cleanerId);
  if (!cleaner?.active || !canWork(cleaner, start, end, district)) return false;
  return !openJobs(db, exclude).some(
    (o) => o.cleaner_id === cleanerId && clashes(o, start, end, place, cleaner.home !== null),
  );
}

/**
 * Where she starts from for a job at `start`: the place of her latest job that ended within TRAVEL.startFromPreviousHours
 * before it, else her home pin. `jobs` are the open orders (openJobs).
 */
export function startingPoint(
  jobs: ReturnType<typeof openJobs>,
  cleanerId: number,
  start: number,
  home: Location,
): Location {
  const limit = TRAVEL.startFromPreviousHours * 3_600_000;
  const previous = jobs
    .filter((o) => o.cleaner_id === cleanerId && pinOf(o) && o.window[1] <= start && start - o.window[1] <= limit)
    .sort((a, b) => b.window[1] - a.window[1])[0];
  return (previous && pinOf(previous)) || home;
}

export type SlotQuery = {
  date: string;
  size: ApartmentSize;
  areaM2?: number | null;
  addons: Addons;
  district: District | null;
  /** An order being moved: it doesn't hold a cleaner against itself. */
  exclude?: number;
  /** A favourite cleaner: only the times she herself is free (the flat travel gap, as no address is picked yet). */
  preferred?: number;
};

/** The day's start times; a slot is available when it isn't too soon and a cleaner is free for the whole job. */
export function freeSlots(db: DB, q: SlotQuery, now = new Date()): { time: string; available: boolean }[] {
  const hasCleaner = capacityChecker(db, { exclude: q.exclude });
  const ms = estimatedHours(q.size, q.addons, q.areaM2) * 3_600_000;
  const preferredFree = (start: number) =>
    cleanerIsFree(db, q.preferred!, { start, end: start + ms, district: q.district, exclude: q.exclude });
  return TIME_SLOTS.map((time) => {
    const start = Date.parse(slotToISO(q.date, time));
    const fits = q.preferred ? preferredFree(start) : !hasCleaner || hasCleaner(start, start + ms, q.district);
    const available = !isTooSoon(q.date, time, now) && fits;
    return { time, available };
  });
}

type SlotOrder = {
  scheduledAt: string | null;
  apartmentSize: ApartmentSize;
  areaM2?: number | null;
  deep: boolean;
  windows: boolean;
  district: District | null;
  /** The map pin, when the client set one (the gap to her other jobs is then the drive, not the flat 30 minutes). */
  location?: Location | null;
};

/** Whether a cleaner is free for the order; always for "as soon as possible", and while there are no cleaners yet. */
export function slotAvailable(db: DB, o: SlotOrder, { exclude }: { exclude?: number } = {}): boolean {
  if (!o.scheduledAt) return true; // "As soon as possible" is always open; the dispatcher finds someone.
  const hasCleaner = capacityChecker(db, { exclude });
  if (!hasCleaner) return true;
  const start = new Date(o.scheduledAt).getTime();
  if (Number.isNaN(start)) return true; // createOrder answers invalid_time.
  const end = start + estimatedHours(o.apartmentSize, { deep: o.deep, windows: o.windows }, o.areaM2) * 3_600_000;
  return hasCleaner(start, end, o.district, o.location);
}

/** Refuses a scheduled order when no cleaner is free for it (only once there are cleaners). */
export function assertSlotAvailable(db: DB, o: SlotOrder, opts: { exclude?: number } = {}) {
  if (!slotAvailable(db, o, opts)) throw new HttpError(409, 'slot_unavailable');
}
