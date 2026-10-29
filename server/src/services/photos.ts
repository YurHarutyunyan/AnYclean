// Customer photos: rows in order_photos (storage_key) plus the files in PhotoStorage.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { DB } from '../db';
import { type PhotoStorage, contentTypeOf, isPhotoKey } from './photoStorage';
import { dropAbandonedDrafts } from './cleanerSelf';

/**
 * Photo addresses handed to the client carry a signature that ends after 6–12 hours (the end of the next
 * 6-hour block, so the address, and the app's image cache, stays the same for a while). The signature covers the
 * random storage key, so an old address never opens a later photo that got the same row id.
 */
const BLOCK_SECONDS = 6 * 3600;

export function photoSigner(secret: string | Buffer = randomBytes(32)) {
  const mac = (id: number, key: string, exp: number) =>
    createHmac('sha256', secret).update(`${id}.${key}.${exp}`).digest('hex').slice(0, 32);
  return {
    /** `/photos/<id>?exp=..&sig=..`, opened without a sign-in (an <Image> can't send one). */
    url(id: number, key: string, now = Date.now()) {
      const exp = (Math.floor(now / 1000 / BLOCK_SECONDS) + 2) * BLOCK_SECONDS;
      return `/photos/${id}?exp=${exp}&sig=${mac(id, key, exp)}`;
    },
    /** `/photos/work/<id>?...`: the same for a work photo (before/after/dispute, in order_work_photos). */
    workUrl(id: number, key: string, now = Date.now()) {
      return this.url(id, key, now).replace('/photos/', '/photos/work/');
    },
    verify(id: number, key: string, exp: string | undefined, sig: string | undefined, now = Date.now()) {
      if (!exp || !sig || !/^\d{1,12}$/.test(exp) || Number(exp) * 1000 < now) return false;
      const expected = Buffer.from(mac(id, key, Number(exp)));
      const given = Buffer.from(sig);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}

export type PhotoSigner = ReturnType<typeof photoSigner>;

export type PhotoRow = { id: number; order_id: number; storage_key: string };

export function getWorkPhoto(db: DB, id: number): PhotoRow | undefined {
  return db.prepare('SELECT id, order_id, storage_key FROM order_work_photos WHERE id = ?').get(id) as
    | PhotoRow
    | undefined;
}

export function getPhoto(db: DB, id: number): PhotoRow | undefined {
  return db.prepare('SELECT id, order_id, storage_key FROM order_photos WHERE id = ?').get(id) as PhotoRow | undefined;
}

/** Deletes files after their rows are gone; a file that fails is left for the daily cleanup. */
export async function deletePhotoFiles(storage: PhotoStorage, keys: string[]) {
  await Promise.all(
    keys.filter(isPhotoKey).map((key) =>
      storage.delete(key).catch((err) => console.error('Could not delete photo', key, err)),
    ),
  );
}

/** Every file a row points at: order photos and cleaners' verification photos share the storage. */
function storedKeys(db: DB): string[] {
  return (
    db
      .prepare(
        `SELECT storage_key FROM order_photos UNION ALL SELECT storage_key FROM cleaner_documents
         UNION ALL SELECT storage_key FROM order_work_photos`,
      )
      .all() as { storage_key: string }[]
  ).map((r) => r.storage_key);
}

/** A file this new may be an upload whose row isn't written yet: the cleanup leaves it alone. */
export const ORPHAN_GRACE_MS = 60 * 60_000;

/**
 * Removes photo rows whose order no longer exists (and their files), and stored files that no row points at
 * (older than an hour). Returns how many of each it removed.
 */
export async function cleanupPhotos(db: DB, storage: PhotoStorage, now = Date.now()) {
  // Photos of applications abandoned as drafts go first (their rows, then files).
  await deletePhotoFiles(storage, dropAbandonedDrafts(db, now));
  const lost = db
    .prepare('SELECT id, storage_key FROM order_photos WHERE order_id NOT IN (SELECT id FROM orders)')
    .all() as { id: number; storage_key: string }[];
  const remove = db.prepare('DELETE FROM order_photos WHERE id = ?');
  db.transaction(() => lost.forEach((r) => remove.run(r.id)))();
  const lostWork = db
    .prepare('SELECT id, storage_key FROM order_work_photos WHERE order_id NOT IN (SELECT id FROM orders)')
    .all() as { id: number; storage_key: string }[];
  const removeWork = db.prepare('DELETE FROM order_work_photos WHERE id = ?');
  db.transaction(() => lostWork.forEach((r) => removeWork.run(r.id)))();
  await deletePhotoFiles(
    storage,
    [...lost, ...lostWork].map((r) => r.storage_key),
  );

  // List first, then read the rows: a photo uploaded meanwhile is either in the rows or too new to touch.
  const stored: string[] = [];
  for await (const { key, modifiedAt } of storage.list()) {
    if (now - modifiedAt.getTime() >= ORPHAN_GRACE_MS) stored.push(key);
  }
  const known = new Set(storedKeys(db));
  const orphans = stored.filter((key) => !known.has(key));
  await deletePhotoFiles(storage, orphans);
  return { rows: lost.length + lostWork.length, files: orphans.length };
}

/**
 * Copies every photo with a row from one storage to another (moving from the server disk to a bucket).
 * Photos already in the target are skipped. Returns how many were copied and how many were missing.
 */
export async function copyPhotos(db: DB, from: PhotoStorage, to: PhotoStorage) {
  const keys = storedKeys(db).filter(isPhotoKey);
  const already = new Set<string>();
  for await (const { key } of to.list()) already.add(key);
  let copied = 0;
  let missing = 0;
  for (const key of keys) {
    if (already.has(key)) continue;
    const photo = await from.read(key);
    if (!photo) {
      missing++;
      continue;
    }
    const data = new Uint8Array(await new Response(photo.body).arrayBuffer());
    await to.save(key, data, contentTypeOf(key));
    copied++;
  }
  return { copied, missing };
}
