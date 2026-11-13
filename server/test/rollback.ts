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

/** Takes the order contact phone migration off a database (one version back). */
export function undoContactPhoneMigration(db: DB) {
  db.exec('ALTER TABLE orders DROP COLUMN contact_phone');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the username migration off a database (one version back): only the new columns, the phone stays nullable. */
export function undoUsernameMigration(db: DB) {
  db.exec('DROP INDEX users_username_key; ALTER TABLE users DROP COLUMN username_key; ALTER TABLE users DROP COLUMN username');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the saved card migration off a database (one version back). */
export function undoSavedCardMigration(db: DB) {
  db.exec('DROP TABLE saved_cards');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the reserve cleaner migration off a database (one version back); it is the newest. */
export function undoReserveMigration(db: DB) {
  db.exec('ALTER TABLE cleaners DROP COLUMN reserve');
  db.exec('ALTER TABLE orders DROP COLUMN reserve_round');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the area range migration off a database (one version back); it is the newest. */
export function undoAreaRangeMigration(db: DB) {
  db.exec('ALTER TABLE orders DROP COLUMN area_exact; ALTER TABLE repeat_schedules DROP COLUMN area_exact');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the on-site remeasure migration off a database (one version back); it comes after the area one. */
export function undoRemeasureMigration(db: DB) {
  for (const c of ['card_charged', 'partial_refunded_at', 'partial_refunded_by']) db.exec(`ALTER TABLE orders DROP COLUMN ${c}`);
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the apartment area migration off a database (one version back); it comes after the draft reminder one. */
export function undoAreaMigration(db: DB) {
  db.exec('ALTER TABLE orders DROP COLUMN area_m2; ALTER TABLE repeat_schedules DROP COLUMN area_m2');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the draft reminder counters migration off a database (one version back); it comes after the reserve one. */
export function undoDraftReminderMigration(db: DB) {
  db.exec('ALTER TABLE cleaners DROP COLUMN draft_reminders; ALTER TABLE cleaners DROP COLUMN draft_reminded_at');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes the order payments migration off a database (one version back); it is the newest. */
export function undoOrderPaymentsMigration(db: DB) {
  db.exec('DROP TABLE order_payments');
  db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
}

/** Takes every migration newer than the older tests' own off a database: order payments, area range, remeasure, area, draft reminders, reserve, saved card, settlement, contact phone, usernames, favourites, then promo codes. */
export function undoLaterMigrations(db: DB) {
  undoOrderPaymentsMigration(db);
  undoAreaRangeMigration(db);
  undoRemeasureMigration(db);
  undoAreaMigration(db);
  undoDraftReminderMigration(db);
  undoReserveMigration(db);
  undoSavedCardMigration(db);
  undoSettlementMigration(db);
  undoContactPhoneMigration(db);
  undoUsernameMigration(db);
  undoFavouritesMigration(db);
  undoPromoMigration(db);
}
