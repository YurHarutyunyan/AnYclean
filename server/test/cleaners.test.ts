import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import {
  addCleaner,
  assignCleaner,
  cleanerOptions,
  createOrder,
  fitsSchedule,
  getCleaner,
  getDispatchOrder,
  updateCleaner,
  type WeekSchedule,
} from '../src/services/orders';
import { type CleanerNotifier, handleReply, sendReminders } from '../src/services/reminders';

let db: DB;
// Monday 2026-11-02, times in Yerevan (UTC+4).
const yerevan = (day: number, hour: number) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+04:00`);
const NOW = yerevan(1, 12); // Sunday noon, the day before

function order(at: Date, district: 'kentron' | 'arabkir' | null = 'kentron') {
  return createOrder(
    db,
    1,
    {
      address: 'Abovyan 12, apt 5',
      location: { lat: 40.18, lng: 44.51 },
      district,
      scheduledAt: at.toISOString(),
      apartmentSize: '2',
      deep: true,
      windows: false,
      notes: '',
      paymentMethod: 'cash',
    },
    NOW,
  );
}

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491123456', 'Anna', '')").run();
});

describe('working hours', () => {
  const weekdays: WeekSchedule = { 1: [9, 18], 2: [9, 18] };
  const h = (n: number) => n * 3_600_000;

  it('fits a job inside the day and rejects days off and late jobs', () => {
    const mon10 = yerevan(2, 10).getTime();
    assert.equal(fitsSchedule(weekdays, mon10, mon10 + h(3)), true);
    assert.equal(fitsSchedule(weekdays, mon10 + h(6), mon10 + h(9)), false); // ends 19:00
    assert.equal(fitsSchedule(weekdays, yerevan(1, 10).getTime(), yerevan(1, 13).getTime()), false); // Sunday
    assert.equal(fitsSchedule({}, mon10, mon10 + h(3)), null);
  });

  it('rejects hours where the start is not before the end', () => {
    const id = addCleaner(db, 'Mariam', '+37491000002');
    assert.throws(
      () => updateCleaner(db, id, { name: 'M', phone: '+37491000002', districts: [], schedule: { 1: [18, 9] } }),
      {
        code: 'invalid_schedule',
      },
    );
  });
});

describe('suggestions', () => {
  it('ranks cleaners who work in the district at that time first', () => {
    const elsewhere = addCleaner(db, 'Elsewhere', '+37491000001');
    const offDuty = addCleaner(db, 'Off duty', '+37491000002');
    const match = addCleaner(db, 'Match', '+37491000003');
    updateCleaner(db, elsewhere, {
      name: 'Elsewhere',
      phone: '+37491000001',
      districts: ['arabkir'],
      schedule: { 1: [9, 18] },
    });
    updateCleaner(db, offDuty, {
      name: 'Off duty',
      phone: '+37491000002',
      districts: ['kentron'],
      schedule: { 2: [9, 18] },
    });
    updateCleaner(db, match, {
      name: 'Match',
      phone: '+37491000003',
      districts: ['kentron'],
      schedule: { 1: [8, 20] },
    });
    db.prepare('UPDATE cleaners SET rating = 4 WHERE id = ?').run(match);

    const options = cleanerOptions(db, order(yerevan(2, 10)));
    assert.deepEqual(
      options.map((c) => [c.name, c.inDistrict, c.fitsHours]),
      [
        ['Match', true, true],
        ['Elsewhere', false, true],
        ['Off duty', true, false],
      ],
    );
  });
});

describe('reminders and replies', () => {
  const sent: { phone: string; text: string }[] = [];
  const notifier: CleanerNotifier = { name: 'test', send: async (phone, text) => void sent.push({ phone, text }) };

  beforeEach(() => {
    sent.length = 0;
  });

  it("texts the cleaner about tomorrow's job from 19:00, once", async () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000002');
    const tomorrow = order(yerevan(2, 10));
    const later = order(yerevan(3, 10));
    assignCleaner(db, tomorrow, cleaner);
    assignCleaner(db, later, cleaner);

    assert.deepEqual(await sendReminders(db, notifier, yerevan(1, 18)), []);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(1, 19)), [tomorrow]);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(1, 20)), []);
    assert.equal(sent[0].phone, '+37491000002');
    assert.match(sent[0].text, /վաղը 10:00, Abovyan 12, apt 5 \(Կենտրոն\)\. 2 սենյակ, խորը մաքրում/);
    assert.match(sent[0].text, /yandex\.com\/maps\/\?pt=44\.51,40\.18/);
  });

  it('applies a 1 or 2 reply to the reminded job, and the SMS webhook needs the secret', async () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000002');
    const id = order(yerevan(2, 10));
    assignCleaner(db, id, cleaner);
    assert.equal(handleReply(db, '091000002', '1'), null); // no reminder sent yet
    await sendReminders(db, notifier, yerevan(1, 19));

    const app = createApp(db, { smsSecret: 's3cret' });
    const post = (secret: string, text: string) =>
      app.request(`/sms/inbound?secret=${secret}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '+37491000002', text }),
      });
    assert.equal((await post('wrong', '2')).status, 401);
    assert.equal(getDispatchOrder(db, id).confirmation, 'pending');
    assert.deepEqual(await (await post('s3cret', ' 2 ')).json(), { ok: true, orderId: id });
    assert.equal(getDispatchOrder(db, id).confirmation, 'declined');

    // The secret in the query string never reaches the request log.
    const logged: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logged.push(args.join(' '));
    try {
      await createApp(db, { smsSecret: 's3cret', log: true }).request('/sms/inbound?secret=s3cret', { method: 'POST' });
    } finally {
      console.log = log;
    }
    assert.ok(logged.length > 0);
    assert.ok(logged.every((l) => !l.includes('s3cret')));
  });
});

describe('panel: cleaner profile', () => {
  it('saves districts and working days from the form', async () => {
    const app = createApp(db, { adminPassword: 'pw' });
    const id = addCleaner(db, 'Mariam', '+37491000002');
    const form = new URLSearchParams([
      ['name', 'Mariam H.'],
      ['phone', '091 000 002'],
      ['districts', 'kentron'],
      ['districts', 'arabkir'],
      ['day1', '1'],
      ['from1', '9'],
      ['to1', '17'],
      ['from2', '9'],
      ['to2', '17'],
    ]);
    const res = await app.request(`http://localhost/admin/cleaners/${id}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}`,
        Origin: 'http://localhost',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    assert.equal(res.headers.get('Location'), '/admin/cleaners');
    const c = getCleaner(db, id);
    assert.deepEqual([c.name, c.districts, c.schedule], ['Mariam H.', ['kentron', 'arabkir'], { 1: [9, 17] }]);
  });
});
