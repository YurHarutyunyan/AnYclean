import { Hono } from 'hono';
import { z } from 'zod';

import type { AuthResponse } from '../../../shared/types';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, normalizePhone } from '../../../shared/validation';
import {
  type AppEnv,
  clientAddress,
  createSession,
  endSession,
  requireUser,
  toUser,
  type UserRow,
} from '../auth';
import { type DB, hashToken } from '../db';
import { HttpError } from '../errors';
import { deleteAccount } from '../services/account';
import { hashPassword, verifyPassword } from '../services/passwords';
import { CODE_LENGTH, checkCode, type CodeSender, consumeCode, requestCode } from '../services/verification';

const phone = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  }
  return normalized;
});

const name = z.string().trim().max(80).optional();

const verifySchema = z.object({
  phone,
  code: z.string().trim().regex(new RegExp(`^\\d{${CODE_LENGTH}}$`)),
  name,
});

const password = z.string().transform((value, ctx) => {
  if (value.length < MIN_PASSWORD_LENGTH || value.length > MAX_PASSWORD_LENGTH) {
    ctx.addIssue({ code: 'custom', message: 'weak_password' });
    return z.NEVER;
  }
  return value;
});

const passwordLoginSchema = z.object({ phone, password: z.string().max(MAX_PASSWORD_LENGTH) });
const registerSchema = z.object({
  phone,
  password,
  name: z
    .string()
    .trim()
    .max(80)
    .refine((v) => v.length > 0, { message: 'name_required' }),
});

/** Each code costs a Telegram message, so one address can't spray codes to many phones. Generous for mobile NAT. */
export const CODES_PER_IP_PER_HOUR = 30;
/** Wrong passwords and password sign-ups from one address, against guessing and mass sign-ups. */
export const PASSWORD_TRIES_PER_IP_PER_HOUR = 30;
/** Wrong passwords for one phone, so a password can't be guessed from many addresses either. */
export const PASSWORD_TRIES_PER_PHONE_PER_HOUR = 10;

const USER_COLUMNS = 'id, name, phone, password_hash';

/** Counts per key in one-hour windows, kept in memory (a restart forgets them). */
function hourlyCounter(limit: number) {
  const counts = new Map<string, { start: number; count: number }>();
  const current = (key: string) => {
    const now = Date.now();
    if (counts.size > 10_000) {
      for (const [k, v] of counts) if (now - v.start >= 3_600_000) counts.delete(k);
    }
    const prev = counts.get(key);
    const used = prev && now - prev.start < 3_600_000 ? prev : { start: now, count: 0 };
    counts.set(key, used);
    return used;
  };
  return {
    full: (key: string) => current(key).count >= limit,
    add: (key: string) => void current(key).count++,
    remove: (key: string) => void current(key).count--,
  };
}

/** Ends every session of the user except `keep` (push tokens go with their sessions). */
function endOtherSessions(db: DB, userId: number, keep?: string) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?').run(userId, keep ?? null);
}

/**
 * Sign-in and sign-up are the same flow: ask for a code, then verify it.
 * A new phone also needs a name; without one, verify answers `name_required` and keeps the code valid.
 * Phone + password is for people without Telegram: `/password/register` (name, phone, password) makes the account,
 * `/password/login` signs in. Neither proves the phone is theirs: so a phone that already has an account can't be
 * registered again (`phone_taken`), and a code entered for a password-only account wipes that password and its
 * sessions (whoever has the phone owns the account). A signed-in user sets a password with
 * `POST /password`; a forgotten one is replaced the same way after signing in with a code.
 * `showCode` (test mode only) returns the code in the response so it can be shown in the app.
 * `trustProxy`: the server is behind a reverse proxy, so the client address is the last X-Forwarded-For entry.
 */
export function authRoutes(sender: CodeSender, { showCode = false, trustProxy = false } = {}) {
  const sendsByIp = hourlyCounter(CODES_PER_IP_PER_HOUR);
  const passwordTriesByIp = hourlyCounter(PASSWORD_TRIES_PER_IP_PER_HOUR);
  const passwordTriesByPhone = hourlyCounter(PASSWORD_TRIES_PER_PHONE_PER_HOUR);
  return new Hono<AppEnv>()
    .post('/code', async (c) => {
      const body = z.object({ phone }).parse(await c.req.json());
      const ip = clientAddress(c, trustProxy);
      if (sendsByIp.full(ip)) throw new HttpError(429, 'too_many_codes');
      // Counted before sending so parallel requests can't slip past; given back if no code goes out.
      sendsByIp.add(ip);
      const { code, resendAfter } = await requestCode(c.var.db, sender, body.phone).catch((err) => {
        sendsByIp.remove(ip);
        throw err;
      });
      return c.json({ channel: sender.channel, resendAfter, ...(showCode ? { devCode: code } : {}) });
    })
    .post('/verify', async (c) => {
      const body = verifySchema.parse(await c.req.json());
      const db = c.var.db;
      checkCode(db, sender, body.phone, body.code);
      let user = db.prepare(`SELECT ${USER_COLUMNS}, phone_verified FROM users WHERE phone = ?`).get(body.phone) as
        | (UserRow & { phone_verified: number })
        | undefined;
      if (!user) {
        if (!body.name) throw new HttpError(409, 'name_required');
        const { lastInsertRowid } = db
          .prepare("INSERT INTO users (phone, name, password_hash) VALUES (?, ?, '')")
          .run(body.phone, body.name);
        user = { id: Number(lastInsertRowid), name: body.name, phone: body.phone, password_hash: '', phone_verified: 1 };
      } else if (!user.phone_verified) {
        // The phone's owner takes over an account someone made with a password: that password and its sessions go.
        db.prepare("UPDATE users SET phone_verified = 1, password_hash = '' WHERE id = ?").run(user.id);
        endOtherSessions(db, user.id);
        user.password_hash = '';
      }
      consumeCode(db, body.phone);
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res);
    })
    .post('/password/login', async (c) => {
      const body = passwordLoginSchema.parse(await c.req.json());
      const db = c.var.db;
      const ip = clientAddress(c, trustProxy);
      if (passwordTriesByIp.full(ip) || passwordTriesByPhone.full(body.phone)) {
        throw new HttpError(429, 'too_many_password_tries');
      }
      const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE phone = ?`).get(body.phone) as
        | UserRow
        | undefined;
      if (!user) throw new HttpError(404, 'no_account');
      if (!user.password_hash) throw new HttpError(409, 'password_not_set');
      if (!(await verifyPassword(body.password, user.password_hash))) {
        passwordTriesByIp.add(ip);
        passwordTriesByPhone.add(body.phone);
        throw new HttpError(401, 'wrong_password');
      }
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res);
    })
    .post('/password/register', async (c) => {
      const body = registerSchema.parse(await c.req.json());
      const db = c.var.db;
      const ip = clientAddress(c, trustProxy);
      if (passwordTriesByIp.full(ip)) throw new HttpError(429, 'too_many_password_tries');
      if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(body.phone)) throw new HttpError(409, 'phone_taken');
      const hash = await hashPassword(body.password);
      passwordTriesByIp.add(ip);
      // Two sign-ups racing for one phone: the second finds the row made while it was hashing.
      const { changes, lastInsertRowid } = db
        .prepare('INSERT OR IGNORE INTO users (phone, name, password_hash, phone_verified) VALUES (?, ?, ?, 0)')
        .run(body.phone, body.name, hash);
      if (!changes) throw new HttpError(409, 'phone_taken');
      const user = { id: Number(lastInsertRowid), name: body.name, phone: body.phone, password_hash: hash };
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res, 201);
    })
    // Sets or changes the signed-in user's password. Other sessions end: a changed password locks out old ones.
    .post('/password', requireUser, async (c) => {
      const body = z.object({ password }).parse(await c.req.json());
      const hash = await hashPassword(body.password);
      const db = c.var.db;
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, c.var.user.id);
      endOtherSessions(db, c.var.user.id, hashToken(c.var.token));
      return c.json({ user: { ...c.var.user, hasPassword: true } });
    })
    .post('/logout', requireUser, (c) => {
      endSession(c.var.db, c.var.token);
      return c.body(null, 204);
    })
    .get('/me', requireUser, (c) => c.json({ user: c.var.user }))
    // Deletes the account and its personal data; orders stay, anonymised. `active_order` while a cleaner is on it.
    .delete('/account', requireUser, async (c) => {
      await deleteAccount(c.var.db, c.var.user.id, c.var.photos);
      return c.body(null, 204);
    });
}
