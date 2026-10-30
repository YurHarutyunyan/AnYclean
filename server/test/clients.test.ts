import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { findClient } from '../src/services/clients';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { signedIn } from './panel';

let db: DB;
let app: ReturnType<typeof createApp>;

const login = async (password: string, name?: string) => {
  const res = await app.request(name ? '/auth/password/register' : '/auth/password/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '091123456', email: 'anna@example.com', password, name }),
  });
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { adminPassword: 'pw', photos: memoryPhotoStorage() });
});

describe('clients in the panel', () => {
  it('finds a client by phone and sets a new password, signing them out', async () => {
    const old = (await login('old-password', 'Anna')).json.token;
    const { get, post } = await signedIn(app);

    const page = await (await get('/admin/clients?phone=091%2012%2034%2056')).text();
    assert.match(page, /Anna/);
    assert.match(page, /Signed up with a password/);
    assert.match(await (await get('/admin/clients?phone=099000000')).text(), /No account with this phone, name or email/);

    const { id } = findClient(db, '091123456')!;
    const short = await post(`/admin/clients/${id}/password`, { password: 'short', phone: '091123456' });
    assert.equal(short.headers.get('Location'), '/admin/clients?phone=091123456&error=weak_client_password');
    const set = await post(`/admin/clients/${id}/password`, { password: 'new-password', phone: '091123456' });
    assert.equal(set.headers.get('Location'), '/admin/clients?phone=091123456&done=client_password');

    const me = await app.request('/auth/me', { headers: { Authorization: `Bearer ${old}` } });
    assert.equal(me.status, 401);
    assert.equal((await login('old-password')).json.error, 'wrong_password');
    assert.equal((await login('new-password')).status, 200);
  });

  it('is behind the panel sign-in', async () => {
    assert.notEqual((await app.request('/admin/clients')).status, 200);
  });
});
