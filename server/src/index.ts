import { serve } from '@hono/node-server';

import { createApp } from './app';
import { openDb } from './db';
import { devSender, telegramSender } from './services/verification';

const port = Number(process.env.PORT ?? 3000);
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const telegramToken = process.env.TELEGRAM_GATEWAY_TOKEN || undefined;
// Test mode without Telegram: the app shows the sign-in code itself.
const showCodes = process.env.SHOW_CODES === '1' && !telegramToken;
const codeSender = telegramToken ? telegramSender(telegramToken) : devSender;
const app = createApp(openDb(), { log: true, codeSender, showCodes, adminPassword });

// 0.0.0.0 so phones on the same Wi-Fi can reach it.
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`Havaqarar API on http://localhost:${info.port}`);
  console.log(
    adminPassword
      ? `Dispatcher panel: http://localhost:${info.port}/admin (user: admin)`
      : 'Dispatcher panel off: set ADMIN_PASSWORD to enable it',
  );
  console.log(
    telegramToken
      ? 'Sign-in codes are sent through Telegram'
      : `No TELEGRAM_GATEWAY_TOKEN: sign-in codes are printed here${showCodes ? ' and shown in the app (test mode)' : ''}`,
  );
});
