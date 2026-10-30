// The quality loop after a job: the client confirms the result or reports a problem (with a text and photos), the
// scheduler confirms by itself after CONFIRMATION_HOURS, and a dispatcher settles a report. The cleaner's earnings
// count only once the order is 'confirmed' (see reports.ts).
import {
  CONFIRMATION_HOURS,
  CONFIRMATION_REMINDER_HOURS,
  type DisputeOutcome,
  MAX_DISPUTE_PHOTOS,
  MIN_DISPUTE_TEXT,
} from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { reverseSettlement, settleOrder } from './ledger';
import { addEvent, getRow, rateOrder } from './orders';
import { alertDisputeOpened } from './ownerAlerts';
import { notifyCleaner, notifyOrder } from './push';

/** A rating that comes with the answer (the old rating card, combined with the confirmation). */
export type Rating = { stars: number; comment: string | null };

/** The pending order of this client; `not_done` before the job is finished, `already_answered` after the answer. */
function pendingRow(db: DB, clientId: number, id: number) {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  if (r.status !== 'done') throw new HttpError(409, 'not_done');
  if (r.client_confirmation !== 'pending') throw new HttpError(409, 'already_answered');
  return r;
}

/** Rates the order with the answer, unless it was rated before (the stars stay as the client first gave them). */
function rateWithAnswer(db: DB, clientId: number, id: number, rating: Rating | null | undefined) {
  if (!rating || getRow(db, id).rating !== null) return;
  rateOrder(db, clientId, id, rating.stars, rating.comment);
}

/** "Looks good": the job counts for the cleaner. */
export function confirmOrder(db: DB, clientId: number, id: number, rating?: Rating | null) {
  const r = pendingRow(db, clientId, id);
  db.transaction(() => {
    rateWithAnswer(db, clientId, id, rating);
    db.prepare("UPDATE orders SET client_confirmation = 'confirmed' WHERE id = ?").run(id);
    settleOrder(db, id);
    addEvent(db, id, 'done', { kind: 'confirmed' });
  })();
  if (r.cleaner_id !== null) notifyCleaner(db, r.cleaner_id, id, 'job_confirmed');
}

/** Checked before the photos of a report are stored. */
export function assertCanDispute(db: DB, clientId: number, id: number, text: string) {
  pendingRow(db, clientId, id);
  if (text.trim().length < MIN_DISPUTE_TEXT) throw new HttpError(400, 'dispute_text_short');
}

/**
 * "Report a problem": the order waits for a dispatcher and does not count for the cleaner until it is settled in
 * her favour. `photoKeys` are the client's stored photos (at most MAX_DISPUTE_PHOTOS).
 */
export function disputeOrder(db: DB, clientId: number, id: number, text: string, photoKeys: string[], rating?: Rating | null) {
  if (photoKeys.length > MAX_DISPUTE_PHOTOS) throw new HttpError(400, 'too_many_photos');
  let cleanerId: number | null = null;
  db.transaction(() => {
    assertCanDispute(db, clientId, id, text);
    cleanerId = getRow(db, id).cleaner_id;
    rateWithAnswer(db, clientId, id, rating);
    db.prepare(
      `UPDATE orders SET client_confirmation = 'disputed', dispute_text = ?,
         dispute_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).run(text.trim(), id);
    const insert = db.prepare("INSERT INTO order_work_photos (order_id, kind, storage_key) VALUES (?, 'dispute', ?)");
    for (const key of photoKeys) insert.run(id, key);
    addEvent(db, id, 'done', { kind: 'disputed' });
  })();
  alertDisputeOpened(db, id);
  if (cleanerId !== null) notifyCleaner(db, cleanerId, id, 'job_disputed');
}

/** Confirms the orders whose wait is over (the client did not answer). Returns their ids. */
export function autoConfirmDue(db: DB, now = Date.now()): number[] {
  const due = db
    .prepare("SELECT id, cleaner_id FROM orders WHERE client_confirmation = 'pending' AND confirmation_due_at <= ?")
    .all(now) as { id: number; cleaner_id: number | null }[];
  for (const { id, cleaner_id } of due) {
    db.transaction(() => {
      db.prepare("UPDATE orders SET client_confirmation = 'confirmed' WHERE id = ?").run(id);
      settleOrder(db, id);
      addEvent(db, id, 'done', { kind: 'auto_confirmed' });
    })();
    if (cleaner_id !== null) notifyCleaner(db, cleaner_id, id, 'job_confirmed');
  }
  return due.map((r) => r.id);
}

/** Asks the clients who have not answered for CONFIRMATION_REMINDER_HOURS, once each. Returns the order ids. */
export function sendConfirmationReminders(db: DB, now = Date.now()): number[] {
  // The wait ends CONFIRMATION_HOURS after 'done': the reminder is due once less than the rest of it is left.
  const left = (CONFIRMATION_HOURS - CONFIRMATION_REMINDER_HOURS) * 3_600_000;
  const rows = db
    .prepare(
      `SELECT id FROM orders WHERE client_confirmation = 'pending' AND confirmation_reminded_at IS NULL
         AND confirmation_due_at - ? <= ? AND confirmation_due_at > ?`,
    )
    .all(left, now, now) as { id: number }[];
  for (const { id } of rows) {
    db.prepare("UPDATE orders SET confirmation_reminded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);
    notifyOrder(db, id, 'confirm_reminder');
  }
  return rows.map((r) => r.id);
}

export type DisputeRow = {
  id: number;
  address: string;
  clientName: string;
  clientPhone: string | null;
  cleanerName: string | null;
  text: string;
  disputedAt: string;
  total: number;
};

/** Reports waiting for a dispatcher, oldest first. */
export function openDisputes(db: DB): DisputeRow[] {
  return db
    .prepare(
      `SELECT orders.id, orders.address, orders.total, orders.dispute_text AS text, orders.dispute_at AS disputedAt,
         users.name AS clientName, COALESCE(orders.contact_phone, users.phone) AS clientPhone, cleaners.name AS cleanerName
       FROM orders JOIN users ON users.id = orders.client_id
       LEFT JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE orders.client_confirmation = 'disputed' ORDER BY orders.dispute_at, orders.id`,
    )
    .all() as DisputeRow[];
}

export const countOpenDisputes = (db: DB): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE client_confirmation = 'disputed'").get() as { n: number }).n;

/**
 * The dispatcher settles a report. `cleaner_right`: confirmed. `partial`: confirmed with a note and an optional
 * adjustment, kept as text only (nothing is paid or taken automatically). `client_right`: `disputed_upheld` (the job
 * never counts for the cleaner); a card payment taken becomes `refund_due`, a cash order is only recorded.
 */
export function resolveDispute(
  db: DB,
  orderId: number,
  dispatcherId: number,
  outcome: DisputeOutcome,
  note: string,
  adjustment: string | null = null,
) {
  const r = getRow(db, orderId);
  if (r.client_confirmation !== 'disputed') throw new HttpError(409, 'not_disputed');
  if (!note.trim()) throw new HttpError(400, 'invalid_input');
  db.transaction(() => {
    db.prepare(
      `UPDATE orders SET client_confirmation = ?, resolution_outcome = ?, resolution_note = ?,
         resolution_adjustment = ?, resolved_by = ?, resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         payment_status = CASE WHEN ? AND payment_status = 'paid' THEN 'refund_due' ELSE payment_status END
       WHERE id = ?`,
    ).run(
      outcome === 'client_right' ? 'disputed_upheld' : 'confirmed',
      outcome,
      note.trim(),
      outcome === 'partial' ? adjustment?.trim() || null : null,
      dispatcherId,
      outcome === 'client_right' ? 1 : 0,
      orderId,
    );
    // In her favour the job counts and is settled; for the client, anything already posted is taken back.
    if (outcome === 'client_right') reverseSettlement(db, orderId, dispatcherId);
    else settleOrder(db, orderId);
    addEvent(db, orderId, 'done', { dispatcherId, kind: 'dispute_resolved', detail: outcome });
  })();
  notifyOrder(db, orderId, 'dispute_resolved');
  if (outcome !== 'client_right' && r.cleaner_id !== null) notifyCleaner(db, r.cleaner_id, orderId, 'job_confirmed');
}
