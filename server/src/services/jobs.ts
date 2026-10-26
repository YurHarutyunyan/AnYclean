import type { DB } from '../db';

const DAY_MS = 86_400_000;

/**
 * Runs `job` when it hasn't run in the last 24 hours (remembered in job_runs, so restarts don't repeat it).
 * Called from the 5-minute scheduler. The run is recorded before it starts: a failing job waits a day
 * (it is reported) instead of failing again every 5 minutes. Returns whether it ran.
 */
export async function runDaily(db: DB, name: string, job: () => Promise<unknown>, now = Date.now()) {
  const claimed = db
    .prepare(
      `INSERT INTO job_runs (name, last_run_at) VALUES (?, ?)
       ON CONFLICT(name) DO UPDATE SET last_run_at = excluded.last_run_at WHERE job_runs.last_run_at <= ?`,
    )
    .run(name, now, now - DAY_MS).changes;
  if (!claimed) return false;
  await job();
  return true;
}
