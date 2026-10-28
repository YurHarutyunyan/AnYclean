// Rules for changing and repeating orders, shared by the app (what it tells the client) and the server (what it
// records). The owner can change the numbers here.
import { HOUR_MS } from './booking';
import type { OrderStatus } from './types';

/** Cancelling (or moving) an order is free until this many hours before it starts. */
export const FREE_CANCEL_HOURS = 24;

/** How often an order can repeat, in days: weekly or every 2 weeks. */
export const REPEAT_EVERY_DAYS = [7, 14] as const;
export type RepeatEvery = (typeof REPEAT_EVERY_DAYS)[number];

/** The next order of a repeat is created this many days before its cleaning. */
export const REPEAT_CREATE_DAYS_AHEAD = 7;

/**
 * A change (cancelling or moving) less than FREE_CANCEL_HOURS before the start is "late": still allowed, with no
 * fee, but flagged for the dispatcher. An "as soon as possible" order starts right away, so changing it is late
 * once a cleaner has been assigned; while we're still searching nobody has been sent yet.
 */
export function isLateChange(
  order: { scheduledAt: string | null; status: OrderStatus },
  now = new Date(),
): boolean {
  if (!order.scheduledAt) return order.status !== 'searching';
  return new Date(order.scheduledAt).getTime() - now.getTime() < FREE_CANCEL_HOURS * HOUR_MS;
}

export function isRepeatEvery(n: unknown): n is RepeatEvery {
  return REPEAT_EVERY_DAYS.includes(n as RepeatEvery);
}
