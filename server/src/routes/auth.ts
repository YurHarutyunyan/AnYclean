import { Hono } from 'hono';
import { z } from 'zod';

import type { AuthResponse, User } from '../../../shared/types';
import { normalizePhone } from '../../../shared/validation';
import { type AppEnv, createSession, requireUser } from '../auth';
import { HttpError } from '../errors';
import { deleteAccount } from '../services/account';
import { CODE_LENGTH, checkCode, type CodeSender, consumeCode, requestCode } from '../services/verification';

const phone = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  }
  return normalized;
});

const verifySchema = z.object({
  phone,
  code: z.string().trim().regex(new RegExp(`^\\d{${CODE_LENGTH}}$`)),
  name: z.string().trim().max(80).optional(),
});

/** Each code costs a Telegram message, so one address can't spray codes to many phones. Generous for mobile NAT. */
export const CODES_PER_IP_PER_HOUR = 30;

/**
 * Sign-in and sign-up are the same flow: ask for a code, then verify it.
 * A new phone also needs a name; without one, verify answers `name_required` and keeps the code valid.
 * `showCode` (test mode only) returns the code in the response so it can be shown in the app.
 * `trustProxy`: the server is behind a reverse proxy, so the client address is the last X-Forwarded-For entry.
 */
export function authRoutes(sender: CodeSender, { showCode = false, trustProxy = false } = {}) {
  const sendsByIp = new Map<string, { start: number; count: number }>();
  return new Hono<AppEnv>()
    .post('/code', async (c) => {
      const body = z.object({ phone }).parse(await c.req.json());
      const ip =
        (trustProxy && c.req.header('X-Forwarded-For')?.split(',').pop()?.trim()) ||
        (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
          ?.remoteAddress ||
        'unknown';
      const now = Date.now();
      if (sendsByIp.size > 10_000) {
        for (const [key, v] of sendsByIp) if (now - v.start >= 3_600_000) sendsByIp.delete(key);
      }
      const prev = sendsByIp.get(ip);
      const used = prev && now - prev.start < 3_600_000 ? prev : { start: now, count: 0 };
      sendsByIp.set(ip, used);
      if (used.count >= CODES_PER_IP_PER_HOUR) throw new HttpError(429, 'too_many_codes');
      // Counted before sending so parallel requests can't slip past; given back if no code goes out.
      used.count++;
      const { code, resendAfter } = await requestCode(c.var.db, sender, body.phone).catch((err) => {
        used.count--;
        throw err;
      });
      return c.json({ channel: sender.channel, resendAfter, ...(showCode ? { devCode: code } : {}) });
    })
    .post('/verify', async (c) => {
      const body = verifySchema.parse(await c.req.json());
      const db = c.var.db;
      checkCode(db, sender, body.phone, body.code);
      let user = db.prepare('SELECT id, name, phone FROM users WHERE phone = ?').get(body.phone) as User | undefined;
      if (!user) {
        if (!body.name) throw new HttpError(409, 'name_required');
        // No passwords: the column stays empty for accounts created by phone verification.
        const { lastInsertRowid } = db
          .prepare("INSERT INTO users (phone, name, password_hash) VALUES (?, ?, '')")
          .run(body.phone, body.name);
        user = { id: Number(lastInsertRowid), name: body.name, phone: body.phone };
      }
      consumeCode(db, body.phone);
      const res: AuthResponse = { token: createSession(db, user.id), user };
      return c.json(res);
    })
    .post('/logout', requireUser, (c) => {
      c.var.db.prepare('DELETE FROM sessions WHERE token = ?').run(c.var.token);
      return c.body(null, 204);
    })
    .get('/me', requireUser, (c) => c.json({ user: c.var.user }))
    // Deletes the account and its personal data; orders stay, anonymised. `active_order` while a cleaner is on it.
    .delete('/account', requireUser, async (c) => {
      await deleteAccount(c.var.db, c.var.user.id);
      return c.body(null, 204);
    });
}
