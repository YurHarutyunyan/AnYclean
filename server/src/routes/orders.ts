import { randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS, isInArmenia } from '../../../shared/districts';
import { isRepeatEvery, type RepeatEvery } from '../../../shared/policy';
import { APARTMENT_SIZES, calculatePrice, isRangeMax, MAX_AREA_M2, MIN_AREA_M2 } from '../../../shared/pricing';
import { MAX_DISPUTE_PHOTOS, PAYMENT_METHODS } from '../../../shared/types';
import { MIN_ADDRESS_LENGTH } from '../../../shared/validation';
import { type AppEnv, clientAddress, requireUser } from '../auth';
import { hourlyCounter } from '../rateLimit';
import { quotePromo } from '../services/promo';
import { HttpError } from '../errors';
import { positiveId } from '../ids';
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
import { deletePhotoFiles } from '../services/photos';
import { assertCanDispute, confirmOrder, disputeOrder } from '../services/quality';
import { stopRepeat } from '../services/repeats';
import { rescheduleOrder } from '../services/reschedule';
import { editOrder } from '../services/edit';
import { startDispatch } from '../services/dispatch';
import { assertSlotAvailable } from '../services/slots';
import { readImageUpload } from '../services/uploads';
import { getCardToken } from '../services/cards';
import { isAllowedReturnUrl, type PaymentProvider, refreshPayment, startPayment } from '../services/payments';

const areaSchema = z.number().int().min(MIN_AREA_M2).max(MAX_AREA_M2);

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
  // Older app builds don't send the area: they are priced by the rooms alone.
  areaM2: areaSchema.nullable().default(null),
  // false: the client picked a range, and areaM2 is that range's max.
  areaExact: z.boolean().default(true),
  deep: z.boolean(),
  windows: z.boolean(),
  notes: z.string().trim().max(1000).default(''),
  paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
  repeatEvery: z.custom<RepeatEvery>(isRepeatEvery, { message: 'invalid_input' }).nullable().default(null),
  preferredCleanerId: z.number().int().positive().nullable().default(null),
  promoCode: z.string().trim().max(40).nullish(),
  phone: z.string().max(40).nullish(),
});

/** A picked range is stored as its max: anything else is not a range. */
const rangeOk = (b: { areaM2?: number | null; areaExact?: boolean }) =>
  b.areaExact !== false || (b.areaM2 != null && isRangeMax(b.areaM2));

const promoSchema = createSchema
  .pick({ apartmentSize: true, areaM2: true, deep: true, windows: true, scheduledAt: true })
  .extend({ promoCode: z.string().trim().min(1).max(40) });

/** Promo checks per user and per address in an hour: enough for typos, too few for guessing codes. */
export const PROMO_CHECKS_PER_USER_PER_HOUR = 20;
/**
 * `phone_taken` answers (another account has the number) per user: past this, orders and edits that send a phone
 * are refused for the hour, so trying numbers can't be used to find which phones have accounts.
 */
export const PHONE_TAKEN_PER_USER_PER_HOUR = 10;
export const PROMO_CHECKS_PER_IP_PER_HOUR = 60;

export const MAX_ORDERS_PAGE = 100;

const pagingSchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_ORDERS_PAGE).optional(),
  before: z.coerce.number().int().min(1).optional(),
});

const rescheduleSchema = z.object({ scheduledAt: z.iso.datetime({ offset: true }) });

/** The details the client can change after booking (see services/edit.ts); at least one. */
const editSchema = z
  .object({
    address: z.string().trim().min(MIN_ADDRESS_LENGTH).max(300).optional(),
    notes: z.string().trim().max(1000).optional(),
    phone: z.string().max(40).optional(),
    apartmentSize: z.enum(APARTMENT_SIZES).optional(),
    areaM2: areaSchema.optional(),
    areaExact: z.boolean().optional(),
    windows: z.boolean().optional(),
  })
  .strict();

const ratingSchema = z.object({
  stars: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).nullish(),
});

/** The rating that may come with "Looks good" or a report. */
const answerSchema = z.object({
  stars: z.number().int().min(1).max(5).nullish(),
  comment: z.string().trim().max(1000).nullish(),
});

const ratingOf = (body: z.infer<typeof answerSchema>) =>
  body.stars ? { stars: body.stars, comment: body.comment || null } : null;

/** The client's order with signed photo addresses (valid for some hours; the app refetches orders anyway). */
const clientOrder = (c: Context<AppEnv>, id: number) =>
  getClientOrder(
    c.var.db,
    c.var.user.id,
    id,
    (photoId, key) => c.var.photoSigner.url(photoId, key),
    (photoId, key) => c.var.photoSigner.workUrl(photoId, key),
  );

/** An open payment is checked with the provider at most this often per order when the app polls. */
export const PAYMENT_CHECK_INTERVAL_MS = 15_000;

/**
 * `payments` is null when no card payment provider is set up; card orders are then refused.
 * `publicUrl` is this server's public address (for the provider's return address; default: the request's origin).
 * `webOrigins` are the app's web addresses that may be payment return pages, besides localhost.
 */
export const orderRoutes = (
  payments: PaymentProvider | null,
  {
    publicUrl,
    webOrigins = [],
    trustProxy = false,
  }: { publicUrl?: string; webOrigins?: readonly string[]; trustProxy?: boolean } = {},
) => {
  const checksByUser = hourlyCounter(PROMO_CHECKS_PER_USER_PER_HOUR);
  const checksByIp = hourlyCounter(PROMO_CHECKS_PER_IP_PER_HOUR);
  const phoneTakenByUser = hourlyCounter(PHONE_TAKEN_PER_USER_PER_HOUR);
  /** Runs a booking or an edit that may claim a phone, counting `phone_taken` answers for the user. */
  const claimingPhone = <T>(c: Context<AppEnv>, phone: string | null | undefined, run: () => T): T => {
    const user = String(c.var.user.id);
    if (phone && phoneTakenByUser.full(user)) throw new HttpError(429, 'too_many_requests');
    try {
      return run();
    } catch (err) {
      if (err instanceof HttpError && err.code === 'phone_taken') phoneTakenByUser.add(user);
      throw err;
    }
  };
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
    .post('/promo', async (c) => {
      const body = promoSchema.parse(await c.req.json());
      const ip = clientAddress(c, trustProxy);
      const user = `user:${c.var.user.id}`;
      if (checksByUser.full(user) || checksByIp.full(ip)) throw new HttpError(429, 'too_many_promo_checks');
      checksByUser.add(user);
      checksByIp.add(ip);
      const price = calculatePrice({
        size: body.apartmentSize,
        areaM2: body.areaM2,
        addons: { deep: body.deep, windows: body.windows },
        scheduledAt: body.scheduledAt,
        now: new Date(),
      });
      const q = quotePromo(c.var.db, c.var.user.id, body.promoCode, price.total);
      return c.json({ code: q.promo.code, discount: q.discount, originalTotal: q.originalTotal, total: q.total });
    })
    .post('/', async (c) => {
      // A retry with the same key returns the first order, before anything is validated (its slot is now taken
      // by that very order). Nothing after reading the body awaits, so concurrent requests with one key can't both create.
      const raw = await c.req.json();
      const key = c.req.header('Idempotency-Key')?.trim() || null;
      if (key && key.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new HttpError(400, 'invalid_input');
      const earlier = key ? findKeyedOrder(c.var.db, c.var.user.id, key) : null;
      if (earlier) return c.json(clientOrder(c, earlier), 201);
      const body = createSchema.refine(rangeOk, { message: 'invalid_input' }).parse(raw);
      if (body.paymentMethod === 'card' && !payments) throw new HttpError(400, 'card_unavailable');
      assertSlotAvailable(c.var.db, body);
      const id = claimingPhone(c, body.phone, () => createOrder(c.var.db, c.var.user.id, body));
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
      const id = positiveId(c.req.param('id'));
      const order = clientOrder(c, id);
      // While a card payment is open, check it now and then while the app polls, in case the notice was missed.
      if (payments && order.paymentStatus === 'pending' && shouldCheck(id)) {
        await refreshPayment(c.var.db, payments, id).catch((err) => console.error('Payment check failed', err));
        return c.json(clientOrder(c, id));
      }
      return c.json(order);
    })
    .post('/:id/pay', async (c) => {
      const id = positiveId(c.req.param('id'));
      if (!payments) throw new HttpError(400, 'card_unavailable');
      const body = z
        .object({ returnUrl: z.string().max(500).optional(), useSavedCard: z.boolean().optional() })
        .parse(await c.req.json());
      const returnUrl = body.returnUrl ?? '';
      // The saved card pays at once and needs no page to come back from.
      if (!body.useSavedCard && !isAllowedReturnUrl(returnUrl, webOrigins)) throw new HttpError(400, 'invalid_input');
      const token = body.useSavedCard ? getCardToken(c.var.db, c.var.user.id) : null;
      if (body.useSavedCard && !token) throw new HttpError(409, 'no_saved_card');
      const returnBase = `${publicUrl ?? new URL(c.req.url).origin}/payments/return`;
      const url = await startPayment(c.var.db, payments, c.var.user.id, id, returnUrl, returnBase, token ?? undefined);
      return c.json({ url, paymentStatus: clientOrder(c, id).paymentStatus });
    })
    .post('/:id/photos', async (c) => {
      const id = positiveId(c.req.param('id'));
      // Check ownership (and the photo limits) before accepting the upload.
      assertCanAddPhoto(c.var.db, c.var.user.id, id);
      const body = await c.req.parseBody();
      const { bytes, type, ext } = await readImageUpload(body.photo);
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      // The file first, then the row: a row never points at a file that isn't there. If the row can't be written
      // (the order closed or filled up meanwhile) the file goes again; anything left behind is cleaned up daily.
      await c.var.photos.save(key, bytes, type);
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
      const id = positiveId(c.req.param('id'));
      cancelOrder(c.var.db, c.var.user.id, id);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/reschedule', async (c) => {
      const id = positiveId(c.req.param('id'));
      const { scheduledAt } = rescheduleSchema.parse(await c.req.json());
      rescheduleOrder(c.var.db, c.var.user.id, id, scheduledAt);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/edit', async (c) => {
      const id = positiveId(c.req.param('id'));
      const body = editSchema.refine(rangeOk, { message: 'invalid_input' }).parse(await c.req.json());
      claimingPhone(c, body.phone, () => editOrder(c.var.db, c.var.user.id, id, body));
      return c.json(clientOrder(c, id));
    })
    .post('/:id/repeat/stop', (c) => {
      const id = positiveId(c.req.param('id'));
      stopRepeat(c.var.db, c.var.user.id, id);
      return c.json(clientOrder(c, id));
    })
    .post('/:id/rating', async (c) => {
      const id = positiveId(c.req.param('id'));
      const body = ratingSchema.parse(await c.req.json());
      rateOrder(c.var.db, c.var.user.id, id, body.stars, body.comment || null);
      return c.json(clientOrder(c, id));
    })
    // "Looks good" on a finished job, with the rating if she gave one.
    .post('/:id/confirm', async (c) => {
      const id = positiveId(c.req.param('id'));
      const body = answerSchema.parse(await c.req.json().catch(() => ({})));
      confirmOrder(c.var.db, c.var.user.id, id, ratingOf(body));
      return c.json(clientOrder(c, id));
    })
    // "Report a problem" (multipart): `text` (at least 10 characters), up to 4 `photo` files, and optionally
    // `stars` + `comment`. One request, so no photos are left behind without a report.
    .post('/:id/dispute', async (c) => {
      const id = positiveId(c.req.param('id'));
      const form = await c.req.parseBody({ all: true });
      const text = typeof form.text === 'string' ? form.text : '';
      assertCanDispute(c.var.db, c.var.user.id, id, text);
      const files = [form.photo].flat().filter((f) => f !== undefined && f !== '');
      if (files.length > MAX_DISPUTE_PHOTOS) throw new HttpError(400, 'too_many_photos');
      const uploads = await Promise.all(files.map((f) => readImageUpload(f)));
      const answer = answerSchema.parse({
        stars: form.stars ? Number(form.stars) : null,
        comment: typeof form.comment === 'string' ? form.comment : null,
      });
      // The files first, then the report; if it can't be written (answered meanwhile) the files go again.
      const keys = uploads.map(({ ext }) => `${randomBytes(16).toString('hex')}.${ext}`);
      await Promise.all(uploads.map(({ bytes, type }, i) => c.var.photos.save(keys[i]!, bytes, type)));
      try {
        disputeOrder(c.var.db, c.var.user.id, id, text, keys, ratingOf(answer));
      } catch (err) {
        await deletePhotoFiles(c.var.photos, keys);
        throw err;
      }
      return c.json(clientOrder(c, id));
    });
};
