import { Hono } from 'hono';
import { z } from 'zod';

import { isDateKey } from '../../../shared/booking';
import { DISTRICTS } from '../../../shared/districts';
import { APARTMENT_SIZES, estimatedHours, MAX_AREA_M2 } from '../../../shared/pricing';
import type { SlotsResponse } from '../../../shared/types';
import { type AppEnv, clientAddress, sessionUser } from '../auth';
import { HttpError } from '../errors';
import { hourlyCounter } from '../rateLimit';
import { assertFavourite } from '../services/favourites';
import { getClientRow } from '../services/orders';
import { freeSlots } from '../services/slots';

/** Slot lookups per address and hour for someone not signed in. */
const GUEST_LOOKUPS_PER_IP_PER_HOUR = 600;

const flag = z
  .enum(['1', '0', 'true', 'false'])
  .optional()
  .transform((v) => v === '1' || v === 'true');

const querySchema = z.object({
  date: z.string().refine(isDateKey, { message: 'invalid_input' }),
  // Before a size is chosen the app asks with the shortest job.
  size: z.enum(APARTMENT_SIZES).default('studio'),
  // The area in m², when given: a larger flat than the rooms suggest takes longer.
  area: z.coerce.number().int().min(1).max(MAX_AREA_M2).optional(),
  deep: flag,
  windows: flag,
  // No (or an empty) district: any cleaner.
  district: z
    .union([z.enum(DISTRICTS), z.literal('')])
    .optional()
    .transform((v) => v || null),
  // The client's order being moved: it doesn't hold a cleaner against itself.
  exclude: z.coerce.number().int().positive().optional(),
  // One of the client's favourites: only the times she is free.
  preferred: z.coerce.number().int().positive().optional(),
});

/**
 * GET /slots?date=YYYY-MM-DD&size=2[&area=80]&deep=1&windows=0&district=kentron[&exclude=<orderId>][&preferred=<favouriteCleanerId>]: the day's start times
 * and which are free.
 */
export const slotRoutes = ({ trustProxy = false } = {}) => {
  const guestsByIp = hourlyCounter(GUEST_LOOKUPS_PER_IP_PER_HOUR);
  return new Hono<AppEnv>().get('/', (c) => {
    const q = querySchema.parse(c.req.query());
    const addons = { deep: q.deep, windows: q.windows };
    const user = sessionUser(c.var.db, c.req.header('Authorization'))?.user ?? null;
    if (!user) {
      // Open to guests (they only learn which times are free), but a guest can't use the account-only options
      // and is limited per address.
      if (q.exclude || q.preferred) throw new HttpError(401, 'unauthorized');
      const ip = clientAddress(c, trustProxy);
      if (guestsByIp.full(ip)) throw new HttpError(429, 'too_many_requests');
      guestsByIp.add(ip);
    }
    // Only the client's own order can be left out (others' orders answer not_found).
    if (q.exclude && user) getClientRow(c.var.db, user.id, q.exclude);
    if (q.preferred && user) assertFavourite(c.var.db, user.id, q.preferred);
    return c.json({
      date: q.date,
      hours: estimatedHours(q.size, addons, q.area),
      slots: freeSlots(c.var.db, { date: q.date, size: q.size, areaM2: q.area, addons, district: q.district, exclude: q.exclude, preferred: q.preferred }),
    } satisfies SlotsResponse);
  });
};
