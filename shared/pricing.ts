// Pricing shared by the app (live estimate) and the server (the price the order is saved with).
// A fixed price per apartment size (rooms, or the area when it is larger), like other cleaning services in Yerevan.
// Amounts are in AMD.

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
export const SERVICE_FEE = 0.2;

/** The fee on a price in whole dram (rounded, not snapped); the cleaner's amount is `total - serviceFee(total)`. */
export const serviceFee = (total: number) => Math.round((total * Math.round(SERVICE_FEE * 100)) / 100);

/**
 * The cash the cleaner takes from the client. A cash order: its whole price. A card order: nothing, unless its price
 * was raised on site after it was paid (`cardCharged` is what the card paid then): the difference is paid in cash.
 */
export function cashToCollect(o: { method: 'cash' | 'card'; total: number; cardCharged?: number | null }): number {
  if (o.method === 'cash') return o.total;
  return o.cardCharged == null ? 0 : Math.max(0, o.total - o.cardCharged);
}

/** What goes back to the client's card when a paid card order's price was lowered on site. */
export function refundOwed(o: { method: 'cash' | 'card'; total: number; cardCharged?: number | null }): number {
  return o.method === 'card' && o.cardCharged != null ? Math.max(0, o.cardCharged - o.total) : 0;
}

/**
 * What a finished order adds to the cleaner's balance: her share of the price, minus the cash she already holds
 * (a cash order: minus our fee; a card order: her share; a card order raised on site: her share less the cash extra).
 */
export function cleanerPosting(o: { method: 'cash' | 'card'; total: number; cardCharged?: number | null }): number {
  return o.total - serviceFee(o.total) - cashToCollect(o);
}

/** The least a cleaner can withdraw in one payout, in dram. */
export const MIN_PAYOUT = 5_000;

/**
 * The largest area (m²) each size covers. The client gives both the rooms and the area; the larger of the two sets the
 * price and hours (a 2-room flat of 92 m² is priced as 3 rooms). Past the last cap every m² adds to the 4+ price.
 */
export const AREA_CAPS: Record<ApartmentSize, number> = {
  studio: 35,
  '1': 50,
  '2': 75,
  '3': 100,
  '4plus': 130,
};
/** Above the 4+ cap: dram per m² on top of the 4+ price, and one more hour per this many m² (or part of it). */
export const LARGE_AREA_PRICE_PER_M2 = 230;
export const LARGE_AREA_M2_PER_HOUR = 30;
export const MIN_AREA_M2 = 10;
export const MAX_AREA_M2 = 1000;
/** How far the area given may be off before the price is recalculated on site (shown to the client). */
export const AREA_TOLERANCE = 0.15;

/**
 * The area ranges the client picks from, one per size: [min, max] m². The last (4+) range's max is its cap; above it
 * the client types the exact area. A picked range is stored as its max with `areaExact` false.
 */
export const AREA_RANGES: { size: ApartmentSize; min: number; max: number }[] = APARTMENT_SIZES.map((size, i) => ({
  size,
  min: i === 0 ? MIN_AREA_M2 : AREA_CAPS[APARTMENT_SIZES[i - 1]] + 1,
  max: AREA_CAPS[size],
}));

/** The range an area falls in (null above the last cap). */
export const rangeOf = (areaM2: number) => AREA_RANGES.find((r) => areaM2 <= r.max) ?? null;

/** Whether a stored area is a range's max (what a picked range is saved as). */
export const isRangeMax = (areaM2: number) => AREA_RANGES.some((r) => r.max === areaM2);

/** The area as shown: "68" for an exact one, "51–75" for a picked range, "0–35" for the first one (no unit). */
export function areaText(areaM2: number, exact = true): string {
  if (exact) return String(areaM2);
  const r = rangeOf(areaM2);
  if (!r) return String(areaM2);
  return r.min === MIN_AREA_M2 ? `0–${r.max}` : `${r.min}–${r.max}`;
}

/** The area typed by the client as a whole number of m², or null when it isn't one in MIN_AREA_M2..MAX_AREA_M2. */
export function parseAreaM2(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= MIN_AREA_M2 && n <= MAX_AREA_M2 ? n : null;
}

/** The size an order is priced as: the rooms, or a larger size when the area doesn't fit them. */
export function pricedSize(size: ApartmentSize, areaM2?: number | null): ApartmentSize {
  if (!areaM2) return size;
  const byArea = APARTMENT_SIZES.find((s) => areaM2 <= AREA_CAPS[s]) ?? '4plus';
  return APARTMENT_SIZES.indexOf(byArea) > APARTMENT_SIZES.indexOf(size) ? byArea : size;
}

/** m² above the 4+ cap. */
const extraArea = (areaM2?: number | null) => Math.max(0, (areaM2 ?? 0) - AREA_CAPS['4plus']);

/** The base cleaning price for these rooms and area. */
export function basePrice(size: ApartmentSize, areaM2?: number | null): number {
  const extra = extraArea(areaM2);
  const tier = BASE_PRICES[pricedSize(size, areaM2)];
  return extra > 0 ? snapPrice(tier + extra * LARGE_AREA_PRICE_PER_M2) : tier;
}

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

export function estimatedHours(size: ApartmentSize, addons: Addons, areaM2?: number | null): number {
  const large = Math.ceil(extraArea(areaM2) / LARGE_AREA_M2_PER_HOUR);
  return ESTIMATED_HOURS[pricedSize(size, areaM2)] + large + ADDON_IDS.reduce((sum, id) => sum + (addons[id] ? ADDON_HOURS[id] : 0), 0);
}

export function addonPrice(id: AddonId, size: ApartmentSize, areaM2?: number | null): number {
  return id === 'deep' ? snapPrice(basePrice(size, areaM2) * DEEP_EXTRA) : WINDOWS_PRICE;
}

/** Weekend in Yerevan, regardless of the device or server time zone. */
export function isWeekendInYerevan(at: Date): boolean {
  const day = new Date(at.getTime() + YEREVAN_OFFSET_MS).getUTCDay();
  return day === 0 || day === 6;
}

export type PriceInput = {
  size: ApartmentSize;
  /** The area the client gave, in m²; null on orders made before it was asked. */
  areaM2?: number | null;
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
  /** The size the price is for (larger than the rooms when the area doesn't fit them). */
  pricedAs: ApartmentSize;
};

export function calculatePrice({ size, areaM2, addons, scheduledAt, now = new Date() }: PriceInput): Price {
  const base = basePrice(size, areaM2);
  const deep = addons.deep ? addonPrice('deep', size, areaM2) : 0;
  const windows = addons.windows ? addonPrice('windows', size, areaM2) : 0;
  const when = scheduledAt ? new Date(scheduledAt) : now;
  const weekend = isWeekendInYerevan(when);
  const surcharge = weekend ? snapPrice((base + deep + windows) * WEEKEND_SURCHARGE) : 0;
  const lines = { base, deep, windows, weekendSurcharge: surcharge };
  const total = snapPrice(base + deep + windows + surcharge);
  const rounding = foldRounding(lines, total);
  return { ...lines, total, rounding, hours: estimatedHours(size, addons, areaM2), pricedAs: pricedSize(size, areaM2) };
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

/** A discount never takes the order below this (a card payment needs something to charge) (an allowed price). */
export const MIN_PAYABLE = 1200;

/**
 * A promo order's total when its undiscounted price changes (moved to a day that costs differently): the same
 * discount off the new price, snapped to an allowed price and never below MIN_PAYABLE, like a fresh quote.
 */
export function reapplyDiscount(total: number, discount: number): { total: number; discount: number } {
  if (discount <= 0) return { total, discount: 0 };
  const discounted = Math.max(snapPrice(total - discount), Math.min(MIN_PAYABLE, total));
  return { total: discounted, discount: total - discounted };
}
