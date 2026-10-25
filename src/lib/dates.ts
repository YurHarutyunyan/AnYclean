// Booking dates in Yerevan time (see shared/booking.ts), never the phone's time zone.
import { addDays, BOOKING_DAYS_AHEAD, dateParts, isTooSoon, TIME_SLOTS, yerevanDateKey } from '@shared/booking';

export { slotToISO } from '@shared/booking';

export type Slot = { time: string; available: boolean };

/** Today's date in Yerevan, YYYY-MM-DD. */
export function todayKey(now = new Date()): string {
  return yerevanDateKey(now);
}

export function isWeekend(key: string): boolean {
  const { weekday } = dateParts(key);
  return weekday === 0 || weekday === 6;
}

export function upcomingDates(now = new Date()): string[] {
  const today = todayKey(now);
  return Array.from({ length: BOOKING_DAYS_AHEAD }, (_, i) => addDays(today, i));
}

/** Slots for a day; the ones that are too soon are unavailable. Free cleaners are checked by the server. */
export function slotsFor(dateKey: string, now = new Date()): Slot[] {
  return TIME_SLOTS.map((time) => ({ time, available: !isTooSoon(dateKey, time, now) }));
}
