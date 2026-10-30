// The phone given when ordering: a contact number for the cleaner and the dispatcher, not proved by a code.
import { normalizePhone } from '../../../shared/validation';
import type { DB } from '../db';
import { HttpError } from '../errors';

/**
 * Checks the phone sent with an order and saves it to the account. Returns the number for the order.
 * `phone_required`: none sent and the account has none. `phone_taken`: another account has this number (its owner
 * signs in with the Telegram code for it). An account that signed in with a Telegram code keeps its own phone, which
 * is how it signs in; any other account (no phone yet, or a password sign-up) takes the new number.
 */
export function claimContactPhone(db: DB, userId: number, given: string | null | undefined): string {
  const user = db.prepare('SELECT phone, phone_verified FROM users WHERE id = ?').get(userId) as
    | { phone: string | null; phone_verified: number }
    | undefined;
  if (!user) throw new HttpError(401, 'unauthorized');
  if (!given) {
    if (!user.phone) throw new HttpError(400, 'phone_required');
    return user.phone;
  }
  const phone = normalizePhone(given);
  if (!phone) throw new HttpError(400, 'invalid_phone');
  const owner = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone) as { id: number } | undefined;
  if (owner && owner.id !== userId) throw new HttpError(409, 'phone_taken');
  if (!user.phone || !user.phone_verified) {
    try {
      db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, userId);
    } catch {
      throw new HttpError(409, 'phone_taken');
    }
  }
  return phone;
}
