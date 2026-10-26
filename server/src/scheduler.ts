// What the server does every 5 minutes: cleaner reminders, and once a day the photo cleanup.
import type { DB } from './db';
import type { ErrorReporter } from './services/errorReporting';
import { runDaily } from './services/jobs';
import type { PhotoStorage } from './services/photoStorage';
import { cleanupPhotos } from './services/photos';
import { type CleanerNotifier, sendReminders } from './services/reminders';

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
}: {
  db: DB;
  notifier: CleanerNotifier;
  photos: PhotoStorage;
  reportError?: ErrorReporter;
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
      await guarded('reminders', () => sendReminders(db, notifier, new Date(now)));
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
    } finally {
      running = false;
    }
  };
}
