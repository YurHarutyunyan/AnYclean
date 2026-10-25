import { serve } from '@hono/node-server';

import { createApp } from './app';
import { openDb } from './db';
import { testProvider } from './services/payments';
import { consoleNotifier, sendReminders } from './services/reminders';
import { devSender, telegramSender } from './services/verification';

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
const db = openDb();
const app = createApp(db, { log: true, codeSender, showCodes, payments, smsSecret, adminPassword, trustProxy });

// Evening-before reminders to cleaners. Printed in the log until an SMS provider is connected.
const notifier = consoleNotifier;
const remind = () => sendReminders(db, notifier).catch((err) => console.error('Reminders failed', err));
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
