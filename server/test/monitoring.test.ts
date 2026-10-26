import assert from 'node:assert/strict';
import { describe, it } from 'node:test';


import { createApp } from '../src/app';
import { openDb } from '../src/db';
import {
  cleanContext,
  crashAndExit,
  type ErrorContext,
  parseDsn,
  parseStack,
  scrub,
  sentryReporter,
} from '../src/services/errorReporting';
import { memoryPhotoStorage } from '../src/services/photoStorage';

describe('health check', () => {
  it('answers ok while the database works, 503 when it does not', async () => {
    const db = openDb(':memory:');
    const app = createApp(db, { photos: memoryPhotoStorage() });
    const ok = await app.request('/health');
    assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }]);
    db.close();
    const down = await app.request('/health');
    assert.deepEqual([down.status, await down.json()], [503, { ok: false, error: 'database' }]);
  });
});

describe('error reports', () => {
  it('reports unexpected errors with the method and path only', async () => {
    const reported: { err: unknown; context?: ErrorContext }[] = [];
    const db = openDb(':memory:');
    const app = createApp(db, { photos: memoryPhotoStorage(), reportError: (err, context) => reported.push({ err, context }) });
    // Break the database under a route that needs it.
    db.exec('DROP TABLE order_photos');
    const res = await app.request('/photos/1?exp=1&sig=secret-signature');
    assert.equal(res.status, 500);
    assert.equal(reported.length, 1);
    assert.deepEqual(reported[0].context, { source: 'http', method: 'GET', path: '/photos/1' });
    // Expected errors (404, 400, 401) are not reported.
    await app.request('/nope');
    await app.request('/orders');
    assert.equal(reported.length, 1);
  });

  it('scrubs phone numbers, tokens, secrets and e-mail addresses', () => {
    assert.equal(scrub('client +374 91 12-34-56 called'), 'client [phone] called');
    assert.equal(scrub('number 091123456'), 'number [phone]');
    assert.equal(scrub('Authorization: Bearer abc123def456'), 'Authorization: Bearer [token]');
    assert.equal(scrub('/sms/inbound?secret=hunter2&x=1'), '/sms/inbound?secret=[redacted]&x=1');
    assert.equal(scrub(`token ${'a1'.repeat(32)} leaked`), 'token [token] leaked');
    assert.equal(scrub('mail anna@example.am now'), 'mail [email] now');
    assert.equal(scrub('SQLITE_BUSY: database is locked'), 'SQLITE_BUSY: database is locked');
    assert.equal(scrub('order 12 at 10:00'), 'order 12 at 10:00');
  });

  it('drops context keys that may hold personal data', () => {
    assert.deepEqual(
      cleanContext({ source: 'http', path: '/orders/1', phone: '+37491123456', address: 'Abovyan 1', token: 'x', job: undefined }),
      { source: 'http', path: '/orders/1' },
    );
  });

  it('reads stack frames, oldest call first', () => {
    const frames = parseStack(
      'Error: x\n    at inner (/app/dist/src/index.js:10:5)\n    at async outer (file:///app/node_modules/hono/x.js:2:3)\n    at /app/a.js:1:1',
    );
    assert.deepEqual(
      frames.map((f) => [f.function, f.filename, f.lineno, f.in_app]),
      [
        ['<anonymous>', '/app/a.js', 1, true],
        ['async outer', '/app/node_modules/hono/x.js', 2, false],
        ['inner', '/app/dist/src/index.js', 10, true],
      ],
    );
  });

  it('parses a DSN into the envelope address', () => {
    assert.deepEqual(parseDsn('https://abc123@o42.ingest.de.sentry.io/4507'), {
      url: 'https://o42.ingest.de.sentry.io/api/4507/envelope/',
      publicKey: 'abc123',
    });
    assert.throws(() => parseDsn('https://sentry.io/'), /not a Sentry DSN/);
  });

  it('sends a scrubbed event to Sentry, at most 30 a minute', async () => {
    const posts: { url: string; init: RequestInit }[] = [];
    let t = 1_700_000_000_000;
    const report = sentryReporter('https://pubkey@o1.ingest.sentry.io/99', {
      environment: 'test',
      now: () => t,
      fetch: (async (url: string, init: RequestInit) => {
        posts.push({ url, init });
        return new Response('{}');
      }) as typeof fetch,
    });
    report(new Error('Could not text +37491123456'), { source: 'scheduler', job: 'reminders', phone: '+37491123456' });
    await report.flush();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, 'https://o1.ingest.sentry.io/api/99/envelope/');
    const headers = posts[0].init.headers as Record<string, string>;
    assert.match(headers['X-Sentry-Auth'], /sentry_key=pubkey/);
    const [envelope, item, eventText] = String(posts[0].init.body).split('\n');
    const event = JSON.parse(eventText);
    assert.equal(JSON.parse(item).type, 'event');
    assert.equal(JSON.parse(envelope).event_id, event.event_id);
    assert.equal(event.environment, 'test');
    assert.equal(event.exception.values[0].value, 'Could not text [phone]');
    assert.ok(event.exception.values[0].stacktrace.frames.length > 0);
    assert.deepEqual(event.tags, { source: 'scheduler', job: 'reminders' });
    assert.ok(!String(posts[0].init.body).includes('37491123456'));

    for (let i = 0; i < 40; i++) report(new Error('loop'));
    await report.flush();
    assert.equal(posts.length, 30);
    t += 60_000;
    report(new Error('later'));
    await report.flush();
    assert.equal(posts.length, 31);
  });

  it('never throws when Sentry is unreachable', async () => {
    const report = sentryReporter('https://k@sentry.example/1', {
      fetch: (async () => Promise.reject(new Error('offline'))) as typeof fetch,
    });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      report('a string was thrown');
      await report.flush();
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 1);
  });

  it('reports an uncaught exception, waits for it to be sent, then exits with 1', async () => {
    const events: string[] = [];
    const reporter = Object.assign((err: unknown, ctx?: ErrorContext) => events.push(`report ${ctx?.source}`), {
      flush: async () => {
        await new Promise((r) => setTimeout(r, 20));
        events.push('flushed');
      },
    });
    await crashAndExit(new Error('boom'), reporter, { exit: (code) => events.push(`exit ${code}`) });
    assert.deepEqual(events, ['report uncaught', 'flushed', 'exit 1']);
  });

  it('exits after the flush limit when Sentry hangs, and without a reporter', async () => {
    const codes: number[] = [];
    const hung = Object.assign(() => {}, { flush: () => new Promise<void>(() => {}) });
    const started = Date.now();
    await crashAndExit(new Error('boom'), hung, { exit: (c) => codes.push(c), flushMs: 50 });
    assert.ok(Date.now() - started < 1000);
    await crashAndExit(new Error('boom'), undefined, { exit: (c) => codes.push(c) });
    assert.deepEqual(codes, [1, 1]);
  });
});
