// Order logic shared by the client API and the dispatcher CLI (and later the dispatcher panel).
import { type District, isDistrict } from '../../../shared/districts';
import { isLateChange, type RepeatEvery } from '../../../shared/policy';
import { calculatePrice, type ApartmentSize, type Price } from '../../../shared/pricing';
import {
  ALLOWED_TRANSITIONS,
  CANCELLABLE,
  type EventKind,
  type PaymentMethod,
  type Repeat,
  type PaymentStatus,
  type Cleaner,
  type CreateOrderBody,
  type OrderDetail,
  type OrderStatus,
  type OrderSummary,
} from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';

/** How far ahead an order may be scheduled. */
const MAX_DAYS_AHEAD = 15;
export const MAX_PHOTOS_PER_ORDER = 30;
/** Orders not yet done or cancelled, per client: stops one account flooding the dispatcher (and the photo store). */
export const MAX_OPEN_ORDERS_PER_CLIENT = 5;
const CLOSED = "('done', 'cancelled')";

type OrderRow = {
  id: number;
  client_id: number;
  address: string;
  scheduled_at: string | null;
  apartment_size: ApartmentSize;
  hours: number;
  deep: number;
  windows: number;
  notes: string;
  latitude: number | null;
  longitude: number | null;
  district: District | null;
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
  late_change: LateChange | null;
  repeat_id: number | null;
  repeat_no_capacity: number;
};

/** The client moved or cancelled the order less than FREE_CANCEL_HOURS before the start. */
export type LateChange = 'moved' | 'cancelled';

/** The cleaner's answer to the job: asked when assigned, confirmed or declined by phone/SMS. */
export type Confirmation = 'pending' | 'confirmed' | 'declined';

function toSummary(r: OrderRow): OrderSummary {
  return {
    id: r.id,
    status: r.status,
    address: r.address,
    scheduledAt: r.scheduled_at,
    district: r.district,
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

export function addEvent(
  db: DB,
  orderId: number,
  status: OrderStatus,
  kind: EventKind | null = null,
  detail: string | null = null,
) {
  db.prepare('INSERT INTO order_events (order_id, status, kind, detail) VALUES (?, ?, ?, ?)').run(
    orderId,
    status,
    kind,
    detail,
  );
}

/**
 * Cancels an order. A card payment already taken becomes `refund_due`, so the dispatcher sees it.
 * `late`: the client cancelled less than FREE_CANCEL_HOURS before the start (flagged for the dispatcher).
 */
export function markCancelled(db: DB, orderId: number, { late = false } = {}) {
  db.transaction(() => {
    db.prepare(
      `UPDATE orders SET status = 'cancelled',
         payment_status = CASE WHEN payment_status = 'paid' THEN 'refund_due' ELSE payment_status END,
         late_change = CASE WHEN ? THEN 'cancelled' ELSE late_change END
       WHERE id = ?`,
    ).run(late ? 1 : 0, orderId);
    addEvent(db, orderId, 'cancelled', late ? 'late_cancel' : null);
  })();
}

/** Refuses a start time in the past or further ahead than orders may be booked. */
export function assertBookableTime(scheduledAt: string, now: Date) {
  const at = new Date(scheduledAt).getTime();
  if (Number.isNaN(at) || at < now.getTime() || at > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) {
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
  { repeatId = null, noCapacity = false }: { repeatId?: number | null; noCapacity?: boolean } = {},
): number {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO orders (client_id, address, latitude, longitude, district, scheduled_at, apartment_size, hours,
         deep, windows, notes, base_price, deep_price, windows_price, weekend_surcharge, total, status,
         payment_method, payment_status, repeat_id, repeat_no_capacity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'searching', ?, ?, ?, ?)`,
    )
    .run(
      clientId,
      input.address,
      input.location?.lat ?? null,
      input.location?.lng ?? null,
      input.district,
      input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null,
      input.apartmentSize,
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
  else addEvent(db, id, 'searching', noCapacity ? 'repeat_no_capacity' : 'repeat', String(repeatId));
  return id;
}

/** Saves a repeat booking whose next cleaning is `everyDays` after this order's. Call inside a transaction. */
function insertRepeat(db: DB, clientId: number, input: NewOrder & { scheduledAt: string }, everyDays: RepeatEvery) {
  const nextAt = new Date(new Date(input.scheduledAt).getTime() + everyDays * 86_400_000).toISOString();
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO repeat_schedules (client_id, every_days, next_at, address, latitude, longitude, district,
         apartment_size, deep, windows, notes, payment_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      clientId,
      everyDays,
      nextAt,
      input.address,
      input.location?.lat ?? null,
      input.location?.lng ?? null,
      input.district,
      input.apartmentSize,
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
    addons: { deep: input.deep, windows: input.windows },
    scheduledAt: input.scheduledAt,
    now,
  });

  return db.transaction(() => {
    const { open } = db
      .prepare(`SELECT COUNT(*) AS open FROM orders WHERE client_id = ? AND status NOT IN ${CLOSED}`)
      .get(clientId) as { open: number };
    if (open >= MAX_OPEN_ORDERS_PER_CLIENT) throw new HttpError(409, 'too_many_open_orders');
    const repeatId =
      input.repeatEvery && input.scheduledAt
        ? insertRepeat(db, clientId, { ...input, scheduledAt: input.scheduledAt }, input.repeatEvery)
        : null;
    const id = insertOrder(db, clientId, input, price);
    if (repeatId !== null) db.prepare('UPDATE orders SET repeat_id = ? WHERE id = ?').run(repeatId, id);
    return id;
  })();
}

export function listClientOrders(db: DB, clientId: number): OrderSummary[] {
  const rows = db.prepare('SELECT * FROM orders WHERE client_id = ? ORDER BY id DESC').all(clientId) as OrderRow[];
  return rows.map(toSummary);
}

export function listAllOrders(
  db: DB,
  { openOnly = false } = {},
): (OrderSummary & {
  clientName: string;
  clientPhone: string;
  cleanerId: number | null;
  cleanerName: string | null;
  confirmation: Confirmation | null;
  paymentStatus: PaymentStatus;
  lateChange: LateChange | null;
  repeatId: number | null;
  repeatNoCapacity: boolean;
})[] {
  // Open orders: soonest first, so the next job is on top. All orders: newest first.
  const rows = db
    .prepare(
      `SELECT orders.*, users.name AS client_name, users.phone AS client_phone, cleaners.name AS cleaner_name
       FROM orders
       JOIN users ON users.id = orders.client_id
       LEFT JOIN cleaners ON cleaners.id = orders.cleaner_id
       ${openOnly ? "WHERE orders.status NOT IN ('done', 'cancelled') ORDER BY COALESCE(orders.scheduled_at, orders.created_at)" : 'ORDER BY orders.id DESC'}`,
    )
    .all() as (OrderRow & { client_name: string; client_phone: string; cleaner_name: string | null })[];
  return rows.map((r) => ({
    ...toSummary(r),
    clientName: r.client_name,
    clientPhone: r.client_phone,
    cleanerId: r.cleaner_id,
    cleanerName: r.cleaner_name,
    confirmation: r.cleaner_confirmation,
    paymentStatus: r.payment_status,
    lateChange: r.late_change,
    repeatId: r.repeat_id,
    repeatNoCapacity: r.repeat_no_capacity === 1,
  }));
}

/** Returns the order only if it belongs to the client; other people's orders look like they don't exist. */
export function getClientOrder(db: DB, clientId: number, id: number): OrderDetail {
  return toDetail(db, getClientRow(db, clientId, id));
}

export type DispatchOrder = OrderDetail & {
  clientName: string;
  clientPhone: string;
  confirmation: Confirmation | null;
  reminderSentAt: string | null;
  lateChange: LateChange | null;
  repeatNoCapacity: boolean;
};

/** Any order, with the client's contact details, for the dispatcher. */
export function getDispatchOrder(db: DB, id: number): DispatchOrder {
  const r = getRow(db, id);
  const client = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(r.client_id) as {
    name: string;
    phone: string;
  };
  return {
    ...toDetail(db, r),
    clientName: client.name,
    clientPhone: client.phone,
    confirmation: r.cleaner_confirmation,
    reminderSentAt: r.reminder_sent_at,
    lateChange: r.late_change,
    repeatNoCapacity: r.repeat_no_capacity === 1,
  };
}

function toDetail(db: DB, r: OrderRow): OrderDetail {
  const id = r.id;
  const cleaner = r.cleaner_id
    ? (db.prepare('SELECT id, name, phone, rating FROM cleaners WHERE id = ?').get(r.cleaner_id) as Cleaner)
    : null;
  const events = db
    .prepare('SELECT status, at, kind, detail FROM order_events WHERE order_id = ? ORDER BY id')
    .all(id) as OrderDetail['events'];
  const photos = (
    db.prepare('SELECT path FROM order_photos WHERE order_id = ? ORDER BY id').all(id) as { path: string }[]
  ).map((p) => p.path);
  return {
    ...toSummary(r),
    apartmentSize: r.apartment_size,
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
    repeat: r.repeat_id === null ? null : getRepeat(db, r.repeat_id),
  };
}

type RepeatRow = { id: number; every_days: RepeatEvery; next_at: string; active: number };

function getRepeat(db: DB, id: number): Repeat | null {
  const r = db.prepare('SELECT id, every_days, next_at, active FROM repeat_schedules WHERE id = ?').get(id) as
    | RepeatRow
    | undefined;
  return r ? { id: r.id, everyDays: r.every_days, nextAt: r.next_at, active: r.active === 1 } : null;
}

export function addPhoto(db: DB, clientId: number, orderId: number, path: string) {
  const r = getRow(db, orderId);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  // Photos belong to a new order; otherwise cancel-and-reorder would bypass the open-order limit for uploads.
  if (r.status === 'done' || r.status === 'cancelled') throw new HttpError(409, 'order_closed');
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM order_photos WHERE order_id = ?').get(orderId) as { n: number };
  if (n >= MAX_PHOTOS_PER_ORDER) throw new HttpError(400, 'too_many_photos');
  db.prepare('INSERT INTO order_photos (order_id, path) VALUES (?, ?)').run(orderId, path);
}

/** Cancelling is allowed until a cleaner is on the way; late cancellations are flagged (see shared/policy.ts). */
export function cancelOrder(db: DB, clientId: number, id: number, now = new Date()) {
  const r = getClientRow(db, clientId, id);
  if (!CANCELLABLE.includes(r.status)) throw new HttpError(409, 'invalid_transition');
  markCancelled(db, id, { late: isLateChange({ scheduledAt: r.scheduled_at, status: r.status }, now) });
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
}

// ---- Dispatcher actions ----

function assertTransition(r: OrderRow, to: OrderStatus) {
  if (!ALLOWED_TRANSITIONS[r.status].includes(to)) throw new HttpError(409, 'invalid_transition');
}

export function assignCleaner(db: DB, orderId: number, cleanerId: number) {
  const r = getRow(db, orderId);
  assertTransition(r, 'assigned');
  const cleaner = db.prepare('SELECT active FROM cleaners WHERE id = ?').get(cleanerId) as
    { active: number } | undefined;
  if (!cleaner || !cleaner.active) throw new HttpError(400, 'invalid_cleaner');
  db.transaction(() => {
    db.prepare(
      "UPDATE orders SET status = 'assigned', cleaner_id = ?, cleaner_confirmation = 'pending', reminder_sent_at = NULL WHERE id = ?",
    ).run(cleanerId, orderId);
    addEvent(db, orderId, 'assigned');
  })();
}

/** Moves an order along the flow. Assigning goes through assignCleaner, cancelling through cancelOrder. */
export function setStatus(db: DB, orderId: number, to: Exclude<OrderStatus, 'assigned' | 'searching'>) {
  const r = getRow(db, orderId);
  assertTransition(r, to);
  if (to === 'cancelled') return markCancelled(db, orderId);
  db.transaction(() => {
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(to, orderId);
    addEvent(db, orderId, to);
  })();
}

/** Working hours per weekday (0 = Sunday), as [from, to] in whole hours, Yerevan time. Missing day = day off. */
export type WeekSchedule = Partial<Record<number, [number, number]>>;

export type CleanerProfile = Cleaner & { active: boolean; districts: District[]; schedule: WeekSchedule };

type CleanerRow = Cleaner & { active: number; districts: string; schedule: string };

function toProfile(r: CleanerRow): CleanerProfile {
  const districts = (JSON.parse(r.districts) as unknown[]).filter(isDistrict);
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    rating: r.rating,
    active: r.active === 1,
    districts,
    schedule: JSON.parse(r.schedule) as WeekSchedule,
  };
}

export function listCleaners(db: DB): CleanerProfile[] {
  return (db.prepare('SELECT * FROM cleaners ORDER BY id').all() as CleanerRow[]).map(toProfile);
}

export function getCleaner(db: DB, id: number): CleanerProfile {
  const r = db.prepare('SELECT * FROM cleaners WHERE id = ?').get(id) as CleanerRow | undefined;
  if (!r) throw new HttpError(404, 'not_found');
  return toProfile(r);
}

export function updateCleaner(
  db: DB,
  id: number,
  p: { name: string; phone: string; districts: District[]; schedule: WeekSchedule },
) {
  for (const [day, hours] of Object.entries(p.schedule)) {
    const [from = -1, to = -1] = hours ?? [];
    const valid = Number(day) >= 0 && Number(day) <= 6 && Number.isInteger(from) && Number.isInteger(to);
    if (!valid || from < 0 || to > 24 || from >= to) throw new HttpError(400, 'invalid_schedule');
  }
  const { changes } = db
    .prepare('UPDATE cleaners SET name = ?, phone = ?, districts = ?, schedule = ? WHERE id = ?')
    .run(p.name, p.phone, JSON.stringify(p.districts), JSON.stringify(p.schedule), id);
  if (!changes) throw new HttpError(404, 'not_found');
}

export function addCleaner(db: DB, name: string, phone: string): number {
  return Number(db.prepare('INSERT INTO cleaners (name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid);
}

export function setCleanerActive(db: DB, id: number, active: boolean) {
  const { changes } = db.prepare('UPDATE cleaners SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
  if (!changes) throw new HttpError(404, 'not_found');
}

/** When the job starts and ends. "As soon as possible" orders start when they were created. */
export function jobWindow(r: Pick<OrderRow, 'scheduled_at' | 'created_at' | 'hours'>): [number, number] {
  const start = new Date(r.scheduled_at ?? r.created_at).getTime();
  return [start, start + r.hours * 3_600_000];
}

// Armenia has no daylight saving time.
const YEREVAN_OFFSET_MS = 4 * 3_600_000;

/** Whether the job fits the cleaner's hours that day; null if the cleaner has no hours set. */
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
  /** The job fits the cleaner's working hours; null when no hours are set. */
  fitsHours: boolean | null;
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
  const mismatches = (c: CleanerOption) => Number(c.inDistrict === false) + Number(c.fitsHours === false);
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
      fitsHours: fitsSchedule(c.schedule, start, end),
    }))
    .sort(
      (a, b) => a.conflicts.length - b.conflicts.length || mismatches(a) - mismatches(b) || b.rating - a.rating,
    );
}

export function setConfirmation(db: DB, orderId: number, answer: Exclude<Confirmation, 'pending'>) {
  const r = getRow(db, orderId);
  if (r.status !== 'assigned' || !r.cleaner_id) throw new HttpError(409, 'invalid_transition');
  db.prepare('UPDATE orders SET cleaner_confirmation = ? WHERE id = ?').run(answer, orderId);
}
