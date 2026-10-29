/** How long in-flight requests get to finish after SIGTERM/SIGINT before their connections are cut. */
export const SHUTDOWN_TIMEOUT_MS = 8000;

type Closable = {
  close(cb: (err?: Error) => void): unknown;
  /** Missing on HTTP/2 servers, which this server isn't. */
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
};

/**
 * The function to call on SIGTERM/SIGINT: stop accepting connections, let in-flight requests (and a running
 * scheduler job) finish for up to `timeoutMs`, stop the timers, checkpoint the WAL and close the database, then
 * exit 0 (1 if the database could not be closed). Runs once, however many signals arrive.
 */
export function createShutdown<T>({
  server,
  db,
  timers,
  clearTimer,
  running = async () => {},
  flush = async () => {},
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
  exit,
  log = console.log,
}: {
  server: Closable;
  db: { pragma(source: string): unknown; close(): unknown };
  timers: T[];
  clearTimer: (timer: T) => void;
  /** Resolves when the scheduler job running right now (if any) is done. */
  running?: () => Promise<unknown>;
  /** Sends pending error reports. */
  flush?: () => Promise<unknown>;
  timeoutMs?: number;
  exit: (code: number) => void;
  log?: (message: string) => void;
}) {
  let started: Promise<void> | undefined;

  const run = async (signal: string) => {
    log(`${signal}: shutting down`);
    for (const timer of timers) clearTimer(timer);
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // Keep-alive connections with no request in them would hold the server open until the timeout.
    server.closeIdleConnections?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const outcome = await Promise.race([Promise.all([closed, running()]).then(() => 'done' as const), timedOut]);
    clearTimeout(timer);
    if (outcome === 'timeout') {
      log(`Requests still running after ${timeoutMs} ms: closing their connections`);
      server.closeAllConnections?.();
    }
    try {
      await flush().catch(() => {});
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
      exit(0);
    } catch (err) {
      console.error('Closing the database failed', err);
      exit(1);
    }
  };

  return (signal: string) => (started ??= run(signal));
}
