// Phone verification: a 6-digit code sent through Telegram (Telegram Gateway API).
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type { DB } from '../db';
import { HttpError } from '../errors';

export const CODE_LENGTH = 6;
const CODE_TTL_S = 5 * 60;
export const RESEND_AFTER_S = 60;
const MAX_SENDS_PER_HOUR = 5;
/** Five an hour alone would still allow 120 paid messages a day to one phone. */
export const MAX_SENDS_PER_DAY = 10;
const MAX_ATTEMPTS = 5;

export type Channel = 'telegram' | 'dev';

/** Delivers a code to a phone. Returns an id for delivery tracking, if the channel has one. */
export type CodeSender = {
  channel: Channel;
  send: (phone: string, code: string) => Promise<{ requestId?: string }>;
  /** Reports that the user entered the code (Telegram uses it for its statistics). */
  reportEntered?: (requestId: string, code: string) => void;
};

const GATEWAY = 'https://gatewayapi.telegram.org';

/** Telegram gets this long to answer; a hung connection would otherwise hold the phone's send lock for minutes. */
export const GATEWAY_TIMEOUT_MS = 10_000;

export function telegramSender(
  token: string,
  { fetch: doFetch = globalThis.fetch, timeoutMs = GATEWAY_TIMEOUT_MS }: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): CodeSender {
  const call = async (method: string, params: Record<string, unknown>) => {
    const res = await doFetch(`${GATEWAY}/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: Error) => {
      console.error(`Telegram Gateway ${method} failed:`, err.name);
      throw new HttpError(502, 'code_send_failed');
    });
    const data = (await res.json().catch(() => null)) as
      | { ok: true; result: { request_id: string } }
      | { ok: false; error: string }
      | null;
    if (!data?.ok) {
      console.error(`Telegram Gateway ${method} failed:`, data && 'error' in data ? data.error : res.status);
      throw new HttpError(502, 'code_send_failed');
    }
    return data.result;
  };
  return {
    channel: 'telegram',
    send: async (phone, code) => {
      const result = await call('sendVerificationMessage', { phone_number: phone, code, ttl: CODE_TTL_S });
      return { requestId: result.request_id };
    },
    reportEntered: (requestId, code) => {
      call('checkVerificationStatus', { request_id: requestId, code }).catch(() => {});
    },
  };
}

/** Development: prints the code in the server log instead of sending it. */
export const devSender: CodeSender = {
  channel: 'dev',
  send: async (phone, code) => {
    console.log(`Verification code for ${phone}: ${code}`);
    return {};
  },
};

type CodeRow = {
  phone: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  sent_at: number;
  hour_start: number;
  sends_in_hour: number;
  day_start: number;
  sends_in_day: number;
  request_id: string | null;
};

const hash = (phone: string, code: string) => createHash('sha256').update(`${phone}:${code}`).digest('hex');
const seconds = (now: Date) => Math.floor(now.getTime() / 1000);

/** Phones with a send in progress: the limits are only saved after sending, so parallel requests must wait. */
const sending = new Set<string>();

export async function requestCode(
  db: DB,
  sender: CodeSender,
  phone: string,
  now = new Date(),
): Promise<{ code: string; resendAfter: number }> {
  const t = seconds(now);
  if (sending.has(phone)) throw new HttpError(429, 'code_too_soon');
  const row = db.prepare('SELECT * FROM verification_codes WHERE phone = ?').get(phone) as CodeRow | undefined;
  if (row && t - row.sent_at < RESEND_AFTER_S) throw new HttpError(429, 'code_too_soon');
  const newHour = !row || t - row.hour_start >= 3600;
  const newDay = !row || t - row.day_start >= 86_400;
  if (!newDay && row.sends_in_day >= MAX_SENDS_PER_DAY) throw new HttpError(429, 'too_many_codes_today');
  if (!newHour && row.sends_in_hour >= MAX_SENDS_PER_HOUR) throw new HttpError(429, 'too_many_codes');

  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');
  // Send first: if delivery fails, the previous code (if any) stays valid and no limit is used up.
  sending.add(phone);
  const { requestId } = await sender.send(phone, code).finally(() => sending.delete(phone));
  db.prepare(
    `INSERT INTO verification_codes (phone, code_hash, expires_at, attempts, sent_at, hour_start, sends_in_hour,
       day_start, sends_in_day, request_id)
     VALUES (@phone, @hash, @expires, 0, @t, @hourStart, @sends, @dayStart, @dailySends, @requestId)
     ON CONFLICT(phone) DO UPDATE SET code_hash = @hash, expires_at = @expires, attempts = 0, sent_at = @t,
       hour_start = @hourStart, sends_in_hour = @sends, day_start = @dayStart, sends_in_day = @dailySends,
       request_id = @requestId`,
  ).run({
    phone,
    hash: hash(phone, code),
    expires: t + CODE_TTL_S,
    t,
    hourStart: newHour ? t : row.hour_start,
    sends: newHour ? 1 : row.sends_in_hour + 1,
    dayStart: newDay ? t : row.day_start,
    dailySends: newDay ? 1 : row.sends_in_day + 1,
    requestId: requestId ?? null,
  });
  return { code, resendAfter: RESEND_AFTER_S };
}

/** Throws unless the code is right. Does not use the code up: call consumeCode once signed in. */
export function checkCode(db: DB, sender: CodeSender, phone: string, code: string, now = new Date()) {
  const row = db.prepare('SELECT * FROM verification_codes WHERE phone = ?').get(phone) as CodeRow | undefined;
  if (!row || !row.code_hash || seconds(now) > row.expires_at) throw new HttpError(400, 'code_expired');
  if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'too_many_attempts');
  const ok = timingSafeEqual(Buffer.from(hash(phone, code)), Buffer.from(row.code_hash));
  if (!ok) {
    db.prepare('UPDATE verification_codes SET attempts = attempts + 1 WHERE phone = ?').run(phone);
    throw new HttpError(400, 'invalid_code');
  }
  if (row.request_id) sender.reportEntered?.(row.request_id, code);
}

/**
 * Makes the code unusable once signed in: its hash and delivery id are cleared. The row stays, with the phone and
 * send counts, so the resend limits still apply.
 */
export function consumeCode(db: DB, phone: string) {
  db.prepare("UPDATE verification_codes SET expires_at = 0, code_hash = '', request_id = NULL WHERE phone = ?").run(
    phone,
  );
}
