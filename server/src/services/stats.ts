// Numbers for the dispatcher panel's Stats page: orders created in a window of Yerevan days, counted from the
// orders and order_events tables. Orders are counted by when they were created.
import { addDays, yerevanDateKey } from '../../../shared/booking';
import { SERVICE_FEE } from '../../../shared/pricing';
import type { DB } from '../db';
import { dayStartISO } from './orders';

export const STATS_WINDOWS = [7, 30, 90] as const;
export const DEFAULT_STATS_DAYS = 30;
export const STATS_PER_DAY = 14;

export type TopCleaner = { id: number; name: string; completed: number; reliabilityScore: number };

export type Stats = {
  days: number;
  /** First Yerevan day of the window and today. */
  from: string;
  to: string;
  created: number;
  completed: number;
  cancelled: number;
  /** Percent of created orders, one decimal; null without orders. */
  cancelRate: number | null;
  /** Orders created on each of the last STATS_PER_DAY Yerevan days, oldest first. */
  perDay: { date: string; created: number }[];
  /** Minutes from created to the first assignment; null when nothing was assigned. */
  assignMinutes: { median: number; p90: number; orders: number } | null;
  /** Orders by how they were first assigned. */
  assignedBy: { auto: number; manual: number };
  neededDispatcher: number;
  /** Average client rating, one decimal; null without ratings. */
  averageRating: number | null;
  ratings: number;
  disputes: { opened: number; upheld: number };
  payments: { cash: number; card: number };
  revenue: number;
  /** Of the revenue: our service fees, and what is left for the cleaners. */
  platformFees: number;
  cleanerShares: number;
  refunds: { due: number; done: number };
  cleaners: { active: number; onDuty: number };
  topCleaners: TopCleaner[];
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Nearest-rank percentile of an ascending list. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

type Count = { n: number };

export function computeStats(db: DB, now: Date, days: number): Stats {
  const to = yerevanDateKey(now);
  const from = addDays(to, -(days - 1));
  const start = dayStartISO(from);
  const end = now.toISOString();
  const win = [start, end];
  const inWindow = 'orders.created_at >= ? AND orders.created_at <= ?';
  const count = (where: string, extra: unknown[] = []) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE ${inWindow} AND ${where}`).get(...win, ...extra) as Count).n;

  const created = count('1 = 1');
  const completed = count("status = 'done'");
  const cancelled = count("status = 'cancelled'");

  const perDayFrom = addDays(to, -(STATS_PER_DAY - 1));
  const dayRows = db
    .prepare(
      `SELECT date(created_at, '+4 hours') AS d, COUNT(*) AS n FROM orders
       WHERE created_at >= ? AND created_at <= ? GROUP BY d`,
    )
    .all(dayStartISO(perDayFrom), end) as { d: string; n: number }[];
  const byDay = new Map(dayRows.map((r) => [r.d, r.n]));
  const perDay = Array.from({ length: STATS_PER_DAY }, (_, i) => {
    const date = addDays(perDayFrom, i);
    return { date, created: byDay.get(date) ?? 0 };
  });

  // The first time each order became assigned, and whether the cleaner accepted an automatic offer.
  const firsts = db
    .prepare(
      `SELECT orders.created_at AS created_at, e.at AS at, e.kind AS kind FROM orders
       JOIN order_events e ON e.id = (
         SELECT MIN(id) FROM order_events WHERE order_id = orders.id AND status = 'assigned')
       WHERE ${inWindow}`,
    )
    .all(...win) as { created_at: string; at: string; kind: string | null }[];
  const minutes = firsts
    .map((r) => Math.max(0, (Date.parse(r.at) - Date.parse(r.created_at)) / 60_000))
    .sort((a, b) => a - b);
  const auto = firsts.filter((r) => r.kind === 'offer_accepted').length;

  const rating = db
    .prepare(`SELECT AVG(rating) AS avg, COUNT(rating) AS n FROM orders WHERE ${inWindow}`)
    .get(...win) as { avg: number | null; n: number };

  const disputeWhere = 'dispute_at IS NOT NULL';
  const disputes = {
    opened: count(disputeWhere),
    upheld: count(`${disputeWhere} AND client_confirmation = 'disputed_upheld'`),
  };

  const revenue = (
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS n FROM orders WHERE ${inWindow} AND status = 'done'`).get(...win) as Count
  ).n;

  const fees = (
    db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(fee_amount, (total * ${Math.round(SERVICE_FEE * 100)} + 50) / 100)), 0) AS n
         FROM orders WHERE ${inWindow} AND status = 'done'`,
      )
      .get(...win) as Count
  ).n;

  const cleanerCounts = db
    .prepare('SELECT COUNT(*) AS active, COALESCE(SUM(on_duty), 0) AS onDuty FROM cleaners WHERE active = 1')
    .get() as { active: number; onDuty: number };
  const topCleaners = db
    .prepare(
      `SELECT cleaners.id AS id, cleaners.name AS name, COUNT(*) AS completed, cleaners.reliability_score AS reliabilityScore
       FROM orders JOIN cleaners ON cleaners.id = orders.cleaner_id
       WHERE ${inWindow} AND orders.status = 'done'
       GROUP BY cleaners.id ORDER BY completed DESC, cleaners.name, cleaners.id LIMIT 5`,
    )
    .all(...win) as TopCleaner[];

  return {
    days,
    from,
    to,
    created,
    completed,
    cancelled,
    cancelRate: created ? round1((cancelled / created) * 100) : null,
    perDay,
    assignMinutes: minutes.length
      ? { median: round1(percentile(minutes, 50)), p90: round1(percentile(minutes, 90)), orders: minutes.length }
      : null,
    assignedBy: { auto, manual: firsts.length - auto },
    neededDispatcher: count('dispatch_ended IS NOT NULL'),
    averageRating: rating.avg === null ? null : round1(rating.avg),
    ratings: rating.n,
    disputes,
    payments: { cash: count("payment_method = 'cash'"), card: count("payment_method = 'card'") },
    revenue,
    platformFees: fees,
    cleanerShares: revenue - fees,
    refunds: { due: count("payment_status = 'refund_due'"), done: count("payment_status = 'refunded'") },
    cleaners: cleanerCounts,
    topCleaners,
  };
}
