// Pricing shared by the app (live estimate) and the server (the price the order is saved with).
// A fixed price per apartment size, like other cleaning services in Yerevan. Amounts are in AMD.

import { YEREVAN_OFFSET_MS } from './booking';

export const APARTMENT_SIZES = ['studio', '1', '2', '3', '4plus'] as const;
export type ApartmentSize = (typeof APARTMENT_SIZES)[number];

export const BASE_PRICES: Record<ApartmentSize, number> = {
  studio: 12_000,
  '1': 15_000,
  '2': 20_000,
  '3': 25_000,
  '4plus': 30_000,
};

/** Deep cleaning costs this share of the base price on top of it (0.6 → ×1.6 in total). */
export const DEEP_EXTRA = 0.6;
export const WINDOWS_PRICE = 5_000;
export const WEEKEND_SURCHARGE = 0.1;

export const ADDON_IDS = ['deep', 'windows'] as const;
export type AddonId = (typeof ADDON_IDS)[number];
export type Addons = Record<AddonId, boolean>;

/** How long a job takes, for the cleaner's schedule. Not part of the price. */
export const ESTIMATED_HOURS: Record<ApartmentSize, number> = {
  studio: 2,
  '1': 2,
  '2': 3,
  '3': 4,
  '4plus': 5,
};
export const ADDON_HOURS: Record<AddonId, number> = { deep: 2, windows: 1 };

// Armenia has no daylight saving time, so Yerevan is always UTC+4.

const round100 = (n: number) => Math.round(n / 100) * 100;

export function estimatedHours(size: ApartmentSize, addons: Addons): number {
  return ESTIMATED_HOURS[size] + ADDON_IDS.reduce((sum, id) => sum + (addons[id] ? ADDON_HOURS[id] : 0), 0);
}

export function addonPrice(id: AddonId, size: ApartmentSize): number {
  return id === 'deep' ? round100(BASE_PRICES[size] * DEEP_EXTRA) : WINDOWS_PRICE;
}

/** Weekend in Yerevan, regardless of the device or server time zone. */
export function isWeekendInYerevan(at: Date): boolean {
  const day = new Date(at.getTime() + YEREVAN_OFFSET_MS).getUTCDay();
  return day === 0 || day === 6;
}

export type PriceInput = {
  size: ApartmentSize;
  addons: Addons;
  /** ISO timestamp, or null for "as soon as possible" (priced by the current time). */
  scheduledAt: string | null;
  now?: Date;
};

export type Price = {
  base: number;
  deep: number;
  windows: number;
  weekendSurcharge: number;
  total: number;
  hours: number;
};

export function calculatePrice({ size, addons, scheduledAt, now = new Date() }: PriceInput): Price {
  const base = BASE_PRICES[size];
  const deep = addons.deep ? addonPrice('deep', size) : 0;
  const windows = addons.windows ? addonPrice('windows', size) : 0;
  const when = scheduledAt ? new Date(scheduledAt) : now;
  const weekendSurcharge = isWeekendInYerevan(when) ? round100((base + deep + windows) * WEEKEND_SURCHARGE) : 0;
  return {
    base,
    deep,
    windows,
    weekendSurcharge,
    total: base + deep + windows + weekendSurcharge,
    hours: estimatedHours(size, addons),
  };
}

export function formatAMD(n: number): string {
  return `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ֏`;
}
