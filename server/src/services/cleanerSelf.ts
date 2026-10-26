// Cleaners in the app: applying to work, choosing where they work and when they are free, going on and off duty.
import { addDays, dayStartMs, FREE_TIME_DAYS_AHEAD, isDateKey, yerevanDateKey } from '../../../shared/booking';
import type { District } from '../../../shared/districts';
import type { CleanerApplication, CleanerSelf, FreePeriod, NewFreePeriods, User } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { getCleaner } from './orders';

const HOUR_MS = 3_600_000;
/** Free periods kept per cleaner from today on, so one account can't fill the table. */
export const MAX_FREE_PERIODS = 200;

function ownId(db: DB, userId: number): number | null {
  const row = db.prepare('SELECT id FROM cleaners WHERE user_id = ?').get(userId) as { id: number } | undefined;
  return row?.id ?? null;
}

/** Her free periods from today on, as Yerevan days and hours. */
function upcomingPeriods(db: DB, cleanerId: number, now = Date.now()): FreePeriod[] {
  const rows = db
    .prepare('SELECT id, start_at, end_at FROM cleaner_periods WHERE cleaner_id = ? AND end_at > ? ORDER BY start_at')
    .all(cleanerId, dayStartMs(yerevanDateKey(new Date(now)))) as { id: number; start_at: number; end_at: number }[];
  return rows.map((r) => {
    const date = yerevanDateKey(new Date(r.start_at));
    const day = dayStartMs(date);
    return { id: r.id, date, from: (r.start_at - day) / HOUR_MS, to: (r.end_at - day) / HOUR_MS };
  });
}

function self(db: DB, cleanerId: number): CleanerSelf {
  const c = getCleaner(db, cleanerId);
  return {
    status: c.status,
    active: c.active,
    onDuty: c.onDuty,
    districts: c.districts,
    periods: upcomingPeriods(db, cleanerId),
    about: c.about,
  };
}

/** The user's cleaner record, or null if they never applied. */
export function getOwnCleaner(db: DB, userId: number): CleanerSelf | null {
  const id = ownId(db, userId);
  return id === null ? null : self(db, id);
}

/** At least one place: in the panel no districts means "anywhere", which is not what an empty pick in the app means. */
function checkAreas(districts: District[]) {
  if (districts.length === 0) throw new HttpError(400, 'areas_required');
}

/**
 * Applies to work as a cleaner, under the account's name and phone. Waits as `pending` (inactive) for a dispatcher.
 * A rejected application can be sent again; a pending or approved one can't (`already_applied`).
 * Free times are added afterwards (addFreePeriods), while pending too.
 */
export function applyAsCleaner(db: DB, user: User, body: CleanerApplication): CleanerSelf {
  checkAreas(body.districts);
  const id = ownId(db, user.id);
  const values = {
    name: user.name,
    phone: user.phone,
    districts: JSON.stringify(body.districts),
    about: body.about,
    userId: user.id,
  };
  if (id === null) {
    db.prepare(
      `INSERT INTO cleaners (name, phone, districts, about, user_id, status, active, applied_at)
       VALUES (@name, @phone, @districts, @about, @userId, 'pending', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    ).run(values);
  } else {
    const { changes } = db
      .prepare(
        `UPDATE cleaners SET name = @name, phone = @phone, districts = @districts, about = @about,
           status = 'pending', active = 0, applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE user_id = @userId AND status = 'rejected'`,
      )
      .run(values);
    if (!changes) throw new HttpError(409, 'already_applied');
  }
  return getOwnCleaner(db, user.id)!;
}

/** The cleaner of this account, unless rejected (`not_cleaner`). */
function workingId(db: DB, userId: number): number {
  const row = db.prepare("SELECT id FROM cleaners WHERE user_id = ? AND status != 'rejected'").get(userId) as
    | { id: number }
    | undefined;
  if (!row) throw new HttpError(404, 'not_cleaner');
  return row.id;
}

/** Where she works (Yerevan districts and provinces). Pending applicants can change it too. */
export function setOwnDistricts(db: DB, userId: number, districts: District[]): CleanerSelf {
  checkAreas(districts);
  const id = workingId(db, userId);
  db.prepare('UPDATE cleaners SET districts = ? WHERE id = ?').run(JSON.stringify(districts), id);
  return self(db, id);
}

/**
 * Adds the same free hours on each date. A period that overlaps or touches another on the same day joins it, so a
 * job across both fits. Dates run from today to FREE_TIME_DAYS_AHEAD days on; today's hours must not be over yet.
 */
export function addFreePeriods(db: DB, userId: number, body: NewFreePeriods, now = new Date()): CleanerSelf {
  const id = workingId(db, userId);
  const { from, to } = body;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 24 || from >= to) {
    throw new HttpError(400, 'invalid_period');
  }
  const today = yerevanDateKey(now);
  const last = addDays(today, FREE_TIME_DAYS_AHEAD - 1);
  const dates = [...new Set(body.dates)];
  if (dates.length === 0 || dates.some((d) => !isDateKey(d) || d < today || d > last)) {
    throw new HttpError(400, 'invalid_period');
  }
  if (dates.some((d) => dayStartMs(d) + to * HOUR_MS <= now.getTime())) throw new HttpError(400, 'period_over');

  const overlapping = db.prepare(
    'SELECT id, start_at, end_at FROM cleaner_periods WHERE cleaner_id = ? AND start_at <= ? AND end_at >= ?',
  );
  const remove = db.prepare('DELETE FROM cleaner_periods WHERE id = ?');
  const insert = db.prepare('INSERT INTO cleaner_periods (cleaner_id, start_at, end_at) VALUES (?, ?, ?)');
  db.transaction(() => {
    // Old periods are of no use: nothing can be booked in them.
    db.prepare('DELETE FROM cleaner_periods WHERE cleaner_id = ? AND end_at < ?').run(id, dayStartMs(today));
    for (const date of dates) {
      const day = dayStartMs(date);
      let start = day + from * HOUR_MS;
      let end = day + to * HOUR_MS;
      // Each period stays within its day, so only that day's periods can join.
      const joined = (overlapping.all(id, end, start) as { id: number; start_at: number; end_at: number }[]).filter(
        (p) => p.start_at >= day && p.end_at <= day + 24 * HOUR_MS,
      );
      for (const p of joined) {
        start = Math.min(start, p.start_at);
        end = Math.max(end, p.end_at);
        remove.run(p.id);
      }
      insert.run(id, start, end);
    }
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM cleaner_periods WHERE cleaner_id = ?').get(id) as {
      n: number;
    };
    if (n > MAX_FREE_PERIODS) throw new HttpError(400, 'too_many_periods');
  })();
  return self(db, id);
}

/** Removes one of her free periods. Jobs already assigned in it stay hers. */
export function removeFreePeriod(db: DB, userId: number, periodId: number): CleanerSelf {
  const id = workingId(db, userId);
  const { changes } = db.prepare('DELETE FROM cleaner_periods WHERE id = ? AND cleaner_id = ?').run(periodId, id);
  if (!changes) throw new HttpError(404, 'not_found');
  return self(db, id);
}

/** On duty: she takes new jobs. Only for approved cleaners. Jobs already assigned to her stay hers. */
export function setOwnDuty(db: DB, userId: number, onDuty: boolean): CleanerSelf {
  const { changes } = db
    .prepare("UPDATE cleaners SET on_duty = ? WHERE user_id = ? AND status = 'approved'")
    .run(onDuty ? 1 : 0, userId);
  if (!changes) throw new HttpError(404, 'not_cleaner');
  return getOwnCleaner(db, userId)!;
}

/** The dispatcher takes a pending applicant on: she becomes an active cleaner, on duty. */
export function approveApplication(db: DB, id: number) {
  const { changes } = db
    .prepare("UPDATE cleaners SET status = 'approved', active = 1, on_duty = 1 WHERE id = ? AND status = 'pending'")
    .run(id);
  if (!changes) throw new HttpError(409, 'not_pending');
}

export function rejectApplication(db: DB, id: number) {
  const { changes } = db
    .prepare("UPDATE cleaners SET status = 'rejected', active = 0 WHERE id = ? AND status = 'pending'")
    .run(id);
  if (!changes) throw new HttpError(409, 'not_pending');
}
