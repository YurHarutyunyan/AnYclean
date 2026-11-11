import { areaText } from '../../../shared/pricing';
// Reminders to cleaners (the evening before, or as soon as a near job is assigned), by SMS (cleaners don't need an app), and their 1/2 replies.
import { DAY_MS, YEREVAN_OFFSET_MS } from '../../../shared/booking';
import { DISTRICT_NAMES, type District } from '../../../shared/districts';
import { normalizePhone } from '../../../shared/validation';
import type { DB } from '../db';
import { setConfirmation } from './orders';

/** Sends a text message to a cleaner's phone. */
export type CleanerNotifier = { name: string; send: (phone: string, text: string) => Promise<void> };

/** Development: prints the message in the server log. Replaced by an SMS provider in production. */
export const consoleNotifier: CleanerNotifier = {
  name: 'console',
  send: async (phone, text) => console.log(`SMS to ${phone}: ${text}`),
};

/** Reminders go out from this hour (Yerevan time) for the next day's jobs. */
export const REMINDER_HOUR = 19;
/** A job starting sooner than this that was never reminded (assigned late, server was down) is texted right away. */
export const SOON_MS = 18 * 3_600_000;
/** A scheduled job that started longer ago than this is no longer worth a text. */
const STALE_MS = 12 * 3_600_000;
/** "As soon as possible" orders older than this are left alone (forgotten in the panel, not urgent anymore). */
const STALE_ASAP_MS = 2 * 86_400_000;

const SIZE_HY: Record<string, string> = {
  studio: 'ստուդիա',
  '1': '1 սենյակ',
  '2': '2 սենյակ',
  '3': '3 սենյակ',
  '4plus': '4+ սենյակ',
};

type ReminderRow = {
  id: number;
  address: string;
  district: District | null;
  latitude: number | null;
  longitude: number | null;
  scheduled_at: string | null;
  created_at: string;
  apartment_size: string;
  area_m2?: number | null;
  area_exact?: number;
  deep: number;
  windows: number;
  cleaner_phone: string;
};

/** Start of the Yerevan calendar day that `ms` falls on, as a UTC timestamp. */
function yerevanDayStart(ms: number): number {
  const local = new Date(ms + YEREVAN_OFFSET_MS);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - YEREVAN_OFFSET_MS;
}

/** When the job is, in Armenian: "today 10:00", "tomorrow 10:00", a date, or "as soon as possible". */
function whenText(scheduledAt: string | null, now: Date): string {
  if (!scheduledAt) return 'հնարավորինս շուտ';
  const at = new Date(scheduledAt).getTime();
  const local = new Date(at + YEREVAN_OFFSET_MS);
  const time = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
  const days = Math.round((yerevanDayStart(at) - yerevanDayStart(now.getTime())) / DAY_MS);
  if (days === 0) return `այսօր ${time}`;
  if (days === 1) return `վաղը ${time}`;
  return `${String(local.getUTCDate()).padStart(2, '0')}.${String(local.getUTCMonth() + 1).padStart(2, '0')} ${time}`;
}

/** The message a cleaner gets, in Armenian. */
export function reminderText(o: ReminderRow, now = new Date()): string {
  const when = whenText(o.scheduled_at, now);
  const size = SIZE_HY[o.apartment_size] ?? o.apartment_size;
  const job = [o.area_m2 ? `${size}, ${areaText(o.area_m2, o.area_exact !== 0)} մ²` : size, o.deep && 'խորը մաքրում', o.windows && 'պատուհաններ']
    .filter(Boolean)
    .join(', ');
  const where = o.district ? `${o.address} (${DISTRICT_NAMES[o.district].hy})` : o.address;
  const map =
    o.latitude !== null && o.longitude !== null ? ` Քարտեզ՝ https://yandex.com/maps/?pt=${o.longitude},${o.latitude}&z=17` : '';
  return `AnYclean #${o.id}: ${when}, ${where}. ${job}.${map} Պատասխանեք 1՝ հաստատելու համար, 2՝ եթե չեք կարող։`;
}

/**
 * Texts each cleaner about her assigned jobs, once per assignment: from 19:00 Yerevan time about tomorrow's
 * jobs, and at any time about a job today starting within the next 18 hours, or an "as soon as possible" one,
 * that she hasn't been told about yet (assigned late, or the server was down at 19:00). Returns the order ids that were reminded. Run it every few minutes.
 */
export async function sendReminders(db: DB, notifier: CleanerNotifier, now = new Date()): Promise<number[]> {
  const t = now.getTime();
  const todayStart = yerevanDayStart(t);
  const evening = new Date(t + YEREVAN_OFFSET_MS).getUTCHours() >= REMINDER_HOUR;
  // From 19:00: up to the end of tomorrow. Before that: today's jobs up to 18 hours ahead (tomorrow's wait for 19:00).
  const from = new Date(t - STALE_MS).toISOString();
  const to = new Date(evening ? todayStart + 2 * DAY_MS : Math.min(t + SOON_MS, todayStart + DAY_MS)).toISOString();
  const rows = db
    .prepare(
      `SELECT orders.id, address, district, latitude, longitude, scheduled_at, orders.created_at, apartment_size, area_m2, area_exact,
         deep, windows, cleaners.phone AS cleaner_phone
       FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE orders.status = 'assigned' AND reminder_sent_at IS NULL
         AND (scheduled_at >= ? AND scheduled_at < ? OR scheduled_at IS NULL AND orders.created_at >= ?)
       ORDER BY COALESCE(scheduled_at, orders.created_at)`,
    )
    .all(from, to, new Date(t - STALE_ASAP_MS).toISOString()) as ReminderRow[];
  const sent: number[] = [];
  for (const row of rows) {
    try {
      await notifier.send(row.cleaner_phone, reminderText(row, now));
      db.prepare('UPDATE orders SET reminder_sent_at = ? WHERE id = ?').run(now.toISOString(), row.id);
      sent.push(row.id);
    } catch (err) {
      // Left unmarked, so the next run tries again.
      console.error(`Reminder for order #${row.id} failed`, err);
    }
  }
  return sent;
}

/**
 * A cleaner's SMS reply: "1" confirms, "2" declines their soonest reminded job that still waits for an answer.
 * Returns the order id it applied to, or null if the message wasn't a reply to a reminder.
 */
export function handleReply(db: DB, from: string, text: string): number | null {
  const phone = normalizePhone(from) ?? from;
  // Only a leading "1" or "2" as its own word counts: "12 minutes late", "2pm?" and "1.5" are ordinary messages.
  const digit = /^([12])(?!\d)(?![:.,]\d)(?!\s*(?:am|pm)\b)/i.exec(text.trim())?.[1];
  const answer = digit === '1' ? 'confirmed' : digit === '2' ? 'declined' : null;
  if (!answer) return null;
  const row = db
    .prepare(
      `SELECT orders.id FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE cleaners.phone = ? AND orders.status = 'assigned' AND cleaner_confirmation = 'pending'
         AND reminder_sent_at IS NOT NULL
       ORDER BY COALESCE(scheduled_at, orders.created_at) LIMIT 1`,
    )
    .get(phone) as { id: number } | undefined;
  if (!row) return null;
  setConfirmation(db, row.id, answer);
  return row.id;
}
