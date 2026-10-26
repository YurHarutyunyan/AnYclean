import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';

import type { User } from '../../shared/types';
import { type DB, hashToken } from './db';
import { HttpError } from './errors';

export type AppEnv = { Variables: { db: DB; user: User; token: string } };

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

/** The client's address for rate limits: behind a reverse proxy (`trustProxy`), the last X-Forwarded-For entry. */
export function clientAddress(c: Context, trustProxy: boolean): string {
  return (
    (trustProxy && c.req.header('X-Forwarded-For')?.split(',').pop()?.trim()) ||
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ||
    'unknown'
  );
}

export const requireUser =createMiddleware<AppEnv>(async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer (\w+)$/)?.[1];
  const user = token
    ? (c.var.db
        .prepare(
          `SELECT users.id, users.name, users.phone FROM sessions
           JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.created_at >= ?`,
        )
        .get(hashToken(token), cutoff()) as User | undefined)
    : undefined;
  if (!token || !user) throw new HttpError(401, 'unauthorized');
  c.set('user', user);
  c.set('token', token);
  await next();
});
