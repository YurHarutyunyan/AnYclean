// "Same cleaner again": the cleaners a client keeps as favourites. Cleaners only ever see how many clients did.
import { FAVOURITES_MAX, type FavouriteCleaner } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';

/** The client's favourites, oldest first. */
export function listFavourites(db: DB, clientId: number): FavouriteCleaner[] {
  return db
    .prepare(
      `SELECT cleaners.id, cleaners.name, cleaners.rating FROM favourite_cleaners
       JOIN cleaners ON cleaners.id = favourite_cleaners.cleaner_id
       WHERE favourite_cleaners.client_id = ? ORDER BY favourite_cleaners.created_at, cleaners.id`,
    )
    .all(clientId) as FavouriteCleaner[];
}

/** `not_favourite` unless the cleaner is one of this client's favourites. */
export function assertFavourite(db: DB, clientId: number, cleanerId: number) {
  const row = db
    .prepare('SELECT 1 FROM favourite_cleaners WHERE client_id = ? AND cleaner_id = ?')
    .get(clientId, cleanerId);
  if (!row) throw new HttpError(400, 'not_favourite');
}

/**
 * Adds a cleaner who has done a job for this client (`not_found` otherwise: nobody else can be looked up by id).
 * Adding twice is fine; a sixth favourite is `favourites_full`.
 */
export function addFavourite(db: DB, clientId: number, cleanerId: number) {
  db.transaction(() => {
    const worked = db
      .prepare("SELECT 1 FROM orders WHERE client_id = ? AND cleaner_id = ? AND status = 'done'")
      .get(clientId, cleanerId);
    if (!worked) throw new HttpError(404, 'not_found');
    const have = listFavourites(db, clientId);
    if (have.some((f) => f.id === cleanerId)) return;
    if (have.length >= FAVOURITES_MAX) throw new HttpError(409, 'favourites_full');
    db.prepare('INSERT INTO favourite_cleaners (client_id, cleaner_id) VALUES (?, ?)').run(clientId, cleanerId);
  })();
}

export function removeFavourite(db: DB, clientId: number, cleanerId: number) {
  db.prepare('DELETE FROM favourite_cleaners WHERE client_id = ? AND cleaner_id = ?').run(clientId, cleanerId);
}

/** How many clients have her as a favourite. */
export function favouriteCount(db: DB, cleanerId: number): number {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM favourite_cleaners WHERE cleaner_id = ?').get(cleanerId) as {
    n: number;
  };
  return n;
}
