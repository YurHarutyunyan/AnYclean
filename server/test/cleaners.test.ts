import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { migrate, openDb, type DB } from '../src/db';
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
import { signedIn } from './panel';
import { undoAreaMigration, undoAreaRangeMigration, undoRemeasureMigration, undoDraftReminderMigration, undoReserveMigration, undoOrderPaymentsMigration } from './rollback';

let db: DB;
// Monday 2026-11-02, times in Yerevan (UTC+4).
const yerevan = (day: number, hour: number) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+04:00`);
const NOW = yerevan(1, 12); // Sunday noon, the day before

function order(at: Date | null, district: 'kentron' | 'arabkir' | null = 'kentron', now = NOW) {
  return createOrder(
    db,
    1,
    {
      address: 'Abovyan 12, apt 5',
      location: { lat: 40.18, lng: 44.51 },
      district,
      scheduledAt: at ? at.toISOString() : null,
      apartmentSize: '2',
      deep: true,
      windows: false,
      notes: '',
      paymentMethod: 'cash',
    },
    now,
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

  it('texts right away about a job later today that was never reminded', async () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000002');
    // Assigned in the morning for the same afternoon (or the server was down at 19:00).
    const today = order(yerevan(2, 15), 'kentron', yerevan(2, 8));
    const tomorrow = order(yerevan(3, 10), 'kentron', yerevan(2, 8));
    assignCleaner(db, today, cleaner);
    assignCleaner(db, tomorrow, cleaner);

    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 9)), [today]);
    assert.match(sent[0].text, /AnYclean #\d+: այսօր 15:00, Abovyan 12/);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 10)), []); // once
    // Tomorrow's job still waits for the evening.
    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 19)), [tomorrow]);
    assert.match(sent[1].text, /վաղը 10:00/);

    // The reply goes to the soonest reminded job.
    assert.equal(handleReply(db, '37491000002', '1'), today);
    assert.equal(getDispatchOrder(db, today).confirmation, 'confirmed');
    assert.equal(handleReply(db, '+37491000002', '2'), tomorrow);
  });

  it('texts about "as soon as possible" jobs and handles the reply', async () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000002');
    const asap = order(null, 'kentron', yerevan(2, 8));
    db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(yerevan(2, 7).toISOString(), asap);
    assignCleaner(db, asap, cleaner);
    // A forgotten one from last week is left alone.
    const stale = order(null, 'kentron', yerevan(2, 8));
    db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run('2026-10-26T03:00:00.000Z', stale);
    assignCleaner(db, stale, cleaner);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 8)), [asap]);
    assert.match(sent[0].text, /հնարավորինս շուտ, Abovyan 12/);
    assert.equal(handleReply(db, '091000002', '1'), asap);
    assert.equal(getDispatchOrder(db, asap).confirmation, 'confirmed');
  });

  it('leaves jobs more than 18 hours away until the evening before', async () => {
    const cleaner = addCleaner(db, 'Mariam', '+37491000002');
    // Monday 01:00: a job at 23:00 the same day is 22 hours away. Clients can't book 23:00 (not a slot), so the
    // time is set directly, as for an order booked before the slots were enforced.
    const late = order(yerevan(2, 18), 'kentron', yerevan(2, 0));
    db.prepare('UPDATE orders SET scheduled_at = ? WHERE id = ?').run(yerevan(2, 23).toISOString(), late);
    assignCleaner(db, late, cleaner);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 1)), []);
    assert.deepEqual(await sendReminders(db, notifier, yerevan(2, 6)), [late]);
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
    // "Can't come": the order goes back to searching without her.
    assert.equal(getDispatchOrder(db, id).status, 'searching');
    assert.equal(getDispatchOrder(db, id).cleaner, null);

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

describe('request log', () => {
  it('does not write photo signatures, which open private photos, into the log', async () => {
    const logged: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logged.push(args.join(' '));
    try {
      await createApp(db, { log: true }).request('/photos/1?exp=1999999999&sig=0123456789abcdef0123456789abcdef');
    } finally {
      console.log = log;
    }
    assert.ok(logged.length > 0);
    assert.ok(logged.every((l) => !l.includes('0123456789abcdef')));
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
    const res = await (await signedIn(app)).post(`/admin/cleaners/${id}`, form);
    assert.equal(res.headers.get('Location'), '/admin/cleaners');
    const c = getCleaner(db, id);
    assert.deepEqual([c.name, c.districts, c.schedule], ['Mariam H.', ['kentron', 'arabkir'], { 1: [9, 17] }]);
  });

  it('saves the reserve checkbox, and an unticked box clears it', async () => {
    const app = createApp(db, { adminPassword: 'pw' });
    const id = addCleaner(db, 'Mariam', '+37491000002');
    const panelClient = await signedIn(app);
    const form = (reserve: boolean) => {
      const f = new URLSearchParams([['name', 'Mariam'], ['phone', '091 000 002']]);
      if (reserve) f.set('reserve', '1');
      return f;
    };
    await panelClient.post(`/admin/cleaners/${id}`, form(true));
    assert.equal(getCleaner(db, id).reserve, true);
    assert.match(await (await panelClient.get(`/admin/cleaners/${id}`)).text(), /name="reserve" value="1" checked/);
    await panelClient.post(`/admin/cleaners/${id}`, form(false));
    assert.equal(getCleaner(db, id).reserve, false);
  });

  it('adds the reserve columns to an existing database', () => {
    const old = openDb(':memory:');
    undoOrderPaymentsMigration(old);
    undoAreaRangeMigration(old);
    undoRemeasureMigration(old);
    undoAreaMigration(old);
    undoDraftReminderMigration(old);
    undoReserveMigration(old);
    const cid = addCleaner(old, 'Old', '+37491000009');
    migrate(old);
    assert.equal(getCleaner(old, cid).reserve, false);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?').get('orders', 'reserve_round') as { n: number }).n, 1);
  });
});
