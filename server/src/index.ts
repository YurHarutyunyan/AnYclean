import { serve } from '@hono/node-server';

import { createApp, defaultPhotoStorage } from './app';
import { openDb } from './db';
import { DISPATCH_INTERVAL_MS, expireOffers } from './services/dispatch';
import { scheduler, SCHEDULER_INTERVAL_MS } from './scheduler';
import { crashAndExit, type ErrorReporter, sentryReporter } from './services/errorReporting';
import { testProvider } from './services/payments';
import { telegramAlertTransport } from './services/ownerAlerts';
import { checkReceipts, expoTransport } from './services/push';
import type { PhotoStorage } from './services/photoStorage';
import { consoleNotifier } from './services/reminders';
import { yandexTransport } from './services/routing';
import { s3ConfigFromEnv, s3PhotoStorage } from './services/s3';
import { devEmailSender, resendSender } from './services/email';
import { devSender, telegramSender } from './services/verification';
import { createShutdown } from './shutdown';
import { supportContacts } from './legal/support';
import { checkStartup } from './startup';

const port = Number(process.env.PORT ?? 3000);
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const telegramToken = process.env.TELEGRAM_GATEWAY_TOKEN || undefined;
// Test mode without Telegram: the app shows the sign-in code itself.
// Password reset codes are emailed with Resend; without a key they are only printed (and shown in test mode).
const resendKey = process.env.RESEND_API_KEY || undefined;
const emailFrom = process.env.EMAIL_FROM || undefined;
const showCodes = process.env.SHOW_CODES === '1' && !telegramToken && !(resendKey && emailFrom);
const codeSender = telegramToken ? telegramSender(telegramToken) : devSender;
const emailSender = resendKey && emailFrom ? resendSender(resendKey, emailFrom) : devEmailSender;
// The address phones and payment pages use to reach this server (a tunnel URL when testing remotely).
const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
// Card payments: only the test provider exists until a bank or wallet contract is signed.
const payments = process.env.PAYMENTS === 'test' ? testProvider(publicUrl) : null;
const smsSecret = process.env.SMS_WEBHOOK_SECRET || undefined;
// Set TRUST_PROXY=1 only when a reverse proxy (nginx, Caddy, a tunnel) sets X-Forwarded-For.
const trustProxy = process.env.TRUST_PROXY === '1';
// The app's web addresses (comma-separated origins) whose pages may be payment return addresses.
const webOrigins = (process.env.APP_WEB_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// Push notifications through the Expo push service. The access token is needed only when "enhanced push
// security" is on for the project in the Expo dashboard.
// Alerts to the owner by Telegram (docs/owner-alerts.md); both settings are needed, otherwise alerts are only logged.
const alertToken = process.env.ALERT_TELEGRAM_BOT_TOKEN || undefined;
const alertChat = process.env.ALERT_TELEGRAM_CHAT_ID || undefined;
const ownerAlerts = alertToken && alertChat ? telegramAlertTransport(alertToken, alertChat) : null;
const push = expoTransport({ accessToken: process.env.EXPO_ACCESS_TOKEN || undefined });

// Driving times for the "on the way" arrival estimate from Yandex; without a key the straight-line estimate is used.
const yandexRoutingKey = process.env.YANDEX_ROUTING_API_KEY || undefined;
const routing = yandexRoutingKey ? yandexTransport({ apiKey: yandexRoutingKey }) : null;

// Error tracking: only when SENTRY_DSN is set. Errors are always printed in the log as well.
let reportError: (ErrorReporter & { flush(): Promise<void> }) | undefined;
try {
  reportError = process.env.SENTRY_DSN
    ? sentryReporter(process.env.SENTRY_DSN, { environment: process.env.SENTRY_ENVIRONMENT || 'production' })
    : undefined;
} catch (err) {
  console.error(`Not starting: ${(err as Error).message}`);
  process.exit(1);
}
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection', err);
  reportError?.(err, { source: 'unhandled' });
});
// The process may be in a broken state after an uncaught exception: report it, then exit to be restarted.
process.on('uncaughtException', (err) => void crashAndExit(err, reportError));

// Photos: an S3-compatible bucket when PHOTOS_S3_BUCKET is set, otherwise the server disk (UPLOAD_DIR).
let photos: PhotoStorage;
try {
  const s3 = s3ConfigFromEnv(process.env);
  photos = s3 ? s3PhotoStorage(s3) : defaultPhotoStorage();
} catch (err) {
  console.error(`Not starting: ${(err as Error).message}`);
  process.exit(1);
}

const support = supportContacts();
const startup = checkStartup({
  production: process.env.NODE_ENV === 'production',
  adminPassword,
  showCodes,
  testPayments: process.env.PAYMENTS === 'test',
  publicUrl,
  trustProxy,
  supportContact: Boolean(support.email || support.phone),
});
// The cleaner's share of each order's total, for the panel's earnings page.
for (const warning of startup.warnings) console.warn(`\n  !!! WARNING: ${warning}\n`);
if (startup.errors.length) {
  for (const error of startup.errors) console.error(`Not starting: ${error}`);
  process.exit(1);
}

const db = openDb();
const app = createApp(db, {
  log: true,
  codeSender,
  emailSender,
  showCodes,
  payments,
  smsSecret,
  adminPassword,
  trustProxy,
  publicUrl,
  webOrigins,
  push,
  ownerAlerts,
  routing,
  photos,
  photoSecret: process.env.PHOTO_URL_SECRET || undefined,
  reportError,
});

// The schedulers' timers, stopped on shutdown.
const timers: NodeJS.Timeout[] = [];

// Delivery receipts of push notifications: drop the tokens of phones that uninstalled the app.
timers.push(setInterval(() => checkReceipts(db).catch((err) => console.error('Push receipts failed', err)), 15 * 60_000));

// Automatic dispatch: offers nobody answered in time go on to the next nearest cleaner.
timers.push(
  setInterval(() => {
    try {
      expireOffers(db);
    } catch (err) {
      console.error('Dispatch failed', err);
      reportError?.(err, { source: 'scheduler', job: 'dispatch' });
    }
  }, DISPATCH_INTERVAL_MS),
);

// Every 5 minutes: the next orders of repeat bookings, then reminders to cleaners (printed in the log until an
// SMS provider is connected),
// and once a day the cleanup of orphaned photos. A slow run never overlaps the next one.
const tick = scheduler({ db, notifier: consoleNotifier, photos, reportError, cardPayments: payments !== null, payments });
let tickRunning: Promise<void> = Promise.resolve();
const runTick = () => (tickRunning = tick());
timers.push(setInterval(() => void runTick(), SCHEDULER_INTERVAL_MS));
void runTick();

// 0.0.0.0 so phones on the same Wi-Fi can reach it.
const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`AnYclean API on http://localhost:${info.port}`);
  console.log(
    adminPassword
      ? `Dispatcher panel: http://localhost:${info.port}/admin (first login: admin + ADMIN_PASSWORD)`
      : 'Dispatcher panel off: set ADMIN_PASSWORD to enable it',
  );
  console.log(`Photos: ${photos.name}`);
  console.log(
    routing
      ? 'Arrival times: Yandex Distance Matrix, every 5 minutes'
      : 'No YANDEX_ROUTING_API_KEY: arrival times are straight-line estimates',
  );
  console.log(reportError ? 'Error tracking: Sentry' : 'Error tracking off (set SENTRY_DSN to enable it)');
  console.log(payments ? `Card payments: ${payments.name} provider (no real money)` : 'Card payments off (cash only)');
  console.log(
    emailSender.name === 'resend'
      ? 'Password reset codes are sent by email (Resend)'
      : 'No RESEND_API_KEY + EMAIL_FROM: password reset codes are printed here',
  );
  console.log(
    telegramToken
      ? 'Sign-in codes are sent through Telegram'
      : `No TELEGRAM_GATEWAY_TOKEN: sign-in codes are printed here${showCodes ? ' and shown in the app (test mode)' : ''}`,
  );
});

// SIGTERM (docker stop, deploys) and SIGINT: finish in-flight requests, stop the timers, close the database cleanly.
const shutdown = createShutdown({
  server,
  db,
  timers,
  clearTimer: clearInterval,
  running: () => tickRunning,
  flush: async () => void (await reportError?.flush()),
  exit: process.exit,
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => void shutdown(signal));
