// What the platform and each cleaner owe each other. A confirmed order is settled once: the service fee
// (SERVICE_FEE of the stored total) is split from the cleaner's amount and ledger entries are posted. Card money lands
// in our account, so the cleaner is credited her amount; she keeps cash, so a cash order only debits the fee.
// A cleaner withdraws her positive balance by request (payouts); a negative balance is cleared by a cash handover.
import { cleanerPosting, MIN_PAYOUT, serviceFee } from '../../../shared/pricing';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { alertPayoutRequested } from './ownerAlerts';
import { notifyPayout } from './push';

export const LEDGER_KINDS = ['card_credit', 'cash_fee', 'payout', 'payout_reversal', 'cash_handover', 'adjustment'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

type SettleRow = {
  id: number;
  cleaner_id: number | null;
  total: number;
  payment_method: 'cash' | 'card';
  card_charged: number | null;
  status: string;
  client_confirmation: string | null;
  settled_at: string | null;
};

type Ref = { orderId?: number; payoutId?: number; by?: number | null };

function post(db: DB, cleanerId: number, kind: LedgerKind, amount: number, note: string, ref: Ref = {}) {
  db.prepare(
    'INSERT OR IGNORE INTO cleaner_ledger (cleaner_id, order_id, payout_id, kind, amount, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(cleanerId, ref.orderId ?? null, ref.payoutId ?? null, kind, amount, note, ref.by ?? null);
}

/**
 * Settles a confirmed order: stores fee_amount / cleaner_amount and posts the ledger entry, once (a second call, or
 * an order not done and confirmed, does nothing). Call right after the order becomes confirmed.
 */
export function settleOrder(db: DB, orderId: number) {
  const r = db
    .prepare('SELECT id, cleaner_id, total, payment_method, card_charged, status, client_confirmation, settled_at FROM orders WHERE id = ?')
    .get(orderId) as SettleRow | undefined;
  if (!r || r.settled_at || r.status !== 'done' || r.client_confirmation !== 'confirmed' || r.cleaner_id === null) return;
  const cleanerId = r.cleaner_id;
  const fee = serviceFee(r.total);
  const share = r.total - fee;
  db.transaction(() => {
    db.prepare(
      "UPDATE orders SET fee_amount = ?, cleaner_amount = ?, settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND settled_at IS NULL",
    ).run(fee, share, orderId);
    // Card: her share; cash: minus our fee, as she holds the cash. A card order raised on site: her share less the
    // cash extra she took.
    const amount = cleanerPosting({ method: r.payment_method, total: r.total, cardCharged: r.card_charged });
    post(db, cleanerId, r.payment_method === 'card' ? 'card_credit' : 'cash_fee', amount, '', { orderId });
  })();
}

/**
 * Takes a settled order's posting back (the client won, or the card money was refunded after settlement): one
 * 'adjustment' entry per order that undoes the credit or the fee. An order not settled, or with no entries
 * (settled before the ledger existed), posts nothing.
 */
export function reverseSettlement(db: DB, orderId: number, dispatcherId: number | null = null) {
  const r = db.prepare('SELECT cleaner_id, settled_at FROM orders WHERE id = ?').get(orderId) as
    | { cleaner_id: number | null; settled_at: string | null }
    | undefined;
  if (!r?.settled_at || r.cleaner_id === null) return;
  const posted = db
    .prepare("SELECT amount FROM cleaner_ledger WHERE order_id = ? AND kind IN ('card_credit', 'cash_fee')")
    .get(orderId) as { amount: number } | undefined;
  if (!posted) return;
  post(db, r.cleaner_id, 'adjustment', -posted.amount, `Order #${orderId} reversed`, { orderId, by: dispatcherId });
}

/** Her balance: the sum of the ledger. Negative means she owes us. */
export const balanceOf = (db: DB, cleanerId: number): number =>
  (db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM cleaner_ledger WHERE cleaner_id = ?').get(cleanerId) as { n: number }).n;

/** What her done orders still waiting for the client's answer will add (card: her amount, cash: minus the fee). */
export function pendingOf(db: DB, cleanerId: number): number {
  const rows = db
    .prepare(
      `SELECT total, payment_method AS method, card_charged AS cardCharged FROM orders
       WHERE cleaner_id = ? AND status = 'done' AND client_confirmation IN ('pending', 'disputed')`,
    )
    .all(cleanerId) as { total: number; method: 'cash' | 'card'; cardCharged: number | null }[];
  return rows.reduce((sum, r) => sum + cleanerPosting(r), 0);
}

export type LedgerEntry = {
  id: number;
  orderId: number | null;
  payoutId: number | null;
  kind: LedgerKind;
  amount: number;
  note: string;
  at: string;
  /** The order's price, fee and the cleaner's share, for entries about an order. */
  price: number | null;
  fee: number | null;
  share: number | null;
  by: string | null;
};

export function ledgerEntries(db: DB, cleanerId: number, limit = 50): LedgerEntry[] {
  return db
    .prepare(
      `SELECT l.id, l.order_id AS orderId, l.payout_id AS payoutId, l.kind, l.amount, l.note, l.created_at AS at,
         o.total AS price, o.fee_amount AS fee, o.cleaner_amount AS share, d.username AS by
       FROM cleaner_ledger l
       LEFT JOIN orders o ON o.id = l.order_id AND l.kind IN ('card_credit', 'cash_fee')
       LEFT JOIN dispatchers d ON d.id = l.created_by
       WHERE l.cleaner_id = ? ORDER BY l.id DESC LIMIT ?`,
    )
    .all(cleanerId, Math.floor(limit)) as LedgerEntry[];
}

// ---- Payout account ----

/** Mock-level check: 'AM' and 18 digits. A real account check comes with the payment provider. */
const IBAN = /^AM\d{18}$/;

/** Upper case without spaces or dashes; null when it isn't an IBAN we accept. */
export function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/[\s-]/g, '').toUpperCase();
  return IBAN.test(iban) ? iban : null;
}

/** The country and the last four digits: AM**************1234. */
export const maskIban = (iban: string | null) =>
  iban ? `${iban.slice(0, 2)}${'*'.repeat(iban.length - 6)}${iban.slice(-4)}` : null;

export function setPayoutAccount(db: DB, cleanerId: number, raw: string) {
  const iban = normalizeIban(raw);
  if (!iban) throw new HttpError(400, 'invalid_iban');
  db.prepare('UPDATE cleaners SET payout_iban = ? WHERE id = ?').run(iban, cleanerId);
}

export const payoutAccountOf = (db: DB, cleanerId: number): string | null =>
  (db.prepare('SELECT payout_iban FROM cleaners WHERE id = ?').get(cleanerId) as { payout_iban: string | null } | undefined)
    ?.payout_iban ?? null;

// ---- Payouts ----

/** The cleaner's id for a signed-in user, or 404 when the account is not a cleaner. */
export function cleanerIdOfUser(db: DB, userId: number): number {
  const r = db.prepare('SELECT id FROM cleaners WHERE user_id = ?').get(userId) as { id: number } | undefined;
  if (!r) throw new HttpError(404, 'not_found');
  return r.id;
}

export function ownBalance(db: DB, cleanerId: number) {
  const balance = balanceOf(db, cleanerId);
  const iban = payoutAccountOf(db, cleanerId);
  const open = db.prepare("SELECT 1 FROM payouts WHERE cleaner_id = ? AND status = 'requested'").get(cleanerId);
  return {
    balance,
    pending: pendingOf(db, cleanerId),
    minPayout: MIN_PAYOUT,
    canWithdraw: balance >= MIN_PAYOUT && !!iban && !open,
    payoutAccount: maskIban(iban),
    entries: ledgerEntries(db, cleanerId, 50),
  };
}

/**
 * Withdraws the whole positive balance: a payout row and the ledger debit are created together, so a second request
 * finds the balance gone (and one open payout is also enforced by a unique index).
 */
export function requestPayout(db: DB, cleanerId: number): { id: number; amount: number } {
  const request = db.transaction(() => {
    if (db.prepare("SELECT 1 FROM payouts WHERE cleaner_id = ? AND status = 'requested'").get(cleanerId)) {
      throw new HttpError(409, 'payout_pending');
    }
    const iban = payoutAccountOf(db, cleanerId);
    if (!iban) throw new HttpError(409, 'no_payout_account');
    const balance = balanceOf(db, cleanerId);
    if (balance < 0) throw new HttpError(409, 'negative_balance');
    if (balance < MIN_PAYOUT) throw new HttpError(409, 'below_minimum');
    const id = Number(
      db.prepare('INSERT INTO payouts (cleaner_id, amount, iban) VALUES (?, ?, ?)').run(cleanerId, balance, iban).lastInsertRowid,
    );
    post(db, cleanerId, 'payout', -balance, `Payout #${id}`, { payoutId: id });
    return { id, amount: balance };
  })();
  alertPayoutRequested(db, cleanerId, request.amount);
  return request;
}

export type PayoutRow = {
  id: number;
  cleanerId: number;
  cleanerName: string;
  cleanerPhone: string;
  amount: number;
  iban: string;
  status: 'requested' | 'paid' | 'rejected';
  requestedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  reference: string | null;
  rejectReason: string | null;
};

const PAYOUT_SELECT = `SELECT p.id, p.cleaner_id AS cleanerId, c.name AS cleanerName, c.phone AS cleanerPhone, p.amount, p.iban,
    p.status, p.requested_at AS requestedAt, p.resolved_at AS resolvedAt, d.username AS resolvedBy, p.reference,
    p.reject_reason AS rejectReason
  FROM payouts p JOIN cleaners c ON c.id = p.cleaner_id LEFT JOIN dispatchers d ON d.id = p.resolved_by`;

/** Open requests (oldest first) and the last resolved ones. */
export function listPayouts(db: DB, recent = 30) {
  return {
    open: db.prepare(`${PAYOUT_SELECT} WHERE p.status = 'requested' ORDER BY p.id`).all() as PayoutRow[],
    done: db
      .prepare(`${PAYOUT_SELECT} WHERE p.status != 'requested' ORDER BY p.resolved_at DESC, p.id DESC LIMIT ?`)
      .all(Math.floor(recent)) as PayoutRow[],
  };
}

export const countOpenPayouts = (db: DB): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM payouts WHERE status = 'requested'").get() as { n: number }).n;

function resolvePayout(db: DB, id: number, dispatcherId: number, status: 'paid' | 'rejected', text: string) {
  const said = text.trim().slice(0, 300);
  if (!said) throw new HttpError(400, 'invalid_input');
  const p = db.transaction(() => {
    const row = db.prepare("SELECT cleaner_id, amount FROM payouts WHERE id = ? AND status = 'requested'").get(id) as
      | { cleaner_id: number; amount: number }
      | undefined;
    if (!row) throw new HttpError(409, 'payout_not_open');
    db.prepare(
      `UPDATE payouts SET status = ?, resolved_by = ?, resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         reference = ?, reject_reason = ? WHERE id = ?`,
    ).run(status, dispatcherId, status === 'paid' ? said : null, status === 'rejected' ? said : null, id);
    if (status === 'rejected') {
      post(db, row.cleaner_id, 'payout_reversal', row.amount, `Payout #${id} rejected: ${said}`, { payoutId: id, by: dispatcherId });
    }
    return row;
  })();
  notifyPayout(db, p.cleaner_id, status === 'paid' ? 'payout_paid' : 'payout_rejected', p.amount);
}

/** The dispatcher has sent the money; `reference` is the bank transfer's reference. */
export const markPayoutPaid = (db: DB, id: number, dispatcherId: number, reference: string) =>
  resolvePayout(db, id, dispatcherId, 'paid', reference);

/** The dispatcher refuses the request: the amount goes back to her balance. */
export const rejectPayout = (db: DB, id: number, dispatcherId: number, reason: string) =>
  resolvePayout(db, id, dispatcherId, 'rejected', reason);

// ---- Manual entries ----

/** A dispatcher's correction, plus or minus whole dram, with a required note. */
export function addAdjustment(db: DB, cleanerId: number, amount: number, note: string, dispatcherId: number) {
  if (!Number.isInteger(amount) || amount === 0 || !note.trim()) throw new HttpError(400, 'invalid_input');
  post(db, cleanerId, 'adjustment', amount, note.trim().slice(0, 300), { by: dispatcherId });
}

/** A cleaner pays money in to clear a negative balance (the cash fees she owes). */
export function recordCashHandover(db: DB, cleanerId: number, amount: number, dispatcherId: number, note = '') {
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, 'invalid_input');
  post(db, cleanerId, 'cash_handover', amount, note.trim().slice(0, 300), { by: dispatcherId });
}

export type Owing = { id: number; name: string; phone: string; owed: number };

/** Cleaners with a negative balance (they owe us), the biggest debt first. */
export function cashOwed(db: DB): Owing[] {
  return db
    .prepare(
      `SELECT c.id, c.name, c.phone, -SUM(l.amount) AS owed FROM cleaner_ledger l JOIN cleaners c ON c.id = l.cleaner_id
       GROUP BY c.id HAVING SUM(l.amount) < 0 ORDER BY owed DESC, c.name`,
    )
    .all() as Owing[];
}

export type Handover = { cleanerName: string; amount: number; at: string; by: string | null; note: string };

export function recentHandovers(db: DB, limit = 20): Handover[] {
  return db
    .prepare(
      `SELECT c.name AS cleanerName, l.amount, l.created_at AS at, d.username AS by, l.note
       FROM cleaner_ledger l JOIN cleaners c ON c.id = l.cleaner_id LEFT JOIN dispatchers d ON d.id = l.created_by
       WHERE l.kind = 'cash_handover' ORDER BY l.id DESC LIMIT ?`,
    )
    .all(Math.floor(limit)) as Handover[];
}
