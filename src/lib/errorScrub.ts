// Removes personal data from error reports before they leave the phone (see errorTracking.ts).
// Mirrors the server's rules in server/src/services/errorReporting.ts and adds what only the app has:
// map coordinates, sign-in codes, push tokens, and Sentry's breadcrumbs, request info and device name.
// Plain shapes are used instead of Sentry's types so this file works (and is tested) without the SDK.

/** Keys that may hold personal data; their values are never sent. */
const PRIVATE_KEYS =
  /phone|address|name|notes|comment|token|secret|password|auth|cookie|code|location|latitude|longitude|^(lat|lng|lon)$|coord|street|apartment|entrance|floor|email|body|data|query|card|cvc|cvv|^pan$|expiry|holder|exp(month|year)/i;

/** Removes phone numbers, codes, tokens, secrets, e-mail addresses, coordinates and query strings from text. */
export function scrub(text: string): string {
  return (
    text
      .replace(/Bearer\s+[^\s"',]+/gi, 'Bearer [token]')
      .replace(/Basic\s+[A-Za-z0-9+/=]{8,}/g, 'Basic [credentials]')
      .replace(/Expo(?:nent)?PushToken\[[^\]]*\]/g, '[push token]')
      // Query strings and fragments of addresses: they can carry tokens, signatures and form values.
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, '$1')
      .replace(/\b(secret|sig|token|password|key|code|phone|lat|lng|lon)=[^&\s"']+/gi, '$1=[redacted]')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
      // Long hex or base64 runs: session tokens, signatures, keys.
      .replace(/[A-Za-z0-9_+/=-]{20,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m))
      // Map coordinates: a number with 4+ decimals (about 10 m), e.g. 40.18111 or 44.5136.
      .replace(/-?\b\d{1,3}\.\d{4,}\b/g, '[coord]')
      // Phone numbers: 7+ digits, maybe with a leading + and spaces, dashes or brackets in between.
      .replace(/\+?\(?\d[\d\s().-]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[phone]' : m))
      // Sign-in codes are 6 digits.
      .replace(/\b\d{6}\b/g, '[code]')
  );
}

/** A path or address without its query string and fragment. */
export function stripQuery(url: string): string {
  return url.replace(/[?#].*$/s, '');
}

type Json = unknown;

/**
 * Objects and arrays copied with private keys dropped and every string scrubbed; at most a few levels deep.
 * `dropKeys` defaults to every key that may hold personal data.
 */
export function scrubValue(value: Json, dropKeys: RegExp = PRIVATE_KEYS, depth = 0): Json {
  if (typeof value === 'string') return scrub(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 4) return '[object]';
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, dropKeys, depth + 1));
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || dropKeys.test(k)) continue;
    out[k] = scrubValue(v, dropKeys, depth + 1);
  }
  return out;
}

/**
 * Sentry's own contexts (device, os, app, react…) use keys like `name` and `app_name` for harmless values,
 * so only the clearly private ones are dropped there; strings are still scrubbed.
 */
const PRIVATE_CONTEXT_KEYS = /phone|address|token|secret|password|cookie|email|location|latitude|longitude|^(lat|lng|lon)$|coord|^user|body|query|card|cvc|cvv|^pan$|expiry|holder|exp(month|year)/i;

export type BreadcrumbLike = {
  type?: string;
  category?: string;
  message?: string;
  data?: Record<string, Json>;
  [key: string]: Json;
};

/**
 * A breadcrumb safe to send, or null to drop it.
 * Taps are dropped (their labels can be names or addresses); requests keep only method, path and status;
 * navigation keeps route names without parameters; console lines keep only their scrubbed message.
 */
export function scrubBreadcrumb<B extends BreadcrumbLike>(crumb: B): B | null {
  const category = crumb.category ?? '';
  if (category === 'touch' || category.startsWith('ui.')) return null;
  const out: B = { ...crumb };
  if (out.message !== undefined) out.message = scrub(String(out.message));
  if (category === 'xhr' || category === 'fetch' || crumb.type === 'http') {
    const data = crumb.data ?? {};
    out.data = {
      ...(typeof data.method === 'string' ? { method: data.method } : {}),
      ...(typeof data.url === 'string' ? { url: scrub(stripQuery(data.url)) } : {}),
      ...(typeof data.status_code === 'number' ? { status_code: data.status_code } : {}),
    };
    return out;
  }
  if (category === 'navigation') {
    const data = crumb.data ?? {};
    out.data = {};
    for (const key of ['from', 'to']) {
      if (typeof data[key] === 'string') out.data[key] = scrub(stripQuery(data[key] as string));
    }
    return out;
  }
  if (category === 'console') {
    delete out.data;
    return out;
  }
  if (out.data) out.data = scrubValue(out.data) as Record<string, Json>;
  return out;
}

type Frame = { filename?: string; abs_path?: string; vars?: Json; [key: string]: Json };
type ExceptionLike = { value?: string; stacktrace?: { frames?: Frame[] }; [key: string]: Json };

export type EventLike = {
  message?: string | { message?: string; formatted?: string; params?: Json };
  exception?: { values?: ExceptionLike[] };
  breadcrumbs?: BreadcrumbLike[];
  request?: { url?: string; [key: string]: Json };
  user?: Json;
  server_name?: string;
  tags?: Record<string, Json>;
  extra?: Record<string, Json>;
  contexts?: Record<string, Record<string, Json> | undefined>;
  [key: string]: Json;
};

function scrubFrame(frame: Frame): Frame {
  const out = { ...frame };
  delete out.vars;
  if (typeof out.filename === 'string') out.filename = stripQuery(out.filename);
  if (typeof out.abs_path === 'string') out.abs_path = stripQuery(out.abs_path);
  return out;
}

/** An error report with personal data removed (a copy; the input is not changed). */
export function scrubEvent<E extends EventLike>(event: E): E {
  const out: E = { ...event };

  if (typeof out.message === 'string') out.message = scrub(out.message);
  else if (out.message) {
    out.message = {
      ...(out.message.message ? { message: scrub(out.message.message) } : {}),
      ...(out.message.formatted ? { formatted: scrub(out.message.formatted) } : {}),
    };
  }

  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((ex) => ({
        ...ex,
        ...(ex.value !== undefined ? { value: scrub(String(ex.value)) } : {}),
        ...(ex.stacktrace?.frames ? { stacktrace: { ...ex.stacktrace, frames: ex.stacktrace.frames.map(scrubFrame) } } : {}),
      })),
    };
  }

  if (out.breadcrumbs) {
    out.breadcrumbs = out.breadcrumbs.map((b) => scrubBreadcrumb(b)).filter((b): b is BreadcrumbLike => b !== null);
  }

  // Request details: only the address without its query string. No headers, cookies or body.
  if (out.request) out.request = out.request.url ? { url: scrub(stripQuery(out.request.url)) } : undefined;
  if (!out.request) delete out.request;

  // The app never identifies the person to Sentry, and the machine name is not ours to send.
  delete out.user;
  delete out.server_name;

  if (out.tags) out.tags = scrubValue(out.tags) as Record<string, Json>;
  if (out.extra) out.extra = scrubValue(out.extra) as Record<string, Json>;

  if (out.contexts) {
    const contexts: NonNullable<EventLike['contexts']> = {};
    for (const [k, ctx] of Object.entries(out.contexts)) {
      if (!ctx || PRIVATE_CONTEXT_KEYS.test(k)) continue;
      const clean = scrubValue(ctx, PRIVATE_CONTEXT_KEYS) as Record<string, Json>;
      // The device name is often the owner's name ("Anna's iPhone").
      if (k === 'device') delete clean.name;
      contexts[k] = clean;
    }
    out.contexts = contexts;
  }
  return out;
}
