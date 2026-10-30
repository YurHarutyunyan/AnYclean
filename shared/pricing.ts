// Pricing shared by the app (live estimate) and the server (the price the order is saved with).
// A fixed price per apartment size, like other cleaning services in Yerevan. Amounts are in AMD.

import { YEREVAN_OFFSET_MS } from './booking';

export const APARTMENT_SIZES = ['studio', '1', '2', '3', '4plus'] as const;
export type ApartmentSize = (typeof APARTMENT_SIZES)[number];

export const BASE_PRICES: Record<ApartmentSize, number> = {
  studio: 10_200,
  '1': 15_800,
  '2': 20_700,
  '3': 25_800,
  '4plus': 30_200,
};

/** Deep cleaning costs this share of the base price on top of it (0.6 → ×1.6 in total). */
export const DEEP_EXTRA = 0.6;
export const WINDOWS_PRICE = 4_700;
export const WEEKEND_SURCHARGE = 0.1;

/** Our service fee, the share of an order's price we keep; the cleaner gets the rest. */
export const SERVICE_FEE = 0.15;

/** The fee on a price in whole dram (rounded, not snapped); the cleaner's amount is `total - serviceFee(total)`. */
export const serviceFee = (total: number) => Math.round((total * Math.round(SERVICE_FEE * 100)) / 100);

/** The least a cleaner can withdraw in one payout, in dram. */
export const MIN_PAYOUT = 5_000;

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

const ALLOWED_HUNDREDS = [2, 3, 7, 8];

/** True for a round hundred whose hundreds figure is 2, 3, 7 or 8 (4 700, 10 200, 15 800): placeholder prices. */
export const isAllowedPrice = (n: number) =>
  Number.isInteger(n) && n > 0 && n % 100 === 0 && ALLOWED_HUNDREDS.includes(Math.floor(n / 100) % 10);

/**
 * The nearest multiple of 100 whose hundreds figure is 2, 3, 7 or 8 (a tie goes to the lower one: 500 gives 300).
 * Zero and negatives give 0: there is nothing to charge.
 */
export function snapPrice(n: number): number {
  if (!(n > 0)) return 0;
  const hundred = Math.floor(n / 100) * 100;
  let best = 0;
  for (let c = hundred - 500; c <= hundred + 600; c += 100) {
    if (isAllowedPrice(c) && (best === 0 || Math.abs(c - n) < Math.abs(best - n))) best = c;
  }
  return best;
}

export function estimatedHours(size: ApartmentSize, addons: Addons): number {
  return ESTIMATED_HOURS[size] + ADDON_IDS.reduce((sum, id) => sum + (addons[id] ? ADDON_HOURS[id] : 0), 0);
}

export function addonPrice(id: AddonId, size: ApartmentSize): number {
  return id === 'deep' ? snapPrice(BASE_PRICES[size] * DEEP_EXTRA) : WINDOWS_PRICE;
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
  /**
   * Only when the lines cannot be nudged to add up to the snapped total: total = lines + rounding.
   * Normally the difference is folded into the last non-zero line and this stays 0.
   */
  rounding: number;
  hours: number;
};

export function calculatePrice({ size, addons, scheduledAt, now = new Date() }: PriceInput): Price {
  const base = BASE_PRICES[size];
  const deep = addons.deep ? addonPrice('deep', size) : 0;
  const windows = addons.windows ? addonPrice('windows', size) : 0;
  const when = scheduledAt ? new Date(scheduledAt) : now;
  const weekend = isWeekendInYerevan(when);
  const surcharge = weekend ? snapPrice((base + deep + windows) * WEEKEND_SURCHARGE) : 0;
  const lines = { base, deep, windows, weekendSurcharge: surcharge };
  const total = snapPrice(base + deep + windows + surcharge);
  const rounding = foldRounding(lines, total);
  return { ...lines, total, rounding, hours: estimatedHours(size, addons) };
}

/** Folds the snapping difference into the last non-zero line (in place) if it keeps the line's ending; else returns it. */
function foldRounding(lines: Record<'base' | 'deep' | 'windows' | 'weekendSurcharge', number>, total: number): number {
  const diff = total - (lines.base + lines.deep + lines.windows + lines.weekendSurcharge);
  if (diff === 0) return 0;
  const key = (['weekendSurcharge', 'windows', 'deep', 'base'] as const).find((k) => lines[k] > 0) ?? 'base';
  if (!isAllowedPrice(lines[key] + diff)) return diff;
  lines[key] += diff;
  return 0;
}

export function formatAMD(n: number): string {
  return `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ֏`;
}
