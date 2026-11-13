import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

// Each entry runs once, in order; PRAGMA user_version remembers how many have run.
// An entry is SQL, or a function for steps SQL can't do (it runs in the same transaction).
// Never edit an entry that has shipped: add a new one.
const MIGRATIONS: (string | ((db: DB) => void))[] = [
  `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS cleaners (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  rating REAL NOT NULL DEFAULT 5,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES users(id),
  address TEXT NOT NULL,
  scheduled_at TEXT,
  apartment_size TEXT NOT NULL,
  hours INTEGER NOT NULL,
  deep INTEGER NOT NULL,
  windows INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  rate INTEGER NOT NULL,
  weekend_surcharge INTEGER NOT NULL,
  total INTEGER NOT NULL,
  status TEXT NOT NULL,
  cleaner_id INTEGER REFERENCES cleaners(id),
  rating INTEGER,
  rating_comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS orders_client ON orders(client_id);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS order_photos (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  path TEXT NOT NULL
);
`,
  // Fixed prices per apartment size instead of an hourly rate.
  `
ALTER TABLE orders ADD COLUMN base_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN deep_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN windows_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'cash';
UPDATE orders SET base_price = rate * hours;
ALTER TABLE orders DROP COLUMN rate;
`,
  // Sign-in with a code sent through Telegram instead of a password.
  `
CREATE TABLE verification_codes (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  hour_start INTEGER NOT NULL,
  sends_in_hour INTEGER NOT NULL,
  request_id TEXT
);
`,
  // Where the cleaner goes: a map pin and the district.
  `
ALTER TABLE orders ADD COLUMN latitude REAL;
ALTER TABLE orders ADD COLUMN longitude REAL;
ALTER TABLE orders ADD COLUMN district TEXT;
`,
  // Card payment before the cleaning. Cash orders have nothing to pay in the app.
  `
ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'not_required';
ALTER TABLE orders ADD COLUMN payment_id TEXT;
ALTER TABLE orders ADD COLUMN payment_return_url TEXT;
CREATE INDEX orders_payment ON orders(payment_id);
`,
  // Where and when each cleaner works, and whether the cleaner confirmed the job.
  `
ALTER TABLE cleaners ADD COLUMN districts TEXT NOT NULL DEFAULT '[]';
ALTER TABLE cleaners ADD COLUMN schedule TEXT NOT NULL DEFAULT '{}';
ALTER TABLE orders ADD COLUMN cleaner_confirmation TEXT;
ALTER TABLE orders ADD COLUMN reminder_sent_at TEXT;
`,
  // The open payment's page, so asking to pay again reopens it instead of starting a second payment.
  `
ALTER TABLE orders ADD COLUMN payment_url TEXT;
`,
  // A daily cap on sign-in codes per phone, besides the hourly one. day_start = 0 starts a fresh day.
  `
ALTER TABLE verification_codes ADD COLUMN day_start INTEGER NOT NULL DEFAULT 0;
ALTER TABLE verification_codes ADD COLUMN sends_in_day INTEGER NOT NULL DEFAULT 0;
`,
  // Session tokens stored as SHA-256 hashes, so a leaked database can't be used to sign in.
  // Existing tokens are hashed in place: everyone stays signed in, and created_at (the 180-day expiry) is kept.
  (db: DB) => {
    db.exec('ALTER TABLE sessions RENAME COLUMN token TO token_hash');
    const rows = db.prepare('SELECT token_hash AS token FROM sessions').all() as { token: string }[];
    const update = db.prepare('UPDATE sessions SET token_hash = ? WHERE token_hash = ?');
    for (const { token } of rows) update.run(hashToken(token), token);
  },
  // Expo push tokens of the app, one per device, tied to the session that registered it: signing out (or the
  // session expiring) stops notifications on that phone. Tickets wait in push_receipts for their delivery receipt.
  `
CREATE TABLE push_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  language TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX push_tokens_user ON push_tokens(user_id);
CREATE INDEX push_tokens_session ON push_tokens(session_hash);
CREATE TABLE push_receipts (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
`,
  // Photos are private: rows keep the storage key (file name) instead of a public /uploads/... address,
  // and the API serves them after an access check. job_runs remembers when daily jobs (photo cleanup) last ran.
  `
ALTER TABLE order_photos RENAME COLUMN path TO storage_key;
UPDATE order_photos SET storage_key = substr(storage_key, 10) WHERE storage_key LIKE '/uploads/%';
CREATE TABLE job_runs (
  name TEXT PRIMARY KEY,
  last_run_at INTEGER NOT NULL
);
`,
  // Separate dispatcher logins instead of one shared password, and who made each change.
  // Removed dispatchers keep their row (removed_at set) so the order history still shows their name.
  `
CREATE TABLE dispatchers (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  removed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE dispatcher_sessions (
  token_hash TEXT PRIMARY KEY,
  dispatcher_id INTEGER NOT NULL REFERENCES dispatchers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
ALTER TABLE order_events ADD COLUMN dispatcher_id INTEGER REFERENCES dispatchers(id);
`,
  // Refunds the dispatcher has paid back (payment_status 'refunded'), and cash the cleaner has handed over.
  `
ALTER TABLE orders ADD COLUMN refunded_at TEXT;
ALTER TABLE orders ADD COLUMN refunded_by INTEGER REFERENCES dispatchers(id);
ALTER TABLE orders ADD COLUMN cash_received_at TEXT;
ALTER TABLE orders ADD COLUMN cash_received_by INTEGER REFERENCES dispatchers(id);
CREATE INDEX orders_job_time ON orders(COALESCE(scheduled_at, created_at));
`,
  // Rescheduling, late changes and repeat bookings (weekly / every 2 weeks).
  // order_events.kind says what happened besides a status change (see EventKind in shared/types.ts).
  // orders.late_change: the client moved ('moved') or cancelled ('cancelled') less than 24 h before the start.
  // orders.repeat_no_capacity: a repeat created the order although no cleaner was free then.
  `
ALTER TABLE order_events ADD COLUMN kind TEXT;
ALTER TABLE order_events ADD COLUMN detail TEXT;
ALTER TABLE orders ADD COLUMN late_change TEXT;
CREATE TABLE repeat_schedules (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  every_days INTEGER NOT NULL,
  next_at TEXT NOT NULL,
  address TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  district TEXT,
  apartment_size TEXT NOT NULL,
  deep INTEGER NOT NULL,
  windows INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  stopped_at TEXT
);
CREATE INDEX repeat_schedules_due ON repeat_schedules(active, next_at);
ALTER TABLE orders ADD COLUMN repeat_id INTEGER REFERENCES repeat_schedules(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN repeat_no_capacity INTEGER NOT NULL DEFAULT 0;
`,
  // Sign-in with phone + password besides the Telegram code. Password sign-ups don't prove the phone is theirs:
  // phone_verified = 0 until a Telegram code is entered for it. Every account so far was made with a code.
  `
ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 1;
`,
  // People apply in the app to work as cleaners (status 'pending' until a dispatcher approves or rejects them).
  // user_id links a cleaner to the app account she manages her hours from; cleaners added in the panel have none.
  // on_duty: the cleaner takes new jobs (she switches it in the app); off duty, she isn't counted for new bookings.
  // cleaner_periods: the dated times a cleaner with the app is free (ms since epoch, each within one Yerevan day).
  // A cleaner with the app is bookable only inside them; cleaners added in the panel keep their weekly hours.
  // cleaner_documents: verification photos (selfie, ID front/back, kit) in photo storage, one per kind; kept while
  // she works with us, deleted on rejection or with her account. kit_items: the kit she says she has.
  // decided_at / decided_by: when and by which dispatcher the application was approved or rejected.
  `
ALTER TABLE cleaners ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE cleaners ADD COLUMN status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE cleaners ADD COLUMN on_duty INTEGER NOT NULL DEFAULT 1;
ALTER TABLE cleaners ADD COLUMN about TEXT NOT NULL DEFAULT '';
ALTER TABLE cleaners ADD COLUMN applied_at TEXT;
CREATE UNIQUE INDEX cleaners_user ON cleaners(user_id);
CREATE TABLE cleaner_periods (
  id INTEGER PRIMARY KEY,
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id) ON DELETE CASCADE,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL
);
CREATE INDEX cleaner_periods_cleaner ON cleaner_periods(cleaner_id, start_at);
CREATE TABLE cleaner_documents (
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (cleaner_id, kind)
);
ALTER TABLE cleaners ADD COLUMN kit_items TEXT NOT NULL DEFAULT '[]';
ALTER TABLE cleaners ADD COLUMN decided_at TEXT;
ALTER TABLE cleaners ADD COLUMN decided_by INTEGER REFERENCES dispatchers(id);
`,
  // The town or village of the order's address (from the map), shown to the dispatcher next to the district.
  `
ALTER TABLE orders ADD COLUMN city TEXT;
ALTER TABLE repeat_schedules ADD COLUMN city TEXT;
`,
  // Where a cleaner starts from (her home pin, set in the app): automatic offers go to the nearest free cleaner.
  `
ALTER TABLE cleaners ADD COLUMN home_lat REAL;
ALTER TABLE cleaners ADD COLUMN home_lng REAL;
ALTER TABLE cleaners ADD COLUMN home_address TEXT NOT NULL DEFAULT '';
`,
  // Automatic dispatch: a new order is offered to one free cleaner at a time, nearest first, until one accepts.
  // orders.dispatch_round counts restarts ("Offer again"); offers of earlier rounds are history.
  // orders.dispatch_ended: when the last round found nobody left to ask within the largest radius.
  `
ALTER TABLE orders ADD COLUMN dispatch_round INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN dispatch_ended TEXT;
CREATE TABLE job_offers (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  distance_km REAL NOT NULL,
  radius_km INTEGER NOT NULL,
  offered_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  answered_at INTEGER
);
CREATE INDEX job_offers_order ON job_offers(order_id, round);
CREATE INDEX job_offers_pending ON job_offers(status, expires_at);
CREATE INDEX job_offers_cleaner ON job_offers(cleaner_id, status);
`,
  // The cleaner's latest position while she is on her way (sent by her phone), so the client sees where she is
  // and when she'll arrive. Kept only while the order is on the way: cleared when she starts or it changes hands.
  `
ALTER TABLE orders ADD COLUMN cleaner_lat REAL;
ALTER TABLE orders ADD COLUMN cleaner_lng REAL;
ALTER TABLE orders ADD COLUMN cleaner_position_at INTEGER;
`,
  // The alternative to Telegram codes is email + password (a forgotten password is reset by a code sent to the
  // email). The phone stays on every account as the contact number for the cleaner and the dispatcher.
  `
ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE;
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
`,
  // Codes emailed to reset a forgotten password (hash only), with the same kind of resend limits as sign-in codes.
  `
CREATE TABLE password_resets (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  hour_start INTEGER NOT NULL,
  sends_in_hour INTEGER NOT NULL
);
`,
  // An application counts as submitted (cleaners.submitted_at) once the selfie and the ID front are uploaded and she
  // sends it. Before that she is a draft: pending, but not in the dispatcher's list. Cleaners already approved or
  // turned down count as submitted, and so do waiting applicants who have both photos; a waiting applicant without
  // them is a draft (the office couldn't approve her anyway) and gets the Submit button in the app.
  `
ALTER TABLE cleaners ADD COLUMN submitted_at TEXT;
UPDATE cleaners SET submitted_at = COALESCE(applied_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE status != 'pending'
   OR (EXISTS (SELECT 1 FROM cleaner_documents d WHERE d.cleaner_id = cleaners.id AND d.kind = 'selfie')
   AND EXISTS (SELECT 1 FROM cleaner_documents d WHERE d.cleaner_id = cleaners.id AND d.kind = 'id_front'));
`,
  // The arrival time shown to the client while the cleaner is on her way: Yandex's driving time (or the straight-line
  // estimate when Yandex is off or failing), recomputed every 5 minutes. `eta_at` is when it was computed (ms),
  // `eta_origin` what it started from ('position': her phone's last one, 'home': her home pin). Cleared with the
  // position when the order leaves "on the way".
  `
ALTER TABLE orders ADD COLUMN eta_minutes INTEGER;
ALTER TABLE orders ADD COLUMN eta_distance_m INTEGER;
ALTER TABLE orders ADD COLUMN eta_source TEXT;
ALTER TABLE orders ADD COLUMN eta_at INTEGER;
ALTER TABLE orders ADD COLUMN eta_origin TEXT;
ALTER TABLE orders ADD COLUMN eta_origin_lat REAL;
ALTER TABLE orders ADD COLUMN eta_origin_lng REAL;
`,
  // How a verification photo was taken, as the app says (not proof: any client can claim it). guided = 1: the in-app
  // face check (steps in guided_steps, comma-separated) ran before the photo. guided_note says why it did not
  // otherwise: 'cannot' (she asked for the plain photo), 'unavailable' (no face detection on her phone); '' for
  // photos from older app builds, which don't send it.
  `
ALTER TABLE cleaner_documents ADD COLUMN guided INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cleaner_documents ADD COLUMN guided_steps TEXT NOT NULL DEFAULT '';
ALTER TABLE cleaner_documents ADD COLUMN guided_note TEXT NOT NULL DEFAULT '';
`,
  // Lookups that grew with the number of orders: an order's history and photos, open orders by status (the
  // scheduler's every-5-minutes queries) and a cleaner's open jobs.
  `
CREATE INDEX order_events_order ON order_events(order_id);
CREATE INDEX order_photos_order ON order_photos(order_id);
CREATE INDEX orders_status ON orders(status);
CREATE INDEX orders_cleaner_status ON orders(cleaner_id, status);
`,
  // When the client last opened or reopened a payment page: such an order is not called unpaid for a while,
  // so a page opened just before the deadline can be paid. And how many payments were created for the order, which
  // numbers the provider's idempotency key.
  `
ALTER TABLE orders ADD COLUMN payment_started_at TEXT;
ALTER TABLE orders ADD COLUMN payment_attempts INTEGER NOT NULL DEFAULT 0;
`,
  // POST /orders Idempotency-Key: a retry with the same key (per user) returns the order made the first time.
  // Keys are forgotten after 24 hours (created_at in ms) by the daily cleanup.
  `
CREATE TABLE order_idempotency (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE INDEX order_idempotency_created ON order_idempotency(created_at);
`,
  // Reliability (services/reliability.ts): a 0-100 score from her last 50 jobs and offers, 50 until she has 5 jobs.
  // job_offers.released marks the row written when an assigned cleaner says she can't come (releaseJob), so it isn't
  // counted as a declined offer; older rows of that kind are recognised by being answered the moment they were made.
  `
ALTER TABLE cleaners ADD COLUMN reliability_score INTEGER NOT NULL DEFAULT 50;
ALTER TABLE cleaners ADD COLUMN reliability_jobs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cleaners ADD COLUMN reliability_updated_at TEXT;
ALTER TABLE job_offers ADD COLUMN released INTEGER NOT NULL DEFAULT 0;
UPDATE job_offers SET released = 1 WHERE status = 'declined' AND answered_at = offered_at AND expires_at = offered_at;
`,
  // The quality loop after a job. order_work_photos: the cleaner's 'before' / 'after' photos and the client's
  // 'dispute' photos, in photo storage (storage_key). orders.client_confirmation: the client's check of a finished job
  // ('pending' for 24 h after done, then 'confirmed' by itself; 'disputed' until a dispatcher decides; 'disputed_upheld'
  // when the client was right); confirmation_due_at (ms) ends the wait, confirmation_reminded_at marks the push.
  // dispute_text / dispute_at: the client's report; resolution_*: the dispatcher's decision (outcome, note, optional
  // adjustment recorded as text only, who and when). Jobs done before this count as confirmed.
  `
CREATE TABLE order_work_photos (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('before', 'after', 'dispute')),
  storage_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX order_work_photos_order ON order_work_photos(order_id, kind);
ALTER TABLE orders ADD COLUMN client_confirmation TEXT;
ALTER TABLE orders ADD COLUMN confirmation_due_at INTEGER;
ALTER TABLE orders ADD COLUMN confirmation_reminded_at TEXT;
ALTER TABLE orders ADD COLUMN dispute_text TEXT;
ALTER TABLE orders ADD COLUMN dispute_at TEXT;
ALTER TABLE orders ADD COLUMN resolution_outcome TEXT;
ALTER TABLE orders ADD COLUMN resolution_note TEXT;
ALTER TABLE orders ADD COLUMN resolution_adjustment TEXT;
ALTER TABLE orders ADD COLUMN resolved_by INTEGER REFERENCES dispatchers(id);
ALTER TABLE orders ADD COLUMN resolved_at TEXT;
UPDATE orders SET client_confirmation = 'confirmed' WHERE status = 'done';
CREATE INDEX orders_client_confirmation ON orders(client_confirmation) WHERE client_confirmation IS NOT NULL;
`,
  // Promo codes. `uses` counts the orders holding a use (promo_used = 1; a cancel before assignment gives it back).
  // On an order: total is what the client pays (after the discount), original_total the price before it, discount the
  // amount the platform pays, kept apart so a future cleaner pay rule can decide whether it counts.
  `
CREATE TABLE promo_codes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'fixed')),
  value INTEGER NOT NULL CHECK (value > 0),
  starts_on TEXT,
  ends_on TEXT,
  max_uses INTEGER,
  max_per_client INTEGER NOT NULL DEFAULT 1,
  first_order_only INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  uses INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
ALTER TABLE orders ADD COLUMN promo_code_id INTEGER REFERENCES promo_codes(id);
ALTER TABLE orders ADD COLUMN promo_code TEXT;
ALTER TABLE orders ADD COLUMN promo_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN original_total INTEGER;
CREATE INDEX orders_promo ON orders(promo_code_id, client_id) WHERE promo_code_id IS NOT NULL;
`,
  // "Same cleaner again": a client's favourite cleaners (up to FAVOURITES_MAX) and the one an order asks for first.
  `
CREATE TABLE favourite_cleaners (
  client_id INTEGER NOT NULL REFERENCES users(id),
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (client_id, cleaner_id)
);
CREATE INDEX favourite_cleaners_cleaner ON favourite_cleaners(cleaner_id);
ALTER TABLE orders ADD COLUMN preferred_cleaner_id INTEGER REFERENCES cleaners(id);
`,
  // Sign-up with just a name and a password: users.phone and email may now be empty (the phone is asked when
  // ordering), and the name can be a login (`username` as written, `username_key` lower-cased and unique). SQLite
  // can't drop NOT NULL, so the table is rebuilt (migrate runs this step with foreign keys off).
  rebuildUsers,
  // The phone given with an order. Kept on the order because a Telegram-verified account keeps its own phone (that
  // is how it signs in) and may leave a different number for a cleaner to call.
  `ALTER TABLE orders ADD COLUMN contact_phone TEXT;`,
  // Service fee and the cleaner ledger. A confirmed order is settled once: fee_amount (15% of total then, whole dram) and
  // cleaner_amount are stored and ledger entries posted. Orders confirmed before this step are marked settled with
  // their amounts but get no entries (history is not rewritten, no cleaner starts with a surprise balance).
  // payouts: a cleaner's withdrawal request; payout_iban is where it goes (kept on cleaners: panel-added cleaners have
  // no app account). cleaner_ledger.amount is signed; created_by is the dispatcher behind a manual entry.
  `
ALTER TABLE orders ADD COLUMN fee_amount INTEGER;
ALTER TABLE orders ADD COLUMN cleaner_amount INTEGER;
ALTER TABLE orders ADD COLUMN settled_at TEXT;
ALTER TABLE cleaners ADD COLUMN payout_iban TEXT;
CREATE TABLE payouts (
  id INTEGER PRIMARY KEY,
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  iban TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'paid', 'rejected')),
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES dispatchers(id),
  reference TEXT,
  reject_reason TEXT
);
CREATE UNIQUE INDEX payouts_one_open ON payouts(cleaner_id) WHERE status = 'requested';
CREATE INDEX payouts_status ON payouts(status, requested_at);
CREATE TABLE cleaner_ledger (
  id INTEGER PRIMARY KEY,
  cleaner_id INTEGER NOT NULL REFERENCES cleaners(id),
  order_id INTEGER REFERENCES orders(id),
  payout_id INTEGER REFERENCES payouts(id),
  kind TEXT NOT NULL CHECK (kind IN ('card_credit', 'cash_fee', 'payout', 'payout_reversal', 'cash_handover', 'adjustment')),
  amount INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES dispatchers(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX cleaner_ledger_cleaner ON cleaner_ledger(cleaner_id, id);
CREATE UNIQUE INDEX cleaner_ledger_once_per_order ON cleaner_ledger(order_id, kind) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX cleaner_ledger_once_per_payout ON cleaner_ledger(payout_id, kind) WHERE payout_id IS NOT NULL;
UPDATE orders SET fee_amount = (total * 15 + 50) / 100,
  cleaner_amount = total - (total * 15 + 50) / 100,
  settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE status = 'done' AND client_confirmation = 'confirmed' AND cleaner_id IS NOT NULL;
`,
  // The client's saved card (mock for now): only the brand, last four digits, expiry and the provider's opaque token.
  // The number and CVC are never stored. One card per account.
  `
CREATE TABLE saved_cards (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  brand TEXT NOT NULL,
  last4 TEXT NOT NULL,
  exp_month INTEGER NOT NULL,
  exp_year INTEGER NOT NULL,
  provider_token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`,
  // Reserve cleaners: cleaners.reserve marks a cleaner who is also offered the job, however far away, when nobody was
  // found near the client. orders.reserve_round is set once the reserve round has made an offer for the order.
  `
ALTER TABLE cleaners ADD COLUMN reserve INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN reserve_round INTEGER NOT NULL DEFAULT 0;
`,
  // Reminders to a draft applicant who hasn't finished (services/draftReminders.ts): how many were pushed and when
  // the last one went (at most 3). Applying again starts the count over.
  `
ALTER TABLE cleaners ADD COLUMN draft_reminders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cleaners ADD COLUMN draft_reminded_at TEXT;
`,
  // The apartment's area in m², asked with the rooms; the larger of the two sets the price. NULL on older orders.
  `
ALTER TABLE orders ADD COLUMN area_m2 INTEGER;
ALTER TABLE repeat_schedules ADD COLUMN area_m2 INTEGER;
`,
  // The price recalculated on site after measuring (services/remeasure.ts). card_charged: what a paid card order was
  // charged before its price changed (the difference is paid in cash, or refunded); partial_refunded_*: the team sent
  // a lower price's difference back to the card.
  `
ALTER TABLE orders ADD COLUMN card_charged INTEGER;
ALTER TABLE orders ADD COLUMN partial_refunded_at TEXT;
ALTER TABLE orders ADD COLUMN partial_refunded_by INTEGER REFERENCES dispatchers(id);
`,
  // area_exact = 0: the client picked an area range, and area_m2 is its max (shared/pricing AREA_RANGES).
  `
ALTER TABLE orders ADD COLUMN area_exact INTEGER NOT NULL DEFAULT 1;
ALTER TABLE repeat_schedules ADD COLUMN area_exact INTEGER NOT NULL DEFAULT 1;
`,
  // Every payment ever created for an order (services/payments.ts). One replaced by a retry or a saved-card charge
  // can still be paid at the bank (a page left open, a late settlement), so it must still be found by its id.
  // replaced_at: when a newer payment took its place; extra_paid_at: it turned out paid while the order was paid
  // another way, so the client paid twice and is owed a refund.
  `
CREATE TABLE order_payments (
  payment_id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  replaced_at TEXT,
  extra_paid_at TEXT
);
CREATE INDEX order_payments_order ON order_payments(order_id);
INSERT OR IGNORE INTO order_payments (payment_id, order_id) SELECT payment_id, id FROM orders WHERE payment_id IS NOT NULL;
`,
];

/** Rebuilds `users` with a nullable phone and the username columns (see the migration list). */
function rebuildUsers(db: DB) {
  db.exec(`
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  phone_verified INTEGER NOT NULL DEFAULT 1,
  email TEXT COLLATE NOCASE,
  username TEXT,
  username_key TEXT
);
INSERT INTO users_new (id, phone, name, password_hash, created_at, phone_verified, email)
  SELECT id, phone, name, password_hash, created_at, phone_verified, email FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_username_key ON users(username_key) WHERE username_key IS NOT NULL;
`);
  const broken = db.pragma('foreign_key_check') as unknown[];
  if (broken.length > 0) throw new Error('users rebuild broke foreign keys');
}
// Steps that rebuild a table other tables point to: they run with foreign keys off (SQLite's documented way).
const WITHOUT_FOREIGN_KEYS = new Set<unknown>([rebuildUsers]);

/** What the sessions table stores instead of the bearer token. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Runs the migrations not yet run, up to `target` (all by default; tests stop earlier to build old databases). */
export function migrate(db: DB, target = MIGRATIONS.length) {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < target; v++) {
    const step = MIGRATIONS[v];
    // The pragma does nothing inside a transaction, so it is switched around it.
    const rebuild = WITHOUT_FOREIGN_KEYS.has(step);
    if (rebuild) db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        if (typeof step === 'string') db.exec(step);
        else step(db);
        db.pragma(`user_version = ${v + 1}`);
      })();
    } finally {
      if (rebuild) db.pragma('foreign_keys = ON');
    }
  }
}

/** Opens (and creates if needed) the database. Pass ':memory:' in tests. */
export function openDb(file = process.env.DB_FILE ?? 'data/havaqarar.db'): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}
