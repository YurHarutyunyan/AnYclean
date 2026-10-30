// Client accounts for the dispatcher: look someone up by phone, name or email, and set a new password when they call because they
// forgot theirs and can't get a Telegram code.
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  normalizePhone,
  normalizeUsername,
} from '../../../shared/validation';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { hashPassword } from './passwords';

export type ClientAccount = {
  id: number;
  name: string;
  username: string | null;
  phone: string | null;
  email: string | null;
  hasPassword: boolean;
  /** Proved the phone with a Telegram code at some point (a password sign-up doesn't). */
  phoneVerified: boolean;
  createdAt: string;
  orders: number;
  openOrders: number;
};

/** What a lookup text names: a phone (any form normalizePhone accepts), an email (has an `@`) or a login name. */
function lookupColumn(text: string): { column: string; value: string } | null {
  const phone = normalizePhone(text);
  if (phone) return { column: 'phone', value: phone };
  if (text.includes('@')) {
    const email = normalizeEmail(text);
    return email ? { column: 'email', value: email } : null;
  }
  const key = normalizeUsername(text)?.key;
  return key ? { column: 'username_key', value: key } : null;
}

/** The account with this phone, email or login name, or null. */
export function findClient(db: DB, text: string): ClientAccount | null {
  const target = lookupColumn(text);
  if (!target) return null;
  const row = db
    .prepare(
      `SELECT users.id, users.name, users.username, users.phone, users.email, users.password_hash, users.phone_verified, users.created_at,
         (SELECT COUNT(*) FROM orders WHERE client_id = users.id) AS orders,
         (SELECT COUNT(*) FROM orders WHERE client_id = users.id AND status NOT IN ('done', 'cancelled')) AS open_orders
       FROM users WHERE ${target.column} = ?`,
    )
    .get(target.value) as
    | {
        id: number;
        name: string;
        username: string | null;
        phone: string | null;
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
    username: row.username,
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
 * whoever had the old password is signed out. Returns what finds the account again (phone, else login name or email).
 */
export async function setClientPassword(db: DB, userId: number, password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(400, 'weak_client_password');
  }
  const user = db.prepare('SELECT phone, username, email FROM users WHERE id = ?').get(userId) as
    | { phone: string | null; username: string | null; email: string | null }
    | undefined;
  const found = user && (user.phone || user.username || user.email);
  // The placeholder of deleted accounts has a phone that is not a number: nobody can be called on it.
  if (!user || !found || (user.phone && !normalizePhone(user.phone))) throw new HttpError(404, 'not_found');
  const hash = await hashPassword(password);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  })();
  return found;
}
