// Booking calendar shared by the app (date and time pickers) and the server (free slots).
// Everything is Yerevan time: the service only runs in Armenia, whatever time zone the phone or server is in.

/** Start times offered in the order form, Yerevan time. */
export const TIME_SLOTS = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];

/** Earliest bookable slot is this many hours after the start of the current hour. */
export const MIN_LEAD_HOURS = 2;

export const BOOKING_DAYS_AHEAD = 14;

// Armenia has no daylight saving time, so Yerevan is always UTC+4.
export const YEREVAN_OFFSET_MS = 4 * 3_600_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Today's date in Yerevan, YYYY-MM-DD. */
export function yerevanDateKey(now = new Date()): string {
  return new Date(now.getTime() + YEREVAN_OFFSET_MS).toISOString().slice(0, 10);
}

/** A real calendar date in YYYY-MM-DD form. */
export function isDateKey(key: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** The calendar parts of a date key; `weekday` is 0 for Sunday. */
export function dateParts(key: string): { year: number; month: number; day: number; weekday: number } {
  const [y, m, d] = key.split('-').map(Number);
  return { year: y, month: m - 1, day: d, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

export function addDays(key: string, days: number): string {
  const { year, month, day } = dateParts(key);
  return new Date(Date.UTC(year, month, day + days)).toISOString().slice(0, 10);
}

/** The slot as an ISO timestamp with Yerevan's fixed offset. */
export function slotToISO(dateKey: string, time: string): string {
  return `${dateKey}T${time}:00+04:00`;
}

/** Too close to now (or past) to book: before the current Yerevan hour plus the lead time. */
export function isTooSoon(dateKey: string, time: string, now = new Date()): boolean {
  const hourStart = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  return Date.parse(slotToISO(dateKey, time)) < hourStart + MIN_LEAD_HOURS * HOUR_MS;
}

/** Cleaners can say they are free this many days ahead (today included). */
export const FREE_TIME_DAYS_AHEAD = 30;

/** Midnight Yerevan time starting the day, in ms. */
export function dayStartMs(dateKey: string): number {
  return Date.parse(`${dateKey}T00:00:00+04:00`);
}
