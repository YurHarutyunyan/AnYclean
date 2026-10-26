// The client moving an order to another time (the rule is in shared/policy.ts).
import { isLateChange } from '../../../shared/policy';
import { calculatePrice } from '../../../shared/pricing';
import { CANCELLABLE } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { addEvent, assertBookableTime, getClientRow, jobWindow } from './orders';
import { notifyOrder } from './push';
import { cleanerIsFree, slotAvailable } from './slots';

export type RescheduleResult = 'unchanged' | 'kept_cleaner' | 'searching';

/**
 * Moves the client's order (still waiting for a cleaner, or assigned) to another start time, with the same
 * capacity rules as booking. An assigned order keeps its cleaner when she is free at the new time; otherwise it
 * goes back to waiting for a cleaner, and the time must have another free cleaner (else `slot_unavailable`).
 * Either way she must confirm again and gets a new reminder. The price follows the new time (weekend or not);
 * a card payment already made or started for the old amount can't change (`card_price_change`).
 * Moving less than FREE_CANCEL_HOURS before the old start is allowed but flagged "moved late" for the dispatcher.
 * The client gets a push saying whether the cleaner stays or a new one is being found.
 */
export function rescheduleOrder(
  db: DB,
  clientId: number,
  id: number,
  scheduledAt: string,
  now = new Date(),
): RescheduleResult {
  const r = getClientRow(db, clientId, id);
  if (!CANCELLABLE.includes(r.status)) throw new HttpError(409, 'invalid_transition');
  assertBookableTime(scheduledAt, now);
  const newAt = new Date(scheduledAt).toISOString();
  if (newAt === r.scheduled_at) return 'unchanged';

  const addons = { deep: r.deep === 1, windows: r.windows === 1 };
  const price = calculatePrice({ size: r.apartment_size, addons, scheduledAt: newAt, now });
  const paymentStarted = r.payment_id !== null && (r.payment_status === 'paid' || r.payment_status === 'pending');
  if (r.payment_method === 'card' && paymentStarted && price.total !== r.total) {
    throw new HttpError(409, 'card_price_change');
  }

  const [start, end] = jobWindow({ scheduled_at: newAt, created_at: r.created_at, hours: r.hours });
  const keepCleaner =
    r.status === 'assigned' &&
    r.cleaner_id !== null &&
    cleanerIsFree(db, r.cleaner_id, { start, end, district: r.district, exclude: id });
  if (!keepCleaner) {
    const order = { scheduledAt: newAt, apartmentSize: r.apartment_size, ...addons, district: r.district };
    if (!slotAvailable(db, order, { exclude: id })) throw new HttpError(409, 'slot_unavailable');
  }
  const late = isLateChange({ scheduledAt: r.scheduled_at, status: r.status }, now);
  const status = keepCleaner ? 'assigned' : 'searching';

  db.transaction(() => {
    db.prepare(
      `UPDATE orders SET scheduled_at = ?, base_price = ?, deep_price = ?, windows_price = ?, weekend_surcharge = ?,
         total = ?, status = ?, cleaner_id = ?, cleaner_confirmation = ?, reminder_sent_at = NULL,
         late_change = CASE WHEN ? THEN 'moved' ELSE late_change END
       WHERE id = ?`,
    ).run(
      newAt,
      price.base,
      price.deep,
      price.windows,
      price.weekendSurcharge,
      price.total,
      status,
      keepCleaner ? r.cleaner_id : null,
      keepCleaner ? 'pending' : null,
      late ? 1 : 0,
      id,
    );
    // The old start (null: it was "as soon as possible"), so the dispatcher sees what changed.
    addEvent(db, id, status, { kind: 'rescheduled', detail: r.scheduled_at });
  })();
  // The client's other phones (and a record on this one) learn whether the cleaner stays or a new one is found.
  notifyOrder(db, id, 'rescheduled');
  return keepCleaner ? 'kept_cleaner' : 'searching';
}
