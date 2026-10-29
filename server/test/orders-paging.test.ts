import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { type DB, hashToken, openDb } from '../src/db';
import { MAX_ORDERS_PAGE } from '../src/routes/orders';
import { memoryPhotoStorage } from '../src/services/photoStorage';

let db: DB;
let app: ReturnType<typeof createApp>;

const get = async (query = '') => {
  const res = await app.request(`/orders${query}`, { headers: { Authorization: 'Bearer t' } });
  return { status: res.status, json: await res.json(), hasMore: res.headers.get('X-Has-More') };
};
const ids = (r: { json: { id: number }[] }) => r.json.map((o) => o.id);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { photos: memoryPhotoStorage() });
  db.prepare("INSERT INTO users (id, phone, name, password_hash) VALUES (1, '+37491000001', 'A', '')").run();
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, 1)').run(hashToken('t'));
  const add = db.prepare(
    `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, base_price, total, weekend_surcharge, status)
     VALUES (1, 'Yerevan, Abovyan 1', '2', 4, 0, 0, 20000, 20000, 0, 'searching')`,
  );
  for (let i = 0; i < 7; i++) add.run();
});

describe('GET /orders paging', () => {
  it('returns everything, newest first, with no header, when no limit is given', async () => {
    const r = await get();
    assert.deepEqual(ids(r), [7, 6, 5, 4, 3, 2, 1]);
    assert.equal(r.hasMore, null);
  });

  it('returns a page and says whether more follow', async () => {
    const first = await get('?limit=3');
    assert.deepEqual(ids(first), [7, 6, 5]);
    assert.equal(first.hasMore, '1');
    const second = await get('?limit=3&before=5');
    assert.deepEqual(ids(second), [4, 3, 2]);
    assert.equal(second.hasMore, '1');
    const last = await get('?limit=3&before=2');
    assert.deepEqual(ids(last), [1]);
    assert.equal(last.hasMore, '0');
  });

  it('says no more when the last page is exactly full', async () => {
    const r = await get('?limit=7');
    assert.equal(r.json.length, 7);
    assert.equal(r.hasMore, '0');
  });

  it('applies before without a limit, and caps the limit', async () => {
    assert.deepEqual(ids(await get('?before=3')), [2, 1]);
    assert.equal((await get(`?limit=${MAX_ORDERS_PAGE + 1}`)).status, 400);
  });

  it('rejects a bad limit or cursor', async () => {
    for (const q of ['?limit=0', '?limit=abc', '?before=0', '?before=x', '?limit=1.5']) {
      assert.equal((await get(q)).status, 400, q);
    }
  });
});
