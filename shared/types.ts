import type { District, Location } from './districts';
import type { ApartmentSize } from './pricing';

export const ORDER_STATUSES = ['searching', 'assigned', 'on_the_way', 'in_progress', 'done', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The happy path, in order. `cancelled` can only follow the first two. */
export const STATUS_FLOW: OrderStatus[] = ['searching', 'assigned', 'on_the_way', 'in_progress', 'done'];

export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  searching: ['assigned', 'cancelled'],
  assigned: ['assigned', 'on_the_way', 'cancelled'],
  on_the_way: ['in_progress'],
  in_progress: ['done'],
  done: [],
  cancelled: [],
};

export const CANCELLABLE: OrderStatus[] = ['searching', 'assigned'];

export function isFinal(status: OrderStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

export type User = { id: number; name: string; phone: string };
export type AuthResponse = { token: string; user: User };

export type Cleaner = { id: number; name: string; phone: string; rating: number };

export type OrderSummary = {
  id: number;
  status: OrderStatus;
  address: string;
  scheduledAt: string | null;
  district: District | null;
  /** Estimated length of the job. */
  hours: number;
  total: number;
  createdAt: string;
};

export type OrderEvent = { status: OrderStatus; at: string };

export type OrderDetail = OrderSummary & {
  apartmentSize: ApartmentSize;
  deep: boolean;
  windows: boolean;
  notes: string;
  location: Location | null;
  basePrice: number;
  deepPrice: number;
  windowsPrice: number;
  weekendSurcharge: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  cleaner: Cleaner | null;
  events: OrderEvent[];
  /** Server paths such as /photos/12?exp=...&sig=... (signed for a few hours; open them as API_URL + path) */
  photos: string[];
  rating: number | null;
  ratingComment: string | null;
};

/** Cash to the cleaner after the job, or card in the app before it. */
export const PAYMENT_METHODS = ['cash', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/**
 * `not_required` for cash orders. `refund_due`: paid by card, but the order was cancelled.
 * `refunded`: the dispatcher has sent that money back.
 */
export type PaymentStatus = 'not_required' | 'pending' | 'paid' | 'failed' | 'refund_due' | 'refunded';

export type CreateOrderBody = {
  address: string;
  /** The map pin, if the client set one. */
  location: Location | null;
  district: District | null;
  scheduledAt: string | null;
  apartmentSize: ApartmentSize;
  deep: boolean;
  windows: boolean;
  notes: string;
  paymentMethod: PaymentMethod;
};

/** What the app needs to know about the server's setup. */
export type AppConfig = { cardPayments: boolean };

export type ApiErrorBody = { error: string };

/** GET /slots: the day's start times (Yerevan) and whether a cleaner is free for the whole job. */
export type SlotsResponse = {
  date: string;
  /** Estimated length of the job the slots were checked for. */
  hours: number;
  slots: { time: string; available: boolean }[];
};
