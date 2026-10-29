// Orders nobody will pay for or take are closed by the server: an unpaid card order holds a booking slot and one of
// the client's open orders, and an order still waiting for a cleaner after its start time can't be served any more.
import type { DB } from '../db';
import { markCancelled } from './orders';
import { notifyOrder } from './push';

/** A card order not paid this long after it was made is cancelled. */
export const UNPAID_CARD_MINUTES = 30;
/** ...unless its payment page was opened within this long: the client may be paying right now. */
export const PAYMENT_GRACE_MINUTES = 10;

/**
 * Cancels, as the server: card orders still waiting for payment after UNPAID_CARD_MINUTES, and orders still waiting
 * for a cleaner whose start time has passed ("as soon as possible" orders have none; the dispatcher handles them).
 * A paid card order cancelled this way becomes `refund_due`. The orders a repeat booking creates ahead of time are
 * not cancelled for being unpaid (the client is asked to pay in her own time), only once their time has passed.
 * The client is told by push. Returns the cancelled order ids.
 * With `unpaid: false` the unpaid card orders are left alone: the payment check didn't succeed, so a payment
 * made at the bank can't be ruled out.
 */
export function expireOrders(db: DB, now = Date.now(), { unpaid: checkUnpaid = true } = {}): number[] {
  const unpaidBefore = new Date(now - UNPAID_CARD_MINUTES * 60_000).toISOString();
  const startedBefore = new Date(now - PAYMENT_GRACE_MINUTES * 60_000).toISOString();
  const unpaid = checkUnpaid
    ? (db
        .prepare(
          `SELECT id FROM orders
           WHERE status = 'searching' AND payment_method = 'card' AND payment_status IN ('pending', 'failed')
             AND created_at <= ?
             AND (payment_started_at IS NULL OR payment_started_at <= ?)
             AND NOT EXISTS (SELECT 1 FROM order_events WHERE order_id = orders.id AND kind IN ('repeat', 'repeat_no_capacity'))`,
        )
        .all(unpaidBefore, startedBefore) as { id: number }[])
    : [];
  const cancelled: number[] = [];
  for (const { id } of unpaid) {
    markCancelled(db, id, { expired: 'unpaid' });
    notifyOrder(db, id, 'expired_unpaid');
    cancelled.push(id);
  }
  const passed = db
    .prepare("SELECT id FROM orders WHERE status = 'searching' AND scheduled_at IS NOT NULL AND scheduled_at < ?")
    .all(new Date(now).toISOString()) as { id: number }[];
  for (const { id } of passed) {
    markCancelled(db, id, { expired: 'no_cleaner' });
    notifyOrder(db, id, 'expired_no_cleaner');
    cancelled.push(id);
  }
  return cancelled;
}
