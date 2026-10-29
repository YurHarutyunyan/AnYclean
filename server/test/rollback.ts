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
