import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';

import type { User } from '../../shared/types';
import { type DB, hashToken } from './db';
import { HttpError } from './errors';
import type { PhotoStorage } from './services/photoStorage';
import type { PhotoSigner } from './services/photos';

export type AppEnv = {
  Variables: { db: DB; photos: PhotoStorage; photoSigner: PhotoSigner; user: User; token: string };
};

/** Sessions end this long after sign-in, so a lost phone or leaked token stops working. Signing in again is a code. */
export const SESSION_DAYS = 180;
const cutoff = () => new Date(Date.now() - SESSION_DAYS * 86_400_000).toISOString();

// The database keeps only the SHA-256 of each token: a copy of it can't be used to sign in.
// (The token is 32 random bytes, so a plain hash is enough; no salt or slow hash needed.)

export function createSession(db: DB, userId: number): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE created_at < ?').run(cutoff());
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hashToken(token), userId);
  return token;
}

export function endSession(db: DB, token: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/**
 * What rate limits count a client by. An IPv6 home connection owns a whole /64 (2^64 addresses it can rotate
 * through), so those are counted as one client by their first 64 bits; IPv4-mapped IPv6 is plain IPv4.
 */
export function limitKey(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  if (!address.includes(':')) return address;
  const [head, tail] = address.split('%')[0].split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups = tail === undefined ? first : [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last];
  return `${groups.slice(0, 4).map((g) => (parseInt(g || '0', 16) || 0).toString(16)).join(':')}::/64`;
}

/** The client's address for rate limits: behind a reverse proxy (`trustProxy`), the last X-Forwarded-For entry. */
export function clientAddress(c: Context, trustProxy: boolean): string {
  const address =
    (trustProxy && c.req.header('X-Forwarded-For')?.split(',').pop()?.trim()) ||
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return address ? limitKey(address) : 'unknown';
}

/** The signed-in user of an `Authorization: Bearer <token>` header, if the session is valid. */
export function sessionUser(db: DB, header: string | undefined): { user: User; token: string } | null {
  const token = header?.match(/^Bearer (\w+)$/)?.[1];
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT users.id, users.name, users.username, users.phone, users.email, users.password_hash FROM sessions
       JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.created_at >= ?`,
    )
    .get(hashToken(token), cutoff()) as UserRow | undefined;
  return row ? { user: toUser(row), token } : null;
}

export type UserRow = {
  id: number;
  name: string;
  username?: string | null;
  phone: string | null;
  email: string | null;
  password_hash: string;
};

/** What the app is told about a user row (never the password hash). */
export const toUser = ({ id, name, username, phone, email, password_hash }: UserRow): User => ({
  id,
  name,
  username: username ?? null,
  phone,
  email,
  hasPassword: password_hash !== '',
});

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = sessionUser(c.var.db, c.req.header('Authorization'));
  if (!session) throw new HttpError(401, 'unauthorized');
  const { user, token } = session;
  c.set('user', user);
  c.set('token', token);
  await next();
});
