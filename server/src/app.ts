import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { ZodError } from 'zod';

import { adminRoutes } from './admin/routes';
import { type AppEnv } from './auth';
import type { DB } from './db';
import type { AppConfig } from '../../shared/types';
import { HttpError } from './errors';
import { legalRoutes } from './legal/render';
import { authRoutes } from './routes/auth';
import { MAX_PHOTO_BYTES, orderRoutes } from './routes/orders';
import { paymentRoutes } from './routes/payments';
import { pushRoutes } from './routes/push';
import { slotRoutes } from './routes/slots';
import { smsRoutes } from './routes/sms';
import type { PaymentProvider } from './services/payments';
import { type PushTransport, setPushTransport } from './services/push';
import { type CodeSender, devSender } from './services/verification';
import { UPLOAD_DIR } from './uploads';

export function createApp(
  db: DB,
  {
    log = false,
    codeSender = devSender,
    showCodes = false,
    payments = null,
    smsSecret,
    adminPassword,
    trustProxy = false,
    publicUrl,
    webOrigins = [],
    push = null,
  }: {
    log?: boolean;
    /** How sign-in codes are delivered (Telegram in production). */
    codeSender?: CodeSender;
    /** Test mode: return sign-in codes in the response. Never in production. */
    showCodes?: boolean;
    /** Card payment provider; null means cash only. */
    payments?: PaymentProvider | null;
    /** Shared secret for the SMS provider's incoming-message webhook; no secret, no webhook. */
    smsSecret?: string;
    adminPassword?: string;
    /** Behind a reverse proxy: take the client address from X-Forwarded-For (for sign-in code limits). */
    trustProxy?: boolean;
    /** This server's public address, e.g. https://api.havaqarar.am (default: the address each request came to). */
    publicUrl?: string;
    /** The app's web origins, e.g. https://havaqarar.am: their pages may be payment return addresses. */
    webOrigins?: readonly string[];
    /** Where push notifications go (the Expo push service in production, a fake in tests); null means none. */
    push?: PushTransport | null;
  } = {},
) {
  setPushTransport(db, push);
  const app = new Hono<AppEnv>();
  // The SMS webhook secret travels in the query string; keep it out of the log.
  if (log) app.use(logger((line, ...rest) => console.log(line.replace(/secret=[^&\s]*/g, 'secret=***'), ...rest)));
  app.use(cors());
  // Bodies are parsed in memory, so cap their size first: a photo upload may be large, everything else is small.
  const photoLimit = bodyLimit({
    maxSize: MAX_PHOTO_BYTES + 64 * 1024,
    onError: (c) => c.json({ error: 'photo_too_large' }, 413),
  });
  const smallLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) });
  app.use((c, next) => (/^\/orders\/[^/]+\/photos$/.test(c.req.path) ? photoLimit : smallLimit)(c, next));
  app.use(async (c, next) => {
    c.set('db', db);
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/auth', authRoutes(codeSender, { showCode: showCodes, trustProxy }));
  app.route('/legal', legalRoutes());
  app.get('/config', (c) => c.json({ cardPayments: payments !== null } satisfies AppConfig));
  app.route('/orders', orderRoutes(payments, { publicUrl, webOrigins }));
  app.route('/slots', slotRoutes());
  app.route('/push', pushRoutes());
  if (payments) app.route('/payments', paymentRoutes(payments));
  if (smsSecret) app.route('/sms', smsRoutes(smsSecret));
  // No password configured means no dispatcher panel.
  if (adminPassword) app.route('/admin', adminRoutes(adminPassword));
  // Photo names are random, so the URL itself is the access check for now.
  app.use('/uploads/*', async (c, next) => {
    await next();
    // Uploaded bytes are not checked to be images: never let a browser guess another type.
    c.header('X-Content-Type-Options', 'nosniff');
  });
  app.use(
    '/uploads/*',
    serveStatic({ root: UPLOAD_DIR, rewriteRequestPath: (path) => path.replace(/^\/uploads/, '') }),
  );

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.code }, err.status);
    // Thrown by Hono middleware (password prompt, cross-site check); keep their response.
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof ZodError) {
      // Custom issues carry a specific code (e.g. invalid_phone); everything else is generic.
      const custom = err.issues.find((i) => i.code === 'custom');
      return c.json({ error: custom?.message ?? 'invalid_input' }, 400);
    }
    if (err instanceof SyntaxError) return c.json({ error: 'invalid_input' }, 400);
    console.error(err);
    return c.json({ error: 'server_error' }, 500);
  });
  return app;
}
