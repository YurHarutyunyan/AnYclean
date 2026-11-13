import { Hono } from 'hono';
import { z } from 'zod';

import type { AuthResponse } from '../../../shared/types';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  normalizePhone,
  normalizeUsername,
} from '../../../shared/validation';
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
import { hourlyCounter } from '../rateLimit';
import { HttpError } from '../errors';
import { deleteAccount } from '../services/account';
import type { EmailSender } from '../services/email';
import { dummyHash, hashPassword, verifyPassword } from '../services/passwords';
import { checkReset, consumeReset, requestReset, RESET_CODE_LENGTH, RESET_RESEND_AFTER_S } from '../services/passwordReset';
import { CODE_LENGTH, checkCode, type CodeSender, consumeCode, requestCode } from '../services/verification';

const phone = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  }
  return normalized;
});

const email = z.string().transform((value, ctx) => {
  const normalized = normalizeEmail(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_email' });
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

// `login` is a name or an email (an `@` means email); `email` is the shape older app builds send.
const passwordLoginSchema = z
  .object({
    login: z.string().trim().min(1).max(254).optional(),
    email: email.optional(),
    password: z.string().max(MAX_PASSWORD_LENGTH),
  })
  .refine((b) => b.login !== undefined || b.email !== undefined, { message: 'invalid_input' });
// New shape: just name (the login) and password. Older builds also send email and phone (then `name` is only a
// display name and the account has no login name).
const registerSchema = z.object({
  email: email.optional(),
  phone: phone.optional(),
  password,
  name: z
    .string()
    .trim()
    .max(80)
    .refine((v) => v.length > 0, { message: 'name_required' }),
});
const usernameSchema = z.string().transform((value, ctx) => {
  const normalized = normalizeUsername(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_name' });
    return z.NEVER;
  }
  return normalized;
});

/** Each code costs a Telegram message, so one address can't spray codes to many phones. Generous for mobile NAT. */
export const CODES_PER_IP_PER_HOUR = 30;
/** Wrong passwords and password sign-ups from one address, against guessing and mass sign-ups. */
export const PASSWORD_TRIES_PER_IP_PER_HOUR = 30;
/** Reset emails requested from one address, so it can't be used to spam people's inboxes. */
export const RESETS_PER_IP_PER_HOUR = 20;
/** Wrong passwords for one email, so a password can't be guessed from many addresses either. */
export const PASSWORD_TRIES_PER_EMAIL_PER_HOUR = 10;

const USER_COLUMNS = 'id, name, username, phone, email, password_hash';

/** Ends every session of the user except `keep` (push tokens go with their sessions). */
function endOtherSessions(db: DB, userId: number, keep?: string) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?').run(userId, keep ?? null);
}

/** The account a sign-in names: an email (any `@`) or a login name; null when it can't be either. */
function loginTarget(login: string): { column: 'email' | 'username_key'; value: string } | null {
  if (login.includes('@')) {
    const value = normalizeEmail(login);
    return value ? { column: 'email', value } : null;
  }
  const value = normalizeUsername(login)?.key;
  return value ? { column: 'username_key', value } : null;
}

/**
 * Sign-in and sign-up are the same flow: ask for a code, then verify it.
 * A new phone also needs a name; without one, verify answers `name_required` and keeps the code valid.
 * Name + password is for people without Telegram: `/password/register` (name, password; the name is the unique
 * login, `name_taken`) makes the account with no phone and no email, `/password/login` signs in with a name or an
 * email + password. The phone is given when ordering and isn't proved by a password sign-up: so a phone that already
 * has an account can't be used again (`phone_taken`), and a code entered for a password-only account wipes that
 * password, its email, its login name and its sessions (whoever has the phone owns the account). Older builds
 * register with name, email, phone and password, and log in with `email`. A signed-in user sets a password with
 * `POST /password`; a forgotten one is replaced the same way after signing in with a code.
 * `showCode` (test mode only) returns the code in the response so it can be shown in the app.
 * `trustProxy`: the server is behind a reverse proxy, so the client address is the last X-Forwarded-For entry.
 */
export function authRoutes(
  sender: CodeSender,
  emailSender: EmailSender,
  { showCode = false, trustProxy = false } = {},
) {
  const sendsByIp = hourlyCounter(CODES_PER_IP_PER_HOUR);
  const passwordTriesByIp = hourlyCounter(PASSWORD_TRIES_PER_IP_PER_HOUR);
  const resetsByIp = hourlyCounter(RESETS_PER_IP_PER_HOUR);
  const passwordTriesByEmail = hourlyCounter(PASSWORD_TRIES_PER_EMAIL_PER_HOUR);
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
        user = {
          id: Number(lastInsertRowid),
          name: body.name,
          phone: body.phone,
          username: null,
          email: null,
          password_hash: '',
          phone_verified: 1,
        };
      } else if (!user.phone_verified) {
        // The phone's owner takes over an account someone made with a password: that password, the email (so it
        // can't be used to reset the password again) and the sessions go.
        db.prepare("UPDATE users SET phone_verified = 1, password_hash = '', email = NULL, username = NULL, username_key = NULL WHERE id = ?").run(user.id);
        endOtherSessions(db, user.id);
        user.password_hash = '';
        user.email = null;
      }
      consumeCode(db, body.phone);
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res);
    })
    .post('/password/login', async (c) => {
      const body = passwordLoginSchema.parse(await c.req.json());
      const db = c.var.db;
      const ip = clientAddress(c, trustProxy);
      const target = body.login !== undefined ? loginTarget(body.login) : { column: 'email' as const, value: body.email! };
      // The limit is per login (an email or a name), counted the same whether or not an account has it.
      const who = target ? `${target.column}:${target.value}` : `bad:${body.login}`;
      if (passwordTriesByIp.full(ip) || passwordTriesByEmail.full(who)) {
        throw new HttpError(429, 'too_many_password_tries');
      }
      const user = target
        ? (db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE ${target.column} = ?`).get(target.value) as
            | UserRow
            | undefined)
        : undefined;
      // Counted before the (slow) check, so a burst of guesses sent at once can't all pass the limit; a right
      // password gives the try back. Guessing logins counts too, so it can't be used to look for accounts.
      passwordTriesByIp.add(ip);
      passwordTriesByEmail.add(who);
      // One answer for an unknown login, an account without a password (it signs in with a Telegram code) and a
      // wrong password, and the same scrypt work for each, so neither the answer nor its timing tells which
      // logins exist.
      const stored = user?.password_hash || (await dummyHash());
      const ok = await verifyPassword(body.password, stored);
      if (!user?.password_hash || !ok) throw new HttpError(401, 'wrong_password');
      passwordTriesByIp.remove(ip);
      passwordTriesByEmail.remove(who);
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res);
    })
    .post('/password/register', async (c) => {
      const body = registerSchema.parse(await c.req.json());
      const db = c.var.db;
      const ip = clientAddress(c, trustProxy);
      if (passwordTriesByIp.full(ip)) throw new HttpError(429, 'too_many_password_tries');
      const old = body.email !== undefined || body.phone !== undefined;
      if (old && (body.email === undefined || body.phone === undefined)) throw new HttpError(400, 'invalid_input');
      const login = old ? null : normalizeUsername(body.name);
      if (!old && !login) throw new HttpError(400, 'invalid_name');
      if (login && db.prepare('SELECT 1 FROM users WHERE username_key = ?').get(login.key)) {
        throw new HttpError(409, 'name_taken');
      }
      if (old) {
        if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(body.email)) throw new HttpError(409, 'email_taken');
        if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(body.phone)) throw new HttpError(409, 'phone_taken');
      }
      const hash = await hashPassword(body.password);
      passwordTriesByIp.add(ip);
      // Two sign-ups racing for one name, email or phone: the second finds the row made while it was hashing.
      let inserted: { changes: number; lastInsertRowid: number | bigint };
      try {
        inserted = db
          .prepare(
            `INSERT OR IGNORE INTO users (phone, email, name, username, username_key, password_hash, phone_verified)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
          )
          .run(body.phone ?? null, body.email ?? null, login?.name ?? body.name, login?.name ?? null, login?.key ?? null, hash);
      } catch {
        throw new HttpError(409, login ? 'name_taken' : 'email_taken');
      }
      if (!inserted.changes) throw new HttpError(409, login ? 'name_taken' : 'phone_taken');
      const user = {
        id: Number(inserted.lastInsertRowid),
        name: login?.name ?? body.name,
        username: login?.name ?? null,
        phone: body.phone ?? null,
        email: body.email ?? null,
        password_hash: hash,
      };
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser(user) };
      return c.json(res, 201);
    })
    // Forgotten password: a code goes to the email. The answer is the same whether or not the email has an account.
    .post('/password/forgot', async (c) => {
      const body = z.object({ email, language: z.enum(['hy', 'ru', 'en']).default('hy') }).parse(await c.req.json());
      const ip = clientAddress(c, trustProxy);
      if (resetsByIp.full(ip)) throw new HttpError(429, 'too_many_codes');
      resetsByIp.add(ip);
      const { code } = await requestReset(c.var.db, emailSender, body.email, body.language);
      return c.json({ resendAfter: RESET_RESEND_AFTER_S, ...(showCode && code ? { devCode: code } : {}) });
    })
    // Sets a new password with the emailed code, ends every session and signs in.
    .post('/password/reset', async (c) => {
      const body = z
        .object({ email, code: z.string().trim().regex(new RegExp(`^\\d{${RESET_CODE_LENGTH}}$`)), password })
        .parse(await c.req.json());
      const db = c.var.db;
      checkReset(db, body.email, body.code);
      const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`).get(body.email) as
        | UserRow
        | undefined;
      if (!user) throw new HttpError(400, 'code_expired');
      const hash = await hashPassword(body.password);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
      endOtherSessions(db, user.id);
      consumeReset(db, body.email);
      const res: AuthResponse = { token: createSession(db, user.id), user: toUser({ ...user, password_hash: hash }) };
      return c.json(res);
    })
    // Sets or changes the signed-in user's password (and email: needed once, for signing in and for a forgotten
    // password). Other sessions end: a changed password locks out old ones.
    .post('/password', requireUser, async (c) => {
      const body = z.object({ password, email: email.optional() }).parse(await c.req.json());
      const db = c.var.db;
      const newEmail = body.email ?? c.var.user.email;
      // A login to sign in with is needed: an email or a login name.
      if (!newEmail && !c.var.user.username) throw new HttpError(400, 'email_required');
      const taken = newEmail
        ? (db.prepare('SELECT id FROM users WHERE email = ?').get(newEmail) as { id: number } | undefined)
        : undefined;
      if (taken && taken.id !== c.var.user.id) throw new HttpError(409, 'email_taken');
      const hash = await hashPassword(body.password);
      db.prepare('UPDATE users SET password_hash = ?, email = ? WHERE id = ?').run(hash, newEmail, c.var.user.id);
      endOtherSessions(db, c.var.user.id, hashToken(c.var.token));
      return c.json({ user: { ...c.var.user, email: newEmail, hasPassword: true } });
    })
    // Chooses (or changes) the login name, for an account that came through the Telegram code or an older sign-up.
    .post('/username', requireUser, async (c) => {
      const body = z.object({ name: usernameSchema }).parse(await c.req.json());
      const db = c.var.db;
      try {
        db.prepare('UPDATE users SET username = ?, username_key = ? WHERE id = ?').run(
          body.name.name,
          body.name.key,
          c.var.user.id,
        );
      } catch {
        throw new HttpError(409, 'name_taken');
      }
      return c.json({ user: { ...c.var.user, username: body.name.name } });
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
