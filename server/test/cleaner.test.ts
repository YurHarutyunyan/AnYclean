import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, dayStartMs, yerevanDateKey } from '../../shared/booking';
import type { CleanerApplication } from '../../shared/types';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { ensureBootstrapAdmin } from '../src/services/dispatchers';
import {
  addFreePeriods,
  applyAsCleaner,
  approveApplication,
  rejectApplication,
} from '../src/services/cleanerSelf';
import { listApplications, listCleaners } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { capacityChecker } from '../src/services/slots';
import { signedIn } from './panel';

let db: DB;
let app: ReturnType<typeof createApp>;

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function signUp(phone = '091123456', name = 'Anna') {
  const res = await call('POST', '/auth/password/login', { phone, password: 'secret-pass', name });
  assert.equal(res.status, 200);
  return res.json.token as string;
}

const application: CleanerApplication = { districts: ['kentron', 'arabkir', 'kotayk'], about: 'Five years in hotels.' };

/** Tomorrow and the day after, Yerevan time. */
const tomorrow = addDays(yerevanDateKey(), 1);
const dayAfter = addDays(yerevanDateKey(), 2);
const at = (date: string, hour: number) => dayStartMs(date) + hour * 3_600_000;
/** Tomorrow 10:00–13:00. */
const job = [at(tomorrow, 10), at(tomorrow, 13)] as const;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { photos: memoryPhotoStorage() });
});

describe('cleaners in the app', () => {
  it('applies, waits for a dispatcher, adds free time, then goes on and off duty', async () => {
    const token = await signUp();
    assert.deepEqual((await call('GET', '/cleaner', undefined, token)).json, { cleaner: null });

    const applied = await call('POST', '/cleaner/apply', application, token);
    assert.equal(applied.status, 200);
    assert.deepEqual(applied.json.cleaner, {
      status: 'pending',
      active: false,
      onDuty: true,
      districts: ['kentron', 'arabkir', 'kotayk'],
      periods: [],
      about: 'Five years in hotels.',
    });
    assert.equal((await call('POST', '/cleaner/apply', application, token)).json.error, 'already_applied');
    // Not on the office's list (or counted for bookings) until approved.
    assert.equal(listCleaners(db).length, 0);
    const [pending] = listApplications(db);
    assert.deepEqual([pending.name, pending.phone], ['Anna', '+37491123456']);
    assert.equal((await call('PUT', '/cleaner/duty', { onDuty: true }, token)).json.error, 'not_cleaner');

    approveApplication(db, pending.id);
    assert.equal((await call('GET', '/cleaner', undefined, token)).json.cleaner.status, 'approved');
    // With the app she is booked only inside the free time she added: none yet.
    assert.equal(capacityChecker(db)!(...job, 'kentron'), false);

    const added = await call('POST', '/cleaner/periods', { dates: [tomorrow, dayAfter], from: 9, to: 18 }, token);
    assert.deepEqual(
      added.json.cleaner.periods.map((p: { date: string; from: number; to: number }) => [p.date, p.from, p.to]),
      [
        [tomorrow, 9, 18],
        [dayAfter, 9, 18],
      ],
    );
    assert.equal(capacityChecker(db)!(...job, 'kentron'), true);
    assert.equal(capacityChecker(db)!(...job, 'kotayk'), true);
    assert.equal(capacityChecker(db)!(...job, 'erebuni'), false);
    assert.equal(capacityChecker(db)!(at(tomorrow, 17), at(tomorrow, 20), 'kentron'), false);

    const off = await call('PUT', '/cleaner/duty', { onDuty: false }, token);
    assert.equal(off.json.cleaner.onDuty, false);
    assert.equal(capacityChecker(db)!(...job, 'kentron'), false);
    await call('PUT', '/cleaner/duty', { onDuty: true }, token);
    assert.equal(capacityChecker(db)!(...job, 'kentron'), true);
  });

  it('joins touching periods on a day and removes one', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    approveApplication(db, listApplications(db)[0].id);
    await call('POST', '/cleaner/periods', { dates: [tomorrow], from: 9, to: 12 }, token);
    const joined = await call('POST', '/cleaner/periods', { dates: [tomorrow], from: 12, to: 15 }, token);
    assert.deepEqual(
      joined.json.cleaner.periods.map((p: { from: number; to: number }) => [p.from, p.to]),
      [[9, 15]],
    );
    // A job across the two halves fits.
    assert.equal(capacityChecker(db)!(...job, 'arabkir'), true);
    const removed = await call('DELETE', `/cleaner/periods/${joined.json.cleaner.periods[0].id}`, undefined, token);
    assert.deepEqual(removed.json.cleaner.periods, []);
    assert.equal(capacityChecker(db)!(...job, 'arabkir'), false);
  });

  it('changes her own areas', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    const res = await call('PUT', '/cleaner/districts', { districts: ['shirak'] }, token);
    assert.deepEqual(res.json.cleaner.districts, ['shirak']);
    const none = await call('PUT', '/cleaner/districts', { districts: [] }, token);
    assert.deepEqual([none.status, none.json.error], [400, 'areas_required']);
  });

  it('refuses bad periods and unknown areas', async () => {
    const token = await signUp();
    const place = await call('POST', '/cleaner/apply', { ...application, districts: ['paris'] }, token);
    assert.equal(place.status, 400);
    await call('POST', '/cleaner/apply', application, token);
    const add = (body: object) => call('POST', '/cleaner/periods', body, token);
    assert.equal((await add({ dates: [tomorrow], from: 18, to: 9 })).json.error, 'invalid_period');
    assert.equal((await add({ dates: [tomorrow], from: 9, to: 25 })).json.error, 'invalid_period');
    assert.equal((await add({ dates: [addDays(yerevanDateKey(), -1)], from: 9, to: 18 })).json.error, 'invalid_period');
    assert.equal((await add({ dates: [addDays(yerevanDateKey(), 30)], from: 9, to: 18 })).json.error, 'invalid_period');
    assert.equal((await add({ dates: [], from: 9, to: 18 })).json.error, 'invalid_period');
    assert.equal((await add({ dates: ['2026-02-30'], from: 9, to: 18 })).json.error, 'invalid_period');
  });

  it("doesn't take a period of today that is already over", () => {
    const user = db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491000000', 'A', '')").run();
    const userId = Number(user.lastInsertRowid);
    applyAsCleaner(db, { id: userId, name: 'A', phone: '+37491000000', hasPassword: false }, application);
    const today = yerevanDateKey();
    const evening = new Date(at(today, 20));
    assert.throws(() => addFreePeriods(db, userId, { dates: [today], from: 9, to: 18 }, evening), {
      code: 'period_over',
    });
    assert.equal(addFreePeriods(db, userId, { dates: [today], from: 9, to: 22 }, evening).periods.length, 1);
  });

  it('can apply again after a rejection', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    rejectApplication(db, listApplications(db)[0].id);
    assert.equal((await call('GET', '/cleaner', undefined, token)).json.cleaner.status, 'rejected');
    assert.equal((await call('POST', '/cleaner/apply', application, token)).json.cleaner.status, 'pending');
    assert.throws(() => approveApplication(db, 999), { code: 'not_pending' });
  });

  it('drops a pending application with the account', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
    assert.equal(listApplications(db).length, 0);
  });

  it('shows applications in the panel to approve or reject', async () => {
    const admin = createApp(db, { adminPassword: 'pw', photos: memoryPhotoStorage() });
    await ensureBootstrapAdmin(db, 'pw');
    const { get, post } = await signedIn(admin);
    const anna = await signUp('091123456', 'Anna');
    const mariam = await signUp('091654321', 'Mariam');
    await call('POST', '/cleaner/apply', application, anna);
    await call('POST', '/cleaner/apply', application, mariam);
    const page = await (await get('/admin/cleaners')).text();
    assert.match(page, /Applications \(2\)/);
    assert.match(page, /Five years in hotels\./);
    const [a, m] = listApplications(db);
    assert.equal((await post(`/admin/cleaners/${a.id}/approve`)).headers.get('Location'), '/admin/cleaners');
    await post(`/admin/cleaners/${m.id}/reject`);
    assert.equal((await post(`/admin/cleaners/${m.id}/approve`)).headers.get('Location'), '/admin/cleaners?error=not_pending');
    assert.deepEqual(listCleaners(db).map((c) => c.name), ['Anna']);
    await call('PUT', '/cleaner/duty', { onDuty: false }, anna);
    assert.match(await (await get('/admin/cleaners')).text(), /off duty/);
  });

  it('needs a sign-in', async () => {
    assert.equal((await call('GET', '/cleaner')).status, 401);
  });
});
