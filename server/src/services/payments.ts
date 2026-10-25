// Card payments before the cleaning. A provider (bank vPOS, Idram, Telcell…) only has to create a
// payment page and report a payment's status; everything else here is provider-neutral.
// Until a real provider is connected, the test provider shows its own "pay" page.
import { randomBytes } from 'node:crypto';

import type { PaymentStatus } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';

export type ProviderStatus = 'pending' | 'paid' | 'failed';

export type PaymentProvider = {
  name: string;
  /** Creates a payment and returns the page where the client pays. */
  create: (p: { orderId: number; amount: number; description: string; returnUrl: string }) => Promise<{
    paymentId: string;
    url: string;
  }>;
  /** Asks the provider for the real status. Redirects and webhooks are never trusted on their own. */
  status: (paymentId: string) => Promise<ProviderStatus>;
};

/**
 * Test provider: a page on this server with "Pay" and "Cancel" buttons. No money moves.
 * Statuses live in memory, so a server restart forgets unfinished test payments.
 */
export type TestProvider = PaymentProvider & {
  get: (paymentId: string) => { status: ProviderStatus; amount: number } | undefined;
  complete: (paymentId: string, ok: boolean) => void;
};

export function testProvider(publicUrl: string): TestProvider {
  const payments = new Map<string, { status: ProviderStatus; amount: number }>();
  return {
    name: 'test',
    create: async ({ amount }) => {
      const paymentId = `test_${randomBytes(8).toString('hex')}`;
      payments.set(paymentId, { status: 'pending', amount });
      return { paymentId, url: `${publicUrl}/payments/test/${paymentId}` };
    },
    status: async (paymentId) => payments.get(paymentId)?.status ?? 'failed',
    get: (paymentId) => payments.get(paymentId),
    complete: (paymentId, ok) => {
      const p = payments.get(paymentId);
      if (p && p.status === 'pending') p.status = ok ? 'paid' : 'failed';
    },
  };
}

type PaymentRow = {
  id: number;
  status: string;
  total: number;
  payment_method: string;
  payment_status: PaymentStatus;
  payment_id: string | null;
};

function row(db: DB, orderId: number, clientId?: number): PaymentRow {
  const r = db
    .prepare(
      `SELECT id, status, total, payment_method, payment_status, payment_id FROM orders WHERE id = ?${clientId ? ' AND client_id = ?' : ''}`,
    )
    .get(...(clientId ? [orderId, clientId] : [orderId])) as PaymentRow | undefined;
  if (!r) throw new HttpError(404, 'not_found');
  return r;
}

/** Starts (or restarts) the card payment for an order and returns the payment page URL. */
export async function startPayment(
  db: DB,
  provider: PaymentProvider,
  clientId: number,
  orderId: number,
  returnUrl: string,
): Promise<string> {
  const r = row(db, orderId, clientId);
  // An open payment may already be paid (notice missed): check before starting a second one and charging twice.
  const paymentStatus = r.payment_status === 'pending' ? await refreshPayment(db, provider, orderId) : r.payment_status;
  // A cancelled order is never charged.
  const payable = r.payment_method === 'card' && paymentStatus !== 'paid' && paymentStatus !== 'not_required';
  if (!payable || r.status === 'cancelled') {
    throw new HttpError(409, 'nothing_to_pay');
  }
  const { paymentId, url } = await provider.create({
    orderId,
    amount: r.total,
    description: `Havaqarar cleaning #${orderId}`,
    returnUrl,
  });
  db.prepare("UPDATE orders SET payment_id = ?, payment_status = 'pending', payment_return_url = ? WHERE id = ?").run(
    paymentId,
    returnUrl,
    orderId,
  );
  return url;
}

/** Asks the provider about the order's payment and saves the answer. Safe to call any number of times. */
export async function refreshPayment(db: DB, provider: PaymentProvider, orderId: number): Promise<PaymentStatus> {
  const r = row(db, orderId);
  if (!r.payment_id || r.payment_status === 'paid' || r.payment_status === 'not_required') return r.payment_status;
  const status = await provider.status(r.payment_id);
  if (status !== 'pending') {
    db.prepare('UPDATE orders SET payment_status = ? WHERE id = ? AND payment_id = ?').run(
      status,
      orderId,
      r.payment_id,
    );
  }
  return status;
}

export function findPayment(db: DB, paymentId: string): { orderId: number; returnUrl: string | null } | null {
  const r = db.prepare('SELECT id, payment_return_url FROM orders WHERE payment_id = ?').get(paymentId) as
    { id: number; payment_return_url: string | null } | undefined;
  return r ? { orderId: r.id, returnUrl: r.payment_return_url } : null;
}

/** Where the client goes back after paying: only app links and local web pages, never other sites. */
export function isAllowedReturnUrl(url: string): boolean {
  return /^(havaqarar|exps?):\/\//.test(url) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
}
