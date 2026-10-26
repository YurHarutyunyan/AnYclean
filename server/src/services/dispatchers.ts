// Dispatcher accounts for the panel: scrypt-hashed passwords and cookie sessions.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

import { type DB, hashToken } from '../db';
import { HttpError } from '../errors';

export type Dispatcher = { id: number; username: string };

/** Panel sessions end this long after signing in. */
export const DISPATCHER_SESSION_DAYS = 7;
export const MIN_DISPATCHER_PASSWORD = 10;
const USERNAME = /^[a-z0-9._-]{2,32}$/i;

// scrypt cost: N=2^15 takes ~50 ms; memory 32 MB (128 * N * r) needs maxmem above the 32 MB default.
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { ...params, maxmem: SCRYPT.maxmem }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/** `scrypt$N$r$p$salt$key` (salt and key in base64), so the cost can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, N, r, p, salt, key] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Checked against when the username doesn't exist, so a wrong name takes as long as a wrong password.
let dummyHash: Promise<string> | undefined;

/** The dispatcher with this username and password, or null. Removed dispatchers can't sign in. */
export async function authenticate(db: DB, username: string, password: string): Promise<Dispatcher | null> {
  const row = db
    .prepare('SELECT id, username, password_hash FROM dispatchers WHERE username = ? AND removed_at IS NULL')
    .get(username.trim()) as (Dispatcher & { password_hash: string }) | undefined;
  if (!row) {
    await verifyPassword(password, await (dummyHash ??= hashPassword('not a real password')));
    return null;
  }
  return (await verifyPassword(password, row.password_hash)) ? { id: row.id, username: row.username } : null;
}

/**
 * The first account: while no dispatcher exists, ADMIN_PASSWORD becomes the "admin" login.
 * After that the variable only switches the panel on; passwords are changed in the panel.
 */
export async function ensureBootstrapAdmin(db: DB, password: string) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM dispatchers WHERE removed_at IS NULL').get() as { n: number };
  if (n > 0) return;
  const hash = await hashPassword(password);
  db.prepare(
    `INSERT INTO dispatchers (username, password_hash) VALUES ('admin', ?)
     ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash, removed_at = NULL`,
  ).run(hash);
}

export function listDispatchers(db: DB): (Dispatcher & { createdAt: string })[] {
  return db
    .prepare(
      'SELECT id, username, created_at AS createdAt FROM dispatchers WHERE removed_at IS NULL ORDER BY username',
    )
    .all() as (Dispatcher & { createdAt: string })[];
}

function checkPassword(password: string) {
  if (password.length < MIN_DISPATCHER_PASSWORD) throw new HttpError(400, 'weak_password');
}

/** A removed dispatcher's name isn't reused, so the order history never mixes up two people. */
export async function addDispatcher(db: DB, username: string, password: string): Promise<number> {
  const name = username.trim();
  if (!USERNAME.test(name)) throw new HttpError(400, 'invalid_username');
  checkPassword(password);
  const hash = await hashPassword(password);
  const taken = db.prepare('SELECT 1 FROM dispatchers WHERE username = ?').get(name);
  if (taken) throw new HttpError(409, 'username_taken');
  return Number(
    db.prepare('INSERT INTO dispatchers (username, password_hash) VALUES (?, ?)').run(name, hash).lastInsertRowid,
  );
}

/** Signs the dispatcher out everywhere and stops the login working. Nobody can remove themselves. */
export function removeDispatcher(db: DB, id: number, by: number) {
  if (id === by) throw new HttpError(409, 'cannot_remove_self');
  db.transaction(() => {
    const { changes } = db
      .prepare(
        "UPDATE dispatchers SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND removed_at IS NULL",
      )
      .run(id);
    if (!changes) throw new HttpError(404, 'not_found');
    db.prepare('DELETE FROM dispatcher_sessions WHERE dispatcher_id = ?').run(id);
  })();
}

/** Sets a new password and ends the dispatcher's other sessions (`keepToken` is the one in use). */
export async function setDispatcherPassword(db: DB, id: number, password: string, keepToken?: string) {
  checkPassword(password);
  const hash = await hashPassword(password);
  db.transaction(() => {
    const { changes } = db
      .prepare('UPDATE dispatchers SET password_hash = ? WHERE id = ? AND removed_at IS NULL')
      .run(hash, id);
    if (!changes) throw new HttpError(404, 'not_found');
    db.prepare('DELETE FROM dispatcher_sessions WHERE dispatcher_id = ? AND token_hash != ?').run(
      id,
      keepToken ? hashToken(keepToken) : '',
    );
  })();
}

const cutoff = () => new Date(Date.now() - DISPATCHER_SESSION_DAYS * 86_400_000).toISOString();

/** A new session token for the cookie; the database keeps only its SHA-256. */
export function createDispatcherSession(db: DB, dispatcherId: number): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM dispatcher_sessions WHERE created_at < ?').run(cutoff());
  db.prepare('INSERT INTO dispatcher_sessions (token_hash, dispatcher_id) VALUES (?, ?)').run(
    hashToken(token),
    dispatcherId,
  );
  return token;
}

export function findDispatcherSession(db: DB, token: string): Dispatcher | null {
  const row = db
    .prepare(
      `SELECT dispatchers.id, dispatchers.username FROM dispatcher_sessions
       JOIN dispatchers ON dispatchers.id = dispatcher_sessions.dispatcher_id
       WHERE dispatcher_sessions.token_hash = ? AND dispatcher_sessions.created_at >= ?
         AND dispatchers.removed_at IS NULL`,
    )
    .get(hashToken(token), cutoff()) as Dispatcher | undefined;
  return row ?? null;
}

export function endDispatcherSession(db: DB, token: string) {
  db.prepare('DELETE FROM dispatcher_sessions WHERE token_hash = ?').run(hashToken(token));
}
