import { Hono } from 'hono';
import { z } from 'zod';

import { isDateKey } from '../../../shared/booking';
import { DISTRICTS } from '../../../shared/districts';
import { APARTMENT_SIZES, estimatedHours } from '../../../shared/pricing';
import type { SlotsResponse } from '../../../shared/types';
import { type AppEnv, requireUser } from '../auth';
import { freeSlots } from '../services/slots';

const flag = z
  .enum(['1', '0', 'true', 'false'])
  .optional()
  .transform((v) => v === '1' || v === 'true');

const querySchema = z.object({
  date: z.string().refine(isDateKey, { message: 'invalid_input' }),
  // Before a size is chosen the app asks with the shortest job.
  size: z.enum(APARTMENT_SIZES).default('studio'),
  deep: flag,
  windows: flag,
  // No (or an empty) district: any cleaner.
  district: z
    .union([z.enum(DISTRICTS), z.literal('')])
    .optional()
    .transform((v) => v || null),
});

/** GET /slots?date=YYYY-MM-DD&size=2&deep=1&windows=0&district=kentron: the day's start times and which are free. */
export const slotRoutes = () =>
  new Hono<AppEnv>().use(requireUser).get('/', (c) => {
    const q = querySchema.parse(c.req.query());
    const addons = { deep: q.deep, windows: q.windows };
    return c.json({
      date: q.date,
      hours: estimatedHours(q.size, addons),
      slots: freeSlots(c.var.db, { date: q.date, size: q.size, addons, district: q.district }),
    } satisfies SlotsResponse);
  });
