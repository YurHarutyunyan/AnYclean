import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS, isInArmenia } from '../../../shared/districts';
import { APARTMENT_SIZES } from '../../../shared/pricing';
import { PAYMENT_METHODS } from '../../../shared/types';
import { MIN_ADDRESS_LENGTH } from '../../../shared/validation';
import { type AppEnv, requireUser } from '../auth';
import { HttpError } from '../errors';
import { addPhoto, cancelOrder, createOrder, getClientOrder, listClientOrders, rateOrder } from '../services/orders';
import { isAllowedReturnUrl, type PaymentProvider, refreshPayment, startPayment } from '../services/payments';
import { UPLOAD_DIR } from '../uploads';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const createSchema = z.object({
  address: z.string().trim().min(MIN_ADDRESS_LENGTH).max(300),
  location: z
    .object({ lat: z.number(), lng: z.number() })
    .refine((l) => isInArmenia(l.lat, l.lng), { message: 'invalid_location' })
    .nullable()
    .default(null),
  district: z.enum(DISTRICTS).nullable().default(null),
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
  apartmentSize: z.enum(APARTMENT_SIZES),
  deep: z.boolean(),
  windows: z.boolean(),
  notes: z.string().trim().max(1000).default(''),
  paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
});

const ratingSchema = z.object({
  stars: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).nullish(),
});

const orderId = (raw: string) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'not_found');
  return id;
};

/** `payments` is null when no card payment provider is set up; card orders are then refused. */
export const orderRoutes = (payments: PaymentProvider | null) =>
  new Hono<AppEnv>()
    .use(requireUser)
    .post('/', async (c) => {
      const body = createSchema.parse(await c.req.json());
      if (body.paymentMethod === 'card' && !payments) throw new HttpError(400, 'card_unavailable');
      const id = createOrder(c.var.db, c.var.user.id, body);
      return c.json(getClientOrder(c.var.db, c.var.user.id, id), 201);
    })
    .get('/', (c) => c.json(listClientOrders(c.var.db, c.var.user.id)))
    .get('/:id', async (c) => {
      const id = orderId(c.req.param('id'));
      const order = getClientOrder(c.var.db, c.var.user.id, id);
      // While a card payment is open, check it on every look, in case the provider's notice was missed.
      if (payments && order.paymentStatus === 'pending') {
        await refreshPayment(c.var.db, payments, id).catch((err) => console.error('Payment check failed', err));
        return c.json(getClientOrder(c.var.db, c.var.user.id, id));
      }
      return c.json(order);
    })
    .post('/:id/pay', async (c) => {
      const id = orderId(c.req.param('id'));
      if (!payments) throw new HttpError(400, 'card_unavailable');
      const { returnUrl } = z.object({ returnUrl: z.string().max(500) }).parse(await c.req.json());
      if (!isAllowedReturnUrl(returnUrl)) throw new HttpError(400, 'invalid_input');
      return c.json({ url: await startPayment(c.var.db, payments, c.var.user.id, id, returnUrl) });
    })
    .post('/:id/photos', async (c) => {
      const id = orderId(c.req.param('id'));
      // Check ownership before accepting the upload.
      getClientOrder(c.var.db, c.var.user.id, id);
      const body = await c.req.parseBody();
      const file = body.photo;
      if (!(file instanceof File)) throw new HttpError(400, 'invalid_input');
      const ext = PHOTO_TYPES[file.type];
      if (!ext) throw new HttpError(400, 'invalid_photo');
      if (file.size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large');
      const name = `${randomBytes(16).toString('hex')}.${ext}`;
      const path = `/uploads/${name}`;
      addPhoto(c.var.db, c.var.user.id, id, path);
      await writeFile(join(UPLOAD_DIR, name), Buffer.from(await file.arrayBuffer()));
      return c.json({ path }, 201);
    })
    .post('/:id/cancel', (c) => {
      const id = orderId(c.req.param('id'));
      cancelOrder(c.var.db, c.var.user.id, id);
      return c.json(getClientOrder(c.var.db, c.var.user.id, id));
    })
    .post('/:id/rating', async (c) => {
      const id = orderId(c.req.param('id'));
      const body = ratingSchema.parse(await c.req.json());
      rateOrder(c.var.db, c.var.user.id, id, body.stars, body.comment || null);
      return c.json(getClientOrder(c.var.db, c.var.user.id, id));
    });
