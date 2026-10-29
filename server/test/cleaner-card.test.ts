// The client's trusted card of her cleaner on the order: verified badge, jobs done, member since and a short bio,
// built from existing data only, and the bio she edits herself (PUT /cleaner/about).
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { type DB, openDb } from '../src/db';
import { approveApplication } from '../src/services/cleanerSelf';
import { assignCleaner, listApplications, setStatus } from '../src/services/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { imageFile } from './images';

let db: DB;
let app: ReturnType<typeof createApp>;

const HOME = { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' };
const ORDER = { address: 'Abovyan 1, apt 5', scheduledAt: null, apartmentSize: '2', deep: false, windows: false, notes: '' };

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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function signUp(phone: string, name: string) {
  const res = await call('POST', '/auth/password/register', null, {
    phone,
    email: `u${phone}@example.com`,
    password: 'secret-pass',
    name,
  });
  return res.json.token as string;
}

/** An applicant who sent the selfie and ID, approved by the dispatcher. */
async function approvedCleaner(about = '') {
  const token = await signUp('091000002', 'Anna Petrosyan');
  await call('POST', '/cleaner/apply', token, { districts: ['kentron'], home: HOME, about });
  for (const kind of ['selfie', 'id_front', 'kit']) {
    const f = new FormData();
    f.append('photo', imageFile());
    await call('PUT', `/cleaner/documents/${kind}`, token, f);
  }
  await call('POST', '/cleaner/submit', token, {});
  const id = listApplications(db)[0].id;
  approveApplication(db, id);
  return { token, id };
}

/** The client's view of an order assigned to this cleaner. */
async function viewed(cleanerId: number) {
  const client = await signUp('091000001', 'Lilit');
  const orderId = (await call('POST', '/orders', client, ORDER)).json.id as number;
  assignCleaner(db, orderId, cleanerId);
  return { client, orderId, order: async () => (await call('GET', `/orders/${orderId}`, client)).json };
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { photos: memoryPhotoStorage(), adminPassword: 'pw' });
});

describe('cleaner card on the client order', () => {
  it('shows an approved cleaner with documents as verified, with no jobs yet', async () => {
    const anna = await approvedCleaner('I love clean floors');
    const { order } = await viewed(anna.id);
    const { cleaner } = await order();
    assert.equal(cleaner.verified, true);
    assert.equal(cleaner.jobsDone, 0);
    // Yerevan is UTC+4: the month can differ from UTC's only around midnight at a month's end.
    const months = [new Date(), new Date(Date.now() + 4 * 3600_000)].map((d) => d.toISOString().slice(0, 7));
    assert.ok(months.includes(cleaner.since));
    assert.equal(cleaner.about, 'I love clean floors');
  });

  it('counts only her finished jobs', async () => {
    const anna = await approvedCleaner();
    const first = await viewed(anna.id);
    setStatus(db, first.orderId, 'on_the_way');
    setStatus(db, first.orderId, 'in_progress');
    db.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?").run(first.orderId);
    setStatus(db, first.orderId, 'done');
    const second = (await call('POST', '/orders', first.client, ORDER)).json.id as number;
    assignCleaner(db, second, anna.id);
    const detail = (await call('GET', `/orders/${second}`, first.client)).json;
    assert.equal(detail.cleaner.jobsDone, 1);
  });

  it('shows a panel-added cleaner without documents as not verified and without a date', async () => {
    const { lastInsertRowid } = db.prepare("INSERT INTO cleaners (name, phone) VALUES ('Mari', '+37491000099')").run();
    const { order } = await viewed(Number(lastInsertRowid));
    const { cleaner } = await order();
    assert.equal(cleaner.verified, false);
    assert.equal(cleaner.since, null);
    assert.equal(cleaner.about, '');
  });

  it('is not verified once the documents are gone', async () => {
    const anna = await approvedCleaner();
    db.prepare("DELETE FROM cleaner_documents WHERE cleaner_id = ? AND kind = 'selfie'").run(anna.id);
    const { order } = await viewed(anna.id);
    assert.equal((await order()).cleaner.verified, false);
  });

  it('exposes only the card fields: no home pin, documents or user data', async () => {
    const anna = await approvedCleaner('hi');
    const { order } = await viewed(anna.id);
    assert.deepEqual(Object.keys((await order()).cleaner).sort(), [
      'about',
      'id',
      'jobsDone',
      'name',
      'phone',
      'rating',
      'since',
      'verified',
    ]);
  });

  it('cuts a long bio to 140 characters and leaves markup as plain text', async () => {
    const anna = await approvedCleaner();
    const long = `<b>${'word '.repeat(60)}`.trim().slice(0, 200);
    assert.equal((await call('PUT', '/cleaner/about', anna.token, { about: long })).status, 200);
    const { order } = await viewed(anna.id);
    const { about } = (await order()).cleaner;
    assert.ok(about.length <= 140);
    assert.ok(about.endsWith('…'));
    assert.ok(about.startsWith('<b>word'));
  });
});

describe('PUT /cleaner/about', () => {
  it('trims and saves, up to 200 characters', async () => {
    const anna = await approvedCleaner();
    const res = await call('PUT', '/cleaner/about', anna.token, { about: `  ${'x'.repeat(200)}  ` });
    assert.equal(res.status, 200);
    assert.equal(res.json.cleaner.about, 'x'.repeat(200));
  });

  it('rejects more than 200 characters and non-cleaners', async () => {
    const anna = await approvedCleaner();
    assert.equal((await call('PUT', '/cleaner/about', anna.token, { about: 'x'.repeat(201) })).status, 400);
    const other = await signUp('091000003', 'Nobody');
    assert.equal((await call('PUT', '/cleaner/about', other, { about: 'hi' })).status, 404);
  });
});
