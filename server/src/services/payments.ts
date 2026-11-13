// Card payments before the cleaning. A provider (bank vPOS, Idram, Telcell…) only has to create a
// payment page and report a payment's status; everything else here is provider-neutral.
// Until a real provider is connected, the test provider shows its own "pay" page.
import { randomBytes } from 'node:crypto';

import type { PaymentStatus } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { checkCard, type CardInput, TEST_CARD_NUMBERS, type TokenizedCard } from './cards';
import { startDispatch } from './dispatch';
import { alertExtraPayment } from './ownerAlerts';
import { notifyOrder } from './push';

export type ProviderStatus = 'pending' | 'paid' | 'failed';

export type PaymentProvider = {
  name: string;
  /**
   * Creates a payment and returns the page where the client pays. After paying, the provider sends the client
   * to `${returnBase}/<paymentId>` on this server, which checks the status and goes back to the app.
   */
  create: (p: {
    orderId: number;
    amount: number;
    description: string;
    returnBase: string;
    /**
     * `order-<id>-<attempt>`: the same for a retry after a lost answer, new for each payment that was saved.
     * A provider that supports idempotency keys should return the payment it already made for a key.
     */
    idempotencyKey: string;
  }) => Promise<{
    paymentId: string;
    url: string;
  }>;
  /** Asks the provider for the real status. Redirects and webhooks are never trusted on their own. */
  status: (paymentId: string) => Promise<ProviderStatus>;
  /** Closes an unpaid payment so its page can't be paid any more (the order was cancelled). Optional: not every provider can. */
  cancel?: (paymentId: string) => Promise<void>;
  /**
   * Saved card, optional (the mock test provider only). Receives the number, expiry and CVC once and returns what
   * may be kept: brand, last four digits, expiry and an opaque token. A real provider replaces this with a hosted
   * card setup page, so the number never reaches this server.
   */
  tokenizeCard?: (card: CardInput) => Promise<TokenizedCard>;
  /** Charges a saved card's token. The payment is then read with `status` like any other (a decline is `failed`). */
  chargeToken?: (p: {
    token: string;
    orderId: number;
    amount: number;
    idempotencyKey: string;
  }) => Promise<{ paymentId: string }>;
};

/**
 * Test provider: a page on this server with "Pay" and "Cancel" buttons. No money moves.
 * Statuses live in memory, so a server restart forgets unfinished test payments.
 */
type TestPayment = { status: ProviderStatus; amount: number; returnUrl: string };

export type TestProvider = PaymentProvider & {
  get: (paymentId: string) => TestPayment | undefined;
  complete: (paymentId: string, ok: boolean) => void;
};

export function testProvider(publicUrl: string): TestProvider {
  const payments = new Map<string, TestPayment>();
  const byKey = new Map<string, { paymentId: string; url: string }>();
  return {
    name: 'test',
    create: async ({ amount, returnBase, idempotencyKey }) => {
      const known = byKey.get(idempotencyKey);
      if (known) return known;
      const paymentId = `test_${randomBytes(8).toString('hex')}`;
      byKey.set(idempotencyKey, { paymentId, url: `${publicUrl}/payments/test/${paymentId}` });
      payments.set(paymentId, { status: 'pending', amount, returnUrl: `${returnBase}/${paymentId}` });
      return byKey.get(idempotencyKey)!;
    },
    status: async (paymentId) => payments.get(paymentId)?.status ?? 'failed',
    tokenizeCard: async (card) => {
      const checked = checkCard(card);
      // Test mode takes only the well-known test numbers; a real card number is refused and dropped.
      if (!TEST_CARD_NUMBERS.has(checked.number)) throw new HttpError(400, 'card_test_only');
      return {
        brand: checked.brand,
        last4: checked.number.slice(-4),
        expMonth: checked.expMonth,
        expYear: checked.expYear,
        token: `tok_test_${randomBytes(12).toString('hex')}`,
      };
    },
    chargeToken: async ({ token, amount, idempotencyKey }) => {
      if (!token.startsWith('tok_test_')) throw new HttpError(400, 'card_unavailable');
      const known = byKey.get(idempotencyKey);
      if (known) return { paymentId: known.paymentId };
      const paymentId = `test_${randomBytes(8).toString('hex')}`;
      byKey.set(idempotencyKey, { paymentId, url: '' });
      payments.set(paymentId, { status: 'paid', amount, returnUrl: '' });
      return { paymentId };
    },
    cancel: async (paymentId) => {
      const p = payments.get(paymentId);
      if (p && p.status === 'pending') p.status = 'failed';
    },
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
  payment_url: string | null;
  payment_attempts: number;
};

function row(db: DB, orderId: number, clientId?: number): PaymentRow {
  const r = db
    .prepare(
      `SELECT id, status, total, payment_method, payment_status, payment_id, payment_url, payment_attempts FROM orders WHERE id = ?${clientId ? ' AND client_id = ?' : ''}`,
    )
    .get(...(clientId ? [orderId, clientId] : [orderId])) as PaymentRow | undefined;
  if (!r) throw new HttpError(404, 'not_found');
  return r;
}

/**
 * Starts the card payment for an order and returns the payment page URL. While the previous payment is still
 * open at the provider, its page is returned again: a second payment could charge the client twice.
 * `returnUrl` is the app link the client goes back to; `returnBase` is this server's /payments/return address.
 * With `savedCardToken` the saved card is charged right away: no page, null is returned, and the order becomes paid
 * through the same transition as any card payment (or failed if the card is declined).
 */
export async function startPayment(
  db: DB,
  provider: PaymentProvider,
  clientId: number,
  orderId: number,
  returnUrl: string,
  returnBase: string,
  savedCardToken?: string,
): Promise<string | null> {
  // A cancelled order is never charged.
  const payable = (o: PaymentRow) =>
    o.payment_method === 'card' && (o.payment_status === 'pending' || o.payment_status === 'failed') && o.status !== 'cancelled';
  // The open payment's page can be reopened (unless the saved card is to be charged instead).
  const reusable = (o: PaymentRow) => o.payment_status === 'pending' && !!o.payment_id && !!o.payment_url && !savedCardToken;
  const first = row(db, orderId, clientId);
  if (first.payment_id && payable(first) && !reusable(first)) {
    // A new payment will replace this one: close it at the provider first, so the client can't pay both.
    await closeBeforeReplacing(db, provider, orderId, first.payment_id);
  } else if (first.payment_status === 'pending' && first.payment_id) {
    // An open payment may already be paid (notice missed): check before starting a second one and charging twice.
    await refreshPayment(db, provider, orderId);
  }
  // Read again: the order may have changed during the check, or another Pay request may have finished meanwhile.
  const r = row(db, orderId, clientId);
  if (!payable(r)) {
    throw new HttpError(409, 'nothing_to_pay');
  }
  // Still open but not reusable: another request opened it while this one was closing the old one.
  if (r.payment_status === 'pending' && r.payment_id && !reusable(r)) throw new HttpError(409, 'payment_in_progress');
  if (reusable(r)) {
    // Still open: reopen the same page, and return to wherever the app asked this time.
    db.prepare('UPDATE orders SET payment_return_url = ?, payment_started_at = ? WHERE id = ?').run(
      returnUrl,
      new Date().toISOString(),
      orderId,
    );
    return r.payment_url;
  }
  // Reserved until the provider answers (nothing awaits between the checks above and here), so a second request
  // can't create another payment, and a reschedule can't change the amount (see isPaymentStarting).
  const reserved = startingPayments(db);
  if (reserved.has(orderId)) throw new HttpError(409, 'payment_in_progress');
  reserved.add(orderId);
  try {
    // A crash between create and the save below leaves the attempt number unchanged, so the retry's key is the same.
    const idempotencyKey = `order-${orderId}-${r.payment_attempts + 1}`;
    if (savedCardToken) {
      if (!provider.chargeToken) throw new HttpError(400, 'card_unavailable');
      const { paymentId } = await provider.chargeToken({ token: savedCardToken, orderId, amount: r.total, idempotencyKey });
      db.prepare(
        `UPDATE orders SET payment_id = ?, payment_url = NULL, payment_status = 'pending', payment_return_url = NULL,
           payment_started_at = ?, payment_attempts = payment_attempts + 1 WHERE id = ?`,
      ).run(paymentId, new Date().toISOString(), orderId);
      rememberPayment(db, orderId, paymentId);
      await refreshPayment(db, provider, orderId);
      return null;
    }
    const { paymentId, url } = await provider.create({
      orderId,
      amount: r.total,
      description: `AnYclean cleaning #${orderId}`,
      returnBase,
      idempotencyKey,
    });
    db.prepare(
      `UPDATE orders SET payment_id = ?, payment_url = ?, payment_status = 'pending', payment_return_url = ?,
         payment_started_at = ?, payment_attempts = payment_attempts + 1 WHERE id = ?`,
    ).run(paymentId, url, returnUrl, new Date().toISOString(), orderId);
    rememberPayment(db, orderId, paymentId);
    return url;
  } finally {
    reserved.delete(orderId);
  }
}

/** Keeps the order's new payment id for good, and marks the ones before it as replaced (see the sweep). */
function rememberPayment(db: DB, orderId: number, paymentId: string) {
  db.prepare('INSERT OR IGNORE INTO order_payments (payment_id, order_id) VALUES (?, ?)').run(paymentId, orderId);
  db.prepare(
    'UPDATE order_payments SET replaced_at = ? WHERE order_id = ? AND payment_id != ? AND replaced_at IS NULL',
  ).run(new Date().toISOString(), orderId, paymentId);
}

/**
 * Before a new payment replaces the order's earlier one, the earlier one is closed at the provider and checked
 * again: a page left open could otherwise be paid as well, and the client charged twice. If it turns out paid, the
 * order is paid by it and nothing new is charged. One that can't be closed refuses the new payment.
 */
async function closeBeforeReplacing(db: DB, provider: PaymentProvider, orderId: number, paymentId: string) {
  if ((await provider.status(paymentId)) === 'pending') {
    if (!provider.cancel) throw new HttpError(409, 'payment_still_open');
    await provider.cancel(paymentId).catch((err) => {
      console.error(`Closing payment ${paymentId} of order ${orderId} failed`, err);
      throw new HttpError(409, 'payment_still_open');
    });
  }
  if ((await refreshPayment(db, provider, orderId)) === 'pending') throw new HttpError(409, 'payment_still_open');
}

// Orders whose payment is being created at the provider, per database (this server is a single process).
const starting = new WeakMap<DB, Set<number>>();
function startingPayments(db: DB): Set<number> {
  let set = starting.get(db);
  if (!set) starting.set(db, (set = new Set()));
  return set;
}

/** A payment is being created for the order's current total right now: the total must not change until it is saved. */
export function isPaymentStarting(db: DB, orderId: number): boolean {
  return startingPayments(db).has(orderId);
}

/**
 * Asks the provider about the order's payment and saves the answer. Safe to call any number of times.
 * Money that arrives for a cancelled order is recorded as `refund_due`, never as a plain payment.
 * With `paymentId` (a return or notice for it), an earlier payment that a newer one replaced is checked instead.
 */
export async function refreshPayment(
  db: DB,
  provider: PaymentProvider,
  orderId: number,
  paymentId?: string,
): Promise<PaymentStatus> {
  const r = row(db, orderId);
  if (paymentId && paymentId !== r.payment_id) return refreshReplaced(db, provider, orderId, paymentId);
  if (!r.payment_id || (r.payment_status !== 'pending' && r.payment_status !== 'failed')) return r.payment_status;
  const status = await provider.status(r.payment_id);
  if (status === 'pending') return 'pending';
  // The order's status is read in the same statement, so a cancel that lands meanwhile is not missed.
  // Only the request that actually changes the status tells the client (the return page and the provider's
  // notice often check at the same moment).
  const { changes } = db
    .prepare(
      `UPDATE orders SET payment_status = CASE WHEN ? = 'paid' AND status = 'cancelled' THEN 'refund_due' ELSE ? END
       WHERE id = ? AND payment_id = ? AND payment_status = ?`,
    )
    .run(status, status, orderId, r.payment_id, r.payment_status);
  const now = row(db, orderId).payment_status;
  if (changes && now !== r.payment_status) {
    if (now === 'paid') {
      notifyOrder(db, orderId, 'paid');
      startDispatch(db, orderId);
    }
    if (now === 'failed') notifyOrder(db, orderId, 'payment_failed');
  }
  return now;
}

/**
 * An earlier payment that a newer one replaced may still be paid (its page left open, a late settlement). If the
 * order's own payment failed (or is still open and can be closed), the order is paid by this one instead; otherwise
 * the client paid twice: it is kept as `extra_paid_at` and the owner is alerted, so a dispatcher refunds it.
 */
async function refreshReplaced(db: DB, provider: PaymentProvider, orderId: number, paymentId: string) {
  const known = db
    .prepare('SELECT 1 FROM order_payments WHERE payment_id = ? AND order_id = ? AND extra_paid_at IS NULL')
    .get(paymentId, orderId);
  if (!known || (await provider.status(paymentId)) !== 'paid') return row(db, orderId).payment_status;
  let r = row(db, orderId);
  if (r.payment_status === 'pending' && r.payment_id && r.payment_id !== paymentId && provider.cancel) {
    // The newer payment is still open: close it, so the client doesn't pay a third time.
    await provider.cancel(r.payment_id);
    await refreshPayment(db, provider, orderId);
    r = row(db, orderId);
  }
  if (r.payment_id === paymentId) return r.payment_status; // another check took it on meanwhile
  if (r.payment_status === 'failed') {
    const { changes } = db
      .prepare(
        `UPDATE orders SET payment_id = ?, payment_url = NULL,
           payment_status = CASE WHEN status = 'cancelled' THEN 'refund_due' ELSE 'paid' END
         WHERE id = ? AND payment_id = ? AND payment_status = 'failed'`,
      )
      .run(paymentId, orderId, r.payment_id);
    const now = row(db, orderId).payment_status;
    if (changes && now === 'paid') {
      notifyOrder(db, orderId, 'paid');
      startDispatch(db, orderId);
    }
    if (changes) return now;
  }
  const { changes } = db
    .prepare('UPDATE order_payments SET extra_paid_at = ? WHERE payment_id = ? AND extra_paid_at IS NULL')
    .run(new Date().toISOString(), paymentId);
  if (changes) {
    console.error(`Order ${orderId} was paid twice: payment ${paymentId} is to be refunded`);
    alertExtraPayment(db, orderId, paymentId);
  }
  return row(db, orderId).payment_status;
}

/** One provider call in a sweep gives up after this long, so a hanging bank can't hold up the other orders for good. */
const PROVIDER_TIMEOUT_MS = 8000;

/** The provider with each status and cancel call failing after `ms` (the abandoned call is left to finish by itself). */
function withTimeouts(provider: PaymentProvider, ms: number): PaymentProvider {
  const limited = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A) => {
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Payment provider call timed out after ${ms} ms`)), ms);
      });
      return Promise.race([fn(...args), timeout]).finally(() => clearTimeout(timer));
    };
  return {
    ...provider,
    status: limited(provider.status),
    cancel: provider.cancel && limited(provider.cancel),
  };
}

/** A payment that failed on an order cancelled less than this long ago is still rechecked: it may settle late. */
const FAILED_RECHECK_HOURS = 48;

/**
 * Checks every payment still open at the provider, cancelled orders included: the client may have paid at the bank
 * and never come back to the app (closed it, lost the notice, cancelled or deleted the account). A cancelled order
 * whose payment turns out paid becomes `refund_due`; one still unpaid is closed at the provider, if it can, so the
 * page can't be paid later. Failed payments of recently cancelled orders are rechecked too (a bank can settle late),
 * and so are payments replaced by a newer one in that time (see refreshReplaced).
 * One order failing doesn't stop the rest; the first error is thrown at the end.
 */
export async function sweepPayments(
  db: DB,
  rawProvider: PaymentProvider,
  now = Date.now(),
  timeoutMs = PROVIDER_TIMEOUT_MS,
) {
  const provider = withTimeouts(rawProvider, timeoutMs);
  const recent = new Date(now - FAILED_RECHECK_HOURS * 3_600_000).toISOString();
  const open = db
    .prepare(
      `SELECT id, status, payment_id FROM orders
       WHERE payment_id IS NOT NULL AND (payment_status = 'pending'
         OR (payment_status = 'failed' AND status = 'cancelled'
             AND (SELECT MAX(at) FROM order_events WHERE order_id = orders.id AND status = 'cancelled') >= ?))`,
    )
    .all(recent) as { id: number; status: string; payment_id: string }[];
  let failure: unknown;
  for (const o of open) {
    try {
      await closeIfCancelled(db, provider, o.id, o.status === 'cancelled');
    } catch (err) {
      console.error(`Payment check failed for order ${o.id}`, err);
      failure ??= err;
    }
  }
  // Payments replaced by a newer one in the same window: one may still be paid, and must not be lost.
  const replaced = db
    .prepare(
      `SELECT p.order_id, p.payment_id FROM order_payments p JOIN orders o ON o.id = p.order_id
       WHERE p.replaced_at >= ? AND p.extra_paid_at IS NULL AND p.payment_id != o.payment_id`,
    )
    .all(recent) as { order_id: number; payment_id: string }[];
  for (const p of replaced) {
    try {
      await refreshPayment(db, provider, p.order_id, p.payment_id);
    } catch (err) {
      console.error(`Payment check failed for order ${p.order_id}`, err);
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

/** Checks the payment; if the order is cancelled and the payment still unpaid, closes it at the provider (if it can). */
async function closeIfCancelled(db: DB, provider: PaymentProvider, orderId: number, cancelled: boolean) {
  const now = await refreshPayment(db, provider, orderId);
  const paymentId = row(db, orderId).payment_id;
  if (now === 'pending' && cancelled && provider.cancel && paymentId) {
    await provider.cancel(paymentId);
    await refreshPayment(db, provider, orderId);
  }
}

/**
 * Right after orders were cancelled by the server: a payment page still open for them is checked and closed now,
 * not on the next sweep, so it can't be paid in between. Failures are left to the next sweep.
 */
export async function closePayments(db: DB, rawProvider: PaymentProvider, orderIds: number[]) {
  const provider = withTimeouts(rawProvider, PROVIDER_TIMEOUT_MS);
  for (const id of orderIds) {
    if (!row(db, id).payment_id) continue;
    try {
      await closeIfCancelled(db, provider, id, true);
    } catch (err) {
      console.error(`Closing the payment of order ${id} failed`, err);
    }
  }
}

/** The order a payment belongs to: its current one, or an earlier one it replaced (pass `paymentId` on to refreshPayment). */
export function findPayment(
  db: DB,
  paymentId: string,
): { orderId: number; returnUrl: string | null; paymentId: string } | null {
  const r = db
    .prepare(
      `SELECT id, payment_return_url FROM orders WHERE payment_id = ?
       UNION ALL
       SELECT o.id, o.payment_return_url FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE p.payment_id = ?
       LIMIT 1`,
    )
    .get(paymentId, paymentId) as { id: number; payment_return_url: string | null } | undefined;
  return r ? { orderId: r.id, returnUrl: r.payment_return_url, paymentId } : null;
}

/**
 * Where the client goes back after paying: app links, local web pages and pages of the app's own web origins
 * (`webOrigins`, e.g. https://havaqarar.am), never other sites. Origins are compared exactly after parsing,
 * so https://havaqarar.am@evil.com and https://havaqarar.am.evil.com don't pass.
 */
export function isAllowedReturnUrl(url: string, webOrigins: readonly string[] = []): boolean {
  if (/^(havaqarar|exps?):\/\//.test(url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  return webOrigins.some((o) => originOf(o) === parsed.origin);
}

/** The normalized origin of a configured web address, or null if it isn't one. */
function originOf(address: string): string | null {
  try {
    const u = new URL(address);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}
