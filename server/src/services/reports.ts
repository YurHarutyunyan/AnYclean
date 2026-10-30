// Read-only views of the orders for the dispatcher panel: a day's schedule, refunds, earnings and cash.
import { addDays } from '../../../shared/booking';
import type { District, Location } from '../../../shared/districts';
import type { OrderStatus } from '../../../shared/types';
import type { DB } from '../db';
import { dayStartISO, JOB_TIME } from './orders';

export type ScheduleJob = {
  id: number;
  /** Scheduled start; null for "as soon as possible". */
  scheduledAt: string | null;
  createdAt: string;
  hours: number;
  status: OrderStatus;
  address: string;
  district: District | null;
  location: Location | null;
  notes: string;
  clientName: string;
  clientPhone: string | null;
  total: number;
  paymentMethod: string;
};

export type CleanerDay = { id: number; name: string; phone: string; active: boolean; jobs: ScheduleJob[] };

type JobRow = {
  id: number;
  scheduled_at: string | null;
  created_at: string;
  hours: number;
  status: OrderStatus;
  address: string;
  district: District | null;
  latitude: number | null;
  longitude: number | null;
  notes: string;
  client_name: string;
  client_phone: string | null;
  total: number;
  payment_method: string;
  cleaner_id: number | null;
};

const toJob = (r: JobRow): ScheduleJob => ({
  id: r.id,
  scheduledAt: r.scheduled_at,
  createdAt: r.created_at,
  hours: r.hours,
  status: r.status,
  address: r.address,
  district: r.district,
  location: r.latitude !== null && r.longitude !== null ? { lat: r.latitude, lng: r.longitude } : null,
  notes: r.notes,
  clientName: r.client_name,
  clientPhone: r.client_phone,
  total: r.total,
  paymentMethod: r.payment_method,
});

/**
 * One Yerevan day: each cleaner's jobs in time order (active cleaners even without jobs, so the dispatcher sees
 * who is free), and the day's orders still waiting for a cleaner. Cancelled orders are left out.
 */
export function daySchedule(db: DB, dateKey: string): { cleaners: CleanerDay[]; unassigned: ScheduleJob[] } {
  const rows = db
    .prepare(
      `SELECT orders.*, users.name AS client_name, COALESCE(orders.contact_phone, users.phone) AS client_phone FROM orders
       JOIN users ON users.id = orders.client_id
       WHERE ${JOB_TIME} >= ? AND ${JOB_TIME} < ? AND orders.status != 'cancelled'
       ORDER BY ${JOB_TIME}, orders.id`,
    )
    .all(dayStartISO(dateKey), dayStartISO(addDays(dateKey, 1))) as JobRow[];
  const cleaners = db.prepare("SELECT id, name, phone, active FROM cleaners WHERE status = 'approved' ORDER BY name").all() as {
    id: number;
    name: string;
    phone: string;
    active: number;
  }[];
  return {
    cleaners: cleaners
      .map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        active: c.active === 1,
        jobs: rows.filter((r) => r.cleaner_id === c.id).map(toJob),
      }))
      .filter((c) => c.active || c.jobs.length > 0),
    unassigned: rows.filter((r) => r.cleaner_id === null).map(toJob),
  };
}

export type RefundRow = {
  id: number;
  address: string;
  clientName: string;
  clientPhone: string | null;
  total: number;
  paymentId: string | null;
  cancelledAt: string | null;
  refundedAt: string | null;
  refundedBy: string | null;
};

/** Cancelled card orders whose money still has to go back (oldest first), and the last refunds made. */
export function refunds(db: DB, recent = 20): { due: RefundRow[]; done: RefundRow[] } {
  const query = (where: string, order: string) =>
    db
      .prepare(
        `SELECT orders.id, orders.address, orders.total, orders.payment_id AS paymentId,
           orders.refunded_at AS refundedAt, users.name AS clientName, COALESCE(orders.contact_phone, users.phone) AS clientPhone,
           dispatchers.username AS refundedBy,
           (SELECT MAX(at) FROM order_events WHERE order_id = orders.id AND status = 'cancelled') AS cancelledAt
         FROM orders
         JOIN users ON users.id = orders.client_id
         LEFT JOIN dispatchers ON dispatchers.id = orders.refunded_by
         WHERE ${where} ORDER BY ${order}`,
      )
      .all() as RefundRow[];
  return {
    due: query("orders.payment_status = 'refund_due'", 'orders.id'),
    done: query("orders.payment_status = 'refunded'", `orders.refunded_at DESC LIMIT ${Math.floor(recent)}`),
  };
}

export type EarningsPart = { jobs: number; total: number; share: number };
export type CleanerEarnings = EarningsPart & {
  id: number;
  name: string;
  /** Done but not yet confirmed by the client (the 24 h wait); not counted in the figures above. */
  waiting: EarningsPart;
  /** Reported by the client, waiting for a dispatcher; not counted in the figures above. */
  disputed: EarningsPart;
};

/**
 * Done jobs per cleaner whose job time falls in the Yerevan days `from`..`to` (inclusive), their order totals,
 * and the cleaner's share at `sharePercent` (rounded to whole dram, per part). Only jobs the client confirmed (or the
 * dispatcher settled for the cleaner) count; jobs waiting for the client and disputed ones are listed apart, and
 * jobs the client won are left out.
 */
export function earnings(db: DB, from: string, to: string, sharePercent: number): CleanerEarnings[] {
  const rows = db
    .prepare(
      `SELECT cleaners.id, cleaners.name, orders.client_confirmation AS state, COUNT(*) AS jobs, SUM(orders.total) AS total
       FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE orders.status = 'done' AND orders.client_confirmation IN ('confirmed', 'pending', 'disputed')
         AND ${JOB_TIME} >= ? AND ${JOB_TIME} < ?
       GROUP BY cleaners.id, orders.client_confirmation ORDER BY cleaners.name`,
    )
    .all(dayStartISO(from), dayStartISO(addDays(to, 1))) as {
    id: number;
    name: string;
    state: 'confirmed' | 'pending' | 'disputed';
    jobs: number;
    total: number;
  }[];
  const part = (r?: { jobs: number; total: number }): EarningsPart => ({
    jobs: r?.jobs ?? 0,
    total: r?.total ?? 0,
    share: Math.round(((r?.total ?? 0) * sharePercent) / 100),
  });
  const byCleaner = new Map<number, CleanerEarnings>();
  for (const r of rows) {
    const entry = byCleaner.get(r.id) ?? { id: r.id, name: r.name, ...part(), waiting: part(), disputed: part() };
    if (r.state === 'confirmed') Object.assign(entry, part(r));
    else if (r.state === 'pending') entry.waiting = part(r);
    else entry.disputed = part(r);
    byCleaner.set(r.id, entry);
  }
  return [...byCleaner.values()];
}

export type CashJob = { id: number; scheduledAt: string | null; createdAt: string; address: string; total: number };
export type CashHeld = { id: number; name: string; phone: string; jobs: CashJob[]; total: number };

/** Done cash orders whose money the cleaner hasn't handed over yet, per cleaner (most money first). */
export function cashHeld(db: DB): CashHeld[] {
  const rows = db
    .prepare(
      `SELECT orders.id, orders.scheduled_at AS scheduledAt, orders.created_at AS createdAt, orders.address,
         orders.total, cleaners.id AS cleanerId, cleaners.name, cleaners.phone
       FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE orders.status = 'done' AND orders.payment_method = 'cash' AND orders.cash_received_at IS NULL
       ORDER BY ${JOB_TIME}, orders.id`,
    )
    .all() as (CashJob & { cleanerId: number; name: string; phone: string })[];
  const byCleaner = new Map<number, CashHeld>();
  for (const { cleanerId, name, phone, ...job } of rows) {
    const held = byCleaner.get(cleanerId) ?? { id: cleanerId, name, phone, jobs: [], total: 0 };
    held.jobs.push(job);
    held.total += job.total;
    byCleaner.set(cleanerId, held);
  }
  return [...byCleaner.values()].sort((a, b) => b.total - a.total);
}

export type CashReceipt = CashJob & { cleanerName: string; receivedAt: string; receivedBy: string | null };

/** The last cash handed over, newest first. */
export function recentCashReceipts(db: DB, limit = 20): CashReceipt[] {
  return db
    .prepare(
      `SELECT orders.id, orders.scheduled_at AS scheduledAt, orders.created_at AS createdAt, orders.address,
         orders.total, cleaners.name AS cleanerName, orders.cash_received_at AS receivedAt,
         dispatchers.username AS receivedBy
       FROM orders
       JOIN cleaners ON cleaners.id = orders.cleaner_id
       LEFT JOIN dispatchers ON dispatchers.id = orders.cash_received_by
       WHERE orders.cash_received_at IS NOT NULL
       ORDER BY orders.cash_received_at DESC LIMIT ?`,
    )
    .all(Math.floor(limit)) as CashReceipt[];
}
