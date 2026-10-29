import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { openDb } from '../src/db';
import { authenticate } from '../src/services/dispatchers';

const dir = mkdtempSync(join(tmpdir(), 'dispatch-script-'));
const file = join(dir, 'test.db');
after(() => rmSync(dir, { recursive: true, force: true }));

const run = (args: string[], input: string) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'scripts/dispatch.ts', ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, DB_FILE: file },
  });

describe('dispatch set-password', () => {
  it('reads the password from stdin, without a warning', async () => {
    const res = run(['set-password', 'anna'], 'a-long-password\n');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stderr, /Warning/);
    const db = openDb(file);
    assert.ok(await authenticate(db, 'anna', 'a-long-password'));
    db.close();
  });

  it('still accepts the password as an argument, with a warning', async () => {
    const res = run(['set-password', 'anna', 'another-password'], '');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /Warning/);
    const db = openDb(file);
    assert.ok(await authenticate(db, 'anna', 'another-password'));
    db.close();
  });

  it('fails without a password', () => {
    const res = run(['set-password', 'anna'], '\n');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /No password/);
  });
});
