// The app registers its Expo push token here after the client allows notifications, and removes it on sign-out.
import { Hono } from 'hono';
import { z } from 'zod';

import { type AppEnv, requireUser } from '../auth';
import { hashToken } from '../db';
import { isExpoPushToken, PUSH_LANGUAGES, registerToken, unregisterToken } from '../services/push';

const token = z.string().refine(isExpoPushToken);

export function pushRoutes() {
  return (
    new Hono<AppEnv>()
      .use(requireUser)
      // Registering again (another language, or after signing in to another account) just updates the row.
      .post('/tokens', async (c) => {
        const body = z.object({ token, language: z.enum(PUSH_LANGUAGES) }).parse(await c.req.json());
        registerToken(c.var.db, c.var.user.id, hashToken(c.var.token), body.token, body.language);
        return c.body(null, 204);
      })
      .delete('/tokens', async (c) => {
        const body = z.object({ token }).parse(await c.req.json());
        unregisterToken(c.var.db, c.var.user.id, body.token);
        return c.body(null, 204);
      })
  );
}
