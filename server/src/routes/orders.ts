import { randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS, isInArmenia } from '../../../shared/districts';
import { isRepeatEvery, type RepeatEvery } from '../../../shared/policy';
import { APARTMENT_SIZES } from '../../../shared/pricing';
import { PAYMENT_METHODS } from '../../../shared/types';
import { MIN_ADDRESS_LENGTH } from '../../../shared/validation';
import { type AppEnv, requireUser } from '../auth';
import { HttpError } from '../errors';
import {
  addPhoto,
  assertCanAddPhoto,
  cancelOrder,
  createOrder,
  getClientOrder,
  listClientOrders,
  rateOrder,
} from '../services/orders';
import { findKeyedOrder, MAX_IDEMPOTENCY_KEY_LENGTH, rememberKey } from '../services/idempotency';
import { PHOTO_TYPES } from '../services/photoStorage';
import { deletePhotoFiles } from '../services/photos';
import { stopRepeat } from '../services/repeats';
import { rescheduleOrder } from '../services/reschedule';
import { startDispatch } from '../services/dispatch';
import { assertSlotAvailable } from '../services/slots';
import { isAllowedReturnUrl, type PaymentProvider, refreshPayment, startPayment } from '../services/payments';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const createSchema = z.object({
  address: z.string().trim().min(MIN_ADDRESS_LENGTH).max(300),
  location: z
    .object({ lat: z.number(), lng: z.number() })
    .refine((l) => isInArmenia(l.lat, l.lng), { message: 'invalid_location' })
    .nullable()
    .default(null),
  district: z.enum(DISTRICTS).nullable().default(null),
  city: z.string().trim().max(80).nullable().default(null),
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
  apartmentSize: z.enum(APARTMENT_SIZES),
  deep: z.boolean(),
  windows: z.boolean(),
  notes: z.string().trim().max(1000).default(''),
  paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
  repeatEvery: z.custom<RepeatEvery>(isRepeatEvery, { message: 'invalid_input' }).nullable().default(null),
});

export const MAX_ORDERS_PAGE = 100;

const pagingSchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_ORDERS_PAGE).optional(),
  before: z.coerce.number().int().min(1).optional(),
});

const rescheduleSchema = z.object({ scheduledAt: z.iso.datetime({ offset: true }) });

const ratingSchema = z.object({
  stars: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).nullish(),
});

/** The client's order with signed photo addresses (valid for some hours; the app refetches orders anyway). */
const clientOrder = (c: Context<AppEnv>, id: number) =>
  getClientOrder(c.var.db, c.var.user.id, id, (photoId, key) => c.var.photoSigner.url(photoId, key));

const orderId = (raw: string) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'not_found');
  return id;
};

/** An open payment is checked with the provider at most this often per order when the app polls. */
export const PAYMENT_CHECK_INTERVAL_MS = 15_000;

/**
 * `payments` is null when no card payment provider is set up; card orders are then refused.
 * `publicUrl` is this server's public address (for the provider's return address; default: the request's origin).
 * `webOrigins` are the app's web addresses that may be payment return pages, besides localhost.
 */
export const orderRoutes = (
  payments: PaymentProvider | null,
  { publicUrl, webOrigins = [] }: { publicUrl?: string; webOrigins?: readonly string[] } = {},
) => {
  // When each order's payment was last checked on a poll (memory only: a restart just checks once more).
  const lastCheck = new Map<number, number>();
  const shouldCheck = (id: number) => {
    const now = Date.now();
    if (now - (lastCheck.get(id) ?? 0) < PAYMENT_CHECK_INTERVAL_MS) return false;
    if (lastCheck.size > 10_000) {
      for (const [key, at] of lastCheck) if (now - at >= PAYMENT_CHECK_INTERVAL_MS) lastCheck.delete(key);
    }
    lastCheck.set(id, now);
    return true;
  };
  return new Hono<AppEnv>()
    .use(requireUser)
    .post('/', async (c) => {
      // A retry with the same key returns the first order, before anything is validated (its slot is now taken
      // by that very order). Nothing after reading the body awaits, so concurrent requests with one key can't both create.
      const raw = await c.req.json();
      const key = c.req.header('Idempotency-Key')?.trim() || null;
      if (key && key.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new HttpError(400, 'invalid_input');
      const earlier = key ? findKeyedOrder(c.var.db, c.var.user.id, key) : null;
      if (earlier) return c.json(clientOrder(c, earlier), 201);
      const body = createSchema.parse(raw);
      if (body.paymentMethod === 'card' && !payments) throw new HttpError(400, 'card_unavailable');
      assertSlotAvailable(c.var.db, body);
      const id = createOrder(c.var.db, c.var.user.id, body);
      if (key) rememberKey(c.var.db, c.var.user.id, key, id);
      // Offer it to the nearest free cleaner (card orders: once paid).
      startDispatch(c.var.db, id);
      return c.json(clientOrder(c, id), 201);
    })
    .get('/', (c) => {
      const { limit, before } = pagingSchema.parse(c.req.query());
      const { orders, hasMore } = listClientOrders(c.var.db, c.var.user.id, { limit, before });
      // The array stays the body (older app builds); a page also says in a header whether older orders remain.
      if (limit !== undefined) c.header('X-Has-More', hasMore ? '1' : '0');
      return c.json(orders);
    })
    .get('/:id', async (c) => {
      const id = orderId(c.req.param('id'));
      const order = clientOrder(c, id);
      // While a card payment is open, check it now and then while the app polls, in case the notice was missed.
      if (payments && order.paymentStatus === 'pending' && shouldCheck(id)) {
        await refreshPayment(c.var.db, payments, id).catch((err) => console.error('Payment check failed', err));
        return c.json(clientOrder(c, id));
      }
      return c.json(order);
    })
    .post('/:id/pay', async (c) => {
      const id = orderId(c.req.param('id'));
      if (!payments) throw new HttpError(400, 'card_unavailable');
      const { returnUrl } = z.object({ returnUrl: z.string().max(500) }).parse(await c.req.json());
      if (!isAllowedReturnUrl(returnUrl, webOrigins)) throw new HttpError(400, 'invalid_input');
      const returnBase = `${publicUrl ?? new URL(c.req.url).origin}/payments/return`;
      return c.json({ url: await startPayment(c.var.db, payments, c.var.user.id, id, returnUrl, returnBase) });
    })
    .post('/:id/photos', async (c) => {
      const id = orderId(c.req.param('id'));
      // Check ownership (and the photo limits) before accepting the upload.
      assertCanAddPhoto(c.var.db, c.var.user.id, id);
      const body = await c.req.parseBody();
      const file = body.photo;
      if (!(file instanceof File)) throw new HttpError(400, 'invalid_input');
      const ext = PHOTO_TYPES[file.type];
      if (!ext) throw new HttpError(400, 'invalid_photo');
      if (file.size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large');
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      // The file first, then the row: a row never points at a file that isn't there. If the row can't be written
      // (the order closed or filled up meanwhile) the file goes again; anything left behind is cleaned up daily.
      await c.var.photos.save(key, new Uint8Array(await file.arrayBuffer()), file.type);
      let photoId: number;
      try {
        photoId = addPhoto(c.var.db, c.var.user.id, id, key);
      } catch (err) {
        await deletePhotoFiles(c.var.photos, [key]);
        throw err;
      }
      return c.json({ path: c.var.photoSigner.url(photoId, key) }, 201);
    })
    .post('/:id/cancel', (c) => {
      const id = orderId(c.req.param('id'));
      cancelOrder(c.var.db, c.var.user.id, id);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/reschedule', async (c) => {
      const id = orderId(c.req.param('id'));
      const { scheduledAt } = rescheduleSchema.parse(await c.req.json());
      rescheduleOrder(c.var.db, c.var.user.id, id, scheduledAt);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/repeat/stop', (c) => {
      const id = orderId(c.req.param('id'));
      stopRepeat(c.var.db, c.var.user.id, id);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/rating', async (c) => {
      const id = orderId(c.req.param('id'));
      const body = ratingSchema.parse(await c.req.json());
      rateOrder(c.var.db, c.var.user.id, id, body.stars, body.comment || null);
      return c.json(clientOrder(c, id));
    });
};
