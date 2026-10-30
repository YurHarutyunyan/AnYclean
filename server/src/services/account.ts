// Deleting a client's account (Apple and Google require it in the app).
import type { DB } from '../db';
import { HttpError } from '../errors';
import { dropDocuments } from './cleanerSelf';
import { releaseJob, releaseStaleOffers, restartDispatch } from './dispatch';
import { markCancelled } from './orders';
import type { PhotoStorage } from './photoStorage';
import { deletePhotoFiles } from './photos';

/**
 * Orders of deleted accounts move to this one placeholder user, so totals stay in the books without anyone's
 * name or number. Its phone can never be signed in to: real phones are always stored as +374XXXXXXXX.
 */
export const DELETED_USER_PHONE = 'deleted';
const DELETED_USER_NAME = 'Deleted account';

/** A cleaner is on the job (or about to be): the order has to finish before the account can go. */
const ACTIVE_STATUSES = ['assigned', 'on_the_way', 'in_progress'];

function deletedUserId(db: DB): number {
  db.prepare("INSERT OR IGNORE INTO users (phone, name, password_hash) VALUES (?, ?, '')").run(
    DELETED_USER_PHONE,
    DELETED_USER_NAME,
  );
  return (db.prepare('SELECT id FROM users WHERE phone = ?').get(DELETED_USER_PHONE) as { id: number }).id;
}

/**
 * Deletes the account: sessions, push tokens, the saved card, sign-in codes, photos and the user row. Orders are kept for accounting but
 * stripped of the address, map pin, notes, rating comment and payment return addresses, and moved to the
 * placeholder user. Orders still waiting for a cleaner are cancelled first (a card payment already taken becomes
 * `refund_due`; the provider refunds it to the card by its payment id). Repeat bookings are deleted.
 * Refuses with `active_order` while a cleaner is assigned or working.
 */
export async function deleteAccount(db: DB, userId: number, photos: PhotoStorage) {
  const returned: number[] = [];
  const keys = db.transaction(() => {
    const { n } = db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders WHERE client_id = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(', ')})`,
      )
      .get(userId, ...ACTIVE_STATUSES) as { n: number };
    if (n > 0) throw new HttpError(409, 'active_order');

    const user = db.prepare('SELECT phone FROM users WHERE id = ?').get(userId) as { phone: string | null } | undefined;
    if (!user) throw new HttpError(404, 'not_found');

    // A cleaner on the road or at work can't just vanish; her jobs still to come go back to dispatch below.
    const working = db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders WHERE status IN ('on_the_way', 'in_progress')
           AND cleaner_id IN (SELECT id FROM cleaners WHERE user_id = ?)`,
      )
      .get(userId) as { n: number };
    if (working.n > 0) throw new HttpError(409, 'active_job');

    const searching = db.prepare("SELECT id FROM orders WHERE client_id = ? AND status = 'searching'").all(userId) as {
      id: number;
    }[];
    for (const { id } of searching) markCancelled(db, id);

    // Order photos, the cleaners' before/after photos of her home and her own report photos all go.
    const paths = db
      .prepare(
        `SELECT order_photos.storage_key FROM order_photos JOIN orders ON orders.id = order_photos.order_id WHERE orders.client_id = ?
         UNION ALL
         SELECT w.storage_key FROM order_work_photos w JOIN orders ON orders.id = w.order_id WHERE orders.client_id = ?`,
      )
      .all(userId, userId) as { storage_key: string }[];
    db.prepare('DELETE FROM order_photos WHERE order_id IN (SELECT id FROM orders WHERE client_id = ?)').run(userId);
    db.prepare('DELETE FROM order_work_photos WHERE order_id IN (SELECT id FROM orders WHERE client_id = ?)').run(userId);
    // Repeat bookings hold the address; their orders keep existing without the link.
    db.prepare('DELETE FROM repeat_schedules WHERE client_id = ?').run(userId);

    db.prepare(
      `UPDATE orders SET client_id = ?, address = '', notes = '', latitude = NULL, longitude = NULL,
         rating_comment = NULL, dispute_text = NULL, payment_return_url = NULL, payment_url = NULL
       WHERE client_id = ?`,
    ).run(deletedUserId(db), userId);
    if (user.phone) db.prepare('DELETE FROM verification_codes WHERE phone = ?').run(user.phone);
    // Her verification photos (ID, selfie, kit) go with the account. An application not taken up goes too; an
    // approved cleaner stays on the books, unlinked and switched off: without the app her free times are gone,
    // and with no weekly hours she would count as free at any time. The dispatcher can switch her on again.
    const cleaner = db.prepare('SELECT id FROM cleaners WHERE user_id = ?').get(userId) as { id: number } | undefined;
    const documents = cleaner ? dropDocuments(db, cleaner.id) : [];
    db.prepare("DELETE FROM cleaners WHERE user_id = ? AND status != 'approved'").run(userId);
    db.prepare('UPDATE cleaners SET active = 0 WHERE user_id = ?').run(userId);
    // Her jobs still to come go back to automatic dispatch without her (the client is told, as when a cleaner says
    // she can't come).
    const jobs = db
      .prepare(
        `SELECT id FROM orders WHERE status = 'assigned' AND cleaner_id IN (SELECT id FROM cleaners WHERE user_id = ?)`,
      )
      .all(userId) as { id: number }[];
    for (const { id } of jobs) {
      releaseJob(db, id);
      returned.push(id);
    }
    db.prepare('DELETE FROM saved_cards WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM push_tokens WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    return [...paths.map((p) => p.storage_key), ...documents];
  })();

  // Pushes and new offers go after the commit: they must not announce changes that could still be rolled back.
  for (const id of returned) restartDispatch(db, id);
  releaseStaleOffers(db);

  // Files go after the rows, so a failed delete never leaves rows pointing at missing files
  // (a file that fails to delete is removed by the daily cleanup).
  await deletePhotoFiles(photos, keys);
}
