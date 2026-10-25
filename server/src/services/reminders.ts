// Evening-before reminders to cleaners, by SMS (cleaners don't need an app), and their 1/2 replies.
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
const YEREVAN_OFFSET_MS = 4 * 3_600_000;
const DAY_MS = 86_400_000;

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
  scheduled_at: string;
  apartment_size: string;
  deep: number;
  windows: number;
  cleaner_phone: string;
};

/** The message a cleaner gets, in Armenian. */
export function reminderText(o: ReminderRow): string {
  const local = new Date(new Date(o.scheduled_at).getTime() + YEREVAN_OFFSET_MS);
  const time = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
  const job = [SIZE_HY[o.apartment_size] ?? o.apartment_size, o.deep && 'խորը մաքրում', o.windows && 'պատուհաններ']
    .filter(Boolean)
    .join(', ');
  const where = o.district ? `${o.address} (${DISTRICT_NAMES[o.district].hy})` : o.address;
  const map =
    o.latitude !== null && o.longitude !== null ? ` Քարտեզ՝ https://yandex.com/maps/?pt=${o.longitude},${o.latitude}&z=17` : '';
  return `Havaqarar #${o.id}: վաղը ${time}, ${where}. ${job}.${map} Պատասխանեք 1՝ հաստատելու համար, 2՝ եթե չեք կարող։`;
}

/**
 * From 19:00 Yerevan time, texts each cleaner about tomorrow's assigned jobs, once per assignment.
 * Returns the order ids that were reminded. Run it every few minutes.
 */
export async function sendReminders(db: DB, notifier: CleanerNotifier, now = new Date()): Promise<number[]> {
  const local = new Date(now.getTime() + YEREVAN_OFFSET_MS);
  if (local.getUTCHours() < REMINDER_HOUR) return [];
  const todayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - YEREVAN_OFFSET_MS;
  const from = new Date(todayStart + DAY_MS).toISOString();
  const to = new Date(todayStart + 2 * DAY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT orders.id, address, district, latitude, longitude, scheduled_at, apartment_size, deep, windows,
         cleaners.phone AS cleaner_phone
       FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE orders.status = 'assigned' AND reminder_sent_at IS NULL
         AND scheduled_at >= ? AND scheduled_at < ?`,
    )
    .all(from, to) as ReminderRow[];
  const sent: number[] = [];
  for (const row of rows) {
    try {
      await notifier.send(row.cleaner_phone, reminderText(row));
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
  const answer = text.trim().startsWith('1') ? 'confirmed' : text.trim().startsWith('2') ? 'declined' : null;
  if (!answer) return null;
  const row = db
    .prepare(
      `SELECT orders.id FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE cleaners.phone = ? AND orders.status = 'assigned' AND cleaner_confirmation = 'pending'
         AND reminder_sent_at IS NOT NULL
       ORDER BY scheduled_at LIMIT 1`,
    )
    .get(phone) as { id: number } | undefined;
  if (!row) return null;
  setConfirmation(db, row.id, answer);
  return row.id;
}
