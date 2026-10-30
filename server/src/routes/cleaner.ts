import { randomBytes } from 'node:crypto';

import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { DISTRICTS, isInArmenia } from '../../../shared/districts';
import { parseGuide } from '../../../shared/guided';
import { KIT_ITEMS } from '../../../shared/kit';
import {
  ABOUT_MAX,
  CLEANER_DOCUMENTS,
  CLEANER_JOB_STEPS,
  type CleanerDocument,
  type CleanerJob,
  WORK_PHOTO_KINDS,
  type WorkPhotoKind,
} from '../../../shared/types';
import { type AppEnv, requireUser } from '../auth';
import { HttpError } from '../errors';
import { positiveId } from '../ids';
import { hourlyCounter } from '../rateLimit';
import { readImageUpload } from '../services/uploads';
import {
  addWorkPhoto,
  advanceOwnJob,
  answerOwnJob,
  assertCanAddWorkPhoto,
  listOwnJobs,
  reportOwnPosition,
  withWorkPhotos,
} from '../services/cleanerJobs';
import { answerOffer, listOwnOffers } from '../services/dispatch';
import { cleanerIdOfUser, ownBalance, requestPayout, setPayoutAccount } from '../services/ledger';
import { deletePhotoFiles } from '../services/photos';
import {
  addFreePeriods,
  applyAsCleaner,
  assertCanVerify,
  getOwnCleaner,
  removeFreePeriod,
  setOwnDistricts,
  setOwnAbout,
  setOwnHome,
  saveOwnDocument,
  setOwnDuty,
  setOwnKit,
  submitOwnApplication,
} from '../services/cleanerSelf';

const home = z.object({
  location: z
    .object({ lat: z.number(), lng: z.number() })
    .refine((l) => isInArmenia(l.lat, l.lng), { message: 'invalid_location' }),
  address: z.string().trim().max(300),
});

/** Payout requests (and payout account changes) one cleaner may send per hour. */
const PAYOUT_REQUESTS_PER_USER_PER_HOUR = 10;

const districts = z
  .array(z.enum(DISTRICTS))
  .max(DISTRICTS.length)
  .transform((d) => [...new Set(d)]);

/** The signed-in user as a cleaner: apply, choose where and when she works, go on or off duty. */
export const cleanerRoutes = () => {
  const payoutsByUser = hourlyCounter(PAYOUT_REQUESTS_PER_USER_PER_HOUR);
  /** Her jobs with signed addresses for the before/after photos. */
  const withPhotos = <T extends CleanerJob>(c: Context<AppEnv>, jobs: T[]) =>
    withWorkPhotos(c.var.db, jobs, (id, key) => c.var.photoSigner.workUrl(id, key));
  const limitPayouts = (c: Context<AppEnv>) => {
    const key = String(c.var.user.id);
    if (payoutsByUser.full(key)) throw new HttpError(429, 'too_many_requests');
    payoutsByUser.add(key);
  };
  return new Hono<AppEnv>()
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
    .put('/about', async (c) => {
      const body = z.object({ about: z.string().trim().max(ABOUT_MAX) }).parse(await c.req.json());
      return c.json({ cleaner: setOwnAbout(c.var.db, c.var.user.id, body.about) });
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
      return c.json({ cleaner: removeFreePeriod(c.var.db, c.var.user.id, positiveId(c.req.param('id'))) });
    })
    // Verification photos while the application waits: `photo` (multipart), one per kind; sending again replaces it.
    // The selfie may also say how it was taken: `guided=1` with `steps` (comma-separated) after the in-app face
    // check, or `note` ('cannot', 'unavailable') for a plain photo. Older builds send none of them.
    .put('/documents/:kind', async (c) => {
      const kind = c.req.param('kind') as CleanerDocument;
      if (!CLEANER_DOCUMENTS.includes(kind)) throw new HttpError(404, 'not_found');
      assertCanVerify(c.var.db, c.var.user.id);
      const body = await c.req.parseBody();
      const { bytes, type, ext } = await readImageUpload(body.photo);
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      // The file first, then the row (as with order photos); the replaced file goes after.
      await c.var.photos.save(key, bytes, type);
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
      answerOffer(c.var.db, c.var.user.id, positiveId(c.req.param('id')), c.req.param('answer') === 'accept');
      return c.json({
        offers: listOwnOffers(c.var.db, c.var.user.id),
        jobs: withPhotos(c, listOwnJobs(c.var.db, c.var.user.id)),
      });
    })
    .get('/jobs', (c) => c.json({ jobs: withPhotos(c, listOwnJobs(c.var.db, c.var.user.id)) }))
    .post('/jobs/:id/answer', async (c) => {
      const { answer } = z.object({ answer: z.enum(['confirmed', 'declined']) }).parse(await c.req.json());
      return c.json({
        job: withPhotos(c, [answerOwnJob(c.var.db, c.var.user.id, positiveId(c.req.param('id')), answer)])[0],
      });
    })
    .post('/jobs/:id/status', async (c) => {
      const { to } = z.object({ to: z.enum(CLEANER_JOB_STEPS) }).parse(await c.req.json());
      return c.json({
        job: withPhotos(c, [advanceOwnJob(c.var.db, c.var.user.id, positiveId(c.req.param('id')), to)])[0],
      });
    })
    // Before/after photos of her own job (`photo`, multipart): before when she sets off or starts (optional), after
    // while she works (at least one is needed to finish). At most 6 of each kind.
    .put('/jobs/:id/photos/:kind', async (c) => {
      const kind = c.req.param('kind') as WorkPhotoKind;
      if (!WORK_PHOTO_KINDS.includes(kind)) throw new HttpError(404, 'not_found');
      const id = positiveId(c.req.param('id'));
      assertCanAddWorkPhoto(c.var.db, c.var.user.id, id, kind);
      const { bytes, type, ext } = await readImageUpload((await c.req.parseBody()).photo);
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      // The file first, then the row (as with order photos).
      await c.var.photos.save(key, bytes, type);
      let photoId: number;
      try {
        photoId = addWorkPhoto(c.var.db, c.var.user.id, id, kind, key);
      } catch (err) {
        await deletePhotoFiles(c.var.photos, [key]);
        throw err;
      }
      return c.json({ path: c.var.photoSigner.workUrl(photoId, key) }, 201);
    })
    .put('/duty', async (c) => {
      const { onDuty } = z.object({ onDuty: z.boolean() }).parse(await c.req.json());
      return c.json({ cleaner: setOwnDuty(c.var.db, c.var.user.id, onDuty) });
    })
    // Her money: balance, what is still waiting for the client, the last ledger entries and the masked payout account.
    .get('/balance', (c) => c.json(ownBalance(c.var.db, cleanerIdOfUser(c.var.db, c.var.user.id))))
    .put('/payout-account', async (c) => {
      const { iban } = z.object({ iban: z.string().max(60) }).parse(await c.req.json());
      const cleanerId = cleanerIdOfUser(c.var.db, c.var.user.id);
      limitPayouts(c);
      setPayoutAccount(c.var.db, cleanerId, iban);
      return c.json(ownBalance(c.var.db, cleanerId));
    })
    // Withdraws the whole positive balance (see requestPayout for the refusals).
    .post('/payouts', (c) => {
      const cleanerId = cleanerIdOfUser(c.var.db, c.var.user.id);
      limitPayouts(c);
      const payout = requestPayout(c.var.db, cleanerId);
      return c.json({ payout, ...ownBalance(c.var.db, cleanerId) }, 201);
    });
};
