// The price recalculated on site: the cleaner measures the apartment and tells the dispatcher, who enters it in the
// panel. The client was told an approximate area is fine within AREA_TOLERANCE; beyond it the price follows the
// measurement. If the client disagrees, the dispatcher sorts it out with her by phone before entering it.
import { AREA_TOLERANCE, type ApartmentSize, areaText, calculatePrice, rangeOf, snapPrice } from '../../../shared/pricing';
import type { OrderStatus } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { addEvent, getRow } from './orders';
import { isPaymentStarting } from './payments';
import { MIN_PAYABLE } from './promo';
import { notifyOrder } from './push';

/** A cleaner is on the job (or just finished it, before the money is settled). */
export const REMEASURE_STATUSES: OrderStatus[] = ['assigned', 'on_the_way', 'in_progress', 'done'];

export type Measurement = { apartmentSize: ApartmentSize; areaM2: number };

/**
 * Whether the measured apartment is within what the client was promised: the same rooms, and the area within the
 * tolerance of the figure given, or of the range picked (from its min less the tolerance to its max plus it).
 */
export function withinTolerance(
  given: { apartmentSize: ApartmentSize; areaM2: number | null; areaExact?: boolean },
  measured: Measurement,
) {
  if (given.apartmentSize !== measured.apartmentSize || given.areaM2 === null) return false;
  const range = given.areaExact === false ? rangeOf(given.areaM2) : null;
  const [min, max] = range ? [range.min, range.max] : [given.areaM2, given.areaM2];
  return measured.areaM2 >= min * (1 - AREA_TOLERANCE) && measured.areaM2 <= max * (1 + AREA_TOLERANCE);
}

/**
 * Sets the measured rooms and area and recalculates the price and hours, keeping the add-ons, the weekend rule (by the
 * booked time, or when an "as soon as possible" order was made) and a promo's discount in dram.
 *
 * - Refused when the measurement is within the tolerance (`within_tolerance`), when the order isn't in
 *   REMEASURE_STATUSES or is already settled (`invalid_transition`), and while a card payment is under way
 *   (`payment_pending`).
 * - A paid card order keeps what its card was charged (`card_charged`, the first time): a higher price is paid in
 *   cash to the cleaner, a lower one is refunded by the team (see shared/pricing cashToCollect and refundOwed).
 * - Recorded as a `remeasured` event by the dispatcher, with the old and new size, area and total; the client and the
 *   cleaner are told.
 */
export function remeasureOrder(db: DB, id: number, m: Measurement, dispatcherId: number) {
  const r = getRow(db, id);
  if (!REMEASURE_STATUSES.includes(r.status) || r.settled_at) throw new HttpError(409, 'invalid_transition');
  if (withinTolerance({ apartmentSize: r.apartment_size, areaM2: r.area_m2, areaExact: r.area_exact === 1 }, m)) {
    throw new HttpError(409, 'within_tolerance');
  }
  if (r.payment_method === 'card' && (r.payment_status === 'pending' || isPaymentStarting(db, id))) {
    throw new HttpError(409, 'payment_pending');
  }
  const price = calculatePrice({
    size: m.apartmentSize,
    areaM2: m.areaM2,
    addons: { deep: r.deep === 1, windows: r.windows === 1 },
    scheduledAt: r.scheduled_at ?? r.created_at,
  });
  // The promo's discount stays the same amount of dram (snapped, and never below what a card payment needs).
  const total = r.promo_code
    ? Math.max(snapPrice(price.total - r.discount), Math.min(MIN_PAYABLE, price.total))
    : price.total;
  const cardCharged = r.payment_method === 'card' && r.payment_status === 'paid' ? (r.card_charged ?? r.total) : null;
  const detail = {
    apartmentSize: [r.apartment_size, m.apartmentSize],
    areaM2: [r.area_m2 === null ? null : areaText(r.area_m2, r.area_exact === 1), areaText(m.areaM2)],
    total: [r.total, total],
  };
  db.transaction(() => {
    db.prepare(
      `UPDATE orders SET apartment_size = ?, area_m2 = ?, area_exact = 1, hours = ?, base_price = ?, deep_price = ?, windows_price = ?,
         weekend_surcharge = ?, total = ?, original_total = CASE WHEN promo_code IS NULL THEN original_total ELSE ? END,
         discount = CASE WHEN promo_code IS NULL THEN discount ELSE ? END, card_charged = ?
       WHERE id = ?`,
    ).run(
      m.apartmentSize,
      m.areaM2,
      price.hours,
      price.base,
      price.deep,
      price.windows,
      price.weekendSurcharge,
      total,
      price.total,
      price.total - total,
      cardCharged,
      id,
    );
    addEvent(db, id, r.status, { dispatcherId, kind: 'remeasured', detail: JSON.stringify(detail) });
  })();
  notifyOrder(db, id, 'remeasured');
  return { from: r.total, to: total };
}

/** The team sent a lowered price's difference back to the client's card. */
export function markPartialRefunded(db: DB, id: number, dispatcherId: number) {
  const r = getRow(db, id);
  if (r.card_charged === null || r.card_charged <= r.total || r.partial_refunded_at) {
    throw new HttpError(409, 'not_refund_due');
  }
  db.prepare(
    "UPDATE orders SET partial_refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), partial_refunded_by = ? WHERE id = ?",
  ).run(dispatcherId, id);
}
