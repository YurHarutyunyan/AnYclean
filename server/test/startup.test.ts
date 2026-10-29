import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkStartup, MIN_ADMIN_PASSWORD } from '../src/startup';

const base = { production: false, showCodes: false, publicUrl: 'http://localhost:3000', trustProxy: true };
const long = 'x'.repeat(MIN_ADMIN_PASSWORD);

describe('startup checks', () => {
  it('stops production without a long panel password', () => {
    assert.equal(checkStartup({ ...base, production: true }).errors.length, 1);
    assert.equal(checkStartup({ ...base, production: true, adminPassword: 'admin' }).errors.length, 1);
    assert.deepEqual(checkStartup({ ...base, production: true, adminPassword: long }).errors, []);
  });

  it('allows a short password or none outside production', () => {
    assert.deepEqual(checkStartup({ ...base, adminPassword: 'admin' }), { errors: [], warnings: [] });
    assert.deepEqual(checkStartup(base), { errors: [], warnings: [] });
  });

  it('warns when codes are shown on a public address', () => {
    const remote = checkStartup({ ...base, showCodes: true, publicUrl: 'https://abc.trycloudflare.com' });
    assert.equal(remote.warnings.length, 1);
    assert.deepEqual(checkStartup({ ...base, showCodes: true }).warnings, []);
    assert.deepEqual(checkStartup({ ...base, showCodes: true, publicUrl: 'http://127.0.0.1:3100' }).warnings, []);
    assert.deepEqual(checkStartup({ ...base, publicUrl: 'https://api.havaqarar.am' }).warnings, []);
  });

  it('warns when the no-money test card payment is on at a public address', () => {
    const remote = checkStartup({ ...base, testPayments: true, publicUrl: 'https://api.havaqarar.am' });
    assert.equal(remote.warnings.length, 1);
    assert.match(remote.warnings[0], /PAYMENTS=test/);
    assert.deepEqual(checkStartup({ ...base, testPayments: true }).warnings, []);
    assert.deepEqual(checkStartup({ ...base, publicUrl: 'https://api.havaqarar.am' }).warnings, []);
  });

  it('warns when production or a public address runs without TRUST_PROXY', () => {
    const noProxy = checkStartup({ ...base, trustProxy: false, production: true, adminPassword: long });
    assert.equal(noProxy.warnings.length, 1);
    assert.match(noProxy.warnings[0], /TRUST_PROXY/);
    assert.equal(checkStartup({ ...base, trustProxy: false, publicUrl: 'https://api.havaqarar.am' }).warnings.length, 1);
    assert.deepEqual(checkStartup({ ...base, production: true, adminPassword: long, trustProxy: true }).warnings, []);
    assert.deepEqual(checkStartup({ ...base, trustProxy: false }).warnings, []);
  });

  it('warns in production when no support contact is set', () => {
    const prod = { ...base, production: true, adminPassword: long, trustProxy: true };
    assert.equal(checkStartup({ ...prod, supportContact: false }).warnings.length, 1);
    assert.deepEqual(checkStartup({ ...prod, supportContact: true }).warnings, []);
    assert.deepEqual(checkStartup({ ...base, supportContact: false }).warnings, []);
  });
});
