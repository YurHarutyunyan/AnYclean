// Order logic shared by the client API and the dispatcher CLI (and later the dispatcher panel).
import type { District } from '../../../shared/districts';
import { calculatePrice, type ApartmentSize } from '../../../shared/pricing';
import {
  ALLOWED_TRANSITIONS,
  CANCELLABLE,
  type PaymentMethod,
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
  total: number;
  status: OrderStatus;
  cleaner_id: number | null;
  rating: number | null;
  rating_comment: string | null;
  created_at: string;
};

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

function getRow(db: DB, id: number): OrderRow {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
  if (!row) throw new HttpError(404, 'not_found');
  return row;
}

function addEvent(db: DB, orderId: number, status: OrderStatus) {
  db.prepare('INSERT INTO order_events (order_id, status) VALUES (?, ?)').run(orderId, status);
}

export function createOrder(db: DB, clientId: number, input: CreateOrderBody, now = new Date()): number {
  if (input.scheduledAt) {
    const at = new Date(input.scheduledAt).getTime();
    if (Number.isNaN(at) || at < now.getTime() || at > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) {
      throw new HttpError(400, 'invalid_time');
    }
  }
  // The price is always computed here; the app's number is only an estimate.
  const price = calculatePrice({
    size: input.apartmentSize,
    addons: { deep: input.deep, windows: input.windows },
    scheduledAt: input.scheduledAt,
    now,
  });
  const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null;

  return db.transaction(() => {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO orders (client_id, address, latitude, longitude, district, scheduled_at, apartment_size, hours,
           deep, windows, notes, base_price, deep_price, windows_price, weekend_surcharge, total, status,
           payment_method, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'searching', ?, ?)`,
      )
      .run(
        clientId,
        input.address,
        input.location?.lat ?? null,
        input.location?.lng ?? null,
        input.district,
        scheduledAt,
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
      );
    const id = Number(lastInsertRowid);
    addEvent(db, id, 'searching');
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
): (OrderSummary & { clientName: string; clientPhone: string; cleanerId: number | null; cleanerName: string | null })[] {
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
  }));
}

/** Returns the order only if it belongs to the client; other people's orders look like they don't exist. */
export function getClientOrder(db: DB, clientId: number, id: number): OrderDetail {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  return toDetail(db, r);
}

export type DispatchOrder = OrderDetail & { clientName: string; clientPhone: string };

/** Any order, with the client's contact details, for the dispatcher. */
export function getDispatchOrder(db: DB, id: number): DispatchOrder {
  const r = getRow(db, id);
  const client = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(r.client_id) as {
    name: string;
    phone: string;
  };
  return { ...toDetail(db, r), clientName: client.name, clientPhone: client.phone };
}

function toDetail(db: DB, r: OrderRow): OrderDetail {
  const id = r.id;
  const cleaner = r.cleaner_id
    ? (db.prepare('SELECT id, name, phone, rating FROM cleaners WHERE id = ?').get(r.cleaner_id) as Cleaner)
    : null;
  const events = db
    .prepare('SELECT status, at FROM order_events WHERE order_id = ? ORDER BY id')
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
  };
}

export function addPhoto(db: DB, clientId: number, orderId: number, path: string) {
  const r = getRow(db, orderId);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM order_photos WHERE order_id = ?').get(orderId) as { n: number };
  if (n >= MAX_PHOTOS_PER_ORDER) throw new HttpError(400, 'too_many_photos');
  db.prepare('INSERT INTO order_photos (order_id, path) VALUES (?, ?)').run(orderId, path);
}

export function cancelOrder(db: DB, clientId: number, id: number) {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
  if (!CANCELLABLE.includes(r.status)) throw new HttpError(409, 'invalid_transition');
  db.transaction(() => {
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(id);
    addEvent(db, id, 'cancelled');
  })();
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
    db.prepare("UPDATE orders SET status = 'assigned', cleaner_id = ? WHERE id = ?").run(cleanerId, orderId);
    addEvent(db, orderId, 'assigned');
  })();
}

/** Moves an order along the flow. Assigning goes through assignCleaner, cancelling through cancelOrder. */
export function setStatus(db: DB, orderId: number, to: Exclude<OrderStatus, 'assigned' | 'searching'>) {
  const r = getRow(db, orderId);
  assertTransition(r, to);
  db.transaction(() => {
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(to, orderId);
    addEvent(db, orderId, to);
  })();
}

export function listCleaners(db: DB): (Cleaner & { active: boolean })[] {
  return (db.prepare('SELECT * FROM cleaners ORDER BY id').all() as (Cleaner & { active: number })[]).map((c) => ({
    ...c,
    active: c.active === 1,
  }));
}

export function addCleaner(db: DB, name: string, phone: string): number {
  return Number(db.prepare('INSERT INTO cleaners (name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid);
}

export function setCleanerActive(db: DB, id: number, active: boolean) {
  const { changes } = db.prepare('UPDATE cleaners SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
  if (!changes) throw new HttpError(404, 'not_found');
}

/** When the job starts and ends. "As soon as possible" orders start when they were created. */
function jobWindow(r: Pick<OrderRow, 'scheduled_at' | 'created_at' | 'hours'>): [number, number] {
  const start = new Date(r.scheduled_at ?? r.created_at).getTime();
  return [start, start + r.hours * 3_600_000];
}

export type CleanerOption = Cleaner & { conflicts: number[] };

/**
 * Active cleaners for an order, free ones first, then by rating.
 * `conflicts` lists the cleaner's other open orders whose time overlaps this one.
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
  const cleaners = db
    .prepare('SELECT id, name, phone, rating FROM cleaners WHERE active = 1')
    .all() as Cleaner[];
  return cleaners
    .map((c) => ({
      ...c,
      conflicts: busy
        .filter((o) => {
          if (o.cleaner_id !== c.id) return false;
          const [s, e] = jobWindow(o);
          return s < end && start < e;
        })
        .map((o) => o.id),
    }))
    .sort((a, b) => a.conflicts.length - b.conflicts.length || b.rating - a.rating);
}
