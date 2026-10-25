// Incoming SMS from the SMS provider: cleaners answer reminders with 1 (confirm) or 2 (can't come).
// The provider calls /sms/inbound?secret=<SMS_WEBHOOK_SECRET> with { from, text } (JSON or form).
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';

import type { AppEnv } from '../auth';
import { handleReply } from '../services/reminders';

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function smsRoutes(secret: string) {
  return new Hono<AppEnv>().post('/inbound', async (c) => {
    if (!same(c.req.query('secret') ?? '', secret)) return c.json({ error: 'unauthorized' }, 401);
    const body = c.req.header('Content-Type')?.includes('json')
      ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
      : await c.req.parseBody();
    const orderId = handleReply(c.var.db, String(body.from ?? ''), String(body.text ?? ''));
    return c.json({ ok: true, orderId });
  });
}
