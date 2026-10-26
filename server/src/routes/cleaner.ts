import { Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS } from '../../../shared/districts';
import { type AppEnv, requireUser } from '../auth';
import {
  addFreePeriods,
  applyAsCleaner,
  getOwnCleaner,
  removeFreePeriod,
  setOwnDistricts,
  setOwnDuty,
} from '../services/cleanerSelf';

const districts = z
  .array(z.enum(DISTRICTS))
  .max(DISTRICTS.length)
  .transform((d) => [...new Set(d)]);

/** The signed-in user as a cleaner: apply, choose where and when she works, go on or off duty. */
export const cleanerRoutes = () =>
  new Hono<AppEnv>()
    .use(requireUser)
    .get('/', (c) => c.json({ cleaner: getOwnCleaner(c.var.db, c.var.user.id) }))
    .post('/apply', async (c) => {
      const body = z.object({ districts, about: z.string().trim().max(1000) }).parse(await c.req.json());
      return c.json({ cleaner: applyAsCleaner(c.var.db, c.var.user, body) });
    })
    .put('/districts', async (c) => {
      const body = z.object({ districts }).parse(await c.req.json());
      return c.json({ cleaner: setOwnDistricts(c.var.db, c.var.user.id, body.districts) });
    })
    // Checked further by addFreePeriods (dates from today on, from < to within the day).
    .post('/periods', async (c) => {
      const body = z
        .object({ dates: z.array(z.string()).max(31), from: z.number().int(), to: z.number().int() })
        .parse(await c.req.json());
      return c.json({ cleaner: addFreePeriods(c.var.db, c.var.user.id, body) });
    })
    .delete('/periods/:id', (c) => {
      const id = Number(c.req.param('id'));
      if (!Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
      return c.json({ cleaner: removeFreePeriod(c.var.db, c.var.user.id, id) });
    })
    .put('/duty', async (c) => {
      const { onDuty } = z.object({ onDuty: z.boolean() }).parse(await c.req.json());
      return c.json({ cleaner: setOwnDuty(c.var.db, c.var.user.id, onDuty) });
    });
