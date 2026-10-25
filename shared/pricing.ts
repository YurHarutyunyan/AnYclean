// Pricing shared by the app (live estimate) and the server (the price the order is saved with).
// Values are placeholders until real rates are decided.

export const HOURLY_RATE = 5000;
export const MIN_HOURS = 2;
export const MAX_HOURS = 10;
export const WEEKEND_SURCHARGE = 0.1;

export const APARTMENT_SIZES = ['studio', '1', '2', '3', '4plus'] as const;
export type ApartmentSize = (typeof APARTMENT_SIZES)[number];

export const SUGGESTED_HOURS: Record<ApartmentSize, number> = {
  studio: 2,
  '1': 2,
  '2': 3,
  '3': 4,
  '4plus': 5,
};

export const ADDON_IDS = ['deep', 'windows'] as const;
export type AddonId = (typeof ADDON_IDS)[number];
export type Addons = Record<AddonId, boolean>;

export const ADDON_HOURS: Record<AddonId, number> = { deep: 2, windows: 1 };

// Armenia has no daylight saving time, so Yerevan is always UTC+4.
const YEREVAN_OFFSET_MS = 4 * 60 * 60 * 1000;

export function clampHours(hours: number): number {
  return Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(hours)));
}

export function suggestedHours(size: ApartmentSize, addons: Addons): number {
  const extra = ADDON_IDS.reduce((sum, id) => sum + (addons[id] ? ADDON_HOURS[id] : 0), 0);
  return clampHours(SUGGESTED_HOURS[size] + extra);
}

/** Weekend in Yerevan, regardless of the device or server time zone. */
export function isWeekendInYerevan(at: Date): boolean {
  const day = new Date(at.getTime() + YEREVAN_OFFSET_MS).getUTCDay();
  return day === 0 || day === 6;
}

export type PriceInput = {
  hours: number;
  /** ISO timestamp, or null for "as soon as possible" (priced by the current time). */
  scheduledAt: string | null;
  now?: Date;
};

export type Price = { hours: number; rate: number; base: number; weekendSurcharge: number; total: number };

export function calculatePrice({ hours, scheduledAt, now = new Date() }: PriceInput): Price {
  const h = clampHours(hours);
  const base = h * HOURLY_RATE;
  const when = scheduledAt ? new Date(scheduledAt) : now;
  const weekendSurcharge = isWeekendInYerevan(when) ? Math.round((base * WEEKEND_SURCHARGE) / 100) * 100 : 0;
  return { hours: h, rate: HOURLY_RATE, base, weekendSurcharge, total: base + weekendSurcharge };
}

export function formatAMD(n: number): string {
  return `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ֏`;
}
