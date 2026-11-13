import { MIN_PAYABLE, snapPrice } from '../../../shared/pricing';
import { isDateKey, yerevanDateKey } from '../../../shared/booking';
import type { DB } from '../db';
import { HttpError } from '../errors';

export const PROMO_CODE_PATTERN = /^[A-Z0-9]{3,20}$/;
export const MAX_PERCENT = 50;
export { MIN_PAYABLE };

export type PromoKind = 'percent' | 'fixed';

export type PromoRow = {
  id: number;
  code: string;
  kind: PromoKind;
  value: number;
  starts_on: string | null;
  ends_on: string | null;
  max_uses: number | null;
  max_per_client: number;
  first_order_only: number;
  active: number;
  note: string;
  uses: number;
  created_at: string;
};

/** Codes are letters and digits, case-insensitive; stored upper case. */
export const normalizeCode = (code: string) => code.trim().toUpperCase();

export type NewPromo = {
  code: string;
  kind: PromoKind;
  value: number;
  startsOn?: string | null;
  endsOn?: string | null;
  maxUses?: number | null;
  maxPerClient?: number;
  firstOrderOnly?: boolean;
  note?: string;
};

/** Saves a code for the panel; throws invalid_input for anything out of range and promo_exists for a taken code. */
export function createPromo(db: DB, p: NewPromo): number {
  const code = normalizeCode(p.code);
  const maxPerClient = p.maxPerClient ?? 1;
  const bad =
    !PROMO_CODE_PATTERN.test(code) ||
    !(p.kind === 'percent' || p.kind === 'fixed') ||
    !Number.isInteger(p.value) ||
    p.value < 1 ||
    (p.kind === 'percent' && p.value > MAX_PERCENT) ||
    (p.startsOn && !isDateKey(p.startsOn)) ||
    (p.endsOn && !isDateKey(p.endsOn)) ||
    (p.startsOn && p.endsOn && p.startsOn > p.endsOn) ||
    (p.maxUses != null && (!Number.isInteger(p.maxUses) || p.maxUses < 1)) ||
    !Number.isInteger(maxPerClient) ||
    maxPerClient < 1;
  if (bad) throw new HttpError(400, 'invalid_input');
  if (db.prepare('SELECT 1 FROM promo_codes WHERE code = ?').get(code)) throw new HttpError(409, 'promo_exists');
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO promo_codes (code, kind, value, starts_on, ends_on, max_uses, max_per_client, first_order_only, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      code,
      p.kind,
      p.value,
      p.startsOn || null,
      p.endsOn || null,
      p.maxUses ?? null,
      maxPerClient,
      p.firstOrderOnly ? 1 : 0,
      (p.note ?? '').slice(0, 200),
    );
  return Number(lastInsertRowid);
}

export function setPromoActive(db: DB, id: number, active: boolean) {
  if (db.prepare('UPDATE promo_codes SET active = ? WHERE id = ?').run(active ? 1 : 0, id).changes === 0) {
    throw new HttpError(404, 'not_found');
  }
}

export const listPromos = (db: DB) => db.prepare('SELECT * FROM promo_codes ORDER BY id DESC').all() as PromoRow[];

export type PromoOrder = {
  id: number;
  clientPhone: string | null;
  status: string;
  total: number;
  discount: number;
  used: boolean;
};

/** The orders that took the code, newest first. `used` is false once the use was given back. */
export function promoOrders(db: DB, promoId: number): PromoOrder[] {
  return (
    db
      .prepare(
        `SELECT orders.id, COALESCE(orders.contact_phone, users.phone) AS clientPhone, orders.status, orders.total, orders.discount,
           orders.promo_used AS used
         FROM orders JOIN users ON users.id = orders.client_id
         WHERE orders.promo_code_id = ? ORDER BY orders.id DESC`,
      )
      .all(promoId) as (Omit<PromoOrder, 'used'> & { used: number })[]
  ).map((o) => ({ ...o, used: o.used === 1 }));
}

export type PromoQuote = { promo: PromoRow; discount: number; total: number; originalTotal: number };

/**
 * Checks the code for this client and price, without using it. `orderId`: the order being booked with it (already
 * inserted, in the same transaction), which doesn't count as an earlier order for a first-order-only code. Errors: promo_unknown, promo_expired (inactive,
 * not started or ended), promo_used_up, promo_already_used (this client's limit), promo_not_applicable.
 */
export function quotePromo(
  db: DB,
  clientId: number,
  rawCode: string,
  total: number,
  now = new Date(),
  orderId: number | null = null,
): PromoQuote {
  const promo = db.prepare('SELECT * FROM promo_codes WHERE code = ?').get(normalizeCode(rawCode)) as
    | PromoRow
    | undefined;
  if (!promo) throw new HttpError(404, 'promo_unknown');
  const today = yerevanDateKey(now);
  if (!promo.active || (promo.starts_on && today < promo.starts_on) || (promo.ends_on && today > promo.ends_on)) {
    throw new HttpError(409, 'promo_expired');
  }
  if (promo.max_uses !== null && promo.uses >= promo.max_uses) throw new HttpError(409, 'promo_used_up');
  const { mine } = db
    .prepare('SELECT COUNT(*) AS mine FROM orders WHERE client_id = ? AND promo_code_id = ? AND promo_used = 1')
    .get(clientId, promo.id) as { mine: number };
  if (mine >= promo.max_per_client) throw new HttpError(409, 'promo_already_used');
  if (promo.first_order_only) {
    const { earlier } = db
      .prepare("SELECT COUNT(*) AS earlier FROM orders WHERE client_id = ? AND status != 'cancelled' AND id IS NOT ?")
      .get(clientId, orderId) as { earlier: number };
    if (earlier > 0) throw new HttpError(409, 'promo_not_applicable');
  }
  const wanted = promo.kind === 'percent' ? Math.round((total * promo.value) / 100) : promo.value;
  // The discounted total is snapped too, so the discount can differ from the wanted amount by a few AMD.
  const discounted = Math.max(snapPrice(total - wanted), Math.min(MIN_PAYABLE, total));
  const discount = total - discounted;
  if (discount <= 0) throw new HttpError(409, 'promo_not_applicable');
  return { promo, discount, total: discounted, originalTotal: total };
}

/**
 * Checks the code and takes one use for the order, then writes the discount on it. Call inside the transaction that
 * creates the order: the count only goes up while it is below the limit, so concurrent orders can't overuse a code.
 */
export function redeemPromo(
  db: DB,
  clientId: number,
  orderId: number,
  rawCode: string,
  total: number,
  now = new Date(),
) {
  const q = quotePromo(db, clientId, rawCode, total, now, orderId);
  const taken = db
    .prepare('UPDATE promo_codes SET uses = uses + 1 WHERE id = ? AND (max_uses IS NULL OR uses < max_uses)')
    .run(q.promo.id);
  if (taken.changes === 0) throw new HttpError(409, 'promo_used_up');
  db.prepare(
    `UPDATE orders SET total = ?, original_total = ?, discount = ?, promo_code_id = ?, promo_code = ?, promo_used = 1
     WHERE id = ?`,
  ).run(q.total, q.originalTotal, q.discount, q.promo.id, q.promo.code, orderId);
  return q;
}

/** Gives the use back when an order that took one is cancelled before a cleaner was assigned. */
export function releasePromo(db: DB, orderId: number) {
  const r = db
    .prepare('SELECT promo_code_id AS id, promo_used AS used, cleaner_id AS cleaner FROM orders WHERE id = ?')
    .get(orderId) as { id: number | null; used: number; cleaner: number | null };
  if (r.id === null || r.used !== 1 || r.cleaner !== null) return;
  db.prepare('UPDATE orders SET promo_used = 0 WHERE id = ?').run(orderId);
  db.prepare('UPDATE promo_codes SET uses = MAX(uses - 1, 0) WHERE id = ?').run(r.id);
}
