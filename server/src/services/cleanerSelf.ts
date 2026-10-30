// Cleaners in the app: applying to work, verification (selfie, ID, kit), choosing where they work and when they
// are free, going on and off duty.
import { addDays, dayStartMs, FREE_TIME_DAYS_AHEAD, HOUR_MS, isDateKey, yerevanDateKey } from '../../../shared/booking';
import type { District } from '../../../shared/districts';
import type { PhotoGuide } from '../../../shared/guided';
import type { KitItem } from '../../../shared/kit';
import {
  type CleanerApplication,
  type CleanerDocument,
  type CleanerHome,
  type CleanerSelf,
  type FreeDay,
  type FreePeriod,
  type NewFreePeriods,
  REQUIRED_DOCUMENTS,
  type User,
} from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { releaseStaleOffers } from './dispatch';
import { favouriteCount } from './favourites';
import { getCleaner } from './orders';
import { alertApplicationSubmitted } from './ownerAlerts';
import { notifyApplicant } from './push';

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
  const { submitted_at } = db.prepare('SELECT submitted_at FROM cleaners WHERE id = ?').get(cleanerId) as {
    submitted_at: string | null;
  };
  return {
    status: c.status,
    favouritedBy: favouriteCount(db, cleanerId),
    submitted: c.status !== 'pending' || submitted_at !== null,
    active: c.active,
    onDuty: c.onDuty,
    districts: c.districts,
    periods: upcomingPeriods(db, cleanerId),
    home: c.home,
    about: c.about,
    documents: c.documents,
    kitItems: c.kitItems,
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
 * Applies to work as a cleaner, under the account's name and phone. Saved as a draft (`pending`, inactive,
 * not yet in the dispatcher's list): the application is sent with submitOwnApplication once the selfie and the ID
 * front are uploaded. A rejected application can be sent again; a pending or approved one can't (`already_applied`).
 * Free times are added afterwards (addFreePeriods), while pending too.
 */
export function applyAsCleaner(db: DB, user: User, body: CleanerApplication): CleanerSelf {
  checkAreas(body.districts);
  // A cleaner card needs a number to call; a password sign-up that never ordered has none.
  if (!user.phone) throw new HttpError(400, 'phone_required');
  const id = ownId(db, user.id);
  const values = {
    name: user.name,
    phone: user.phone,
    districts: JSON.stringify(body.districts),
    about: body.about,
    userId: user.id,
    lat: body.home.location.lat,
    lng: body.home.location.lng,
    homeAddress: body.home.address,
  };
  if (id === null) {
    db.prepare(
      `INSERT INTO cleaners (name, phone, districts, about, user_id, status, active, applied_at, home_lat, home_lng,
         home_address)
       VALUES (@name, @phone, @districts, @about, @userId, 'pending', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         @lat, @lng, @homeAddress)`,
    ).run(values);
  } else {
    const { changes } = db
      .prepare(
        `UPDATE cleaners SET name = @name, phone = @phone, districts = @districts, about = @about,
           home_lat = @lat, home_lng = @lng, home_address = @homeAddress,
           status = 'pending', active = 0, submitted_at = NULL, draft_reminders = 0, draft_reminded_at = NULL,
           applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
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

/** Her home pin: where automatic offers measure the distance from. Pending applicants can change it too. */
export function setOwnHome(db: DB, userId: number, home: CleanerHome): CleanerSelf {
  const id = workingId(db, userId);
  db.prepare('UPDATE cleaners SET home_lat = ?, home_lng = ?, home_address = ? WHERE id = ?').run(
    home.location.lat,
    home.location.lng,
    home.address,
    id,
  );
  return self(db, id);
}

/** The few words about herself that clients see on her card (cut to 140 characters there). Pending applicants too. */
export function setOwnAbout(db: DB, userId: number, about: string): CleanerSelf {
  const id = workingId(db, userId);
  db.prepare('UPDATE cleaners SET about = ? WHERE id = ?').run(about, id);
  return self(db, id);
}

/** Ranges one day may have in one request. */
const MAX_RANGES_PER_DAY = 6;

/**
 * Adds free times, each day with its own ranges (`days`) or, the older shape, the same hours on each of `dates`.
 * All is checked before anything is saved. Ranges on one day must not overlap each other (touching is fine); a
 * range that overlaps or touches one she already has on that day joins it, so a job across both fits, unless the
 * day has `replace`, which swaps her periods of that day for the new ones. Dates run from today to
 * FREE_TIME_DAYS_AHEAD days on; today's hours must not be over yet.
 */
export function addFreePeriods(db: DB, userId: number, body: NewFreePeriods, now = new Date()): CleanerSelf {
  const id = workingId(db, userId);
  const today = yerevanDateKey(now);
  const last = addDays(today, FREE_TIME_DAYS_AHEAD - 1);
  const bad = () => new HttpError(400, 'invalid_period');
  let days: FreeDay[];
  if ('days' in body) {
    days = body.days;
  } else {
    days = [...new Set(body.dates)].map((date) => ({ date, ranges: [{ from: body.from, to: body.to }] }));
  }
  if (days.length === 0 || new Set(days.map((d) => d.date)).size !== days.length) throw bad();
  let over = false;
  for (const day of days) {
    if (!isDateKey(day.date) || day.date < today || day.date > last) throw bad();
    if (day.ranges.length === 0 || day.ranges.length > MAX_RANGES_PER_DAY) throw bad();
    for (const { from, to } of day.ranges) {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 24 || from >= to) throw bad();
      if (dayStartMs(day.date) + to * HOUR_MS <= now.getTime()) over = true;
    }
    const sorted = [...day.ranges].sort((x, y) => x.from - y.from);
    if (sorted.some((r, i) => i > 0 && r.from < sorted[i - 1].to)) throw new HttpError(400, 'periods_overlap');
  }
  if (over) throw new HttpError(400, 'period_over');

  const overlapping = db.prepare(
    'SELECT id, start_at, end_at FROM cleaner_periods WHERE cleaner_id = ? AND start_at <= ? AND end_at >= ?',
  );
  const remove = db.prepare('DELETE FROM cleaner_periods WHERE id = ?');
  const insert = db.prepare('INSERT INTO cleaner_periods (cleaner_id, start_at, end_at) VALUES (?, ?, ?)');
  db.transaction(() => {
    // Old periods are of no use: nothing can be booked in them.
    db.prepare('DELETE FROM cleaner_periods WHERE cleaner_id = ? AND end_at < ?').run(id, dayStartMs(today));
    for (const { date, ranges, replace } of days) {
      const day = dayStartMs(date);
      if (replace) {
        db.prepare('DELETE FROM cleaner_periods WHERE cleaner_id = ? AND start_at >= ? AND end_at <= ?').run(
          id,
          day,
          day + 24 * HOUR_MS,
        );
      }
      for (const range of ranges) {
        let start = day + range.from * HOUR_MS;
        let end = day + range.to * HOUR_MS;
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
    }
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM cleaner_periods WHERE cleaner_id = ?').get(id) as {
      n: number;
    };
    if (n > MAX_FREE_PERIODS) throw new HttpError(400, 'too_many_periods');
  })();
  if (days.some((d) => d.replace)) releaseStaleOffers(db);
  return self(db, id);
}

/** Removes one of her free periods. Jobs already assigned in it stay hers. */
export function removeFreePeriod(db: DB, userId: number, periodId: number): CleanerSelf {
  const id = workingId(db, userId);
  const { changes } = db.prepare('DELETE FROM cleaner_periods WHERE id = ? AND cleaner_id = ?').run(periodId, id);
  if (!changes) throw new HttpError(404, 'not_found');
  releaseStaleOffers(db);
  return self(db, id);
}

/** On duty: she takes new jobs. Only for approved cleaners. Jobs already assigned to her stay hers. */
export function setOwnDuty(db: DB, userId: number, onDuty: boolean): CleanerSelf {
  const { changes } = db
    .prepare("UPDATE cleaners SET on_duty = ? WHERE user_id = ? AND status = 'approved'")
    .run(onDuty ? 1 : 0, userId);
  if (!changes) throw new HttpError(404, 'not_cleaner');
  if (!onDuty) releaseStaleOffers(db);
  return getOwnCleaner(db, userId)!;
}

/** The cleaner of this account while her application waits (`not_pending` otherwise: verification is closed). */
function pendingId(db: DB, userId: number): number {
  const row = db.prepare("SELECT id FROM cleaners WHERE user_id = ? AND status = 'pending'").get(userId) as
    | { id: number }
    | undefined;
  if (!row) throw new HttpError(409, 'not_pending');
  return row.id;
}

/** Throws unless the applicant can still send verification photos. Called before the upload is accepted. */
export function assertCanVerify(db: DB, userId: number) {
  pendingId(db, userId);
}

/**
 * Saves a verification photo (already in photo storage under `key`), replacing the one of that kind.
 * Returns the replaced photo's key, for the caller to delete the file.
 */
export function saveOwnDocument(
  db: DB,
  userId: number,
  kind: CleanerDocument,
  key: string,
  guide: PhotoGuide,
): string | null {
  const id = pendingId(db, userId);
  return db.transaction(() => {
    const old = db.prepare('SELECT storage_key FROM cleaner_documents WHERE cleaner_id = ? AND kind = ?').get(id, kind) as
      | { storage_key: string }
      | undefined;
    db.prepare(
      `INSERT INTO cleaner_documents (cleaner_id, kind, storage_key, guided, guided_steps, guided_note)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (cleaner_id, kind) DO UPDATE SET storage_key = excluded.storage_key,
         guided = excluded.guided, guided_steps = excluded.guided_steps, guided_note = excluded.guided_note,
         uploaded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    ).run(id, kind, key, guide.guided ? 1 : 0, guide.steps.join(','), guide.note);
    return old?.storage_key ?? null;
  })();
}

/**
 * Sends the application to the dispatchers. Refused until the selfie (`selfie_required`) and the ID front
 * (`id_required`) are stored. Sending again changes nothing.
 */
export function submitOwnApplication(db: DB, userId: number): CleanerSelf {
  const id = pendingId(db, userId);
  db.transaction(() => {
    const kinds = (db.prepare('SELECT kind FROM cleaner_documents WHERE cleaner_id = ?').all(id) as { kind: string }[]).map(
      (d) => d.kind,
    );
    if (!kinds.includes('selfie')) throw new HttpError(409, 'selfie_required');
    if (!kinds.includes('id_front')) throw new HttpError(409, 'id_required');
    db.prepare(
      `UPDATE cleaners SET submitted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND submitted_at IS NULL`,
    ).run(id);
  })();
  alertApplicationSubmitted(db, id);
  return self(db, id);
}

/** Drafts left unfinished this long are deleted with their photos. */
export const DRAFT_TTL_MS = 14 * 86_400_000;

/**
 * Deletes applications never submitted and untouched for DRAFT_TTL_MS: the draft row (and her free times) and its
 * photo rows. Returns the photo keys, for the caller to delete the files. The account stays; she can apply again.
 */
export function dropAbandonedDrafts(db: DB, now = Date.now()): string[] {
  const before = new Date(now - DRAFT_TTL_MS).toISOString();
  return db.transaction(() => {
    const drafts = db
      .prepare(
        `SELECT id FROM cleaners WHERE status = 'pending' AND submitted_at IS NULL AND applied_at < ?
           AND NOT EXISTS (SELECT 1 FROM cleaner_documents d WHERE d.cleaner_id = cleaners.id AND d.uploaded_at >= ?)`,
      )
      .all(before, before) as { id: number }[];
    const keys: string[] = [];
    for (const { id } of drafts) {
      keys.push(...dropDocuments(db, id));
      db.prepare('DELETE FROM cleaners WHERE id = ?').run(id);
    }
    return keys;
  })();
}

/** The kit items she says she has (the dispatcher checks them against the kit photo). */
export function setOwnKit(db: DB, userId: number, items: KitItem[]): CleanerSelf {
  const id = pendingId(db, userId);
  db.prepare('UPDATE cleaners SET kit_items = ? WHERE id = ?').run(JSON.stringify(items), id);
  return self(db, id);
}

/** The storage key of one of a cleaner's verification photos, for the panel. */
export function documentKey(db: DB, cleanerId: number, kind: CleanerDocument): string | undefined {
  const row = db
    .prepare('SELECT storage_key FROM cleaner_documents WHERE cleaner_id = ? AND kind = ?')
    .get(cleanerId, kind) as { storage_key: string } | undefined;
  return row?.storage_key;
}

/** Deletes a cleaner's verification photo rows; returns their keys, for the caller to delete the files. */
export function dropDocuments(db: DB, cleanerId: number): string[] {
  const keys = db.prepare('SELECT storage_key FROM cleaner_documents WHERE cleaner_id = ?').all(cleanerId) as {
    storage_key: string;
  }[];
  db.prepare('DELETE FROM cleaner_documents WHERE cleaner_id = ?').run(cleanerId);
  return keys.map((k) => k.storage_key);
}

/**
 * The dispatcher takes a pending applicant on, after checking her selfie against her ID and her kit: she becomes an
 * active cleaner, on duty. Refused with `verification_incomplete` until the selfie, ID front and kit photo are in.
 */
export function approveApplication(db: DB, id: number, dispatcherId: number | null = null) {
  db.transaction(() => {
    const kinds = (db.prepare('SELECT kind FROM cleaner_documents WHERE cleaner_id = ?').all(id) as { kind: string }[]).map(
      (d) => d.kind,
    );
    const pending = db.prepare("SELECT 1 FROM cleaners WHERE id = ? AND status = 'pending' AND submitted_at IS NOT NULL").get(id);
    if (!pending) throw new HttpError(409, 'not_pending');
    if (REQUIRED_DOCUMENTS.some((k) => !kinds.includes(k))) throw new HttpError(409, 'verification_incomplete');
    db.prepare(
      `UPDATE cleaners SET status = 'approved', active = 1, on_duty = 1, decided_by = ?,
         decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(dispatcherId, id);
  })();
  notifyApplicant(db, id, 'application_approved');
}

/**
 * Turns the application down. Her ID and selfie are not kept: the photo rows go, and the returned keys are for the
 * caller to delete the files.
 */
export function rejectApplication(db: DB, id: number, dispatcherId: number | null = null): string[] {
  const keys = db.transaction(() => {
    const { changes } = db
      .prepare(
        `UPDATE cleaners SET status = 'rejected', active = 0, decided_by = ?,
           decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND status = 'pending' AND submitted_at IS NOT NULL`,
      )
      .run(dispatcherId, id);
    if (!changes) throw new HttpError(409, 'not_pending');
    return dropDocuments(db, id);
  })();
  releaseStaleOffers(db);
  notifyApplicant(db, id, 'application_rejected');
  return keys;
}
