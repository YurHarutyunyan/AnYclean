import { serve } from '@hono/node-server';

import { createApp } from './app';
import { openDb } from './db';
import { testProvider } from './services/payments';
import { checkReceipts, expoTransport } from './services/push';
import { consoleNotifier, sendReminders } from './services/reminders';
import { devSender, telegramSender } from './services/verification';
import { checkStartup } from './startup';

const port = Number(process.env.PORT ?? 3000);
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const telegramToken = process.env.TELEGRAM_GATEWAY_TOKEN || undefined;
// Test mode without Telegram: the app shows the sign-in code itself.
const showCodes = process.env.SHOW_CODES === '1' && !telegramToken;
const codeSender = telegramToken ? telegramSender(telegramToken) : devSender;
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
const push = expoTransport({ accessToken: process.env.EXPO_ACCESS_TOKEN || undefined });

const startup = checkStartup({
  production: process.env.NODE_ENV === 'production',
  adminPassword,
  showCodes,
  publicUrl,
});
for (const warning of startup.warnings) console.warn(`\n  !!! WARNING: ${warning}\n`);
if (startup.errors.length) {
  for (const error of startup.errors) console.error(`Not starting: ${error}`);
  process.exit(1);
}

const db = openDb();
const app = createApp(db, {
  log: true,
  codeSender,
  showCodes,
  payments,
  smsSecret,
  adminPassword,
  trustProxy,
  publicUrl,
  webOrigins,
  push,
});

// Delivery receipts of push notifications: drop the tokens of phones that uninstalled the app.
setInterval(() => checkReceipts(db).catch((err) => console.error('Push receipts failed', err)), 15 * 60_000);

// Reminders to cleaners. Printed in the log until an SMS provider is connected.
const notifier = consoleNotifier;
// A slow run (SMS provider timing out) must not overlap the next one and text the same cleaner twice.
let reminding = false;
const remind = async () => {
  if (reminding) return;
  reminding = true;
  try {
    await sendReminders(db, notifier);
  } catch (err) {
    console.error('Reminders failed', err);
  } finally {
    reminding = false;
  }
};
setInterval(remind, 5 * 60_000);
remind();

// 0.0.0.0 so phones on the same Wi-Fi can reach it.
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`Havaqarar API on http://localhost:${info.port}`);
  console.log(
    adminPassword
      ? `Dispatcher panel: http://localhost:${info.port}/admin (user: admin)`
      : 'Dispatcher panel off: set ADMIN_PASSWORD to enable it',
  );
  console.log(payments ? `Card payments: ${payments.name} provider (no real money)` : 'Card payments off (cash only)');
  console.log(
    telegramToken
      ? 'Sign-in codes are sent through Telegram'
      : `No TELEGRAM_GATEWAY_TOKEN: sign-in codes are printed here${showCodes ? ' and shown in the app (test mode)' : ''}`,
  );
});
