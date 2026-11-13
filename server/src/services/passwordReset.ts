// Forgotten passwords: a 6-digit code is emailed to the account's email; entering it sets a new password.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type { DB } from '../db';
import { HttpError } from '../errors';
import type { EmailSender } from './email';

export const RESET_CODE_LENGTH = 6;
const CODE_TTL_S = 15 * 60;
export const RESET_RESEND_AFTER_S = 60;
/** Emails per address in 24 hours (besides the one-a-minute wait). */
export const MAX_RESET_SENDS_PER_DAY = 10;
/**
 * Wrong codes per address in 24 hours, over all the codes sent in that time: a new email doesn't give new tries,
 * so guessing gets at most this many of the million codes a day.
 */
export const MAX_RESET_ATTEMPTS_PER_DAY = 10;
const DAY_S = 86_400;

type ResetRow = {
  email: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  sent_at: number;
  /** Start of the 24-hour window (the column names are from when the window was an hour). */
  hour_start: number;
  /** Emails sent in that window. `attempts` counts the wrong codes in it. */
  sends_in_hour: number;
};

const hash = (email: string, code: string) => createHash('sha256').update(`${email}:${code}`).digest('hex');
const seconds = (now: Date) => Math.floor(now.getTime() / 1000);

const MAIL = {
  en: (code: string) => ({
    subject: 'Your AnYclean password reset code',
    text: `Your code to reset your AnYclean password: ${code}\n\nIt works for 15 minutes. If you didn't ask for it, ignore this email: your password stays as it is.`,
  }),
  ru: (code: string) => ({
    subject: 'Код для сброса пароля AnYclean',
    text: `Ваш код для сброса пароля AnYclean: ${code}\n\nОн действует 15 минут. Если вы его не запрашивали, просто проигнорируйте письмо: пароль останется прежним.`,
  }),
  hy: (code: string) => ({
    subject: 'AnYclean-ի գաղտնաբառի վերականգնման կոդը',
    text: `AnYclean-ի գաղտնաբառը վերականգնելու ձեր կոդը՝ ${code}\n\nԱյն գործում է 15 րոպե։ Եթե դուք չեք խնդրել, պարզապես անտեսեք նամակը․ գաղտնաբառը կմնա նույնը։`,
  }),
};
export type MailLanguage = keyof typeof MAIL;

/**
 * Emails a reset code if the email belongs to an account with a password. Says nothing either way: the answer is the
 * same for an unknown email, so nobody can find out who has an account. Returns the code only for test mode
 * (`code`, null when none was sent).
 */
export async function requestReset(
  db: DB,
  sender: EmailSender,
  email: string,
  language: MailLanguage = 'hy',
  now = new Date(),
): Promise<{ code: string | null }> {
  const t = seconds(now);
  const user = db.prepare("SELECT 1 FROM users WHERE email = ? AND password_hash != ''").get(email);
  const row = db.prepare('SELECT * FROM password_resets WHERE email = ?').get(email) as ResetRow | undefined;
  // Too soon or too many: also answered silently, so the limits don't reveal anything either.
  if (!user || (row && t - row.sent_at < RESET_RESEND_AFTER_S)) return { code: null };
  const newDay = !row || t - row.hour_start >= DAY_S;
  if (!newDay && row.sends_in_hour >= MAX_RESET_SENDS_PER_DAY) return { code: null };

  const code = String(randomInt(0, 10 ** RESET_CODE_LENGTH)).padStart(RESET_CODE_LENGTH, '0');
  const mail = MAIL[language] ?? MAIL.hy;
  const { subject, text } = mail(code);
  db.prepare(
    `INSERT INTO password_resets (email, code_hash, expires_at, attempts, sent_at, hour_start, sends_in_hour)
     VALUES (@email, @hash, @expires, 0, @t, @dayStart, @sends)
     ON CONFLICT(email) DO UPDATE SET code_hash = @hash, expires_at = @expires, attempts = @attempts, sent_at = @t,
       hour_start = @dayStart, sends_in_hour = @sends`,
  ).run({
    email,
    hash: hash(email, code),
    expires: t + CODE_TTL_S,
    t,
    dayStart: newDay ? t : row.hour_start,
    sends: newDay ? 1 : row.sends_in_hour + 1,
    // Wrong codes stay counted until the 24 hours are over.
    attempts: newDay ? 0 : row.attempts,
  });
  // Sent without waiting and failures only logged: a slow or failing email service must not tell the caller
  // (by delay or by an error) that this email has an account. A lost email is retried after the resend wait.
  sender
    .send(email, subject, text)
    .catch((err) => console.error('Reset email failed:', err instanceof Error ? err.message : err));
  return { code };
}

/** Throws unless the code is right for this email; the code is used up by `consumeReset`. */
export function checkReset(db: DB, email: string, code: string, now = new Date()) {
  const row = db.prepare('SELECT * FROM password_resets WHERE email = ?').get(email) as ResetRow | undefined;
  if (!row || !row.code_hash || seconds(now) > row.expires_at) throw new HttpError(400, 'code_expired');
  if (row.attempts >= MAX_RESET_ATTEMPTS_PER_DAY) throw new HttpError(429, 'too_many_attempts');
  if (!timingSafeEqual(Buffer.from(hash(email, code)), Buffer.from(row.code_hash))) {
    db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE email = ?').run(email);
    throw new HttpError(400, 'invalid_code');
  }
}

export function consumeReset(db: DB, email: string) {
  db.prepare("UPDATE password_resets SET code_hash = '', expires_at = 0 WHERE email = ?").run(email);
}
