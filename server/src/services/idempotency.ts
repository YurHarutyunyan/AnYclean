import type { DB } from '../db';

/** How long a POST /orders Idempotency-Key is remembered. */
export const IDEMPOTENCY_TTL_MS = 24 * 3600_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/** The order this user already created with this key, if the key is still remembered. */
export function findKeyedOrder(db: DB, userId: number, key: string, now = Date.now()): number | null {
  const row = db
    .prepare('SELECT order_id AS orderId FROM order_idempotency WHERE user_id = ? AND key = ? AND created_at > ?')
    .get(userId, key, now - IDEMPOTENCY_TTL_MS) as { orderId: number } | undefined;
  return row?.orderId ?? null;
}

/** Remembers the key for the order (replacing an expired use of the same key). */
export function rememberKey(db: DB, userId: number, key: string, orderId: number, now = Date.now()) {
  db.prepare('INSERT OR REPLACE INTO order_idempotency (user_id, key, order_id, created_at) VALUES (?, ?, ?, ?)').run(
    userId,
    key,
    orderId,
    now,
  );
}

/** Forgets keys past their TTL (daily cleanup). Returns how many went. */
export function purgeIdempotencyKeys(db: DB, now = Date.now()): number {
  return db.prepare('DELETE FROM order_idempotency WHERE created_at <= ?').run(now - IDEMPOTENCY_TTL_MS).changes;
}
