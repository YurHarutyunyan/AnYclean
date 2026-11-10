// The client changing her order's details after booking. Moving it to another time is services/reschedule.ts.
import { areaText, calculatePrice } from '../../../shared/pricing';
import { normalizePhone } from '../../../shared/validation';
import {
  CANCELLABLE,
  type EditableField,
  type EditChanges,
  type EditOrderBody,
  isFinal,
  JOB_FIELDS,
} from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { claimContactPhone } from './contactPhone';
import { startDispatch } from './dispatch';
import { addEvent, clearCleanerPosition, getClientRow, jobWindow, withdrawOffers } from './orders';
import { isPaymentStarting } from './payments';
import { notifyCleaner } from './push';
import { cleanerIsFree, slotAvailable } from './slots';

export type EditResult = 'unchanged' | 'edited' | 'kept_cleaner' | 'searching';

/**
 * Changes the client's order and records what changed, with the old and new values, as an `edited` event, so both
 * the client and the dispatcher see who changed what and when.
 *
 * - Address text, notes and the contact phone change at any time until the order is done or cancelled. The map pin
 *   stays: it is what the cleaner and the dispatch use, so a move to another place is a new order.
 * - The size, area and window washing change the price and the length of the job, so they change only while the order is
 *   still waiting for a cleaner or assigned (else `invalid_transition`), under the same rules as moving it: the booking
 *   capacity check (`slot_unavailable`), no new amount once a card payment is made or started (`card_price_change`),
 *   and no new amount on a promo order (`promo_price_change`: the discount was worked out for the old price). An
 *   assigned order keeps its cleaner when she is free for the longer or shorter job; otherwise it goes back to waiting
 *   for a cleaner.
 * - The cleaner on the job hears about any change by push (`job_changed`), or that it is no longer hers.
 */
export function editOrder(
  db: DB,
  clientId: number,
  id: number,
  input: EditOrderBody,
  now = new Date(),
): EditResult {
  const r = getClientRow(db, clientId, id);
  if (isFinal(r.status)) throw new HttpError(409, 'invalid_transition');

  const changes: EditChanges = {};
  const address = input.address?.trim();
  if (address !== undefined && address !== r.address) changes.address = [r.address, address];
  const notes = input.notes?.trim();
  if (notes !== undefined && notes !== r.notes) changes.notes = [r.notes, notes];
  let phone: string | null = null;
  if (input.phone !== undefined) {
    phone = normalizePhone(input.phone);
    if (!phone) throw new HttpError(400, 'invalid_phone');
    if (phone !== r.contact_phone) changes.phone = [r.contact_phone, phone];
  }
  const size = input.apartmentSize ?? r.apartment_size;
  if (size !== r.apartment_size) changes.apartmentSize = [r.apartment_size, size];
  const areaM2 = input.areaM2 ?? r.area_m2;
  const areaExact = input.areaM2 !== undefined ? input.areaExact !== false : r.area_exact === 1;
  // Kept as the area's text ("68" or "51–75"), as both are shown in the history.
  const shown = (m: number | null, exact: boolean) => (m === null ? null : areaText(m, exact));
  if (areaM2 !== r.area_m2 || areaExact !== (r.area_exact === 1)) {
    changes.areaM2 = [shown(r.area_m2, r.area_exact === 1), shown(areaM2, areaExact)];
  }
  const windows = input.windows ?? r.windows === 1;
  if (windows !== (r.windows === 1)) changes.windows = [r.windows === 1, windows];

  const changed = Object.keys(changes) as EditableField[];
  if (changed.length === 0) return 'unchanged';
  const jobChanged = changed.some((f) => JOB_FIELDS.includes(f));
  if (jobChanged && !CANCELLABLE.includes(r.status)) throw new HttpError(409, 'invalid_transition');

  const deep = r.deep === 1;
  const price = calculatePrice({ size, areaM2, addons: { deep, windows }, scheduledAt: r.scheduled_at, now });
  let status = r.status;
  let keepCleaner = r.cleaner_id !== null;
  if (jobChanged) {
    if (price.total !== r.total) {
      const paymentStarted =
        isPaymentStarting(db, id) ||
        (r.payment_id !== null && (r.payment_status === 'paid' || r.payment_status === 'pending'));
      if (r.payment_method === 'card' && paymentStarted) throw new HttpError(409, 'card_price_change');
      if (r.promo_code) throw new HttpError(409, 'promo_price_change');
    }
    const place = r.latitude !== null && r.longitude !== null ? { lat: r.latitude, lng: r.longitude } : null;
    const job = { scheduledAt: r.scheduled_at, apartmentSize: size, areaM2, deep, windows, district: r.district, location: place };
    if (!slotAvailable(db, job, { exclude: id })) throw new HttpError(409, 'slot_unavailable');
    const [start, end] = jobWindow({ scheduled_at: r.scheduled_at, created_at: r.created_at, hours: price.hours });
    keepCleaner =
      r.status === 'assigned' &&
      r.cleaner_id !== null &&
      cleanerIsFree(db, r.cleaner_id, { start, end, district: r.district, exclude: id, place });
    status = keepCleaner ? 'assigned' : 'searching';
  }

  db.transaction(() => {
    // Saved to the account like a phone given when booking (another account's number: `phone_taken`).
    if (phone !== null && changes.phone) claimContactPhone(db, clientId, phone);
    db.prepare('UPDATE orders SET address = ?, notes = ?, contact_phone = ? WHERE id = ?').run(
      address ?? r.address,
      notes ?? r.notes,
      changes.phone ? phone : r.contact_phone,
      id,
    );
    if (jobChanged) {
      db.prepare(
        `UPDATE orders SET apartment_size = ?, area_m2 = ?, area_exact = ?, windows = ?, hours = ?, base_price = ?, deep_price = ?,
           windows_price = ?, weekend_surcharge = ?, total = ?, status = ?, cleaner_id = ?,
           cleaner_confirmation = CASE WHEN ? THEN cleaner_confirmation ELSE NULL END
         WHERE id = ?`,
      ).run(
        size,
        areaM2,
        areaExact ? 1 : 0,
        windows ? 1 : 0,
        price.hours,
        price.base,
        price.deep,
        price.windows,
        price.weekendSurcharge,
        price.total,
        status,
        keepCleaner ? r.cleaner_id : null,
        keepCleaner ? 1 : 0,
        id,
      );
    }
    addEvent(db, id, status, { kind: 'edited', detail: JSON.stringify(changes) });
    if (jobChanged && !keepCleaner) {
      withdrawOffers(db, id);
      clearCleanerPosition(db, id);
    }
  })();

  if (r.cleaner_id !== null) notifyCleaner(db, r.cleaner_id, id, keepCleaner ? 'job_changed' : 'job_removed');
  if (!jobChanged) return 'edited';
  // Waiting for a cleaner (again, or still): the offers already out were for the old job and were withdrawn above.
  if (!keepCleaner) startDispatch(db, id, now.getTime());
  return keepCleaner ? 'kept_cleaner' : 'searching';
}
