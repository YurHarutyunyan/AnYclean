import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createApp } from '../src/app';
import { type DB, hashToken, openDb } from '../src/db';
import { memoryPhotoStorage } from '../src/services/photoStorage';
import { MAX_PHOTO_BYTES, sniffImageType } from '../src/services/uploads';
import { imageBytes, imageFile } from './images';

describe('sniffImageType', () => {
  it('recognizes JPEG, PNG, WebP and HEIC by their first bytes', () => {
    assert.equal(sniffImageType(imageBytes('image/jpeg')), 'image/jpeg');
    assert.equal(sniffImageType(imageBytes('image/png')), 'image/png');
    assert.equal(sniffImageType(imageBytes('image/webp')), 'image/webp');
    assert.equal(sniffImageType(imageBytes('image/heic')), 'image/heic');
    assert.equal(sniffImageType(imageBytes('image/heif')), 'image/heic');
  });

  it('recognizes nothing else', () => {
    assert.equal(sniffImageType(new Uint8Array([1, 2, 3])), null);
    assert.equal(sniffImageType(new Uint8Array()), null);
    assert.equal(sniffImageType(new TextEncoder().encode('<html><script>alert(1)</script>')), null);
    assert.equal(sniffImageType(new TextEncoder().encode('GIF89a......')), null);
    // RIFF but not WebP (a WAV file), and ISO media that isn't an image (an MP4).
    assert.equal(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WAVE')), null);
    assert.equal(sniffImageType(new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypmp42')])), null);
  });
});

describe('uploads check the bytes', () => {
  let db: DB;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDb(':memory:');
    app = createApp(db, { photos: memoryPhotoStorage() });
    db.prepare("INSERT INTO users (id, phone, name, password_hash) VALUES (1, '+37491000001', 'A', '')").run();
    db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, 1)').run(hashToken('t'));
    db.prepare(
      `INSERT INTO orders (client_id, address, apartment_size, hours, deep, windows, base_price, total, weekend_surcharge, status)
       VALUES (1, 'Yerevan, Abovyan 1', '2', 4, 0, 0, 20000, 20000, 0, 'searching')`,
    ).run();
  });

  const send = (path: string, method: string, file: File) => {
    const form = new FormData();
    form.append('photo', file);
    return app.request(path, { method, headers: { Authorization: 'Bearer t' }, body: form });
  };

  it('accepts an order photo whose bytes match its type', async () => {
    assert.equal((await send('/orders/1/photos', 'POST', imageFile('image/png', 'a.png'))).status, 201);
  });

  it('rejects an order photo whose bytes are not an image of the claimed type', async () => {
    const junk = new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' });
    const res = await send('/orders/1/photos', 'POST', junk);
    assert.deepEqual([res.status, (await res.json()).error], [400, 'invalid_photo']);
    const wrongType = new File([imageBytes('image/png')], 'a.jpg', { type: 'image/jpeg' });
    assert.equal((await send('/orders/1/photos', 'POST', wrongType)).status, 400);
    const script = new File(['<script>alert(1)</script>'], 'a.jpg', { type: 'image/jpeg' });
    assert.equal((await send('/orders/1/photos', 'POST', script)).status, 400);
  });

  it('still refuses files over the size limit', async () => {
    const big = new Uint8Array(MAX_PHOTO_BYTES + 1);
    big.set(imageBytes('image/jpeg'));
    const res = await send('/orders/1/photos', 'POST', new File([big], 'a.jpg', { type: 'image/jpeg' }));
    assert.equal(res.status, 413);
  });

  it('rejects a cleaner document whose bytes are not an image', async () => {
    const applied = await app.request('/cleaner/apply', {
      method: 'POST',
      headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        districts: ['kentron'],
        home: { location: { lat: 40.1811, lng: 44.5136 }, address: 'Abovyan 12' },
        about: '',
      }),
    });
    assert.equal(applied.status, 200);
    assert.equal((await send('/cleaner/documents/selfie', 'PUT', imageFile())).status, 200);
    const junk = new File([new Uint8Array([1, 2, 3])], 'p.jpg', { type: 'image/jpeg' });
    const res = await send('/cleaner/documents/selfie', 'PUT', junk);
    assert.deepEqual([res.status, (await res.json()).error], [400, 'invalid_photo']);
  });
});
