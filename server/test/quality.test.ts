// The quality loop: the cleaner's before/after photos, the client's check of the result (confirm, report, timeout),
// the dispatcher settling a report, and earnings that count confirmed jobs only.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { type DB, migrate, openDb } from '../src/db';
import { scheduler } from '../src/scheduler';
import { approveApplication } from '../src/services/cleanerSelf';
import { assignCleaner, listApplications, setStatus } from '../src/services/orders';
import { cleanupPhotos } from '../src/services/photos';
import { memoryPhotoStorage, type PhotoStorage } from '../src/services/photoStorage';
import { type PushMessage, type PushTicket, type PushTransport, pushIdle } from '../src/services/push';
import { autoConfirmDue, sendConfirmationReminders } from '../src/services/quality';
import { earnings } from '../src/services/reports';
import { imageFile } from './images';
import { signedIn } from './panel';

class FakePush implements PushTransport {
  sent: PushMessage[] = [];
  send = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    this.sent.push(...messages);
    return messages.map((_, i) => ({ status: 'ok', id: `t${this.sent.length}-${i}` }));
  };
  receipts = async () => ({});
}

let db: DB;
let app: ReturnType<typeof createApp>;
let push: FakePush;
let photos: PhotoStorage;

const HOME = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const CLIENT_PUSH = 'ExpoPushToken[client]';
const CLEANER_PUSH = 'ExpoPushToken[cleaner]';
const ORDER = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '' };
const DAY = 86_400_000;

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, res };
}

const form = (fields: Record<string, string> = {}, files = 0) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  for (let i = 0; i < files; i++) f.append('photo', imageFile());
  return f;
};

async function signUp(phone: string, name: string, pushToken: string) {
  const res = await call('POST', '/auth/password/register', null, { phone, email: `u${phone}@example.com`, password: 'secret-pass', name });
  const token = res.json.token as string;
  await call('POST', '/push/tokens', token, { token: pushToken, language: 'en' });
  return token;
}

async function cleaner(phone: string, name: string, pushToken: string) {
  const token = await signUp(phone, name, pushToken);
  await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about: '' });
  for (const kind of ['selfie', 'id_front', 'kit']) await call('PUT', `/cleaner/documents/${kind}`, token, form({}, 1));
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db).find((a) => a.name === name)!.id;
  approveApplication(db, id);
  return { token, id };
}

const uploadPhoto = (token: string, orderId: number, kind: string) =>
  call('PUT', `/cleaner/jobs/${orderId}/photos/${kind}`, token, form({}, 1));
const step = (token: string, orderId: number, to: string) => call('POST', `/cleaner/jobs/${orderId}/status`, token, { to });
const titles = (to: string) => push.sent.filter((m) => m.to === to).map((m) => m.title);

/** An order assigned to Anna and in progress. */
async function working() {
  const client = await signUp('091000001', 'Lilit', CLIENT_PUSH);
  const anna = await cleaner('091000002', 'Anna', CLEANER_PUSH);
  const orderId = (await call('POST', '/orders', client, ORDER)).json.id as number;
  assignCleaner(db, orderId, anna.id);
  await step(anna.token, orderId, 'on_the_way');
  await step(anna.token, orderId, 'in_progress');
  return { client, anna, orderId };
}

/** The same, finished with an after photo. */
async function finished() {
  const w = await working();
  await uploadPhoto(w.anna.token, w.orderId, 'after');
  await step(w.anna.token, w.orderId, 'done');
  return w;
}

const state = (orderId: number) =>
  db.prepare('SELECT client_confirmation AS c, payment_status AS p FROM orders WHERE id = ?').get(orderId) as {
    c: string | null;
    p: string;
  };

beforeEach(() => {
  db = openDb(':memory:');
  push = new FakePush();
  photos = memoryPhotoStorage();
  app = createApp(db, { push, photos, adminPassword: 'pw' });
});

describe('work photos', () => {
  it('takes before photos when she sets off or starts, after photos while she works, at most 6 of each', async () => {
    const client = await signUp('091000001', 'Lilit', CLIENT_PUSH);
    const anna = await cleaner('091000002', 'Anna', CLEANER_PUSH);
    const orderId = (await call('POST', '/orders', client, ORDER)).json.id as number;
    assignCleaner(db, orderId, anna.id);
    // Assigned: too early for any photo.
    assert.deepEqual([(await uploadPhoto(anna.token, orderId, 'before')).json.error], ['wrong_status']);
    await step(anna.token, orderId, 'on_the_way');
    const before = await uploadPhoto(anna.token, orderId, 'before');
    assert.equal(before.status, 201);
    assert.match(before.json.path, /^\/photos\/work\/\d+\?exp=\d+&sig=\w+$/);
    // 'After' only once the work has started.
    assert.equal((await uploadPhoto(anna.token, orderId, 'after')).json.error, 'wrong_status');
    await step(anna.token, orderId, 'in_progress');
    for (let i = 0; i < 5; i++) assert.equal((await uploadPhoto(anna.token, orderId, 'before')).status, 201);
    const seventh = await uploadPhoto(anna.token, orderId, 'before');
    assert.deepEqual([seventh.status, seventh.json.error], [400, 'too_many_photos']);
    assert.equal((await uploadPhoto(anna.token, orderId, 'after')).status, 201);

    const job = (await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0];
    assert.equal(job.photos.before.length, 6);
    assert.equal(job.photos.after.length, 1);
    // The signed address opens without a sign-in.
    const image = await app.request(job.photos.after[0]);
    assert.equal(image.status, 200);
  });

  it('refuses other cleaners, other kinds, non-images and clients', async () => {
    const { client, anna, orderId } = await working();
    const bea = await cleaner('091000003', 'Bea', 'ExpoPushToken[bea]');
    assert.equal((await uploadPhoto(bea.token, orderId, 'after')).status, 404);
    assert.equal((await uploadPhoto(client, orderId, 'after')).status, 404);
    assert.equal((await uploadPhoto(anna.token, orderId, 'during')).status, 404);
    assert.equal((await uploadPhoto(null as never, orderId, 'after')).status, 401);
    const text = new FormData();
    text.append('photo', new File(['hello'], 'x.jpg', { type: 'image/jpeg' }));
    assert.equal((await call('PUT', `/cleaner/jobs/${orderId}/photos/after`, anna.token, text)).json.error, 'invalid_photo');
    const big = new FormData();
    big.append('photo', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'x.jpg', { type: 'image/jpeg' }));
    assert.equal((await call('PUT', `/cleaner/jobs/${orderId}/photos/after`, anna.token, big)).status, 413);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM order_work_photos').get() as { n: number }).n, 0);
  });

  it('will not finish without an after photo, but a before photo is optional', async () => {
    const { anna, orderId } = await working();
    const refused = await step(anna.token, orderId, 'done');
    assert.deepEqual([refused.status, refused.json.error], [409, 'after_photo_required']);
    assert.equal((db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as { status: string }).status, 'in_progress');
    await uploadPhoto(anna.token, orderId, 'after');
    assert.equal((await step(anna.token, orderId, 'done')).json.job.clientConfirmation, 'pending');
    // Finished: no more photos.
    assert.equal((await uploadPhoto(anna.token, orderId, 'after')).json.error, 'wrong_status');
  });

  it('shows the client the photos once the job is done, and only the client', async () => {
    const { client, orderId } = await finished();
    const order = (await call('GET', `/orders/${orderId}`, client)).json;
    assert.equal(order.workPhotos.after.length, 1);
    assert.equal(order.clientConfirmation, 'pending');
    const other = await signUp('091000009', 'Other', 'ExpoPushToken[other]');
    // Unsigned: needs the order's client.
    const path = order.workPhotos.after[0].split('?')[0];
    assert.equal((await app.request(path)).status, 401);
    assert.equal((await app.request(path, { headers: { Authorization: `Bearer ${other}` } })).status, 404);
    assert.equal((await app.request(path, { headers: { Authorization: `Bearer ${client}` } })).status, 200);
    // The panel sees them behind its login.
    const panel = await signedIn(app);
    const page = await (await panel.get(`/admin/orders/${orderId}`)).text();
    assert.match(page, /After \(cleaner\)/);
    const src = /\/admin\/photos\/work\/\d+/.exec(page)![0];
    assert.equal((await panel.get(src)).status, 200);
    assert.equal((await app.request(src)).status, 303);
  });

  it('cleans up orphaned work photo files and keeps referenced ones; deleting the account removes them', async () => {
    const { client, orderId } = await finished();
    const keys = (db.prepare('SELECT storage_key FROM order_work_photos').all() as { storage_key: string }[]).map((r) => r.storage_key);
    assert.equal(keys.length, 1);
    await photos.save('f'.repeat(32) + '.jpg', new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg');
    await cleanupPhotos(db, photos, Date.now() + 2 * 3_600_000);
    assert.ok(await photos.read(keys[0]!));
    assert.equal(await photos.read('f'.repeat(32) + '.jpg'), null);
    assert.equal((await call('DELETE', '/auth/account', client)).status, 204);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM order_work_photos').get() as { n: number }).n, 0);
    assert.equal(await photos.read(keys[0]!), null);
    assert.equal((db.prepare('SELECT id FROM orders WHERE id = ?').get(orderId) as { id: number }).id, orderId);
  });
});

describe('the client confirms or reports', () => {
  it('pushes "please check", then confirms with a rating and tells the cleaner', async () => {
    const { client, anna, orderId } = await finished();
    await pushIdle(db);
    assert.ok(titles(CLIENT_PUSH).includes('Please check the result'));
    const res = await call('POST', `/orders/${orderId}/confirm`, client, { stars: 5, comment: 'Great' });
    assert.equal(res.json.clientConfirmation, 'confirmed');
    assert.equal(res.json.rating, 5);
    assert.deepEqual(db.prepare("SELECT kind FROM order_events WHERE order_id = ? AND kind = 'confirmed'").all(orderId), [{ kind: 'confirmed' }]);
    await pushIdle(db);
    assert.ok(titles(CLEANER_PUSH).includes('Job confirmed'));
    assert.equal((await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0].clientConfirmation, 'confirmed');
    // One answer only.
    assert.equal((await call('POST', `/orders/${orderId}/confirm`, client, {})).json.error, 'already_answered');
    assert.equal((await call('POST', `/orders/${orderId}/dispute`, client, form({ text: 'It is not clean at all' }))).json.error, 'already_answered');
  });

  it('cannot be answered before the job is done or by someone else', async () => {
    const { client, orderId } = await working();
    assert.equal((await call('POST', `/orders/${orderId}/confirm`, client, {})).json.error, 'not_done');
    const other = await signUp('091000009', 'Other', 'ExpoPushToken[other]');
    assert.equal((await call('POST', `/orders/${orderId}/confirm`, other, {})).status, 404);
  });

  it('takes a report with a text of at least 10 characters and up to 4 photos', async () => {
    const { client, anna, orderId } = await finished();
    const short = await call('POST', `/orders/${orderId}/dispute`, client, form({ text: 'dirty' }));
    assert.deepEqual([short.status, short.json.error], [400, 'dispute_text_short']);
    const many = await call('POST', `/orders/${orderId}/dispute`, client, form({ text: 'The kitchen is dirty' }, 5));
    assert.deepEqual([many.status, many.json.error], [400, 'too_many_photos']);
    const bad = new FormData();
    bad.append('text', 'The kitchen is dirty');
    bad.append('photo', new File(['nope'], 'x.jpg', { type: 'image/jpeg' }));
    assert.equal((await call('POST', `/orders/${orderId}/dispute`, client, bad)).json.error, 'invalid_photo');
    assert.equal(state(orderId).c, 'pending');

    const ok = await call('POST', `/orders/${orderId}/dispute`, client, form({ text: 'The kitchen is dirty', stars: '2' }, 2));
    assert.equal(ok.status, 200);
    assert.equal(ok.json.clientConfirmation, 'disputed');
    assert.equal(ok.json.dispute.text, 'The kitchen is dirty');
    assert.equal(ok.json.dispute.photos.length, 2);
    assert.equal(ok.json.rating, 2);
    await pushIdle(db);
    assert.ok(titles(CLEANER_PUSH).includes('The client reported a problem'));
    assert.equal((await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0].clientConfirmation, 'disputed');
    // The client's photos are not shown to the cleaner.
    assert.equal((await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0].photos.after.length, 1);
  });

  it('confirms by itself after 24 hours, and reminds once after 12', async () => {
    const { client, orderId } = await finished();
    const done = Date.now();
    assert.deepEqual(sendConfirmationReminders(db, done + 11 * 3_600_000), []);
    assert.deepEqual(sendConfirmationReminders(db, done + 12 * 3_600_000 + 1000), [orderId]);
    assert.deepEqual(sendConfirmationReminders(db, done + 13 * 3_600_000), []);
    await pushIdle(db);
    assert.deepEqual(titles(CLIENT_PUSH).filter((t) => t === 'Please check the result').length, 2);

    assert.deepEqual(autoConfirmDue(db, done + 23 * 3_600_000), []);
    // The scheduler's tick does it, with its guarded job.
    await scheduler({ db, notifier: { name: 'silent', send: async () => {} }, photos })(done + DAY + 60_000);
    assert.equal(state(orderId).c, 'confirmed');
    const events = db.prepare("SELECT kind FROM order_events WHERE order_id = ? AND kind = 'auto_confirmed'").all(orderId);
    assert.equal(events.length, 1);
    assert.equal((await call('GET', `/orders/${orderId}`, client)).json.clientConfirmation, 'confirmed');
    await pushIdle(db);
    assert.ok(titles(CLEANER_PUSH).includes('Job confirmed'));
  });
});

describe('earnings count confirmed jobs only', () => {
  it('lists waiting and disputed jobs apart', async () => {
    const waiting = await finished();
    const when = '2026-10-10T06:00:00.000Z';
    db.prepare('UPDATE orders SET scheduled_at = ?').run(when);
    const total = (db.prepare('SELECT total FROM orders WHERE id = ?').get(waiting.orderId) as { total: number }).total;
    const sum = () => earnings(db, '2026-10-01', '2026-10-31', 50)[0]!;
    assert.deepEqual([sum().jobs, sum().waiting.jobs, sum().waiting.share], [0, 1, Math.round(total / 2)]);
    await call('POST', `/orders/${waiting.orderId}/dispute`, waiting.client, form({ text: 'Not clean enough at all' }));
    assert.deepEqual([sum().jobs, sum().waiting.jobs, sum().disputed.jobs], [0, 0, 1]);
    const panel = await signedIn(app);
    const res = await panel.post(`/admin/orders/${waiting.orderId}/resolve`, { outcome: 'cleaner_right', note: 'Photos are fine' });
    assert.equal(res.status, 303);
    assert.deepEqual([sum().jobs, sum().total, sum().disputed.jobs], [1, total, 0]);
    const page = await (await panel.get('/admin/earnings?from=2026-10-01&to=2026-10-31')).text();
    assert.match(page, /Waiting for the client/);
  });
});

describe('the dispatcher settles a report', () => {
  async function disputed(paymentMethod: 'cash' | 'card' = 'cash') {
    const w = await working();
    db.prepare("UPDATE orders SET payment_method = ?, payment_status = ?, payment_id = 'pay' WHERE id = ?").run(
      paymentMethod,
      paymentMethod === 'card' ? 'paid' : 'not_required',
      w.orderId,
    );
    await uploadPhoto(w.anna.token, w.orderId, 'after');
    await step(w.anna.token, w.orderId, 'done');
    await call('POST', `/orders/${w.orderId}/dispute`, w.client, form({ text: 'The windows were not washed' }, 1));
    return { ...w, panel: await signedIn(app) };
  }

  it('shows the disputes list with a count in the nav, and the report on the order page', async () => {
    const { orderId, panel } = await disputed();
    const list = await (await panel.get('/admin/disputes')).text();
    assert.match(list, new RegExp(`/admin/orders/${orderId}#result`));
    assert.match(list, /windows were not washed/);
    assert.match(list, /<span class="badge">1<\/span>/);
    const page = await (await panel.get(`/admin/orders/${orderId}`)).text();
    assert.match(page, /Client&#39;s report|Client's report/);
    assert.match(page, /Settle the report/);
    assert.match(page, /Before \(cleaner\)/);
  });

  it('"cleaner was right" confirms; the client is told', async () => {
    const { orderId, panel, client, anna } = await disputed();
    push.sent.length = 0;
    await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'cleaner_right', note: 'The windows were clean' });
    assert.equal(state(orderId).c, 'confirmed');
    const detail = (await call('GET', `/orders/${orderId}`, client)).json;
    assert.equal(detail.dispute.outcome, 'cleaner_right');
    assert.equal(detail.dispute.note, 'The windows were clean');
    await pushIdle(db);
    assert.deepEqual(titles(CLIENT_PUSH), ['Your report was answered']);
    assert.ok(titles(CLEANER_PUSH).includes('Job confirmed'));
    assert.equal((await call('GET', '/cleaner/jobs', anna.token)).json.jobs[0].clientConfirmation, 'confirmed');
    const kinds = db.prepare("SELECT kind, detail FROM order_events WHERE order_id = ? AND kind = 'dispute_resolved'").all(orderId);
    assert.deepEqual(kinds, [{ kind: 'dispute_resolved', detail: 'cleaner_right' }]);
    // Settled once only; the badge is gone.
    const again = await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'client_right', note: 'x' });
    assert.match(again.headers.get('Location')!, /error=not_disputed/);
    assert.doesNotMatch(await (await panel.get('/admin/disputes')).text(), /class="badge"/);
  });

  it('"partial" confirms with a note and an adjustment kept as text', async () => {
    const { orderId, panel } = await disputed();
    await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'partial', note: 'One window missed', adjustment: '2000 AMD off the next order' });
    assert.equal(state(orderId).c, 'confirmed');
    const row = db.prepare('SELECT resolution_outcome AS o, resolution_adjustment AS a FROM orders WHERE id = ?').get(orderId);
    assert.deepEqual(row, { o: 'partial', a: '2000 AMD off the next order' });
    assert.match(await (await panel.get(`/admin/orders/${orderId}`)).text(), /2000 AMD off the next order/);
  });

  it('"client was right" never counts for the cleaner; a card payment becomes refund_due, cash is only recorded', async () => {
    const card = await disputed('card');
    await card.panel.post(`/admin/orders/${card.orderId}/resolve`, { outcome: 'client_right', note: 'Windows missed' });
    assert.deepEqual(state(card.orderId), { c: 'disputed_upheld', p: 'refund_due' });
    const refunds = await (await card.panel.get('/admin/refunds')).text();
    assert.match(refunds, new RegExp(`#${card.orderId}|${card.orderId}`));

    db.prepare('UPDATE orders SET scheduled_at = ?').run('2026-10-10T06:00:00.000Z');
    assert.deepEqual(earnings(db, '2026-10-01', '2026-10-31', 50), []);
  });

  it('keeps cash orders as they are, and needs a note and a valid outcome', async () => {
    const { orderId, panel } = await disputed();
    const noNote = await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'cleaner_right', note: ' ' });
    assert.match(noNote.headers.get('Location')!, /error=invalid_input/);
    const bad = await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'whatever', note: 'x' });
    assert.match(bad.headers.get('Location')!, /error=invalid_input/);
    await panel.post(`/admin/orders/${orderId}/resolve`, { outcome: 'client_right', note: 'Windows missed' });
    assert.deepEqual(state(orderId), { c: 'disputed_upheld', p: 'not_required' });
  });
});

describe('the migration on an existing database', () => {
  it('adds the quality columns and counts jobs done before as confirmed', () => {
    const old = openDb(':memory:');
    // Without the favourites migration, which comes after the one under test.
    old.exec('DROP TABLE favourite_cleaners; ALTER TABLE orders DROP COLUMN preferred_cleaner_id');
    old.exec('DROP INDEX orders_client_confirmation; DROP TABLE order_work_photos');
    for (const c of [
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
      old.exec(`ALTER TABLE orders DROP COLUMN ${c}`);
    }
    const latest = old.pragma('user_version', { simple: true }) as number;
    old.pragma(`user_version = ${latest - 2}`);
    old.prepare("INSERT INTO users (id, name, phone, password_hash) VALUES (1, 'A', '+37491111111', '')").run();
    const insert = old.prepare(
      `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, weekend_surcharge, total, status)
       VALUES (1, 'x', '2', 3, 0, 0, 0, 1, ?)`,
    );
    insert.run('done');
    insert.run('searching');
    migrate(old);
    const rows = old.prepare('SELECT status, client_confirmation AS c FROM orders ORDER BY id').all();
    assert.deepEqual(rows, [
      { status: 'done', c: 'confirmed' },
      { status: 'searching', c: null },
    ]);
    assert.equal(old.pragma('user_version', { simple: true }), latest);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM order_work_photos').get() as { n: number }).n, 0);
  });
});
