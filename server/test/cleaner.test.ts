import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { addDays, dayStartMs, yerevanDateKey } from '../../shared/booking';
import type { CleanerApplication } from '../../shared/types';
import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
import { ensureBootstrapAdmin } from '../src/services/dispatchers';
import {
  addFreePeriods,
  applyAsCleaner,
  approveApplication,
  rejectApplication,
} from '../src/services/cleanerSelf';
import { listApplications, listCleaners } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { cleanupPhotos } from '../src/services/photos';
import { capacityChecker } from '../src/services/slots';
import { signedIn } from './panel';
import { imageFile } from './images';

let db: DB;
let app: ReturnType<typeof createApp>;
let photos: ReturnType<typeof memoryPhotoStorage>;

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

/** Sends one verification photo (a minimal image header is enough). */
async function upload(token: string, kind: string, type = 'image/jpeg', fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('photo', imageFile(type));
  const res = await app.request(`/cleaner/documents/${kind}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, json: await res.json() };
}

/** The photos a dispatcher needs before approving, and the application sent. */
async function verify(token: string) {
  for (const kind of ['selfie', 'id_front', 'kit']) assert.equal((await upload(token, kind)).status, 200);
  assert.equal((await call('POST', '/cleaner/submit', {}, token)).status, 200);
}

async function signUp(phone = '091123456', name = 'Anna') {
  const res = await call('POST', '/auth/password/register', { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  assert.equal(res.status, 201);
  return res.json.token as string;
}

const home = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const application: CleanerApplication = {
  districts: ['kentron', 'arabkir', 'kotayk'],
  home,
  about: 'Five years in hotels.',
};

/** Tomorrow and the day after, Yerevan time. */
const tomorrow = addDays(yerevanDateKey(), 1);
const dayAfter = addDays(yerevanDateKey(), 2);
const at = (date: string, hour: number) => dayStartMs(date) + hour * 3_600_000;
/** Tomorrow 10:00–13:00. */
const job = [at(tomorrow, 10), at(tomorrow, 13)] as const;

beforeEach(() => {
  db = openDb(':memory:');
  photos = memoryPhotoStorage();
  app = createApp(db, { photos });
});

describe('cleaners in the app', () => {
  it('applies, waits for a dispatcher, adds free time, then goes on and off duty', async () => {
    const token = await signUp();
    assert.deepEqual((await call('GET', '/cleaner', undefined, token)).json, { cleaner: null });

    const applied = await call('POST', '/cleaner/apply', application, token);
    assert.equal(applied.status, 200);
    assert.deepEqual(applied.json.cleaner, {
      status: 'pending',
      favouritedBy: 0,
      submitted: false,
      active: false,
      onDuty: true,
      districts: ['kentron', 'arabkir', 'kotayk'],
      periods: [],
      home,
      about: 'Five years in hotels.',
      documents: [],
      kitItems: [],
    });
    assert.equal((await call('POST', '/cleaner/apply', application, token)).json.error, 'already_applied');
    // Not on the office's list (or counted for bookings) until approved; a draft is not in the applications either.
    assert.equal(listCleaners(db).length, 0);
    assert.equal(listApplications(db).length, 0);
    await verify(token);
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
    await verify(token);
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

  describe('different hours on different days', () => {
    const ranges = (res: { json: { cleaner: { periods: { date: string; from: number; to: number }[] } } }) =>
      res.json.cleaner.periods.map((p) => [p.date, p.from, p.to]);

    async function approved() {
      const token = await signUp();
      await call('POST', '/cleaner/apply', application, token);
      await verify(token);
      approveApplication(db, listApplications(db)[0].id);
      return token;
    }

    it('saves each day with its own ranges, several on one day', async () => {
      const token = await approved();
      const res = await call(
        'POST',
        '/cleaner/periods',
        {
          days: [
            { date: tomorrow, ranges: [{ from: 8, to: 12 }, { from: 15, to: 20 }] },
            { date: dayAfter, ranges: [{ from: 10, to: 14 }] },
          ],
        },
        token,
      );
      assert.equal(res.status, 200);
      assert.deepEqual(ranges(res), [
        [tomorrow, 8, 12],
        [tomorrow, 15, 20],
        [dayAfter, 10, 14],
      ]);
    });

    it("books only inside each day's own ranges", async () => {
      const token = await approved();
      await call(
        'POST',
        '/cleaner/periods',
        { days: [{ date: tomorrow, ranges: [{ from: 8, to: 12 }] }, { date: dayAfter, ranges: [{ from: 14, to: 18 }] }] },
        token,
      );
      const check = capacityChecker(db)!;
      assert.equal(check(at(tomorrow, 9), at(tomorrow, 11), 'kentron'), true);
      assert.equal(check(at(tomorrow, 14), at(tomorrow, 16), 'kentron'), false);
      assert.equal(check(at(dayAfter, 9), at(dayAfter, 11), 'kentron'), false);
      assert.equal(check(at(dayAfter, 14), at(dayAfter, 16), 'kentron'), true);
      // A job across the gap between two ranges doesn't fit.
      await call('POST', '/cleaner/periods', { days: [{ date: tomorrow, ranges: [{ from: 14, to: 17 }] }] }, token);
      const after = capacityChecker(db)!;
      assert.equal(after(at(tomorrow, 11), at(tomorrow, 15), 'kentron'), false);
      assert.equal(after(at(tomorrow, 14), at(tomorrow, 16), 'kentron'), true);
    });

    it("swaps a day's periods when replace is set", async () => {
      const token = await approved();
      await call(
        'POST',
        '/cleaner/periods',
        { days: [{ date: tomorrow, ranges: [{ from: 8, to: 12 }] }, { date: dayAfter, ranges: [{ from: 8, to: 12 }] }] },
        token,
      );
      const res = await call(
        'POST',
        '/cleaner/periods',
        { days: [{ date: tomorrow, ranges: [{ from: 13, to: 16 }], replace: true }] },
        token,
      );
      assert.deepEqual(ranges(res), [
        [tomorrow, 13, 16],
        [dayAfter, 8, 12],
      ]);
    });

    it('refuses overlapping ranges on one day, and saves nothing', async () => {
      const token = await approved();
      const res = await call(
        'POST',
        '/cleaner/periods',
        {
          days: [
            { date: dayAfter, ranges: [{ from: 9, to: 12 }] },
            { date: tomorrow, ranges: [{ from: 9, to: 13 }, { from: 12, to: 16 }] },
          ],
        },
        token,
      );
      assert.deepEqual([res.status, res.json.error], [400, 'periods_overlap']);
      assert.deepEqual((await call('GET', '/cleaner', undefined, token)).json.cleaner.periods, []);
      // Touching ranges are fine and join.
      const touching = await call(
        'POST',
        '/cleaner/periods',
        { days: [{ date: tomorrow, ranges: [{ from: 9, to: 12 }, { from: 12, to: 16 }] }] },
        token,
      );
      assert.deepEqual(ranges(touching), [[tomorrow, 9, 16]]);
    });

    it('refuses bad days: past, too far, empty, duplicate, wrong hours', async () => {
      const token = await approved();
      const ok = [{ from: 9, to: 12 }];
      const err = async (days: unknown) =>
        (await call('POST', '/cleaner/periods', { days }, token)).json.error;
      assert.equal(await err([{ date: addDays(yerevanDateKey(), -1), ranges: ok }]), 'invalid_period');
      assert.equal(await err([{ date: addDays(yerevanDateKey(), 30), ranges: ok }]), 'invalid_period');
      assert.equal(await err([]), 'invalid_period');
      assert.equal(await err([{ date: tomorrow, ranges: [] }]), 'invalid_period');
      assert.equal(await err([{ date: tomorrow, ranges: ok }, { date: tomorrow, ranges: ok }]), 'invalid_period');
      assert.equal(await err([{ date: tomorrow, ranges: [{ from: 12, to: 9 }] }]), 'invalid_period');
      assert.equal(await err([{ date: tomorrow, ranges: [{ from: 9, to: 25 }] }]), 'invalid_period');
    });

    it('refuses an hour range of today that is already over', () => {
      const user = db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491000000', 'A', '')").run();
      const userId = Number(user.lastInsertRowid);
      applyAsCleaner(db, { id: userId, name: 'A', phone: '+37491000000', email: null, hasPassword: false }, application);
      const today = yerevanDateKey();
      const evening = new Date(at(today, 20));
      const day = (rs: { from: number; to: number }[]) => ({ days: [{ date: today, ranges: rs }] });
      assert.throws(
        () =>
          addFreePeriods(
            db,
            userId,
            day([
              { from: 9, to: 12 },
              { from: 21, to: 23 },
            ]),
            evening,
          ),
        { code: 'period_over' },
      );
      assert.equal(addFreePeriods(db, userId, day([{ from: 21, to: 23 }]), evening).periods.length, 1);
    });

    it('still takes the older dates + from/to shape', async () => {
      const token = await approved();
      const res = await call('POST', '/cleaner/periods', { dates: [tomorrow, dayAfter], from: 9, to: 18 }, token);
      assert.deepEqual(ranges(res), [
        [tomorrow, 9, 18],
        [dayAfter, 9, 18],
      ]);
    });
  });

  it('needs a home pin in Armenia to apply, and can move it', async () => {
    const token = await signUp();
    const none = await call('POST', '/cleaner/apply', { districts: ['kentron'], about: '' }, token);
    assert.equal(none.status, 400);
    const paris = await call('POST', '/cleaner/apply', { ...application, home: { ...home, location: { lat: 48.85, lng: 2.35 } } }, token);
    assert.deepEqual([paris.status, paris.json.error], [400, 'invalid_location']);
    await call('POST', '/cleaner/apply', application, token);
    const moved = await call('PUT', '/cleaner/home', { location: { lat: 40.3, lng: 44.6 }, address: 'Abovyan town' }, token);
    assert.deepEqual(moved.json.cleaner.home, { location: { lat: 40.3, lng: 44.6 }, address: 'Abovyan town' });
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
    applyAsCleaner(db, { id: userId, name: 'A', phone: '+37491000000', email: null, hasPassword: false }, application);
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
    await verify(token);
    rejectApplication(db, listApplications(db)[0].id);
    assert.equal((await call('GET', '/cleaner', undefined, token)).json.cleaner.status, 'rejected');
    const again = (await call('POST', '/cleaner/apply', application, token)).json.cleaner;
    assert.deepEqual([again.status, again.submitted], ['pending', false]);
    assert.equal(listApplications(db).length, 0);
    assert.throws(() => approveApplication(db, 999), { code: 'not_pending' });
  });

  it('drops a pending application with the account', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    await verify(token);
    assert.equal((await call('DELETE', '/auth/account', undefined, token)).status, 204);
    assert.equal(listApplications(db).length, 0);
  });

  it('shows applications in the panel to approve or reject', async () => {
    const admin = createApp(db, { adminPassword: 'pw', photos });
    await ensureBootstrapAdmin(db, 'pw');
    const { get, post } = await signedIn(admin);
    const anna = await signUp('091123456', 'Anna');
    const mariam = await signUp('091654321', 'Mariam');
    await call('POST', '/cleaner/apply', application, anna);
    await call('POST', '/cleaner/apply', application, mariam);
    await verify(anna);
    await verify(mariam);
    const page = await (await get('/admin/cleaners')).text();
    assert.match(page, /Applications \(2\)/);
    assert.match(page, /Five years in hotels\./);
    // Anna's photos are shown to the dispatcher.
    const [annaId] = listApplications(db).map((c) => c.id);
    assert.match(page, new RegExp(`/admin/cleaners/${annaId}/documents/selfie`));
    const selfie = await get(`/admin/cleaners/${annaId}/documents/selfie`);
    assert.deepEqual([selfie.status, selfie.headers.get('Content-Type')], [200, 'image/jpeg']);
    assert.equal((await get(`/admin/cleaners/${annaId}/documents/id_back`)).status, 404);
    const [a, m] = listApplications(db);
    assert.equal((await post(`/admin/cleaners/${a.id}/approve`)).headers.get('Location'), '/admin/cleaners');
    await post(`/admin/cleaners/${m.id}/reject`);
    assert.equal((await post(`/admin/cleaners/${m.id}/approve`)).headers.get('Location'), '/admin/cleaners?error=not_pending');
    assert.deepEqual(listCleaners(db).map((c) => c.name), ['Anna']);
    await call('PUT', '/cleaner/duty', { onDuty: false }, anna);
    assert.match(await (await get('/admin/cleaners')).text(), /off duty/);
  });

  it('records how the selfie was taken and shows it to the dispatcher', async () => {
    const admin = createApp(db, { adminPassword: 'pw', photos });
    await ensureBootstrapAdmin(db, 'pw');
    const { get } = await signedIn(admin);
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    const guideOf = () => listCleaners(db).concat(listApplications(db)).map((c) => c.selfieGuide);
    const page = async () => (await get('/admin/cleaners')).text();
    const all = 'face,clear,left,right,up,down,photo';

    // An older build sends nothing: a plain photo.
    assert.equal((await upload(token, 'selfie')).status, 200);
    assert.equal((await upload(token, 'id_front')).status, 200);
    assert.equal((await upload(token, 'kit')).status, 200);
    await call('POST', '/cleaner/submit', {}, token);
    assert.deepEqual(guideOf(), [{ guided: false, steps: [], note: '' }]);
    assert.match(await page(), /Plain photo, not guided \(older app\)/);

    // Guided with every step; the id photo's fields are ignored.
    assert.equal((await upload(token, 'selfie', 'image/jpeg', { guided: '1', steps: all })).status, 200);
    assert.deepEqual(guideOf(), [{ guided: true, steps: all.split(','), note: '' }]);
    assert.match(await page(), /Guided face check passed/);
    await upload(token, 'id_front', 'image/jpeg', { guided: '1', steps: all });
    assert.equal(guideOf()[0]?.guided, true);

    // Claiming guided with steps missing, or with unknown ones, doesn't count.
    await upload(token, 'selfie', 'image/jpeg', { guided: '1', steps: 'face,clear,<b>x</b>' });
    assert.deepEqual(guideOf(), [{ guided: false, steps: [], note: '' }]);

    // The plain photo with the reason.
    await upload(token, 'selfie', 'image/jpeg', { note: 'cannot' });
    assert.match(await page(), /she chose the plain photo/);
    await upload(token, 'selfie', 'image/jpeg', { note: 'unavailable' });
    assert.match(await page(), /her phone can&#39;t detect faces|her phone can't detect faces/);
    await upload(token, 'selfie', 'image/jpeg', { note: 'whatever' });
    assert.equal(guideOf()[0]?.note, '');
  });

  it('needs a selfie, the ID front and a kit photo before approval', async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    await upload(token, 'selfie');
    await upload(token, 'id_front');
    assert.equal((await call('POST', '/cleaner/submit', {}, token)).status, 200);
    const { id } = listApplications(db)[0];
    assert.throws(() => approveApplication(db, id), { code: 'verification_incomplete' });
    await upload(token, 'kit');
    const kit = await call('PUT', '/cleaner/kit', { items: ['caddy', 'gloves', 'caddy'] }, token);
    assert.deepEqual(kit.json.cleaner.kitItems, ['caddy', 'gloves']);
    assert.deepEqual(kit.json.cleaner.documents, ['id_front', 'kit', 'selfie']);
    approveApplication(db, id, null);
    // Verification is closed once decided.
    assert.equal((await upload(token, 'selfie')).json.error, 'not_pending');
    assert.equal((await call('PUT', '/cleaner/kit', { items: [] }, token)).json.error, 'not_pending');
    assert.notEqual(listCleaners(db)[0].decidedAt, null);
  });

  it('refuses to submit without the selfie or the ID front, and hides the draft from the panel', async () => {
    const admin = createApp(db, { adminPassword: 'pw', photos });
    await ensureBootstrapAdmin(db, 'pw');
    const { get, post } = await signedIn(admin);
    const token = await signUp();
    assert.equal((await call('POST', '/cleaner/submit', {}, token)).json.error, 'not_pending');
    await call('POST', '/cleaner/apply', application, token);
    assert.equal((await call('POST', '/cleaner/submit', {}, token)).json.error, 'selfie_required');
    await upload(token, 'id_front');
    await upload(token, 'kit');
    assert.equal((await call('POST', '/cleaner/submit', {}, token)).json.error, 'selfie_required');
    await upload(token, 'selfie');
    await upload(token, 'id_back');
    // Her draft can be read back to resume where she was.
    const draft = (await call('GET', '/cleaner', undefined, token)).json.cleaner;
    assert.deepEqual([draft.submitted, draft.documents.sort()], [false, ['id_back', 'id_front', 'kit', 'selfie']]);
    assert.equal(listApplications(db).length, 0);
    assert.doesNotMatch(await (await get('/admin/cleaners')).text(), /Applications/);

    // A kit photo and the ID back are not enough on their own: the ID front is the one asked for.
    const other = await signUp('091654321', 'Mariam');
    await call('POST', '/cleaner/apply', application, other);
    await upload(other, 'selfie');
    assert.equal((await call('POST', '/cleaner/submit', {}, other)).json.error, 'id_required');

    const sent = await call('POST', '/cleaner/submit', {}, token);
    assert.deepEqual([sent.status, sent.json.cleaner.submitted], [200, true]);
    // Sending again changes nothing.
    assert.equal((await call('POST', '/cleaner/submit', {}, token)).status, 200);
    assert.equal(listApplications(db).length, 1);
    assert.match(await (await get('/admin/cleaners')).text(), /Applications \(1\)/);
    // A draft can't be decided by the office either.
    const draftId = (db.prepare('SELECT id FROM cleaners WHERE name = ?').get('Mariam') as { id: number }).id;
    assert.throws(() => approveApplication(db, draftId), { code: 'not_pending' });
    assert.equal((await post(`/admin/cleaners/${draftId}/reject`)).headers.get('Location'), '/admin/cleaners?error=not_pending');
  });

  it('keeps waiting applications that already have both photos, and makes the rest drafts', async () => {
    const old = openDb(':memory:');
    // Without the favourites migration, which comes after the one under test.
    old.exec('DROP TABLE favourite_cleaners; ALTER TABLE orders DROP COLUMN preferred_cleaner_id');
    // The database as it was before the submitted_at migration, with two applicants waiting.
    old.exec('ALTER TABLE cleaners DROP COLUMN submitted_at');
    // The arrival-time migration came after it: take its columns off too.
    for (const column of ['minutes', 'distance_m', 'source', 'at', 'origin', 'origin_lat', 'origin_lng']) {
      old.exec(`ALTER TABLE orders DROP COLUMN eta_${column}`);
    }
    // And the one after that, how the photo was taken.
    for (const column of ['guided', 'guided_steps', 'guided_note']) {
      old.exec(`ALTER TABLE cleaner_documents DROP COLUMN ${column}`);
    }
    // And the indexes after that.
    for (const index of ['order_events_order', 'order_photos_order', 'orders_status', 'orders_cleaner_status']) {
      old.exec(`DROP INDEX ${index}`);
    }
    // And the idempotency keys.
    old.exec('DROP TABLE order_idempotency');
    // And the payment-page time after that.
    for (const column of ['payment_started_at', 'payment_attempts']) old.exec(`ALTER TABLE orders DROP COLUMN ${column}`);
    // And the quality loop (work photos, the client's confirmation).
    old.exec('DROP INDEX orders_client_confirmation; DROP TABLE order_work_photos');
    for (const column of [
      'client_confirmation',
      'confirmation_due_at',
      'confirmation_reminded_at',
      'dispute_text',
      'dispute_at',
      'resolution_outcome',
      'resolution_note',
      'resolution_adjustment',
      'resolved_by',
      'resolved_at',
    ]) {
      old.exec(`ALTER TABLE orders DROP COLUMN ${column}`);
    }
    // And the reliability score.
    for (const column of ['reliability_score', 'reliability_jobs', 'reliability_updated_at']) {
      old.exec(`ALTER TABLE cleaners DROP COLUMN ${column}`);
    }
    old.exec('ALTER TABLE job_offers DROP COLUMN released');
    old.pragma(`user_version = ${(old.pragma('user_version', { simple: true }) as number) - 9}`);
    const add = (name: string, phone: string) =>
      Number(
        old
          .prepare(
            "INSERT INTO cleaners (name, phone, status, active, applied_at) VALUES (?, ?, 'pending', 0, '2026-01-01T00:00:00.000Z')",
          )
          .run(name, phone).lastInsertRowid,
      );
    const ready = add('Ready', '+37491000000');
    add('Bare', '+37491000001');
    for (const kind of ['selfie', 'id_front'])
      old.prepare('INSERT INTO cleaner_documents (cleaner_id, kind, storage_key) VALUES (?, ?, ?)').run(ready, kind, `k-${kind}`);
    migrate(old);
    assert.deepEqual(listApplications(old).map((c) => c.name), ['Ready']);
  });

  it('deletes drafts abandoned for two weeks, with their photos, but not sent applications', async () => {
    const draft = await signUp('091111111', 'Draft');
    const sent = await signUp('091222222', 'Sent');
    await call('POST', '/cleaner/apply', application, draft);
    await call('POST', '/cleaner/apply', application, sent);
    await upload(draft, 'selfie');
    await verify(sent);
    assert.equal(photos.files.size, 4);
    const later = Date.now() + 15 * 86_400_000;
    assert.deepEqual(await cleanupPhotos(db, photos, Date.now() + 10 * 86_400_000), { rows: 0, files: 0 });
    assert.equal(photos.files.size, 4);
    assert.equal((await cleanupPhotos(db, photos, later)).files, 0);
    assert.equal(photos.files.size, 3);
    assert.deepEqual(db.prepare('SELECT name FROM cleaners').all(), [{ name: 'Sent' }]);
    assert.equal((await call('GET', '/cleaner', undefined, draft)).json.cleaner, null);
  });

  it('replaces a photo sent again and refuses other files', async () => {
    const token = await signUp();
    assert.equal((await upload(token, 'selfie')).json.error, 'not_pending');
    await call('POST', '/cleaner/apply', application, token);
    await upload(token, 'selfie');
    await upload(token, 'selfie');
    assert.equal(photos.files.size, 1);
    assert.equal((await upload(token, 'passport')).status, 404);
    assert.equal((await upload(token, 'id_front', 'application/pdf')).json.error, 'invalid_photo');
  });

  it("deletes the photos of a rejected applicant, and with the account", async () => {
    const anna = await signUp('091123456', 'Anna');
    await call('POST', '/cleaner/apply', application, anna);
    await verify(anna);
    const { id } = listApplications(db)[0];
    const keys = rejectApplication(db, id);
    assert.equal(keys.length, 3);
    assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM cleaner_documents').get(), { n: 0 });

    const mariam = await signUp('091654321', 'Mariam');
    await call('POST', '/cleaner/apply', application, mariam);
    await verify(mariam);
    approveApplication(db, listApplications(db)[0].id);
    assert.equal(photos.files.size, 6); // Anna's 3 files are for the caller (the panel route) to delete.
    for (const key of keys) await photos.delete(key);
    assert.equal((await call('DELETE', '/auth/account', undefined, mariam)).status, 204);
    assert.equal(photos.files.size, 0);
    // She stays on the books as a cleaner, without the photos, switched off until the dispatcher says otherwise.
    assert.deepEqual(listCleaners(db).map((c) => [c.name, c.documents, c.active, c.userId]), [['Mariam', [], false, null]]);
  });

  it("keeps verification photos in the daily photo cleanup", async () => {
    const token = await signUp();
    await call('POST', '/cleaner/apply', application, token);
    await verify(token);
    const later = Date.now() + 2 * 3_600_000;
    assert.deepEqual(await cleanupPhotos(db, photos, later), { rows: 0, files: 0 });
    assert.equal(photos.files.size, 3);
  });

  it('needs a sign-in', async () => {
    assert.equal((await call('GET', '/cleaner')).status, 401);
  });
});
