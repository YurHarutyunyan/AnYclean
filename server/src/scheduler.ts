// What the server does every 5 minutes: open card payments, orders nobody paid for or took in time, the next orders of repeat bookings, arrival times of cleaners on their way,
// cleaner reminders (including about those), the client's check of finished jobs (a reminder, then confirming by itself), reminders to draft cleaner applicants (daytime only), and once a day the photo cleanup and the cleaners' reliability scores.
import type { DB } from './db';
import type { ErrorReporter } from './services/errorReporting';
import { sendDraftReminders } from './services/draftReminders';
import { expireOrders } from './services/expiry';
import { purgeIdempotencyKeys } from './services/idempotency';
import { runDaily } from './services/jobs';
import { closePayments, type PaymentProvider, sweepPayments } from './services/payments';
import type { PhotoStorage } from './services/photoStorage';
import { cleanupPhotos } from './services/photos';
import { autoConfirmDue, sendConfirmationReminders } from './services/quality';
import { refreshAllReliability } from './services/reliability';
import { type CleanerNotifier, sendReminders } from './services/reminders';
import { createRepeatOrders } from './services/repeats';
import { refreshEtas } from './services/routing';

export const SCHEDULER_INTERVAL_MS = 5 * 60_000;

/**
 * One run of the scheduled jobs. Each job's failure is logged and reported without stopping the others.
 * Returns the run function; a call while a run is still going does nothing.
 */
export function scheduler({
  db,
  notifier,
  photos,
  reportError,
  cardPayments = false,
  payments,
}: {
  db: DB;
  notifier: CleanerNotifier;
  photos: PhotoStorage;
  reportError?: ErrorReporter;
  /** A card payment provider is set up; without one, card repeats create cash orders. */
  cardPayments?: boolean;
  /** The card payment provider: its open payments are checked every run. */
  payments?: PaymentProvider | null;
}) {
  // A slow run (SMS provider timing out) must not overlap the next one and text the same cleaner twice.
  let running = false;
  const guarded = async (job: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      console.error(`Scheduled job failed: ${job}`, err);
      reportError?.(err, { source: 'scheduler', job });
    }
  };
  return async function tick(now = Date.now()) {
    if (running) return;
    running = true;
    try {
      await guarded('repeat-orders', async () => {
        const created = createRepeatOrders(db, new Date(now), { cardPayments });
        if (created.length) console.log(`Repeat bookings: created orders ${created.map((id) => `#${id}`).join(', ')}`);
      });
      // A failed (or absent) check means a payment may have been made without being seen: nothing is called unpaid then.
      let paymentsChecked = !payments;
      if (payments) {
        await guarded('payments', async () => {
          await sweepPayments(db, payments);
          paymentsChecked = true;
        });
      }
      // After the payment check, so a payment made meanwhile is seen before its order is called unpaid.
      await guarded('expire-orders', async () => {
        const closed = expireOrders(db, now, { unpaid: paymentsChecked });
        if (payments) await closePayments(db, payments, closed);
        if (closed.length) console.log(`Expired orders: cancelled ${closed.map((id) => `#${id}`).join(', ')}`);
      });
      await guarded('arrival-times', () => refreshEtas(db, now));
      await guarded('reminders', () => sendReminders(db, notifier, new Date(now)));
      await guarded('confirmations', async () => {
        const confirmed = autoConfirmDue(db, now);
        if (confirmed.length) console.log(`Confirmed by timeout: orders ${confirmed.map((id) => `#${id}`).join(', ')}`);
        sendConfirmationReminders(db, now);
      });
      await guarded('draft-reminders', async () => {
        const sent = sendDraftReminders(db, now);
        if (sent) console.log(`Draft reminders: ${sent} sent`);
      });
      await guarded('photo-cleanup', () =>
        runDaily(
          db,
          'photo-cleanup',
          async () => {
            const removed = await cleanupPhotos(db, photos, now);
            if (removed.rows || removed.files) {
              console.log(`Photo cleanup: removed ${removed.files} orphaned files, ${removed.rows} rows`);
            }
          },
          now,
        ),
      );
      await guarded('reliability-refresh', () =>
        runDaily(db, 'reliability-refresh', async () => void refreshAllReliability(db, now), now),
      );
      await guarded('idempotency-cleanup', () =>
        runDaily(db, 'idempotency-cleanup', async () => void purgeIdempotencyKeys(db, now), now),
      );
    } finally {
      running = false;
    }
  };
}
