import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { ZodError } from 'zod';

import { adminRoutes } from './admin/routes';
import { type AppEnv } from './auth';
import type { DB } from './db';
import { HttpError } from './errors';
import { authRoutes } from './routes/auth';
import { mockAuthRoutes } from './routes/mockAuth';
import { orderRoutes } from './routes/orders';
import { UPLOAD_DIR } from './uploads';

export function createApp(
  db: DB,
  { log = false, mockAuth = false, adminPassword }: { log?: boolean; mockAuth?: boolean; adminPassword?: string } = {},
) {
  const app = new Hono<AppEnv>();
  if (log) app.use(logger());
  app.use(cors());
  app.use(async (c, next) => {
    c.set('db', db);
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/auth', authRoutes);
  if (mockAuth) app.route('/auth', mockAuthRoutes);
  app.route('/orders', orderRoutes);
  // No password configured means no dispatcher panel.
  if (adminPassword) app.route('/admin', adminRoutes(adminPassword));
  // Photo names are random, so the URL itself is the access check for now.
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
