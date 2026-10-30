// Optional error tracking with Sentry (SENTRY_DSN), sent straight to Sentry's HTTP endpoint (no SDK).
// Only server errors go out: the error's type, message and stack, plus a short context such as
// { source: 'http', method: 'POST', path: '/orders/12/photos' }. Never request bodies, headers, query strings
// or database rows; messages and context are scrubbed of phone numbers, tokens, secrets and e-mail addresses.
import { randomBytes } from 'node:crypto';

export type ErrorContext = Record<string, string | number | undefined>;
export type ErrorReporter = (err: unknown, context?: ErrorContext) => void;

/** Context keys that may hold personal data; they are never sent even if a caller passes them. */
const PRIVATE_KEYS = /phone|address|name|notes|comment|token|secret|password|auth|cookie|code|location|lat|lng|card|cvc|cvv|pan|expiry|holder/i;

/** Removes phone numbers, tokens, secrets and e-mail addresses from a piece of text. */
export function scrub(text: string): string {
  return (
    text
      .replace(/Bearer\s+[^\s"',]+/gi, 'Bearer [token]')
      .replace(/Basic\s+[A-Za-z0-9+/=]{8,}/g, 'Basic [credentials]')
      .replace(/\b(secret|sig|token|password|key|code)=[^&\s"']+/gi, '$1=[redacted]')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
      // Long hex or base64 runs: session tokens, signatures, keys.
      .replace(/[A-Za-z0-9_+/=-]{20,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m))
      // Phone numbers: 7+ digits, maybe with a leading + and spaces, dashes or brackets in between.
      .replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[phone]' : m))
  );
}

/** Context minus private keys, with the values scrubbed. */
export function cleanContext(context: ErrorContext = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(context)) {
    if (v === undefined || PRIVATE_KEYS.test(k)) continue;
    out[k] = scrub(String(v));
  }
  return out;
}

type Frame = { function?: string; filename?: string; lineno?: number; colno?: number; in_app?: boolean };

/** V8 stack lines → Sentry frames, oldest call first (as Sentry wants them). */
export function parseStack(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/);
    if (!m) continue;
    const filename = m[2].replace(/^file:\/\//, '');
    frames.push({
      function: m[1] ?? '<anonymous>',
      filename,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    });
  }
  return frames.reverse();
}

type DsnParts = { url: string; publicKey: string };

/** https://<key>@<host>/<project> → the envelope address and the key. Throws on a malformed DSN. */
export function parseDsn(dsn: string): DsnParts {
  const u = new URL(dsn);
  const project = u.pathname.split('/').filter(Boolean).pop();
  if (!u.username || !project || !/^https?:$/.test(u.protocol)) throw new Error('SENTRY_DSN is not a Sentry DSN');
  const prefix = u.pathname.slice(0, u.pathname.lastIndexOf('/'));
  return { url: `${u.protocol}//${u.host}${prefix}/api/${project}/envelope/`, publicKey: u.username };
}

/** At most this many reports a minute: a crash loop must not flood Sentry (or the free plan's quota). */
const MAX_PER_MINUTE = 30;

export function sentryReporter(
  dsn: string,
  {
    environment = 'production',
    release,
    fetch: doFetch = fetch,
    now = () => Date.now(),
  }: { environment?: string; release?: string; fetch?: typeof fetch; now?: () => number } = {},
): ErrorReporter & { flush(): Promise<void> } {
  const { url, publicKey } = parseDsn(dsn);
  let windowStart = 0;
  let sentInWindow = 0;
  const pending = new Set<Promise<void>>();

  const report = (err: unknown, context?: ErrorContext) => {
    const t = now();
    if (t - windowStart >= 60_000) {
      windowStart = t;
      sentInWindow = 0;
    }
    if (++sentInWindow > MAX_PER_MINUTE) return;

    const error = err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'Non-error thrown');
    const eventId = randomBytes(16).toString('hex');
    const event = {
      event_id: eventId,
      timestamp: t / 1000,
      platform: 'node',
      level: 'error',
      environment,
      ...(release ? { release } : {}),
      exception: {
        values: [
          {
            type: error.name || 'Error',
            value: scrub(error.message),
            stacktrace: { frames: parseStack(error.stack) },
          },
        ],
      },
      tags: cleanContext(context),
    };
    const body = [
      JSON.stringify({ event_id: eventId, sent_at: new Date(t).toISOString() }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify(event),
    ].join('\n');
    const sending = doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=havaqarar-server/1.0`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    })
      .then((res) => {
        if (!res.ok) console.error(`Sentry refused an error report: HTTP ${res.status}`);
      })
      .catch((e) => console.error('Could not send an error report to Sentry', e))
      .finally(() => pending.delete(sending));
    pending.add(sending);
  };
  return Object.assign(report, {
    /** Waits for reports on the way (before exiting after a crash; tests). */
    async flush() {
      await Promise.all([...pending]);
    },
  });
}

/** How long a crashing server waits for its last report to reach Sentry before exiting. */
export const CRASH_FLUSH_MS = 2_000;

/**
 * For an uncaught exception: logs it, reports it, waits for the report to be sent (at most `flushMs`, so a hung
 * network can't keep a broken process alive), then exits with code 1 for the supervisor to restart it.
 */
export async function crashAndExit(
  err: unknown,
  reporter: (ErrorReporter & { flush?: () => Promise<void> }) | undefined,
  { exit = (code: number) => process.exit(code), flushMs = CRASH_FLUSH_MS }: { exit?: (code: number) => void; flushMs?: number } = {},
) {
  console.error('Uncaught exception, exiting', err);
  try {
    reporter?.(err, { source: 'uncaught' });
    if (reporter?.flush) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, flushMs);
      });
      await Promise.race([reporter.flush(), timeout]).finally(() => clearTimeout(timer));
    }
  } catch (e) {
    console.error('Could not report the crash', e);
  }
  exit(1);
}
