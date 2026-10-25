import { Hono } from 'hono';
import { z } from 'zod';

import type { AuthResponse, User } from '../../../shared/types';
import { MIN_PASSWORD_LENGTH, normalizePhone } from '../../../shared/validation';
import { type AppEnv, createSession, hashPassword, requireUser, verifyPassword } from '../auth';
import { HttpError } from '../errors';

const phone = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  }
  return normalized;
});

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  phone,
  password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});

const loginSchema = z.object({ phone, password: z.string().max(200) });

export const authRoutes = new Hono<AppEnv>()
  .post('/register', async (c) => {
    const body = registerSchema.parse(await c.req.json());
    const db = c.var.db;
    if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(body.phone)) {
      throw new HttpError(409, 'phone_taken');
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (phone, name, password_hash) VALUES (?, ?, ?)')
      .run(body.phone, body.name, hashPassword(body.password));
    const id = Number(lastInsertRowid);
    const res: AuthResponse = { token: createSession(db, id), user: { id, name: body.name, phone: body.phone } };
    return c.json(res, 201);
  })
  .post('/login', async (c) => {
    const body = loginSchema.parse(await c.req.json());
    const db = c.var.db;
    const row = db.prepare('SELECT id, name, phone, password_hash FROM users WHERE phone = ?').get(body.phone) as
      (User & { password_hash: string }) | undefined;
    if (!row || !verifyPassword(body.password, row.password_hash)) {
      throw new HttpError(401, 'invalid_credentials');
    }
    const res: AuthResponse = {
      token: createSession(db, row.id),
      user: { id: row.id, name: row.name, phone: row.phone },
    };
    return c.json(res);
  })
  .post('/logout', requireUser, (c) => {
    c.var.db.prepare('DELETE FROM sessions WHERE token = ?').run(c.var.token);
    return c.body(null, 204);
  })
  .get('/me', requireUser, (c) => c.json({ user: c.var.user }));
