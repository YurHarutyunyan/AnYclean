import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createShutdown } from '../src/shutdown';

function fakes({ closeDelayMs = 0, neverCloses = false } = {}) {
  const log: string[] = [];
  const server = {
    close(cb: (err?: Error) => void) {
      log.push('server.close');
      if (!neverCloses) setTimeout(() => cb(), closeDelayMs);
    },
    closeIdleConnections: () => void log.push('idle'),
    closeAllConnections: () => void log.push('all'),
  };
  const db = {
    pragma: (p: string) => void log.push(`pragma ${p}`),
    close: () => void log.push('db.close'),
  };
  const timers = [setInterval(() => {}, 1_000_000), setInterval(() => {}, 1_000_000)];
  const exits: number[] = [];
  return { log, server, db, timers, exits, exit: (code: number) => void exits.push(code) };
}

describe('graceful shutdown', () => {
  it('stops accepting, stops the timers, checkpoints and closes the database, exits 0', async () => {
    const f = fakes();
    let cleared = 0;
    const shutdown = createShutdown({ ...f, clearTimer: (t) => (clearInterval(t), cleared++), log: () => {} });
    await shutdown('SIGTERM');
    assert.equal(cleared, 2);
    assert.deepEqual(f.log, ['server.close', 'idle', 'pragma wal_checkpoint(TRUNCATE)', 'db.close']);
    assert.deepEqual(f.exits, [0]);
  });

  it('waits for the running scheduler job before closing the database', async () => {
    const f = fakes();
    let finish!: () => void;
    const running = new Promise<void>((resolve) => (finish = resolve));
    const shutdown = createShutdown({
      ...f,
      clearTimer: clearInterval,
      log: () => {},
      running: () => running.then(() => void f.log.push('job done')),
    });
    const done = shutdown('SIGINT');
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(!f.log.includes('db.close'));
    finish();
    await done;
    assert.ok(f.log.indexOf('job done') < f.log.indexOf('db.close'));
  });

  it('waits for in-flight requests to finish', async () => {
    const f = fakes({ closeDelayMs: 30 });
    const shutdown = createShutdown({ ...f, clearTimer: clearInterval, log: () => {} });
    await shutdown('SIGTERM');
    assert.ok(!f.log.includes('all'));
    assert.deepEqual(f.exits, [0]);
  });

  it('cuts connections off after the timeout and still closes the database', async () => {
    const f = fakes({ neverCloses: true });
    const shutdown = createShutdown({ ...f, clearTimer: clearInterval, log: () => {}, timeoutMs: 40 });
    await shutdown('SIGTERM');
    assert.ok(f.log.includes('all'));
    assert.ok(f.log.includes('db.close'));
    assert.deepEqual(f.exits, [0]);
  });

  it('runs once however many signals arrive', async () => {
    const f = fakes();
    const shutdown = createShutdown({ ...f, clearTimer: clearInterval, log: () => {} });
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    assert.equal(f.log.filter((l) => l === 'db.close').length, 1);
    assert.deepEqual(f.exits, [0]);
  });

  it('exits 1 when closing the database fails', async () => {
    const f = fakes();
    f.db.close = () => {
      throw new Error('locked');
    };
    const shutdown = createShutdown({ ...f, clearTimer: clearInterval, log: () => {} });
    await shutdown('SIGTERM');
    assert.deepEqual(f.exits, [1]);
  });
});
