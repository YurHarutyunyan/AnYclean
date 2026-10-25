// Order logic shared by the client API and the dispatcher CLI (and later the dispatcher panel).
import { calculatePrice, MAX_HOURS, MIN_HOURS, type ApartmentSize } from '../../../shared/pricing';
import {
  ALLOWED_TRANSITIONS,
  CANCELLABLE,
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
  rate: number;
  weekend_surcharge: number;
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
  if (input.hours < MIN_HOURS || input.hours > MAX_HOURS || !Number.isInteger(input.hours)) {
    throw new HttpError(400, 'invalid_hours');
  }
  if (input.scheduledAt) {
    const at = new Date(input.scheduledAt).getTime();
    if (Number.isNaN(at) || at < now.getTime() || at > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) {
      throw new HttpError(400, 'invalid_time');
    }
  }
  // The price is always computed here; the app's number is only an estimate.
  const price = calculatePrice({ hours: input.hours, scheduledAt: input.scheduledAt, now });
  const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null;

  return db.transaction(() => {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO orders (client_id, address, scheduled_at, apartment_size, hours, deep, windows, notes,
           rate, weekend_surcharge, total, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'searching')`,
      )
      .run(
        clientId,
        input.address,
        scheduledAt,
        input.apartmentSize,
        price.hours,
        input.deep ? 1 : 0,
        input.windows ? 1 : 0,
        input.notes,
        price.rate,
        price.weekendSurcharge,
        price.total,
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
): (OrderSummary & { clientName: string; clientPhone: string; cleanerId: number | null })[] {
  const rows = db
    .prepare(
      `SELECT orders.*, users.name AS client_name, users.phone AS client_phone FROM orders
       JOIN users ON users.id = orders.client_id ORDER BY orders.id DESC`,
    )
    .all() as (OrderRow & { client_name: string; client_phone: string })[];
  return rows.map((r) => ({
    ...toSummary(r),
    clientName: r.client_name,
    clientPhone: r.client_phone,
    cleanerId: r.cleaner_id,
  }));
}

/** Returns the order only if it belongs to the client; other people's orders look like they don't exist. */
export function getClientOrder(db: DB, clientId: number, id: number): OrderDetail {
  const r = getRow(db, id);
  if (r.client_id !== clientId) throw new HttpError(404, 'not_found');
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
    rate: r.rate,
    weekendSurcharge: r.weekend_surcharge,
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
