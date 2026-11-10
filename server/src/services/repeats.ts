// Repeat bookings: the same cleaning every week or every 2 weeks, created ahead by the server's scheduler.
import { DAY_MS, HOUR_MS, MIN_LEAD_HOURS } from '../../../shared/booking';
import type { District } from '../../../shared/districts';
import { REPEAT_CREATE_DAYS_AHEAD, type RepeatEvery } from '../../../shared/policy';
import { type ApartmentSize, calculatePrice } from '../../../shared/pricing';
import type { PaymentMethod } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { getClientRow, insertOrder, type NewOrder } from './orders';
import { startDispatch } from './dispatch';
import { notifyOrder } from './push';
import { slotAvailable } from './slots';

const CASH_NOTE = 'Card payments are off, so this card repeat was created as cash';

type ScheduleRow = {
  id: number;
  client_id: number;
  every_days: RepeatEvery;
  next_at: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  district: District | null;
  city: string | null;
  apartment_size: ApartmentSize;
  area_m2: number | null;
  area_exact: number;
  deep: number;
  windows: number;
  notes: string;
  payment_method: PaymentMethod;
};

/**
 * Creates the next order of every active repeat whose cleaning is at most REPEAT_CREATE_DAYS_AHEAD days away,
 * then moves the repeat on by its interval. Cleanings missed while the server was down (in the past or too soon
 * to dispatch) are skipped, not created late. The order is created even when no cleaner is free then, flagged
 * `repeat_no_capacity` for the dispatcher. Repeat orders don't count against the client's open-order limit.
 * A card-paid order needs paying in the app, so the client gets a push saying so. Without a card provider
 * (`cardPayments` false) a card repeat's order is created as cash instead, noted in its event for the dispatcher.
 * Returns the new order ids. Run it every few minutes.
 */
export function createRepeatOrders(
  db: DB,
  now = new Date(),
  { cardPayments = false }: { cardPayments?: boolean } = {},
): number[] {
  const horizon = now.getTime() + REPEAT_CREATE_DAYS_AHEAD * DAY_MS;
  const earliest = now.getTime() + MIN_LEAD_HOURS * HOUR_MS;
  const due = db
    .prepare('SELECT * FROM repeat_schedules WHERE active = 1 AND next_at <= ? ORDER BY next_at')
    .all(new Date(horizon).toISOString()) as ScheduleRow[];
  const created: number[] = [];
  const toPay: number[] = [];
  for (const s of due) {
    db.transaction(() => {
      const step = s.every_days * DAY_MS;
      let next = Date.parse(s.next_at);
      while (next < earliest) next += step;
      const create = next <= horizon;
      // Moved on first, guarded by the old value, so two overlapping runs can't create the same cleaning twice.
      const { changes } = db
        .prepare('UPDATE repeat_schedules SET next_at = ? WHERE id = ? AND next_at = ?')
        .run(new Date(create ? next + step : next).toISOString(), s.id, s.next_at);
      if (changes && create) {
        const input: NewOrder = {
          address: s.address,
          location: s.latitude !== null && s.longitude !== null ? { lat: s.latitude, lng: s.longitude } : null,
          district: s.district,
          city: s.city,
          scheduledAt: new Date(next).toISOString(),
          apartmentSize: s.apartment_size,
          areaM2: s.area_m2,
          areaExact: s.area_exact === 1,
          deep: s.deep === 1,
          windows: s.windows === 1,
          notes: s.notes,
          paymentMethod: s.payment_method === 'card' && !cardPayments ? 'cash' : s.payment_method,
        };
        const note = input.paymentMethod !== s.payment_method ? CASH_NOTE : null;
        const price = calculatePrice({
          size: input.apartmentSize,
          areaM2: input.areaM2,
          addons: { deep: input.deep, windows: input.windows },
          scheduledAt: input.scheduledAt,
          now,
        });
        const free = slotAvailable(db, input);
        const id = insertOrder(db, s.client_id, input, price, { repeatId: s.id, noCapacity: !free, note });
        created.push(id);
        if (input.paymentMethod === 'card') toPay.push(id);
      }
    })();
  }
  // After the commits, so the push never mentions an order that was rolled back.
  for (const id of toPay) notifyOrder(db, id, 'repeat_pay');
  // Cash ones are offered to cleaners now; card ones once paid.
  for (const id of created) startDispatch(db, id, now.getTime());
  return created;
}

/**
 * Stops the repeat this order belongs to: no more orders are created. Orders already created stay (the client
 * can cancel them one by one). Stopping twice is fine.
 */
export function stopRepeat(db: DB, clientId: number, orderId: number, now = new Date()) {
  const r = getClientRow(db, clientId, orderId);
  if (r.repeat_id === null) throw new HttpError(404, 'not_found');
  db.prepare(
    'UPDATE repeat_schedules SET active = 0, stopped_at = ? WHERE id = ? AND client_id = ? AND active = 1',
  ).run(now.toISOString(), r.repeat_id, clientId);
}
