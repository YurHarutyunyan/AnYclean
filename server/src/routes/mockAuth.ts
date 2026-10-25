// Test-mode sign-in (MOCK_AUTH=1): any phone and name, even empty, signs in without a password.
// The same phone always returns the same account, so its orders are kept. Never enable in production.
import { Hono } from 'hono';
import { z } from 'zod';

import type { AuthResponse, User } from '../../../shared/types';
import { normalizePhone } from '../../../shared/validation';
import { type AppEnv, createSession, hashPassword } from '../auth';

const DEMO_PHONE = 'demo';

const schema = z.object({
  name: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(40).optional(),
});

export const mockAuthRoutes = new Hono<AppEnv>().post('/mock', async (c) => {
  const body = schema.parse(await c.req.json().catch(() => ({})));
  const phone = (body.phone && normalizePhone(body.phone)) || body.phone || DEMO_PHONE;
  const db = c.var.db;

  let user = db.prepare('SELECT id, name, phone FROM users WHERE phone = ?').get(phone) as User | undefined;
  if (!user) {
    const name = body.name || 'Demo';
    // Random password: the account can't be used with the real login.
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (phone, name, password_hash) VALUES (?, ?, ?)')
      .run(phone, name, hashPassword(crypto.randomUUID()));
    user = { id: Number(lastInsertRowid), name, phone };
  }
  const res: AuthResponse = { token: createSession(db, user.id), user };
  return c.json(res);
});
