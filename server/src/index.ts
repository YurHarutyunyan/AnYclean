import { serve } from '@hono/node-server';

import { createApp } from './app';
import { openDb } from './db';

const port = Number(process.env.PORT ?? 3000);
const mockAuth = process.env.MOCK_AUTH === '1';
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const app = createApp(openDb(), { log: true, mockAuth, adminPassword });

// 0.0.0.0 so phones on the same Wi-Fi can reach it.
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`Havaqarar API on http://localhost:${info.port}`);
  console.log(adminPassword ? `Dispatcher panel: http://localhost:${info.port}/admin (user: admin)` : 'Dispatcher panel off: set ADMIN_PASSWORD to enable it');
  if (mockAuth) console.log('MOCK_AUTH is on: anyone can sign in without a password (test mode only)');
});
