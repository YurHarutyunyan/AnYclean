import { randomBytes } from 'node:crypto';
import { createMiddleware } from 'hono/factory';

import type { User } from '../../shared/types';
import type { DB } from './db';
import { HttpError } from './errors';

export type AppEnv = { Variables: { db: DB; user: User; token: string } };

export function createSession(db: DB, userId: number): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer (\w+)$/)?.[1];
  const user = token
    ? (c.var.db
        .prepare(
          `SELECT users.id, users.name, users.phone FROM sessions
           JOIN users ON users.id = sessions.user_id WHERE sessions.token = ?`,
        )
        .get(token) as User | undefined)
    : undefined;
  if (!token || !user) throw new HttpError(401, 'unauthorized');
  c.set('user', user);
  c.set('token', token);
  await next();
});
