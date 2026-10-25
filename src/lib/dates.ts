import { BOOKING_DAYS_AHEAD, MIN_LEAD_HOURS, TIME_SLOTS } from '@/data/catalog';

/** Local-date key in YYYY-MM-DD form. */
export function toDateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function isWeekend(key: string): boolean {
  const day = fromDateKey(key).getDay();
  return day === 0 || day === 6;
}

export function upcomingDates(now = new Date()): string[] {
  return Array.from({ length: BOOKING_DAYS_AHEAD }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    return toDateKey(d);
  });
}

/** Slots for a day; today's slots that are too soon are unavailable. */
export function slotsFor(dateKey: string, now = new Date()): { time: string; available: boolean }[] {
  const isToday = dateKey === toDateKey(now);
  return TIME_SLOTS.map((time) => {
    const hour = Number(time.slice(0, 2));
    return { time, available: !(isToday && hour < now.getHours() + MIN_LEAD_HOURS) };
  });
}

/**
 * The slot as an ISO timestamp. Slots are Yerevan times (the service only runs in Armenia),
 * so the offset is fixed rather than taken from the device.
 */
export function slotToISO(dateKey: string, time: string): string {
  return `${dateKey}T${time}:00+04:00`;
}
