// Order logic shared by the client API, the dispatcher panel and the dispatcher CLI.
import {
  addDays,
  BOOKING_DAYS_AHEAD,
  isTooSoon,
  slotToISO,
  TIME_SLOTS,
  YEREVAN_OFFSET_MS,
  yerevanDateKey,
} from '../../../shared/booking';
import { type District, isDistrict } from '../../../shared/districts';
import { distanceKm, etaMinutes, POSITION_FRESH_MINUTES } from '../../../shared/geo';
import { parseGuide, type PhotoGuide } from '../../../shared/guided';
import { isKitItem, type KitItem } from '../../../shared/kit';
import { isLateChange, type RepeatEvery } from '../../../shared/policy';
import { calculatePrice, cashToCollect, refundOwed, type ApartmentSize, type Price } from '../../../shared/pricing';
import {
  ABOUT_SHOWN,
  ALLOWED_TRANSITIONS,
  CANCELLABLE,
  type EventKind,
  type JobConfirmation,
  type PaymentMethod,
  type Repeat,
  type PaymentStatus,
  type Cleaner,
  type CleanerDocument,
  type CleanerHome,
  type CleanerEstimate,
  type CleanerOnTheWay,
  type CleanerStatus,
  CONFIRMATION_HOURS,
  type ClientConfirmation,
  type CreateOrderBody,
  type DisputeOutcome,
  type EtaSource,
  type EventActor,
  type OrderDetail,
  type OrderEta,
  type OrderEvent,
  type OrderStatus,
  type OrderCleaner,
  type OrderSummary,
  type WeekSchedule,
} from '../../../shared/types';
import type { DB } from '../db';
import { claimContactPhone } from './contactPhone';
import { redeemPromo, releasePromo } from './promo';
import { HttpError } from '../errors';
import { returnToDispatch } from './dispatch';
import { assertFavourite } from './favourites';
import { reverseSettlement } from './ledger';
import { notifyCleaner, notifyOrder } from './push';
import { touchReliability } from './reliability';
import { startEta } from './routing';

export const MAX_PHOTOS_PER_ORDER = 30;
/** Orders not yet done or cancelled, per client: stops one account flooding the dispatcher (and the photo store). */
export const MAX_OPEN_ORDERS_PER_CLIENT = 5;
const CLOSED = "('done', 'cancelled')";

export type OrderRow = {
  id: number;
  client_id: number;
  /** The phone given with the order (else the account's). */
  contact_phone: string | null;
  address: string;
  scheduled_at: string | null;
  apartment_size: ApartmentSize;
  area_m2: number | null;
  area_exact: number;
  hours: number;
  deep: number;
  windows: number;
  notes: string;
  latitude: number | null;
  longitude: number | null;
  district: District | null;
  city: string | null;
  base_price: number;
  deep_price: number;
  windows_price: number;
  weekend_surcharge: number;
  payment_method: PaymentMethod;
  payment_status: PaymentStatus;
  payment_id: string | null;
  total: number;
  status: OrderStatus;
  cleaner_id: number | null;
  rating: number | null;
  rating_comment: string | null;
  created_at: string;
  cleaner_confirmation: Confirmation | null;
  reminder_sent_at: string | null;
  refunded_at: string | null;
  refunded_by: number | null;
  cash_received_at: string | null;
  cash_received_by: number | null;
  late_change: LateChange | null;
  repeat_id: number | null;
  repeat_no_capacity: number;
  dispatch_round: number;
  dispatch_ended: string | null;
  reserve_round: number;
  preferred_cleaner_id: number | null;
  cleaner_lat: number | null;
  cleaner_lng: number | null;
  cleaner_position_at: number | null;
  eta_minutes: number | null;
  eta_distance_m: number | null;
  eta_source: EtaSource | null;
  eta_at: number | null;
  client_confirmation: ClientConfirmation | null;
  confirmation_due_at: number | null;
  dispute_text: string | null;
  dispute_at: string | null;
  resolution_outcome: DisputeOutcome | null;
  resolution_note: string | null;
  resolution_adjustment: string | null;
  resolved_by: number | null;
  resolved_at: string | null;
  promo_code: string | null;
  discount: number;
  original_total: number | null;
  settled_at: string | null;
  card_charged: number | null;
  partial_refunded_at: string | null;
};

/** The client moved or cancelled the order less than FREE_CANCEL_HOURS before the start. */
export type LateChange = 'moved' | 'cancelled';

/** The cleaner's answer to the job: asked when assigned, confirmed or declined by phone/SMS. */
export type Confirmation = JobConfirmation;

function toSummary(r: OrderRow): OrderSummary {
  return {
    id: r.id,
    status: r.status,
    address: r.address,
    scheduledAt: r.scheduled_at,
    district: r.district,
    city: r.city,
    hours: r.hours,
    total: r.total,
    createdAt: r.created_at,
  };
}

export function getRow(db: DB, id: number): OrderRow {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
  if (!row) throw new HttpError(404, 'not_found');
  return row;
}

/** The order, only if it belongs to the client; other people's orders look like they don't exist. */
export function getClientRow(db: DB, clientId: number, id: number): OrderRow {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  return r;
}

/**
 * Records an event: a status change, plus `kind`/`detail` when it was something else (rescheduled, a late
 * cancel, created by a repeat; see EventKind). `dispatcherId` is who made it in the panel (null: the client,
 * the CLI or the server).
 */
export function addEvent(
  db: DB,
  orderId: number,
  status: OrderStatus,
  {
    dispatcherId = null,
    kind = null,
    detail = null,
  }: { dispatcherId?: number | null; kind?: EventKind | null; detail?: string | null } = {},
) {
  db.prepare('INSERT INTO order_events (order_id, status, dispatcher_id, kind, detail) VALUES (?, ?, ?, ?, ?)').run(
    orderId,
    status,
    dispatcherId,
    kind,
    detail,
  );
}

/**
 * Cancels an order. A card payment already taken becomes `refund_due`, so the dispatcher sees it.
 * `late`: the client cancelled less than FREE_CANCEL_HOURS before the start (flagged for the dispatcher).
 * `dispatcherId`: who cancelled it in the panel. `expired`: the server cancelled it (see services/expiry.ts).
 */
export function markCancelled(
  db: DB,
  orderId: number,
  {
    late = false,
    dispatcherId = null,
    expired = null,
  }: { late?: boolean; dispatcherId?: number | null; expired?: 'unpaid' | 'no_cleaner' | null } = {},
) {
  db.transaction(() => {
    releasePromo(db, orderId); // before the update: it only gives back while no cleaner is assigned
    db.prepare(
      `UPDATE orders SET status = 'cancelled',
         payment_status = CASE WHEN payment_status = 'paid' THEN 'refund_due' ELSE payment_status END,
         late_change = CASE WHEN ? THEN 'cancelled' ELSE late_change END
       WHERE id = ?`,
    ).run(late ? 1 : 0, orderId);
    withdrawOffers(db, orderId);
    clearCleanerPosition(db, orderId);
    if (expired) addEvent(db, orderId, 'cancelled', { kind: 'expired', detail: expired });
    else addEvent(db, orderId, 'cancelled', { dispatcherId, kind: late ? 'late_cancel' : null });
  })();
}

/**
 * Refuses a start time that isn't one of the booking form's slots (TIME_SLOTS, Yerevan time), is too soon
 * (within MIN_LEAD_HOURS, or past), or is further ahead than orders may be booked.
 */
export function assertBookableTime(scheduledAt: string, now: Date) {
  const at = new Date(scheduledAt).getTime();
  if (Number.isNaN(at)) throw new HttpError(400, 'invalid_time');
  const local = new Date(at + YEREVAN_OFFSET_MS).toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ, Yerevan wall clock
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  // The booking form offers today and the next BOOKING_DAYS_AHEAD - 1 days (Yerevan), so the server accepts those.
  const tooFar = date > addDays(yerevanDateKey(now), BOOKING_DAYS_AHEAD - 1);
  if (Date.parse(slotToISO(date, time)) !== at || !TIME_SLOTS.includes(time) || tooFar || isTooSoon(date, time, now)) {
    throw new HttpError(400, 'invalid_time');
  }
}

/** The fields an order is made of, whether the client books it or a repeat creates it. */
export type NewOrder = Omit<CreateOrderBody, 'repeatEvery'>;

/** Inserts a new order waiting for a cleaner, with its first event. Call inside a transaction. */
export function insertOrder(
  db: DB,
  clientId: number,
  input: NewOrder,
  price: Price,
  {
    repeatId = null,
    noCapacity = false,
    note = null,
  }: { repeatId?: number | null; noCapacity?: boolean; note?: string | null } = {},
): number {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO orders (client_id, address, latitude, longitude, district, city, scheduled_at, apartment_size,
         area_m2, area_exact, hours, deep, windows, notes, base_price, deep_price, windows_price, weekend_surcharge, total, status,
         payment_method, payment_status, repeat_id, repeat_no_capacity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'searching', ?, ?, ?, ?)`,
    )
    .run(
      clientId,
      input.address,
      input.location?.lat ?? null,
      input.location?.lng ?? null,
      input.district,
      input.city || null,
      input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null,
      input.apartmentSize,
      input.areaM2 ?? null,
      input.areaExact === false ? 0 : 1,
      price.hours,
      input.deep ? 1 : 0,
      input.windows ? 1 : 0,
      input.notes,
      price.base,
      price.deep,
      price.windows,
      price.weekendSurcharge,
      price.total,
      input.paymentMethod,
      input.paymentMethod === 'card' ? 'pending' : 'not_required',
      repeatId,
      noCapacity ? 1 : 0,
    );
  const id = Number(lastInsertRowid);
  if (repeatId === null) addEvent(db, id, 'searching');
  else {
    // The detail is the repeat's id, then any note for the dispatcher: "12: Card payments are off…".
    const detail = note ? `${repeatId}: ${note}` : String(repeatId);
    addEvent(db, id, 'searching', { kind: noCapacity ? 'repeat_no_capacity' : 'repeat', detail });
  }
  return id;
}

/** Saves a repeat booking whose next cleaning is `everyDays` after this order's. Call inside a transaction. */
function insertRepeat(db: DB, clientId: number, input: NewOrder & { scheduledAt: string }, everyDays: RepeatEvery) {
  const nextAt = new Date(new Date(input.scheduledAt).getTime() + everyDays * 86_400_000).toISOString();
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO repeat_schedules (client_id, every_days, next_at, address, latitude, longitude, district, city,
         apartment_size, area_m2, area_exact, deep, windows, notes, payment_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      clientId,
      everyDays,
      nextAt,
      input.address,
      input.location?.lat ?? null,
      input.location?.lng ?? null,
      input.district,
      input.city || null,
      input.apartmentSize,
      input.areaM2 ?? null,
      input.areaExact === false ? 0 : 1,
      input.deep ? 1 : 0,
      input.windows ? 1 : 0,
      input.notes,
      input.paymentMethod,
    );
  return Number(lastInsertRowid);
}

export function createOrder(db: DB, clientId: number, input: CreateOrderBody, now = new Date()): number {
  if (input.scheduledAt) assertBookableTime(input.scheduledAt, now);
  // A repeat needs a time to repeat; "as soon as possible" has none.
  if (input.repeatEvery && !input.scheduledAt) throw new HttpError(400, 'repeat_needs_time');
  // The price is always computed here; the app's number is only an estimate.
  const price = calculatePrice({
    size: input.apartmentSize,
    areaM2: input.areaM2,
    addons: { deep: input.deep, windows: input.windows },
    scheduledAt: input.scheduledAt,
    now,
  });

  return db.transaction(() => {
    // The phone is saved to the account first: another account's number refuses the order (phone_taken).
    const contact = claimContactPhone(db, clientId, input.phone);
    const { open } = db
      .prepare(`SELECT COUNT(*) AS open FROM orders WHERE client_id = ? AND status NOT IN ${CLOSED}`)
      .get(clientId) as { open: number };
    if (open >= MAX_OPEN_ORDERS_PER_CLIENT) throw new HttpError(409, 'too_many_open_orders');
    const repeatId =
      input.repeatEvery && input.scheduledAt
        ? insertRepeat(db, clientId, { ...input, scheduledAt: input.scheduledAt }, input.repeatEvery)
        : null;
    const preferred = input.preferredCleanerId ?? null;
    if (preferred !== null) assertFavourite(db, clientId, preferred);
    const id = insertOrder(db, clientId, input, price);
    db.prepare('UPDATE orders SET contact_phone = ? WHERE id = ?').run(contact, id);
    if (preferred !== null) db.prepare('UPDATE orders SET preferred_cleaner_id = ? WHERE id = ?').run(preferred, id);
    if (input.promoCode) redeemPromo(db, clientId, id, input.promoCode, price.total, now);
    if (repeatId !== null) db.prepare('UPDATE orders SET repeat_id = ? WHERE id = ?').run(repeatId, id);
    return id;
  })();
}

/**
 * The client's orders, newest first. With `limit` a page: orders older than the cursor `before` (an order id; ids grow
 * with creation time), and `hasMore` says whether older ones remain. Without `limit` all of them (older app builds).
 */
export function listClientOrders(
  db: DB,
  clientId: number,
  { limit, before }: { limit?: number; before?: number } = {},
): { orders: OrderSummary[]; hasMore: boolean } {
  const rows = db
    .prepare('SELECT * FROM orders WHERE client_id = ? AND id < ? ORDER BY id DESC LIMIT ?')
    .all(clientId, before ?? Number.MAX_SAFE_INTEGER, limit === undefined ? -1 : limit + 1) as OrderRow[];
  const hasMore = limit !== undefined && rows.length > limit;
  return { orders: rows.slice(0, limit).map(toSummary), hasMore };
}

export type DispatchListOrder = OrderSummary & {
  clientName: string;
  clientPhone: string | null;
  cleanerId: number | null;
  cleanerName: string | null;
  confirmation: Confirmation | null;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  lateChange: LateChange | null;
  repeatId: number | null;
  repeatNoCapacity: boolean;
  /** Automatic offers ran out (searching orders only): nobody free within 25 km took it. */
  dispatchEnded: string | null;
  /** The assigned cleaner said she can't come and the order has no new cleaner yet. */
  cleanerCancelled: boolean;
  /** Waiting for a cleaner with no map pin (cash, or card already paid): automatic offers can't start. */
  noPin: boolean;
};

/** What the dispatcher's order list can be narrowed to. Dates are Yerevan days (inclusive) of the job's time. */
export type OrderFilters = {
  /** `open`: not done or cancelled. Default: all. */
  status?: OrderStatus | 'open' | 'all';
  from?: string;
  to?: string;
  district?: District;
  /** A cleaner's id, or `none` for orders without one. */
  cleaner?: number | 'none';
  /** Part of the address, or of the client's or cleaner's phone (any spacing, 0… or +374…). */
  q?: string;
  limit?: number;
};

/** When the job is: its scheduled time, or when it was ordered for "as soon as possible". */
export const JOB_TIME = 'COALESCE(orders.scheduled_at, orders.created_at)';

/** The first instant of a Yerevan day, in the stored form (UTC ISO), so it compares with stored times. */
export const dayStartISO = (dateKey: string) => new Date(slotToISO(dateKey, '00:00')).toISOString();

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/**
 * Orders for the dispatcher. Open orders come soonest first, so the next job is on top; anything else newest first.
 */
export function searchOrders(db: DB, f: OrderFilters = {}): DispatchListOrder[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql);
    params.push(...values);
  };
  if (f.status === 'open') add(`orders.status NOT IN ${CLOSED}`);
  else if (f.status && f.status !== 'all') add('orders.status = ?', f.status);
  if (f.from) add(`${JOB_TIME} >= ?`, dayStartISO(f.from));
  if (f.to) add(`${JOB_TIME} < ?`, dayStartISO(addDays(f.to, 1)));
  if (f.district) add('orders.district = ?', f.district);
  if (f.cleaner === 'none') add('orders.cleaner_id IS NULL');
  else if (f.cleaner) add('orders.cleaner_id = ?', f.cleaner);
  const q = f.q?.trim();
  if (q) {
    const terms = ["orders.address LIKE ? ESCAPE '\\'"];
    const values = [`%${likeEscape(q)}%`];
    // Phones are stored as +374XXXXXXXX; people type 091 23 45 67 or 374….
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3) {
      const national = `%${digits.startsWith('0') ? `374${digits.slice(1)}` : digits}%`;
      terms.push("REPLACE(COALESCE(orders.contact_phone, users.phone, ''), '+', '') LIKE ?", "REPLACE(COALESCE(cleaners.phone, ''), '+', '') LIKE ?");
      values.push(national, national);
    }
    add(`(${terms.join(' OR ')})`, ...values);
  }
  const order = f.status === 'open' ? `ORDER BY ${JOB_TIME}` : 'ORDER BY orders.id DESC';
  const rows = db
    .prepare(
      `SELECT orders.*, users.name AS client_name, COALESCE(orders.contact_phone, users.phone) AS client_phone, cleaners.name AS cleaner_name,
         EXISTS (SELECT 1 FROM order_events WHERE order_id = orders.id AND kind = 'cleaner_declined') AS cleaner_declined
       FROM orders
       JOIN users ON users.id = orders.client_id
       LEFT JOIN cleaners ON cleaners.id = orders.cleaner_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${order}
       ${f.limit ? `LIMIT ${Math.floor(f.limit)}` : ''}`,
    )
    .all(...params) as (OrderRow & { client_name: string; client_phone: string | null; cleaner_name: string | null; cleaner_declined: number })[];
  return rows.map((r) => ({
    ...toSummary(r),
    clientName: r.client_name,
    clientPhone: r.client_phone,
    cleanerId: r.cleaner_id,
    cleanerName: r.cleaner_name,
    confirmation: r.cleaner_confirmation,
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    lateChange: r.late_change,
    repeatId: r.repeat_id,
    repeatNoCapacity: r.repeat_no_capacity === 1,
    dispatchEnded: r.status === 'searching' ? r.dispatch_ended : null,
    cleanerCancelled: r.status === 'searching' && r.cleaner_declined === 1,
    noPin:
      r.status === 'searching' &&
      (r.latitude === null || r.longitude === null) &&
      (r.payment_method === 'cash' || r.payment_status === 'paid'),
  }));
}

/**
 * Orders that need a dispatcher: the automatic offers gave up, the assigned cleaner said she can't come and
 * nobody has taken it since, or there is no map pin so offers never start. Oldest first.
 */
export function ordersNeedingManualAssignment(db: DB): DispatchListOrder[] {
  return searchOrders(db, { status: 'searching' })
    .filter((o) => o.dispatchEnded !== null || o.cleanerCancelled || o.noPin)
    .sort((a, b) => a.id - b.id);
}

export function listAllOrders(db: DB, { openOnly = false } = {}): DispatchListOrder[] {
  return searchOrders(db, { status: openOnly ? 'open' : 'all' });
}

/** How a photo's address is written in an order: `(row id, storage key) => address`. */
export type PhotoUrl = (id: number, key: string) => string;
/** Opened with the client's sign-in; the routes hand out signed addresses instead (see services/photos.ts). */
const clientPhotoPath: PhotoUrl = (id) => `/photos/${id}`;
const panelPhotoPath: PhotoUrl = (id) => `/admin/photos/${id}`;
const clientWorkPath: PhotoUrl = (id) => `/photos/work/${id}`;
const panelWorkPath: PhotoUrl = (id) => `/admin/photos/work/${id}`;

/** Returns the order only if it belongs to the client; other people's orders look like they don't exist. */
export function getClientOrder(
  db: DB,
  clientId: number,
  id: number,
  photoUrl = clientPhotoPath,
  workUrl = clientWorkPath,
): OrderDetail {
  return toDetail(db, getClientRow(db, clientId, id), photoUrl, workUrl);
}

export type DispatchOrder = Omit<OrderDetail, 'events'> & {
  clientName: string;
  clientPhone: string | null;
  confirmation: Confirmation | null;
  reminderSentAt: string | null;
  /** `by`: the dispatcher who made the change in the panel. */
  events: (OrderEvent & { by: string | null })[];
  refundedAt: string | null;
  refundedBy: string | null;
  cashReceivedAt: string | null;
  cashReceivedBy: string | null;
  lateChange: LateChange | null;
  repeatNoCapacity: boolean;
  /** Automatic offers: how many times they were started (0: never), and when the last round found nobody. */
  dispatchRound: number;
  dispatchEnded: string | null;
  /** The favourite the client asked for: her name, offered the job first. */
  preferredCleaner: string | null;
  /** The dispatcher's decision on the client's report (the client sees only the note). */
  resolution: {
    outcome: DisputeOutcome;
    note: string;
    adjustment: string | null;
    by: string | null;
    at: string | null;
  } | null;
};

const dispatcherName = (db: DB, id: number | null) =>
  id === null
    ? null
    : ((db.prepare('SELECT username FROM dispatchers WHERE id = ?').get(id) as { username: string } | undefined)
        ?.username ?? null);

/** Any order, with the client's contact details, for the dispatcher. */
export function getDispatchOrder(db: DB, id: number): DispatchOrder {
  const r = getRow(db, id);
  const client = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(r.client_id) as {
    name: string;
    phone: string | null;
  };
  return {
    ...toDetail(db, r, panelPhotoPath, panelWorkPath),
    clientName: client.name,
    clientPhone: r.contact_phone ?? client.phone,
    confirmation: r.cleaner_confirmation,
    reminderSentAt: r.reminder_sent_at,
    events: db
      .prepare(
        `SELECT order_events.status, order_events.at, order_events.kind, order_events.detail,
           dispatchers.username AS by FROM order_events
         LEFT JOIN dispatchers ON dispatchers.id = order_events.dispatcher_id
         WHERE order_id = ? ORDER BY order_events.id`,
      )
      .all(id) as DispatchOrder['events'],
    refundedAt: r.refunded_at,
    refundedBy: dispatcherName(db, r.refunded_by),
    cashReceivedAt: r.cash_received_at,
    cashReceivedBy: dispatcherName(db, r.cash_received_by),
    lateChange: r.late_change,
    repeatNoCapacity: r.repeat_no_capacity === 1,
    dispatchRound: r.dispatch_round,
    dispatchEnded: r.dispatch_ended,
    preferredCleaner: r.preferred_cleaner_id
      ? ((db.prepare('SELECT name FROM cleaners WHERE id = ?').get(r.preferred_cleaner_id) as { name: string }).name)
      : null,
    resolution: r.resolution_outcome
      ? {
          outcome: r.resolution_outcome,
          note: r.resolution_note ?? '',
          adjustment: r.resolution_adjustment,
          by: dispatcherName(db, r.resolved_by),
          at: r.resolved_at,
        }
      : null,
  };
}

/** The cleaner's before/after photos of a done job, and the client's photos with the report. */
function workPhotosOf(db: DB, orderId: number, workUrl: PhotoUrl) {
  const rows = db
    .prepare('SELECT id, kind, storage_key FROM order_work_photos WHERE order_id = ? ORDER BY id')
    .all(orderId) as { id: number; kind: 'before' | 'after' | 'dispute'; storage_key: string }[];
  const urls = (kind: string) => rows.filter((p) => p.kind === kind).map((p) => workUrl(p.id, p.storage_key));
  return { workPhotos: { before: urls('before'), after: urls('after') }, disputePhotos: urls('dispute') };
}

/** The client's card of her cleaner. Only these fields leave the server: no last-name split, home pin or documents. */
function orderCleaner(db: DB, id: number): OrderCleaner {
  const c = db
    .prepare('SELECT id, name, phone, rating, about, status, decided_at FROM cleaners WHERE id = ?')
    .get(id) as Cleaner & { about: string; status: string; decided_at: string | null };
  const has = (kind: string) =>
    db.prepare('SELECT 1 FROM cleaner_documents WHERE cleaner_id = ? AND kind = ?').get(id, kind) !== undefined;
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE cleaner_id = ? AND status = 'done'").get(id) as {
    n: number;
  };
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    rating: c.rating,
    verified: c.status === 'approved' && has('selfie') && has('id_front'),
    jobsDone: n,
    since: c.decided_at ? yerevanDateKey(new Date(c.decided_at)).slice(0, 7) : null,
    about: shownAbout(c.about),
  };
}

/** The short bio for the client: trimmed, cut at ABOUT_SHOWN characters (whole words when it can, then an ellipsis). */
export function shownAbout(about: string): string {
  const text = about.trim();
  if (text.length <= ABOUT_SHOWN) return text;
  const cut = text.slice(0, ABOUT_SHOWN - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > ABOUT_SHOWN / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const CLEANER_KINDS: EventKind[] = ['by_cleaner', 'offer_accepted', 'cleaner_declined'];
const SYSTEM_KINDS: EventKind[] = ['expired', 'auto_confirmed', 'repeat', 'repeat_no_capacity'];
const CLIENT_KINDS: EventKind[] = ['rescheduled', 'late_cancel', 'confirmed', 'disputed', 'edited'];

/**
 * Who made an event, for the client's order history. The events table keeps only the dispatcher's id, so the rest
 * follows from what happened: the cleaner's own steps, the server's (expiry, auto-confirm, repeats), the client's
 * (booking, cancelling, moving, editing, checking the result). A plain status change nobody claimed came from the
 * dispatch CLI or the server.
 */
export function eventActor(e: Pick<OrderEvent, 'status' | 'kind'>, dispatcherId: number | null): EventActor {
  if (dispatcherId !== null || e.kind === 'dispute_resolved') return 'team';
  if (e.kind && CLEANER_KINDS.includes(e.kind)) return 'cleaner';
  if (e.kind && SYSTEM_KINDS.includes(e.kind)) return 'system';
  if (e.kind && CLIENT_KINDS.includes(e.kind)) return 'client';
  return e.status === 'searching' || e.status === 'cancelled' ? 'client' : 'system';
}

function toDetail(db: DB, r: OrderRow, photoUrl: PhotoUrl, workUrl: PhotoUrl): OrderDetail {
  const id = r.id;
  const cleaner = r.cleaner_id ? orderCleaner(db, r.cleaner_id) : null;
  const events = (
    db
      .prepare('SELECT status, at, kind, detail, dispatcher_id FROM order_events WHERE order_id = ? ORDER BY id')
      .all(id) as (OrderEvent & { dispatcher_id: number | null })[]
  ).map(({ dispatcher_id, ...e }) => ({ ...e, actor: eventActor(e, dispatcher_id) }));
  const photos = (
    db.prepare('SELECT id, storage_key FROM order_photos WHERE order_id = ? ORDER BY id').all(id) as {
      id: number;
      storage_key: string;
    }[]
  ).map((p) => photoUrl(p.id, p.storage_key));
  const { workPhotos, disputePhotos } = workPhotosOf(db, id, workUrl);
  const money = { method: r.payment_method, total: r.total, cardCharged: r.card_charged };
  return {
    ...toSummary(r),
    extraCash: r.payment_method === 'card' ? cashToCollect(money) : 0,
    refundOwed: refundOwed(money),
    partialRefundedAt: r.partial_refunded_at,
    apartmentSize: r.apartment_size,
    areaM2: r.area_m2,
    areaExact: r.area_exact === 1,
    deep: r.deep === 1,
    windows: r.windows === 1,
    notes: r.notes,
    location: r.latitude !== null && r.longitude !== null ? { lat: r.latitude, lng: r.longitude } : null,
    basePrice: r.base_price,
    deepPrice: r.deep_price,
    windowsPrice: r.windows_price,
    weekendSurcharge: r.weekend_surcharge,
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    cleaner,
    events,
    photos,
    rating: r.rating,
    ratingComment: r.rating_comment,
    promo: r.promo_code ? { code: r.promo_code, discount: r.discount, originalTotal: r.original_total ?? r.total } : null,
    repeat: r.repeat_id === null ? null : getRepeat(db, r.repeat_id),
    cleanerOnTheWay: onTheWay(r),
    cleanerEstimate: estimate(db, r),
    eta: storedEta(r),
    searchingManually: r.status === 'searching' && r.dispatch_ended !== null,
    fromReserve: fromReserve(db, r),
    preferredCleanerId: r.preferred_cleaner_id,
    clientConfirmation: r.client_confirmation,
    confirmationDueAt: r.confirmation_due_at ? new Date(r.confirmation_due_at).toISOString() : null,
    workPhotos,
    dispute: r.dispute_text
      ? {
          text: r.dispute_text,
          photos: disputePhotos,
          at: r.dispute_at ?? '',
          outcome: r.resolution_outcome,
          note: r.resolution_note,
        }
      : null,
  };
}

/** Where the cleaner last was, while she is on her way. Kept (flagged `stale`) after her phone stops reporting. */
function onTheWay(r: OrderRow, now = Date.now()): CleanerOnTheWay | null {
  if (r.status !== 'on_the_way' || r.cleaner_lat === null || r.cleaner_lng === null || !r.cleaner_position_at) {
    return null;
  }
  const location = { lat: r.cleaner_lat, lng: r.cleaner_lng };
  const km = r.latitude !== null && r.longitude !== null ? distanceKm(location, { lat: r.latitude, lng: r.longitude }) : null;
  const at = new Date(r.cleaner_position_at).toISOString();
  return {
    location,
    updatedAt: at,
    positionAt: at,
    stale: now - r.cleaner_position_at > POSITION_FRESH_MINUTES * 60_000,
    distanceKm: km === null ? null : Math.round(km * 10) / 10,
    etaMinutes: km === null ? null : etaMinutes(km),
  };
}

/** The arrival time computed when she set off and every 5 minutes after (see services/routing.ts). */
function storedEta(r: OrderRow): OrderEta | null {
  if (r.status !== 'on_the_way' || r.eta_minutes === null || r.eta_source === null || !r.eta_at) return null;
  return {
    minutes: r.eta_minutes,
    distanceM: r.eta_distance_m,
    source: r.eta_source,
    updatedAt: new Date(r.eta_at).toISOString(),
  };
}

/** On the way but her phone never reported: a guess from her home pin, else the booked time. */
function estimate(db: DB, r: OrderRow): CleanerEstimate | null {
  if (r.status !== 'on_the_way' || r.cleaner_position_at || !r.cleaner_id) return null;
  const home = db.prepare('SELECT home_lat, home_lng FROM cleaners WHERE id = ?').get(r.cleaner_id) as
    | { home_lat: number | null; home_lng: number | null }
    | undefined;
  if (home && home.home_lat !== null && home.home_lng !== null && r.latitude !== null && r.longitude !== null) {
    const km = distanceKm({ lat: home.home_lat, lng: home.home_lng }, { lat: r.latitude, lng: r.longitude });
    // The client sees roughly where she lives, not the exact pin.
    const round = (n: number) => Math.round(n * 100) / 100;
    return {
      basis: 'home',
      start: { lat: round(home.home_lat), lng: round(home.home_lng) },
      distanceKm: Math.round(km * 10) / 10,
      etaMinutes: etaMinutes(km),
      expectedAt: r.scheduled_at,
    };
  }
  return {
    basis: r.scheduled_at ? 'schedule' : 'none',
    start: null,
    distanceKm: null,
    etaMinutes: null,
    expectedAt: r.scheduled_at,
  };
}

/** Forgets where the cleaner was: only kept while she is on her way to this order. Call inside a transaction. */
export function clearCleanerPosition(db: DB, orderId: number) {
  db.prepare(
    `UPDATE orders SET cleaner_lat = NULL, cleaner_lng = NULL, cleaner_position_at = NULL, eta_minutes = NULL,
       eta_distance_m = NULL, eta_source = NULL, eta_at = NULL, eta_origin = NULL, eta_origin_lat = NULL,
       eta_origin_lng = NULL WHERE id = ?`,
  ).run(orderId);
}

type RepeatRow = { id: number; every_days: RepeatEvery; next_at: string; active: number };

function getRepeat(db: DB, id: number): Repeat | null {
  const r = db.prepare('SELECT id, every_days, next_at, active FROM repeat_schedules WHERE id = ?').get(id) as
    | RepeatRow
    | undefined;
  return r ? { id: r.id, everyDays: r.every_days, nextAt: r.next_at, active: r.active === 1 } : null;
}

/** Refuses a photo for someone else's order, a closed order or one that already has the most photos. */
export function assertCanAddPhoto(db: DB, clientId: number, orderId: number) {
  const r = getRow(db, orderId);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  // Photos belong to a new order; otherwise cancel-and-reorder would bypass the open-order limit for uploads.
  if (r.status === 'done' || r.status === 'cancelled') throw new HttpError(409, 'order_closed');
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM order_photos WHERE order_id = ?').get(orderId) as { n: number };
  if (n >= MAX_PHOTOS_PER_ORDER) throw new HttpError(400, 'too_many_photos');
}

/** Records a stored photo (checked again, in case another upload finished meanwhile). Returns the row id. */
export function addPhoto(db: DB, clientId: number, orderId: number, storageKey: string): number {
  return db.transaction(() => {
    assertCanAddPhoto(db, clientId, orderId);
    return Number(
      db.prepare('INSERT INTO order_photos (order_id, storage_key) VALUES (?, ?)').run(orderId, storageKey)
        .lastInsertRowid,
    );
  })();
}

/** Cancelling is allowed until a cleaner is on the way; late cancellations are flagged (see shared/policy.ts). */
export function cancelOrder(db: DB, clientId: number, id: number, now = new Date()) {
  const r = getClientRow(db, clientId, id);
  if (!CANCELLABLE.includes(r.status)) throw new HttpError(409, 'invalid_transition');
  db.transaction(() => {
    markCancelled(db, id, { late: isLateChange({ scheduledAt: r.scheduled_at, status: r.status }, now) });
    if (r.repeat_id !== null) stopUnstartedRepeat(db, r.repeat_id, id, now);
  })();
  if (r.cleaner_id !== null) notifyCleaner(db, r.cleaner_id, id, 'job_cancelled');
}

/**
 * Cancelling the booking that started a repeat, before the repeat created any cleaning, ends the repeat: the client
 * cancelled the whole thing, and would otherwise find weekly orders appearing that she never asked for.
 * (The app could also offer "stop repeat" through the order's `repeat`; the server does it by itself.)
 */
function stopUnstartedRepeat(db: DB, repeatId: number, cancelledId: number, now: Date) {
  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM orders WHERE repeat_id = ? AND id != ?')
    .get(repeatId, cancelledId) as { n: number };
  if (n > 0) return;
  db.prepare('UPDATE repeat_schedules SET active = 0, stopped_at = ? WHERE id = ? AND active = 1').run(
    now.toISOString(),
    repeatId,
  );
}

export function rateOrder(db: DB, clientId: number, id: number, stars: number, comment: string | null) {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  if (r.status !== 'done') throw new HttpError(409, 'not_done');
  if (r.rating !== null) throw new HttpError(409, 'already_rated');
  db.transaction(() => {
    db.prepare('UPDATE orders SET rating = ?, rating_comment = ? WHERE id = ?').run(stars, comment, id);
    if (r.cleaner_id) {
      // Cleaner rating = average of all their rated orders.
      db.prepare(
        `UPDATE cleaners SET rating = (SELECT ROUND(AVG(rating), 1) FROM orders WHERE cleaner_id = ? AND rating IS NOT NULL)
         WHERE id = ?`,
      ).run(r.cleaner_id, r.cleaner_id);
    }
  })();
  touchReliability(db, r.cleaner_id);
}

// ---- Dispatcher actions ----

function assertTransition(r: OrderRow, to: OrderStatus) {
  if (!ALLOWED_TRANSITIONS[r.status].includes(to)) throw new HttpError(409, 'invalid_transition');
}

/** A card order is only served once paid: `card_unpaid` otherwise. */
function assertPaid(r: OrderRow) {
  if (r.payment_method === 'card' && r.payment_status !== 'paid') throw new HttpError(409, 'card_unpaid');
}

/** Takes back offers still waiting for an answer (the order was assigned, cancelled or moved). */
export function withdrawOffers(db: DB, orderId: number) {
  db.prepare("UPDATE job_offers SET status = 'withdrawn' WHERE order_id = ? AND status = 'pending'").run(orderId);
}

/**
 * Gives the order to a cleaner (the dispatcher, or `viaOffer` when she accepted an automatic offer: then the
 * history says so with the distance, and she isn't sent a "new job" push about what she just took).
 */
export function assignCleaner(
  db: DB,
  orderId: number,
  cleanerId: number,
  dispatcherId: number | null = null,
  viaOffer: { distanceKm: number } | null = null,
) {
  const r = getRow(db, orderId);
  assertTransition(r, 'assigned');
  assertPaid(r);
  const cleaner = db.prepare('SELECT active FROM cleaners WHERE id = ?').get(cleanerId) as
    { active: number } | undefined;
  if (!cleaner || !cleaner.active) throw new HttpError(400, 'invalid_cleaner');
  db.transaction(() => {
    db.prepare(
      "UPDATE orders SET status = 'assigned', cleaner_id = ?, cleaner_confirmation = ?, reminder_sent_at = NULL WHERE id = ?",
    ).run(cleanerId, viaOffer ? 'confirmed' : 'pending', orderId);
    withdrawOffers(db, orderId);
    clearCleanerPosition(db, orderId);
    addEvent(
      db,
      orderId,
      'assigned',
      viaOffer ? { kind: 'offer_accepted', detail: viaOffer.distanceKm.toFixed(1) } : { dispatcherId },
    );
  })();
  notifyOrder(db, orderId, 'assigned', { skipCleaner: viaOffer !== null });
  if (r.cleaner_id !== null && r.cleaner_id !== cleanerId) notifyCleaner(db, r.cleaner_id, orderId, 'job_removed');
}

/**
 * Moves an order along the flow (dispatcher). Assigning goes through assignCleaner; the client cancels through
 * cancelOrder. The client gets a push notification, including when the dispatcher cancels.
 */
export function setStatus(
  db: DB,
  orderId: number,
  to: Exclude<OrderStatus, 'assigned' | 'searching'>,
  dispatcherId: number | null = null,
  kind: EventKind | null = null,
) {
  const r = getRow(db, orderId);
  assertTransition(r, to);
  if (to === 'done') assertPaid(r);
  if (to === 'cancelled') {
    markCancelled(db, orderId, { dispatcherId });
  } else {
    db.transaction(() => {
      db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(to, orderId);
      // A finished job waits for the client's check; after CONFIRMATION_HOURS the scheduler confirms it.
      if (to === 'done') {
        db.prepare("UPDATE orders SET client_confirmation = 'pending', confirmation_due_at = ? WHERE id = ?").run(
          Date.now() + CONFIRMATION_HOURS * 3_600_000,
          orderId,
        );
      }
      if (to !== 'on_the_way') clearCleanerPosition(db, orderId);
      addEvent(db, orderId, to, { dispatcherId, kind });
    })();
  }
  if (to === 'done' || to === 'cancelled') touchReliability(db, r.cleaner_id);
  notifyOrder(db, orderId, to);
  if (to === 'on_the_way') startEta(db, orderId);
}

/**
 * The dispatcher takes an "on the way" back to assigned (a mis-tap, or she hasn't actually left): the cleaner stays,
 * her position is forgotten, and the history says so. The client is told by push that she hasn't left yet (the
 * earlier "on the way" would otherwise stand). Cleaners are told by push where they use the app, as in the other
 * flows; an SMS-only cleaner is not texted by any flow here, the dispatcher phones her.
 */
export function revertToAssigned(db: DB, orderId: number, dispatcherId: number | null = null) {
  const r = getRow(db, orderId);
  if (r.status !== 'on_the_way') throw new HttpError(409, 'invalid_transition');
  db.transaction(() => {
    db.prepare("UPDATE orders SET status = 'assigned' WHERE id = ?").run(orderId);
    clearCleanerPosition(db, orderId);
    addEvent(db, orderId, 'assigned', { dispatcherId });
  })();
  notifyOrder(db, orderId, 'not_left_yet');
}

/** The dispatcher has sent a cancelled order's card payment back: `refund_due` becomes `refunded`. */
export function markRefunded(db: DB, orderId: number, dispatcherId: number) {
  getRow(db, orderId);
  const { changes } = db
    .prepare(
      `UPDATE orders SET payment_status = 'refunded', refunded_by = ?,
         refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND payment_status = 'refund_due'`,
    )
    .run(dispatcherId, orderId);
  if (!changes) throw new HttpError(409, 'not_refund_due');
  // Money sent back after the cleaner was credited comes off her balance (nothing was posted before settlement).
  reverseSettlement(db, orderId, dispatcherId);
}

export type { WeekSchedule };

export type CleanerProfile = Cleaner & {
  active: boolean;
  /** Her own switch in the app: off, she isn't counted for new bookings. */
  onDuty: boolean;
  status: CleanerStatus;
  districts: District[];
  schedule: WeekSchedule;
  /** What she wrote when applying in the app. */
  about: string;
  appliedAt: string | null;
  /** The app account she signs in with; null for cleaners added in the panel. */
  userId: number | null;
  /** With the app: the times she said she is free, [start, end) in ms, by start. Unused without the app. */
  periods: [number, number][];
  /** Her home pin (set in the app): where automatic offers measure the distance from. */
  home: CleanerHome | null;
  /** Verification photos she uploaded (see cleaner_documents) and the kit items she ticked. */
  documents: CleanerDocument[];
  kitItems: KitItem[];
  /** How her selfie was taken (see shared/guided.ts); null without a selfie. */
  selfieGuide: PhotoGuide | null;
  /** When the application was approved or rejected. */
  decidedAt: string | null;
  /** The stored reliability score 0-100 and the jobs it was counted from (services/reliability.ts). */
  reliabilityScore: number;
  reliabilityJobs: number;
  /** Also offered the job, however far away, when nobody is found near the client (services/dispatch.ts). */
  reserve: boolean;
};

type CleanerRow = Cleaner & {
  active: number;
  on_duty: number;
  status: CleanerStatus;
  districts: string;
  schedule: string;
  about: string;
  applied_at: string | null;
  user_id: number | null;
  home_lat: number | null;
  home_lng: number | null;
  home_address: string;
  kit_items: string;
  decided_at: string | null;
  reliability_score: number;
  reliability_jobs: number;
  reserve: number;
};

function toProfile(
  r: CleanerRow,
  periods: [number, number][] = [],
  documents: CleanerDocument[] = [],
  selfieGuide: PhotoGuide | null = null,
): CleanerProfile {
  const districts = (JSON.parse(r.districts) as unknown[]).filter(isDistrict);
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    rating: r.rating,
    active: r.active === 1,
    onDuty: r.on_duty === 1,
    status: r.status,
    districts,
    schedule: JSON.parse(r.schedule) as WeekSchedule,
    about: r.about,
    appliedAt: r.applied_at,
    userId: r.user_id,
    periods,
    home:
      r.home_lat !== null && r.home_lng !== null
        ? { location: { lat: r.home_lat, lng: r.home_lng }, address: r.home_address }
        : null,
    documents,
    kitItems: (JSON.parse(r.kit_items) as unknown[]).filter(isKitItem),
    selfieGuide,
    decidedAt: r.decided_at,
    reliabilityScore: r.reliability_score,
    reliabilityJobs: r.reliability_jobs,
    reserve: r.reserve === 1,
  };
}

/**
 * Free periods of the given cleaners (all, if none given), by cleaner, each list by start time. Periods that ended
 * more than a day ago are left out: nothing can be booked in them any more.
 */
function periodsOf(db: DB, cleanerIds?: number[]): Map<number, [number, number][]> {
  const since = Date.now() - 86_400_000;
  const rows = (
    cleanerIds
      ? db
          .prepare(
            `SELECT cleaner_id, start_at, end_at FROM cleaner_periods
             WHERE end_at > ? AND cleaner_id IN (${cleanerIds.map(() => '?').join(', ')}) ORDER BY start_at`,
          )
          .all(since, ...cleanerIds)
      : db
          .prepare('SELECT cleaner_id, start_at, end_at FROM cleaner_periods WHERE end_at > ? ORDER BY start_at')
          .all(since)
  ) as { cleaner_id: number; start_at: number; end_at: number }[];
  const map = new Map<number, [number, number][]>();
  for (const r of rows) {
    const list = map.get(r.cleaner_id) ?? [];
    list.push([r.start_at, r.end_at]);
    map.set(r.cleaner_id, list);
  }
  return map;
}

const withPeriods = (db: DB, rows: CleanerRow[]): CleanerProfile[] => {
  if (rows.length === 0) return [];
  const periods = periodsOf(db, rows.length > 50 ? undefined : rows.map((r) => r.id));
  const documents = new Map<number, CleanerDocument[]>();
  for (const d of db.prepare('SELECT cleaner_id, kind FROM cleaner_documents ORDER BY kind').all() as {
    cleaner_id: number;
    kind: CleanerDocument;
  }[]) {
    documents.set(d.cleaner_id, [...(documents.get(d.cleaner_id) ?? []), d.kind]);
  }
  const guides = new Map<number, PhotoGuide>();
  for (const g of db
    .prepare("SELECT cleaner_id, guided, guided_steps, guided_note FROM cleaner_documents WHERE kind = 'selfie'")
    .all() as { cleaner_id: number; guided: number; guided_steps: string; guided_note: string }[]) {
    guides.set(g.cleaner_id, parseGuide({ guided: String(g.guided), steps: g.guided_steps, note: g.guided_note }));
  }
  return rows.map((r) => toProfile(r, periods.get(r.id), documents.get(r.id), guides.get(r.id)));
};

/** The office's cleaners (approved); applications waiting or rejected are not among them. */
/** The reserve round is running for the searching order, or a reserve cleaner has it. */
function fromReserve(db: DB, r: OrderRow): boolean {
  if (r.reserve_round !== 1 || r.status === 'cancelled') return false;
  if (r.status === 'searching') return r.dispatch_ended === null;
  const c = db.prepare('SELECT reserve FROM cleaners WHERE id = ?').get(r.cleaner_id) as { reserve: number } | undefined;
  return c?.reserve === 1;
}

export function listCleaners(db: DB): CleanerProfile[] {
  return withPeriods(db, db.prepare("SELECT * FROM cleaners WHERE status = 'approved' ORDER BY id").all() as CleanerRow[]);
}

/** Applications from the app waiting for a dispatcher, oldest first. */
export function listApplications(db: DB): CleanerProfile[] {
  return withPeriods(
    db,
    db.prepare("SELECT * FROM cleaners WHERE status = 'pending' AND submitted_at IS NOT NULL ORDER BY submitted_at, id").all() as CleanerRow[],
  );
}

/** Throws `invalid_schedule` unless every day is 0–6 with whole hours from < to within 0–24. */
export function checkSchedule(schedule: WeekSchedule) {
  for (const [day, hours] of Object.entries(schedule)) {
    const [from = -1, to = -1] = hours ?? [];
    const valid = /^[0-6]$/.test(day) && Number.isInteger(from) && Number.isInteger(to);
    if (!valid || from < 0 || to > 24 || from >= to) throw new HttpError(400, 'invalid_schedule');
  }
}

export function getCleaner(db: DB, id: number): CleanerProfile {
  const r = db.prepare('SELECT * FROM cleaners WHERE id = ?').get(id) as CleanerRow | undefined;
  if (!r) throw new HttpError(404, 'not_found');
  return withPeriods(db, [r])[0];
}

export function updateCleaner(
  db: DB,
  id: number,
  p: { name: string; phone: string; districts: District[]; schedule: WeekSchedule; reserve?: boolean },
) {
  checkSchedule(p.schedule);
  const { changes } = db
    .prepare('UPDATE cleaners SET name = ?, phone = ?, districts = ?, schedule = ?, reserve = COALESCE(?, reserve) WHERE id = ?')
    .run(p.name, p.phone, JSON.stringify(p.districts), JSON.stringify(p.schedule), p.reserve === undefined ? null : p.reserve ? 1 : 0, id);
  if (!changes) throw new HttpError(404, 'not_found');
}

export function addCleaner(db: DB, name: string, phone: string): number {
  return Number(db.prepare('INSERT INTO cleaners (name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid);
}

export function setCleanerActive(db: DB, id: number, active: boolean) {
  // Applicants are taken on by approving them (services/cleanerSelf.ts), not by switching them on here.
  const { changes } = db
    .prepare("UPDATE cleaners SET active = ? WHERE id = ? AND status = 'approved'")
    .run(active ? 1 : 0, id);
  if (!changes) throw new HttpError(404, 'not_found');
}

/** When the job starts and ends. "As soon as possible" orders start when they were created. */
export function jobWindow(r: Pick<OrderRow, 'scheduled_at' | 'created_at' | 'hours'>): [number, number] {
  const start = new Date(r.scheduled_at ?? r.created_at).getTime();
  return [start, start + r.hours * 3_600_000];
}

/**
 * Whether the job fits the cleaner's free time. With the app, only inside a period she added (none = never);
 * otherwise her weekly hours (null when none are set: she works any time).
 */
export function fitsHours(
  c: Pick<CleanerProfile, 'userId' | 'schedule' | 'periods'>,
  start: number,
  end: number,
): boolean | null {
  if (c.userId !== null) return c.periods.some(([s, e]) => s <= start && end <= e);
  return fitsSchedule(c.schedule, start, end);
}

/** Whether the job fits the cleaner's weekly hours that day; null if the cleaner has no hours set. */
export function fitsSchedule(schedule: WeekSchedule, start: number, end: number): boolean | null {
  if (Object.keys(schedule).length === 0) return null;
  const local = new Date(start + YEREVAN_OFFSET_MS);
  const hours = schedule[local.getUTCDay()];
  if (!hours) return false;
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - YEREVAN_OFFSET_MS;
  return start >= dayStart + hours[0] * 3_600_000 && end <= dayStart + hours[1] * 3_600_000;
}

export type CleanerOption = Cleaner & {
  /** The cleaner's other open orders overlapping this one. */
  conflicts: number[];
  /** Works in the order's district; null when either side has no district set. */
  inDistrict: boolean | null;
  /** The job fits the cleaner's free time (her periods, or weekly hours); null when no hours are set. */
  fitsHours: boolean | null;
  /** She has switched herself off duty in the app (not taking new jobs). */
  offDuty: boolean;
};

/**
 * Active cleaners for an order, best first: free at that time, then working in that district and at those
 * hours, then by rating.
 */
export function cleanerOptions(db: DB, orderId: number): CleanerOption[] {
  const order = getRow(db, orderId);
  const [start, end] = jobWindow(order);
  const busy = db
    .prepare(
      `SELECT id, cleaner_id, scheduled_at, created_at, hours FROM orders
       WHERE cleaner_id IS NOT NULL AND id != ? AND status IN ('assigned', 'on_the_way', 'in_progress')`,
    )
    .all(orderId) as (Pick<OrderRow, 'id' | 'scheduled_at' | 'created_at' | 'hours'> & { cleaner_id: number })[];
  const mismatches = (c: CleanerOption) =>
    Number(c.inDistrict === false) + Number(c.fitsHours === false) + Number(c.offDuty);
  return listCleaners(db)
    .filter((c) => c.active)
    .map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      rating: c.rating,
      conflicts: busy
        .filter((o) => {
          if (o.cleaner_id !== c.id) return false;
          const [s, e] = jobWindow(o);
          return s < end && start < e;
        })
        .map((o) => o.id),
      inDistrict: order.district && c.districts.length ? c.districts.includes(order.district) : null,
      fitsHours: fitsHours(c, start, end),
      offDuty: !c.onDuty,
    }))
    .sort(
      (a, b) => a.conflicts.length - b.conflicts.length || mismatches(a) - mismatches(b) || b.rating - a.rating,
    );
}

export function setConfirmation(db: DB, orderId: number, answer: Exclude<Confirmation, 'pending'>) {
  const r = getRow(db, orderId);
  if (r.status !== 'assigned' || !r.cleaner_id) throw new HttpError(409, 'invalid_transition');
  if (answer === 'declined') {
    // "Can't come": the order goes back to automatic dispatch, and the dispatcher sees it flagged.
    returnToDispatch(db, orderId);
    return;
  }
  db.prepare('UPDATE orders SET cleaner_confirmation = ? WHERE id = ?').run(answer, orderId);
}
