// Client accounts for the dispatcher: look someone up by phone, and set a new password when they call because they
// forgot theirs and can't get a Telegram code.
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, normalizePhone } from '../../../shared/validation';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { hashPassword } from './passwords';

export type ClientAccount = {
  id: number;
  name: string;
  phone: string;
  email: string | null;
  hasPassword: boolean;
  /** Proved the phone with a Telegram code at some point (a password sign-up doesn't). */
  phoneVerified: boolean;
  createdAt: string;
  orders: number;
  openOrders: number;
};

/** The account with this phone number (any form normalizePhone accepts), or null. */
export function findClient(db: DB, phone: string): ClientAccount | null {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const row = db
    .prepare(
      `SELECT users.id, users.name, users.phone, users.email, users.password_hash, users.phone_verified, users.created_at,
         (SELECT COUNT(*) FROM orders WHERE client_id = users.id) AS orders,
         (SELECT COUNT(*) FROM orders WHERE client_id = users.id AND status NOT IN ('done', 'cancelled')) AS open_orders
       FROM users WHERE phone = ?`,
    )
    .get(normalized) as
    | {
        id: number;
        name: string;
        phone: string;
        email: string | null;
        password_hash: string;
        phone_verified: number;
        created_at: string;
        orders: number;
        open_orders: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    hasPassword: row.password_hash !== '',
    phoneVerified: row.phone_verified === 1,
    createdAt: row.created_at,
    orders: row.orders,
    openOrders: row.open_orders,
  };
}

/**
 * Sets a new password the dispatcher reads out to the client on the phone. Every session of the account ends, so
 * whoever had the old password is signed out. Returns the phone, to find the account again.
 */
export async function setClientPassword(db: DB, userId: number, password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(400, 'weak_client_password');
  }
  const user = db.prepare('SELECT phone FROM users WHERE id = ?').get(userId) as { phone: string } | undefined;
  if (!user || !normalizePhone(user.phone)) throw new HttpError(404, 'not_found');
  const hash = await hashPassword(password);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  })();
  return user.phone;
}
