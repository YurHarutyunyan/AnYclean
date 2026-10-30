import { resolve } from 'node:path';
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
import { legalRoutes, supportRoutes } from './legal/render';
import { authRoutes } from './routes/auth';
import { cardRoutes } from './routes/cards';
import { cleanerRoutes } from './routes/cleaner';
import { favouriteRoutes } from './routes/favourites';
import { orderRoutes } from './routes/orders';
import { MAX_PHOTO_BYTES } from './services/uploads';
import { paymentRoutes } from './routes/payments';
import { pushRoutes } from './routes/push';
import { photoRoutes } from './routes/photos';
import { slotRoutes } from './routes/slots';
import { smsRoutes } from './routes/sms';
import type { ErrorReporter } from './services/errorReporting';
import type { PaymentProvider } from './services/payments';
import { type AlertTransport, setOwnerAlerts } from './services/ownerAlerts';
import { type PushTransport, setPushTransport } from './services/push';
import { type RoutingTransport, setRoutingTransport } from './services/routing';
import { localPhotoStorage, type PhotoStorage } from './services/photoStorage';
import { photoSigner } from './services/photos';
import { devEmailSender, type EmailSender } from './services/email';
import { type CodeSender, devSender } from './services/verification';

/** Where photos go when nothing else is configured: UPLOAD_DIR (default ./uploads). */
export const defaultPhotoStorage = () => localPhotoStorage(resolve(process.env.UPLOAD_DIR ?? 'uploads'));

export function createApp(
  db: DB,
  {
    log = false,
    codeSender = devSender,
    emailSender = devEmailSender,
    showCodes = false,
    payments = null,
    smsSecret,
    adminPassword,
    trustProxy = false,
    publicUrl,
    webOrigins = [],
    push = null,
    ownerAlerts = null,
    routing = null,
    photos =defaultPhotoStorage(),
    photoSecret,
    reportError,
  }: {
    log?: boolean;
    /** How sign-in codes are delivered (Telegram in production). */
    codeSender?: CodeSender;
    /** Sends password reset codes by email (default: printed in the log). */
    emailSender?: EmailSender;
    /** Test mode: return sign-in codes in the response. Never in production. */
    showCodes?: boolean;
    /** Card payment provider; null means cash only. */
    payments?: PaymentProvider | null;
    /** Shared secret for the SMS provider's incoming-message webhook; no secret, no webhook. */
    smsSecret?: string;
    /** Switches the dispatcher panel on; the first "admin" login while no dispatcher account exists. */
    adminPassword?: string;
    /** The cleaner's share of an order's total, in percent (panel earnings page). */
    /** Behind a reverse proxy: take the client address from X-Forwarded-For (for sign-in code limits). */
    trustProxy?: boolean;
    /** This server's public address, e.g. https://api.havaqarar.am (default: the address each request came to). */
    publicUrl?: string;
    /** The app's web origins, e.g. https://havaqarar.am: their pages may be payment return addresses. */
    webOrigins?: readonly string[];
    /** Where push notifications go (the Expo push service in production, a fake in tests); null means none. */
    push?: PushTransport | null;
    /** Where alerts for the owner go (Telegram in production, a fake in tests); null: only logged. */
    ownerAlerts?: AlertTransport | null;
    /** Where driving times for the arrival estimate come from (Yandex in production, a fake in tests); null means the straight-line estimate only. */
    routing?: RoutingTransport | null;
    /** Where customer photos are kept (server disk or an S3-compatible bucket). */
    photos?: PhotoStorage;
    /** Key for signing photo addresses; random by default (addresses then end with a restart; the app refetches). */
    photoSecret?: string;
    /** Sends unexpected errors to error tracking (Sentry); they are logged either way. */
    reportError?: ErrorReporter;
  } = {},
) {
  setPushTransport(db, push);
  setOwnerAlerts(db, ownerAlerts, publicUrl);
  setRoutingTransport(db, routing);
  const app = new Hono<AppEnv>();
  // The SMS webhook secret and photo signatures (they open private photos) travel in the query string; keep them out of the log.
  if (log) app.use(logger((line, ...rest) => console.log(line.replace(/\b(secret|sig)=[^&\s]*/g, '$1=***'), ...rest)));
  app.use(cors({ exposeHeaders: ['X-Has-More'] }));
  // Bodies are parsed in memory, so cap their size first: a photo upload may be large, everything else is small.
  const photoLimit = bodyLimit({
    maxSize: MAX_PHOTO_BYTES + 64 * 1024,
    onError: (c) => c.json({ error: 'photo_too_large' }, 413),
  });
  const smallLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) });
  const isUpload = (path: string) => /^\/orders\/[^/]+\/photos$/.test(path) || /^\/cleaner\/documents\/[^/]+$/.test(path);
  app.use((c, next) => (isUpload(c.req.path) ? photoLimit : smallLimit)(c, next));
  const signer = photoSigner(photoSecret);
  app.use(async (c, next) => {
    c.set('db', db);
    c.set('photos', photos);
    c.set('photoSigner', signer);
    await next();
  });

  // For Docker's health check and an outside uptime monitor: also fails when the database can't be read.
  app.get('/health', (c) => {
    try {
      db.prepare('SELECT 1').get();
      return c.json({ ok: true });
    } catch (err) {
      console.error('Health check: database failed', err);
      return c.json({ ok: false, error: 'database' }, 503);
    }
  });
  app.route('/auth', authRoutes(codeSender, emailSender, { showCode: showCodes, trustProxy }));
  app.route('/legal', legalRoutes());
  app.route('/support', supportRoutes());
  app.get('/config', (c) => c.json({ cardPayments: payments !== null } satisfies AppConfig));
  app.route('/orders', orderRoutes(payments, { publicUrl, webOrigins, trustProxy }));
  app.route('/me/card', cardRoutes(payments, { trustProxy }));
  app.route('/slots', slotRoutes({ trustProxy }));
  app.route('/favourites', favouriteRoutes());
  app.route('/cleaner', cleanerRoutes());
  app.route('/push', pushRoutes());
  app.route('/photos', photoRoutes());
  if (payments) app.route('/payments', paymentRoutes(payments));
  if (smsSecret) app.route('/sms', smsRoutes(smsSecret));
  // No password configured means no dispatcher panel.
  if (adminPassword) app.route('/admin', adminRoutes(adminPassword, { trustProxy, publicUrl }));

  // An address the server doesn't have (e.g. a newer app on an older server): not a missing order.
  app.notFound((c) => c.json({ error: 'unknown_route' }, 404));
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
    // Only the method and path: never the query string (secrets, signatures), headers or body.
    reportError?.(err, { source: 'http', method: c.req.method, path: c.req.path });
    return c.json({ error: 'server_error' }, 500);
  });
  return app;
}
