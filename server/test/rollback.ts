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

/** Takes the service-fee and ledger migration off a database (one version back); it is the newest. */
export function undoSettlementMigration(db: DB) {
  db.exec('DROP TABLE cleaner_ledger');
  db.exec('DROP TABLE payouts');
  db.exec('ALTER TABLE cleaners DROP COLUMN payout_iban');
  for (const c of ['fee_amount', 'cleaner_amount', 'settled_at']) db.exec(`ALTER TABLE orders DROP COLUMN ${c}`);
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the favourites migration off a database (one version back); it comes after the promo one. */
export function undoFavouritesMigration(db: DB) {
  db.exec('DROP TABLE favourite_cleaners');
  db.exec('ALTER TABLE orders DROP COLUMN preferred_cleaner_id');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes every migration newer than the older tests' own off a database: settlement, favourites, then promo codes. */
export function undoLaterMigrations(db: DB) {
  undoSettlementMigration(db);
  undoFavouritesMigration(db);
  undoPromoMigration(db);
}
