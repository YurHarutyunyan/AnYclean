// Dispatcher panel at /admin: plain HTML forms, protected by a password (ADMIN_PASSWORD).
import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { csrf } from 'hono/csrf';

import { STATUS_FLOW } from '../../../shared/types';
import { normalizePhone } from '../../../shared/validation';
import type { AppEnv } from '../auth';
import { HttpError } from '../errors';
import {
  addCleaner,
  assignCleaner,
  cleanerOptions,
  getDispatchOrder,
  listAllOrders,
  listCleaners,
  setCleanerActive,
  setStatus,
} from '../services/orders';
import { cleanersPage, orderPage, ordersPage } from './views';

const ERRORS: Record<string, string> = {
  invalid_transition: 'That change is not possible from the current status (the page may be out of date).',
  invalid_cleaner: 'That cleaner is inactive or does not exist.',
  invalid_phone: 'Enter an Armenian mobile number, e.g. 091 234567.',
  invalid_input: 'Please fill in all fields.',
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
      .get('/', (c) => {
        const show = c.req.query('show') === 'all' ? 'all' : 'open';
        return c.html(ordersPage(listAllOrders(c.var.db, { openOnly: show === 'open' }), show));
      })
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
