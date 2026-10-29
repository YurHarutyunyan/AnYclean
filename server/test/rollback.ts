import type { DB } from '../src/db';

/**
 * Takes the promo migration off a database (one version back), so older migration tests that step the version back
 * by a fixed number of steps still start from the right schema.
 */
export function undoPromoMigration(db: DB) {
  db.exec('DROP INDEX orders_promo');
  for (const c of ['promo_code_id', 'promo_code', 'promo_used', 'discount', 'original_total']) {
    db.exec(`ALTER TABLE orders DROP COLUMN ${c}`);
  }
  db.exec('DROP TABLE promo_codes');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the favourites migration off a database (one version back); it comes after the promo one. */
export function undoFavouritesMigration(db: DB) {
  db.exec('DROP TABLE favourite_cleaners');
  db.exec('ALTER TABLE orders DROP COLUMN preferred_cleaner_id');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes every migration newer than the older tests' own off a database: favourites, then promo codes. */
export function undoLaterMigrations(db: DB) {
  undoFavouritesMigration(db);
  undoPromoMigration(db);
}
