// Dispatcher panel at /admin: plain HTML forms, protected by a password (ADMIN_PASSWORD).
import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { csrf } from 'hono/csrf';

import { STATUS_FLOW } from '../../../shared/types';
import { isDistrict } from '../../../shared/districts';
import { normalizePhone } from '../../../shared/validation';
import type { AppEnv } from '../auth';
import { HttpError } from '../errors';
import { photoId, photoResponse } from '../routes/photos';
import { getPhoto } from '../services/photos';
import {
  addCleaner,
  assignCleaner,
  cleanerOptions,
  getDispatchOrder,
  listAllOrders,
  listCleaners,
  getCleaner,
  setCleanerActive,
  setConfirmation,
  setStatus,
  updateCleaner,
  type WeekSchedule,
} from '../services/orders';
import { cleanerPage, cleanersPage, orderPage, ordersPage } from './views';

const ERRORS: Record<string, string> = {
  invalid_transition: 'That change is not possible from the current status (the page may be out of date).',
  invalid_cleaner: 'That cleaner is inactive or does not exist.',
  invalid_phone: 'Enter an Armenian mobile number, e.g. 091 234567.',
  invalid_input: 'Please fill in all fields.',
  invalid_schedule: 'Each working day needs a start time before its end time.',
};

const DISPATCH_STATUSES = ['on_the_way', 'in_progress', 'done', 'cancelled'] as const;

const id = (raw: string) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'not_found');
  return n;
};

/** Runs a form action, then redirects back with ?error=<code> if it failed with an expected error. */
async function action(back: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    return back;
  } catch (err) {
    if (err instanceof HttpError && err.status !== 404) return `${back}?error=${err.code}`;
    throw err;
  }
}

export function adminRoutes(password: string) {
  return (
    new Hono<AppEnv>()
      .use(basicAuth({ username: 'admin', password }))
      // Forms post with the browser's saved password, so reject posts coming from other sites.
      .use(csrf())
      // One-click actions: don't let another site show the panel in a frame and trick a click.
      .use(async (c, next) => {
        await next();
        c.header('X-Frame-Options', 'DENY');
        c.header('Content-Security-Policy', "frame-ancestors 'none'");
      })
      .get('/', (c) => {
        const show = c.req.query('show') === 'all' ? 'all' : 'open';
        return c.html(ordersPage(listAllOrders(c.var.db, { openOnly: show === 'open' }), show));
      })
      // Any order's photos, for the dispatcher (behind the panel password like every page here).
      .get('/photos/:id', (c) => photoResponse(c, getPhoto(c.var.db, photoId(c.req.param('id')))))
      .get('/orders/:id', (c) => {
        const orderId = id(c.req.param('id'));
        const order = getDispatchOrder(c.var.db, orderId);
        const options = STATUS_FLOW.indexOf(order.status) <= 1 ? cleanerOptions(c.var.db, orderId) : [];
        return c.html(orderPage(order, options, ERRORS[c.req.query('error') ?? '']));
      })
      .post('/orders/:id/assign', async (c) => {
        const orderId = id(c.req.param('id'));
        const { cleanerId } = await c.req.parseBody();
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => assignCleaner(c.var.db, orderId, id(String(cleanerId)))),
          303,
        );
      })
      .post('/orders/:id/status', async (c) => {
        const orderId = id(c.req.param('id'));
        const { status } = await c.req.parseBody();
        const to = DISPATCH_STATUSES.find((s) => s === status);
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (!to) throw new HttpError(400, 'invalid_input');
            setStatus(c.var.db, orderId, to);
          }),
          303,
        );
      })
      .post('/orders/:id/confirmation', async (c) => {
        const orderId = id(c.req.param('id'));
        const { answer } = await c.req.parseBody();
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (answer !== 'confirmed' && answer !== 'declined') throw new HttpError(400, 'invalid_input');
            setConfirmation(c.var.db, orderId, answer);
          }),
          303,
        );
      })
      .get('/cleaners/:id', (c) =>
        c.html(cleanerPage(getCleaner(c.var.db, id(c.req.param('id'))), ERRORS[c.req.query('error') ?? ''])),
      )
      .post('/cleaners/:id', async (c) => {
        const cleanerId = id(c.req.param('id'));
        const body = await c.req.parseBody({ all: true });
        return c.redirect(
          await action(`/admin/cleaners/${cleanerId}`, () => {
            const name = String(body.name ?? '').trim();
            if (!name) throw new HttpError(400, 'invalid_input');
            const phone = normalizePhone(String(body.phone ?? ''));
            if (!phone) throw new HttpError(400, 'invalid_phone');
            const districts = [body.districts ?? []].flat().map(String).filter(isDistrict);
            const schedule: WeekSchedule = {};
            for (let d = 0; d < 7; d++) {
              if (body[`day${d}`]) schedule[d] = [Number(body[`from${d}`]), Number(body[`to${d}`])];
            }
            updateCleaner(c.var.db, cleanerId, { name, phone, districts, schedule });
          }).then((to) => (to.includes('?') ? to : '/admin/cleaners')),
          303,
        );
      })
      .get('/cleaners', (c) => c.html(cleanersPage(listCleaners(c.var.db), ERRORS[c.req.query('error') ?? ''])))
      .post('/cleaners', async (c) => {
        const body = await c.req.parseBody();
        return c.redirect(
          await action('/admin/cleaners', () => {
            const name = String(body.name ?? '').trim();
            if (!name) throw new HttpError(400, 'invalid_input');
            const phone = normalizePhone(String(body.phone ?? ''));
            if (!phone) throw new HttpError(400, 'invalid_phone');
            addCleaner(c.var.db, name, phone);
          }),
          303,
        );
      })
      .post('/cleaners/:id/active', async (c) => {
        const cleanerId = id(c.req.param('id'));
        const { active } = await c.req.parseBody();
        setCleanerActive(c.var.db, cleanerId, active === '1');
        return c.redirect('/admin/cleaners', 303);
      })
  );
}
