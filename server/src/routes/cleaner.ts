import { randomBytes } from 'node:crypto';

import { Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS, isInArmenia } from '../../../shared/districts';
import { parseGuide } from '../../../shared/guided';
import { KIT_ITEMS } from '../../../shared/kit';
import { CLEANER_DOCUMENTS, CLEANER_JOB_STEPS, type CleanerDocument } from '../../../shared/types';
import { type AppEnv, requireUser } from '../auth';
import { HttpError } from '../errors';
import { PHOTO_TYPES } from '../services/photoStorage';
import { advanceOwnJob, answerOwnJob, listOwnJobs, reportOwnPosition } from '../services/cleanerJobs';
import { answerOffer, listOwnOffers } from '../services/dispatch';
import { deletePhotoFiles } from '../services/photos';
import { MAX_PHOTO_BYTES } from './orders';
import {
  addFreePeriods,
  applyAsCleaner,
  assertCanVerify,
  getOwnCleaner,
  removeFreePeriod,
  setOwnDistricts,
  setOwnHome,
  saveOwnDocument,
  setOwnDuty,
  setOwnKit,
  submitOwnApplication,
} from '../services/cleanerSelf';

const jobId = (raw: string) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'not_found');
  return id;
};

const home = z.object({
  location: z
    .object({ lat: z.number(), lng: z.number() })
    .refine((l) => isInArmenia(l.lat, l.lng), { message: 'invalid_location' }),
  address: z.string().trim().max(300),
});

const districts = z
  .array(z.enum(DISTRICTS))
  .max(DISTRICTS.length)
  .transform((d) => [...new Set(d)]);

/** The signed-in user as a cleaner: apply, choose where and when she works, go on or off duty. */
export const cleanerRoutes = () =>
  new Hono<AppEnv>()
    .use(requireUser)
    .get('/', (c) => c.json({ cleaner: getOwnCleaner(c.var.db, c.var.user.id) }))
    .post('/apply', async (c) => {
      const body = z.object({ districts, home, about: z.string().trim().max(1000) }).parse(await c.req.json());
      return c.json({ cleaner: applyAsCleaner(c.var.db, c.var.user, body) });
    })
    .put('/home', async (c) => {
      const body = home.parse(await c.req.json());
      return c.json({ cleaner: setOwnHome(c.var.db, c.var.user.id, body) });
    })
    .put('/districts', async (c) => {
      const body = z.object({ districts }).parse(await c.req.json());
      return c.json({ cleaner: setOwnDistricts(c.var.db, c.var.user.id, body.districts) });
    })
    // `days` (each with its own ranges) or the older `dates` + from/to; checked further by addFreePeriods.
    .post('/periods', async (c) => {
      const raw = await c.req.json();
      const body =
        raw && typeof raw === 'object' && 'days' in raw
          ? z
              .object({
                days: z
                  .array(
                    z.object({
                      date: z.string(),
                      ranges: z.array(z.object({ from: z.number().int(), to: z.number().int() })).max(12),
                      replace: z.boolean().optional(),
                    }),
                  )
                  .max(31),
              })
              .parse(raw)
          : z
              .object({ dates: z.array(z.string()).max(31), from: z.number().int(), to: z.number().int() })
              .parse(raw);
      return c.json({ cleaner: addFreePeriods(c.var.db, c.var.user.id, body) });
    })
    .delete('/periods/:id', (c) => {
      const id = Number(c.req.param('id'));
      if (!Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
      return c.json({ cleaner: removeFreePeriod(c.var.db, c.var.user.id, id) });
    })
    // Verification photos while the application waits: `photo` (multipart), one per kind; sending again replaces it.
    // The selfie may also say how it was taken: `guided=1` with `steps` (comma-separated) after the in-app face
    // check, or `note` ('cannot', 'unavailable') for a plain photo. Older builds send none of them.
    .put('/documents/:kind', async (c) => {
      const kind = c.req.param('kind') as CleanerDocument;
      if (!CLEANER_DOCUMENTS.includes(kind)) throw new HttpError(404, 'not_found');
      assertCanVerify(c.var.db, c.var.user.id);
      const body = await c.req.parseBody();
      const file = body.photo;
      if (!(file instanceof File)) throw new HttpError(400, 'invalid_input');
      const ext = PHOTO_TYPES[file.type];
      if (!ext) throw new HttpError(400, 'invalid_photo');
      if (file.size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large');
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      // The file first, then the row (as with order photos); the replaced file goes after.
      await c.var.photos.save(key, new Uint8Array(await file.arrayBuffer()), file.type);
      let old: string | null;
      try {
        old = saveOwnDocument(c.var.db, c.var.user.id, kind, key, parseGuide(kind === 'selfie' ? body : {}));
      } catch (err) {
        await deletePhotoFiles(c.var.photos, [key]);
        throw err;
      }
      if (old) await deletePhotoFiles(c.var.photos, [old]);
      return c.json({ cleaner: getOwnCleaner(c.var.db, c.var.user.id) });
    })
    // Sends the application to the dispatchers; refused until the selfie and the ID front are uploaded.
    .post('/submit', (c) => c.json({ cleaner: submitOwnApplication(c.var.db, c.var.user.id) }))
    .put('/kit', async (c) => {
      const { items } = z
        .object({ items: z.array(z.enum(KIT_ITEMS)).transform((i) => [...new Set(i)]) })
        .parse(await c.req.json());
      return c.json({ cleaner: setOwnKit(c.var.db, c.var.user.id, items) });
    })
    // Her phone's position while she is on her way (sent in the background too), for the client's map.
    .post('/position', async (c) => {
      const body = z
        .object({ lat: z.number(), lng: z.number() })
        .refine((l) => isInArmenia(l.lat, l.lng), { message: 'invalid_location' })
        .parse(await c.req.json());
      return c.json({ orderId: reportOwnPosition(c.var.db, c.var.user.id, body) });
    })
    // Jobs offered to her automatically: accept or decline before they expire.
    .get('/offers', (c) => c.json({ offers: listOwnOffers(c.var.db, c.var.user.id) }))
    .post('/offers/:id/:answer{accept|decline}', (c) => {
      answerOffer(c.var.db, c.var.user.id, jobId(c.req.param('id')), c.req.param('answer') === 'accept');
      return c.json({ offers: listOwnOffers(c.var.db, c.var.user.id), jobs: listOwnJobs(c.var.db, c.var.user.id) });
    })
    .get('/jobs', (c) => c.json({ jobs: listOwnJobs(c.var.db, c.var.user.id) }))
    .post('/jobs/:id/answer', async (c) => {
      const { answer } = z.object({ answer: z.enum(['confirmed', 'declined']) }).parse(await c.req.json());
      return c.json({ job: answerOwnJob(c.var.db, c.var.user.id, jobId(c.req.param('id')), answer) });
    })
    .post('/jobs/:id/status', async (c) => {
      const { to } = z.object({ to: z.enum(CLEANER_JOB_STEPS) }).parse(await c.req.json());
      return c.json({ job: advanceOwnJob(c.var.db, c.var.user.id, jobId(c.req.param('id')), to) });
    })
    .put('/duty', async (c) => {
      const { onDuty } = z.object({ onDuty: z.boolean() }).parse(await c.req.json());
      return c.json({ cleaner: setOwnDuty(c.var.db, c.var.user.id, onDuty) });
    });
