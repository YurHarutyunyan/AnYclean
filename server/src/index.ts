import { serve } from '@hono/node-server';

import { createApp } from './app';
import { openDb } from './db';

const port = Number(process.env.PORT ?? 3000);
const mockAuth = process.env.MOCK_AUTH === '1';
const app = createApp(openDb(), { log: true, mockAuth });

// 0.0.0.0 so phones on the same Wi-Fi can reach it.
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`Havaqarar API on http://localhost:${info.port}`);
  if (mockAuth) console.log('MOCK_AUTH is on: anyone can sign in without a password (test mode only)');
});
