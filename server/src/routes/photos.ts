// GET /photos/:id serves a customer photo to the client who owns the order: with the signed address from the
// order (an image view can't send the sign-in) or with the client's own sign-in. The panel has /admin/photos/:id.
import { type Context, Hono } from 'hono';

import { type AppEnv, sessionUser } from '../auth';
import { HttpError } from '../errors';
import { positiveId } from '../ids';
import { contentTypeOf } from '../services/photoStorage';
import { getPhoto, getWorkPhoto, type PhotoRow } from '../services/photos';

/** Streams a stored photo. Missing rows or files are a plain 404. */
export async function photoResponse<E extends AppEnv>(c: Context<E>, row: PhotoRow | undefined) {
  const photo = row ? await c.var.photos.read(row.storage_key) : null;
  if (!row || !photo) throw new HttpError(404, 'not_found');
  return new Response(photo.body, {
    headers: {
      'Content-Type': contentTypeOf(row.storage_key),
      ...(photo.size !== undefined ? { 'Content-Length': String(photo.size) } : {}),
      // Uploaded bytes are not checked to be images: never let a browser guess another type or run anything.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      // Personal: the phone may cache it, shared caches may not.
      'Cache-Control': 'private, max-age=3600',
    },
  });
}

export const photoRoutes = () =>
  new Hono<AppEnv>()
    // Work photos: the signed address (the cleaner's app gets those too), or the sign-in of the order's client.
    .get('/work/:id', async (c) => {
      const row = getWorkPhoto(c.var.db, positiveId(c.req.param('id')));
      if (!row) throw new HttpError(404, 'not_found');
      const signed = c.var.photoSigner.verify(row.id, row.storage_key, c.req.query('exp'), c.req.query('sig'));
      if (!signed) {
        const session = sessionUser(c.var.db, c.req.header('Authorization'));
        if (!session) throw new HttpError(401, 'unauthorized');
        const owner = c.var.db.prepare('SELECT client_id FROM orders WHERE id = ?').get(row.order_id) as
          | { client_id: number }
          | undefined;
        if (owner?.client_id !== session.user.id) throw new HttpError(404, 'not_found');
      }
      return photoResponse(c, row);
    })
    .get('/:id', async (c) => {
      const row = getPhoto(c.var.db, positiveId(c.req.param('id')));
      if (!row) throw new HttpError(404, 'not_found');
      const signed = c.var.photoSigner.verify(row.id, row.storage_key, c.req.query('exp'), c.req.query('sig'));
      if (!signed) {
        const session = sessionUser(c.var.db, c.req.header('Authorization'));
        if (!session) throw new HttpError(401, 'unauthorized');
        const owner = c.var.db.prepare('SELECT client_id FROM orders WHERE id = ?').get(row.order_id) as
          | { client_id: number }
          | undefined;
        // Someone else's photo looks the same as a missing one.
        if (owner?.client_id !== session.user.id) throw new HttpError(404, 'not_found');
      }
      return photoResponse(c, row);
    });
