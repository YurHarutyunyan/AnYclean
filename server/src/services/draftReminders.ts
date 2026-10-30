// Pushes a draft applicant who hasn't finished her application: after 2 hours, 2 days and 7 days, three at most.
// A draft untouched for 14 days is deleted (dropAbandonedDrafts), so none is reminded after that.
import { applicationSteps } from '../../../shared/applicationSteps';
import type { DB } from '../db';
import { DRAFT_TTL_MS } from './cleanerSelf';
import { notifyApplicationReminder } from './push';

const HOUR_MS = 3_600_000;
/** How old a draft is when reminder 1, 2 and 3 are due. */
export const REMINDER_AFTER_MS = [2 * HOUR_MS, 48 * HOUR_MS, 7 * 24 * HOUR_MS] as const;
/** Two reminders are never closer than this, whatever the scheduler missed. */
const MIN_GAP_MS = 12 * HOUR_MS;
/** Yerevan is UTC+4 all year. No reminders at night: from 9:00 to 21:00 only. */
const FIRST_HOUR = 9;
const LAST_HOUR = 21;

const yerevanHour = (now: number) => new Date(now + 4 * HOUR_MS).getUTCHours();

type Draft = {
  id: number;
  user_id: number;
  applied_at: string;
  districts: string;
  home_lat: number | null;
  draft_reminders: number;
  draft_reminded_at: string | null;
};

/** Sends the reminders that are due; returns how many went out. Called by the scheduler on every run. */
export function sendDraftReminders(db: DB, now = Date.now()): number {
  const hour = yerevanHour(now);
  if (hour < FIRST_HOUR || hour >= LAST_HOUR) return 0;
  const drafts = db
    .prepare(
      `SELECT id, user_id, applied_at, districts, home_lat, draft_reminders, draft_reminded_at FROM cleaners
       WHERE status = 'pending' AND submitted_at IS NULL AND user_id IS NOT NULL AND applied_at IS NOT NULL
         AND draft_reminders < ?`,
    )
    .all(REMINDER_AFTER_MS.length) as Draft[];
  let sent = 0;
  for (const d of drafts) {
    const age = now - Date.parse(d.applied_at);
    const last = d.draft_reminded_at ? Date.parse(d.draft_reminded_at) : null;
    if (age >= DRAFT_TTL_MS || age < REMINDER_AFTER_MS[d.draft_reminders]) continue;
    if (last !== null && now - last < MIN_GAP_MS) continue;
    const documents = (
      db.prepare('SELECT kind FROM cleaner_documents WHERE cleaner_id = ?').all(d.id) as { kind: string }[]
    ).map((r) => r.kind);
    const left = applicationSteps({
      districts: JSON.parse(d.districts) as unknown[],
      home: d.home_lat !== null,
      documents,
      submitted: false,
    }).filter((s) => !s.done).length;
    // Recorded before the push: a push that fails is not repeated every run.
    db.prepare('UPDATE cleaners SET draft_reminders = draft_reminders + 1, draft_reminded_at = ? WHERE id = ?').run(
      new Date(now).toISOString(),
      d.id,
    );
    notifyApplicationReminder(db, d.user_id, left);
    sent++;
  }
  return sent;
}
