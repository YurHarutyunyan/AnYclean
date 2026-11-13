// Dispatcher panel at /admin: plain HTML forms. Each dispatcher signs in with their own name and password;
// the session lives in an HttpOnly, SameSite=Strict cookie. ADMIN_PASSWORD switches the panel on and is the
// first "admin" login while no dispatcher exists.
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';

import { isDateKey, yerevanDateKey } from '../../../shared/booking';
import { isDistrict } from '../../../shared/districts';
import { DISPUTE_OUTCOMES, ORDER_STATUSES, STATUS_FLOW } from '../../../shared/types';
import { normalizePhone } from '../../../shared/validation';
import { type AppEnv, clientAddress } from '../auth';
import { HttpError } from '../errors';
import { positiveId } from '../ids';
import { photoResponse } from '../routes/photos';
import { deletePhotoFiles, getPhoto, getWorkPhoto } from '../services/photos';
import {
  addDispatcher,
  authenticate,
  createDispatcherSession,
  type Dispatcher,
  DISPATCHER_SESSION_DAYS,
  endDispatcherSession,
  ensureBootstrapAdmin,
  findDispatcherSession,
  listDispatchers,
  removeDispatcher,
  setDispatcherPassword,
} from '../services/dispatchers';
import {
  addCleaner,
  assignCleaner,
  cleanerOptions,
  getCleaner,
  getDispatchOrder,
  getRow,
  listApplications,
  listCleaners,
  markRefunded,
  type OrderFilters,
  searchOrders,
  ordersNeedingManualAssignment,
  setCleanerActive,
  setConfirmation,
  revertToAssigned,
  setStatus,
  updateCleaner,
  type WeekSchedule,
} from '../services/orders';
import { CLEANER_DOCUMENTS, type CleanerDocument } from '../../../shared/types';
import { approveApplication, documentKey, rejectApplication } from '../services/cleanerSelf';
import { offerHistory, releaseStaleOffers, startDispatch, startHasPassed } from '../services/dispatch';
import { findClient, setClientPassword } from '../services/clients';
import { countOpenDisputes, openDisputes, resolveDispute } from '../services/quality';
import { reliabilityOf } from '../services/reliability';
import { markPartialRefunded, remeasureOrder } from '../services/remeasure';
import { APARTMENT_SIZES, MAX_AREA_M2, MIN_AREA_M2 } from '../../../shared/pricing';
import { createPromo, listPromos, type PromoKind, promoOrders, setPromoActive } from '../services/promo';
import { computeStats, DEFAULT_STATS_DAYS, STATS_WINDOWS } from '../services/stats';
import { daySchedule, earnings, recentCashReceipts, refunds } from '../services/reports';
import {
  addAdjustment,
  balanceOf,
  cashOwed,
  countOpenPayouts,
  ledgerEntries,
  listPayouts,
  markPayoutPaid,
  pendingOf,
  recentHandovers,
  recordCashHandover,
  rejectPayout,
} from '../services/ledger';
import {
  cashPage,
  payoutsPage,
  cleanerPage,
  cleanersPage,
  clientsPage,
  DISPUTES_BADGE,
  PAYOUTS_BADGE,
  disputesPage,
  dispatchersPage,
  earningsPage,
  promoPage,
  statsPage,
  loginPage,
  orderPage,
  ordersPage,
  refundsPage,
  todayPage,
} from './views';

const ERRORS: Record<string, string> = {
  promo_exists: 'A promo code with this name already exists.',
  invalid_transition: 'That change is not possible from the current status (the page may be out of date).',
  start_passed: 'The start time of this order has already passed, so it is not offered to cleaners any more.',
  card_unpaid: 'This card order has not been paid yet. Wait for the payment, or cancel the order.',
  invalid_cleaner: 'That cleaner is inactive or does not exist.',
  invalid_phone: 'Enter an Armenian mobile number, e.g. 091 234567.',
  invalid_input: 'Please fill in all fields.',
  invalid_schedule: 'Each working day needs a start time before its end time.',
  not_pending: 'That application was already approved or rejected (the page may be out of date).',
  weak_client_password: 'Client passwords need at least 8 characters.',
  verification_incomplete: 'She has not sent all verification photos yet (selfie, ID front and kit).',
  not_disputed: 'This order has no open report from the client (it may already be settled).',
  not_refund_due:'This order has no refund waiting (it may already be marked refunded).',
  within_tolerance:
    'The measurement is within the tolerance the client was promised (same rooms, area close enough): the price stays.',
  payment_pending: 'A card payment for this order is under way. Wait until it is paid or failed.',
  invalid_area: `Enter the area as a whole number of m², from ${MIN_AREA_M2} to ${MAX_AREA_M2}.`,
  payout_not_open: 'That payout request was already paid or rejected (the page may be out of date).',
  invalid_period: 'Pick a start date on or before the end date.',
  invalid_username: 'A login name is 2–32 letters, digits, dots, dashes or underscores.',
  username_taken: 'That login name is already used (or was used by a removed dispatcher). Pick another.',
  weak_password: 'Passwords need at least 10 characters.',
  wrong_password: 'The current password is not right.',
  cannot_remove_self: "You can't remove yourself. Ask another dispatcher.",
  login_failed: 'Wrong name or password.',
  too_many_attempts: 'Too many wrong passwords. Try again in 15 minutes.',
};

const DISPATCH_STATUSES = ['assigned', 'on_the_way', 'in_progress', 'done', 'cancelled'] as const;
const COOKIE = 'havaqarar_admin';
/**
 * Wrong passwords allowed per client address, and separately per username (so guesses spread over many addresses
 * still stop), in LOGIN_WINDOW_MS before the login form refuses. Nothing locks for longer than the window.
 */
export const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
/** The order list shows at most this many rows; filters narrow it down. */
const LIST_LIMIT = 300;

type AdminEnv = { Variables: AppEnv['Variables'] & { dispatcher: Dispatcher; adminToken: string } };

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

const flash = (c: Context) => ERRORS[c.req.query('error') ?? ''];

/** Where a one-click money action returns to: the list it was pressed on, or the order page. */
const backTo = (from: unknown, orderId: number) =>
  from === 'refunds' ? '/admin/refunds' : from === 'cash' ? '/admin/cash' : `/admin/orders/${orderId}`;

/** The order list's filters from the query string; anything unknown is ignored. Open orders by default. */
export function parseFilters(q: Record<string, string>): OrderFilters & { status: OrderFilters['status'] } {
  const status = q.status ?? (q.show === 'all' ? 'all' : 'open');
  const cleaner = q.cleaner === 'none' ? 'none' : Number(q.cleaner);
  return {
    status: status === 'all' || status === 'open' || ORDER_STATUSES.some((s) => s === status) ? (status as never) : 'open',
    from: q.from && isDateKey(q.from) ? q.from : undefined,
    to: q.to && isDateKey(q.to) ? q.to : undefined,
    district: q.district && isDistrict(q.district) ? q.district : undefined,
    cleaner: cleaner === 'none' || (Number.isInteger(cleaner) && cleaner > 0) ? cleaner : undefined,
    q: q.q?.trim().slice(0, 100) || undefined,
  };
}

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

export function adminRoutes(
  password: string,
  {
    trustProxy = false,
    publicUrl,
  }: {
    /** Behind a reverse proxy: trust X-Forwarded-For (login limits) and X-Forwarded-Proto (Secure cookie). */
    trustProxy?: boolean;
    /** This server's public address; posts from its origin are accepted, and https there means a Secure cookie. */
    publicUrl?: string;
    /** The cleaner's share of an order's total, for the earnings page. */
  } = {},
) {
  const publicOrigin = originOf(publicUrl);
  let bootstrap: Promise<void> | undefined;
  const failures = new Map<string, { start: number; count: number }>();

  /** The browser reached us over HTTPS (directly, through the trusted proxy, or at the https public address). */
  const isHttps = (c: Context) => {
    const url = new URL(c.req.url);
    if (url.protocol === 'https:') return true;
    if (trustProxy && c.req.header('X-Forwarded-Proto')?.split(',')[0]?.trim() === 'https') return true;
    return publicUrl?.startsWith('https:') === true && new URL(publicUrl).host === url.host;
  };

  return (
    new Hono<AdminEnv>()
      // One-click actions: don't let another site show the panel in a frame and trick a click.
      .use(async (c, next) => {
        await next();
        c.header('X-Frame-Options', 'DENY');
        c.header('Content-Security-Policy', "frame-ancestors 'none'");
        c.header('Cache-Control', 'no-store');
      })
      // Reject form posts coming from other sites (the login form too). The SameSite=Strict cookie is a second wall.
      .use(
        csrf({ origin: (origin, c) => origin === new URL(c.req.url).origin || (!!publicOrigin && origin === publicOrigin) }),
      )
      .get('/login', (c) => {
        const token = getCookie(c, COOKIE);
        if (token && findDispatcherSession(c.var.db, token)) return c.redirect('/admin', 303);
        return c.html(loginPage(flash(c)));
      })
      .post('/login', async (c) => {
        const db = c.var.db;
        // A failed attempt (database error) is not remembered: the next login tries again.
        bootstrap ??= ensureBootstrapAdmin(db, password).catch((err) => {
          bootstrap = undefined;
          throw err;
        });
        await bootstrap;
        const ip = clientAddress(c, trustProxy);
        const now = Date.now();
        if (failures.size > 10_000) {
          for (const [key, v] of failures) if (now - v.start >= LOGIN_WINDOW_MS) failures.delete(key);
        }
        /** The failure count for a key (`ip:…` or `user:…`) in the current window. */
        const counter = (key: string) => {
          const prev = failures.get(key);
          const used = prev && now - prev.start < LOGIN_WINDOW_MS ? prev : { start: now, count: 0 };
          failures.set(key, used);
          return used;
        };
        const tooMany = () => c.html(loginPage(ERRORS.too_many_attempts), 429);
        const byIp = counter(`ip:${ip}`);
        if (byIp.count >= MAX_LOGIN_FAILURES) return tooMany();
        // Counted before anything slow (reading the form, the password check), so a burst of guesses sent at once
        // can't all slip past the limit. A right password clears the count below.
        byIp.count++;
        const body = await c.req.parseBody();
        const username = String(body.username ?? '');
        const userKey = `user:${username.trim().toLowerCase()}`;
        const byUser = counter(userKey);
        // The same answer as the address limit, whether or not the username exists.
        if (byUser.count >= MAX_LOGIN_FAILURES) return tooMany();
        byUser.count++;
        const dispatcher = await authenticate(db, username, String(body.password ?? ''));
        if (!dispatcher) {
          return c.html(loginPage(ERRORS.login_failed, username), 401);
        }
        failures.delete(`ip:${ip}`);
        failures.delete(userKey);
        setCookie(c, COOKIE, createDispatcherSession(db, dispatcher.id), {
          path: '/admin',
          httpOnly: true,
          secure: isHttps(c),
          sameSite: 'Strict',
          maxAge: DISPATCHER_SESSION_DAYS * 86_400,
        });
        return c.redirect('/admin', 303);
      })
      // Everything below needs a signed-in dispatcher.
      .use(async (c, next) => {
        const token = getCookie(c, COOKIE);
        const dispatcher = token ? findDispatcherSession(c.var.db, token) : null;
        if (!token || !dispatcher) return c.redirect('/admin/login', 303);
        c.set('dispatcher', dispatcher);
        c.set('adminToken', token);
        await next();
        // The nav's counts of disputes and payouts waiting for a decision, filled in once the page is rendered.
        if (c.res.headers.get('Content-Type')?.startsWith('text/html')) {
          const badge = (open: number) => (open ? `<span class="badge">${open}</span>` : '');
          const page = await c.res.text();
          c.res = new Response(
            page
              .replace(DISPUTES_BADGE, badge(countOpenDisputes(c.var.db)))
              .replace(PAYOUTS_BADGE, badge(countOpenPayouts(c.var.db))),
            c.res,
          );
        }
      })
      .post('/logout', (c) => {
        endDispatcherSession(c.var.db, c.var.adminToken);
        deleteCookie(c, COOKIE, { path: '/admin', secure: isHttps(c) });
        return c.redirect('/admin/login', 303);
      })
      .get('/', (c) => {
        const filters = parseFilters(c.req.query());
        const orders = searchOrders(c.var.db, { ...filters, limit: LIST_LIMIT + 1 });
        return c.html(
          ordersPage(
            orders.slice(0, LIST_LIMIT),
            filters,
            listCleaners(c.var.db),
            orders.length > LIST_LIMIT,
            ordersNeedingManualAssignment(c.var.db),
          ),
        );
      })
      .get('/today', (c) => {
        const date = c.req.query('date');
        const day = date && isDateKey(date) ? date : yerevanDateKey();
        return c.html(todayPage(day, daySchedule(c.var.db, day)));
      })
      // Any order's photos, for the dispatcher (behind the panel password like every page here).
      .get('/photos/work/:id', (c) => photoResponse(c, getWorkPhoto(c.var.db, positiveId(c.req.param('id')))))
      .get('/photos/:id', (c) => photoResponse(c, getPhoto(c.var.db, positiveId(c.req.param('id')))))
      // A cleaner's verification photo (selfie, ID, kit).
      .get('/cleaners/:id/documents/:kind', (c) => {
        const kind = c.req.param('kind') as CleanerDocument;
        if (!CLEANER_DOCUMENTS.includes(kind)) throw new HttpError(404, 'not_found');
        const key = documentKey(c.var.db, positiveId(c.req.param('id')), kind);
        return photoResponse(c, key ? { id: 0, order_id: 0, storage_key: key } : undefined);
      })
      .get('/orders/:id', (c) => {
        const orderId = positiveId(c.req.param('id'));
        const order = getDispatchOrder(c.var.db, orderId);
        const options = STATUS_FLOW.indexOf(order.status) <= 1 ? cleanerOptions(c.var.db, orderId) : [];
        return c.html(orderPage(order, options, offerHistory(c.var.db, orderId), flash(c)));
      })
      // Starts the automatic offers again from the nearest cleaner (after nobody took it, or a pin was added).
      .post('/orders/:id/dispatch', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (startHasPassed(getRow(c.var.db, orderId))) throw new HttpError(409, 'start_passed');
            startDispatch(c.var.db, orderId);
          }),
          303,
        );
      })
      .post('/orders/:id/assign', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { cleanerId } = await c.req.parseBody();
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () =>
            assignCleaner(c.var.db, orderId, positiveId(String(cleanerId)), c.var.dispatcher.id),
          ),
          303,
        );
      })
      .post('/orders/:id/status', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { status } = await c.req.parseBody();
        const to = DISPATCH_STATUSES.find((s) => s === status);
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (!to) throw new HttpError(400, 'invalid_input');
            // "Back to assigned" isn't a step along the flow: it undoes an "on the way".
            if (to === 'assigned') revertToAssigned(c.var.db, orderId, c.var.dispatcher.id);
            else setStatus(c.var.db, orderId, to, c.var.dispatcher.id);
          }),
          303,
        );
      })
      .post('/orders/:id/confirmation', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { answer } = await c.req.parseBody();
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (answer !== 'confirmed' && answer !== 'declined') throw new HttpError(400, 'invalid_input');
            setConfirmation(c.var.db, orderId, answer);
          }),
          303,
        );
      })
      // The cleaner measured the apartment: the price follows the measurement (see services/remeasure.ts).
      .post('/orders/:id/remeasure', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { apartmentSize, areaM2 } = await c.req.parseBody();
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            const size = APARTMENT_SIZES.find((s) => s === apartmentSize);
            const area = Number(areaM2);
            if (!size) throw new HttpError(400, 'invalid_input');
            if (!Number.isInteger(area) || area < MIN_AREA_M2 || area > MAX_AREA_M2) throw new HttpError(400, 'invalid_area');
            remeasureOrder(c.var.db, orderId, { apartmentSize: size, areaM2: area }, c.var.dispatcher.id);
          }),
          303,
        );
      })
      .post('/orders/:id/partial-refunded', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { from } = await c.req.parseBody();
        return c.redirect(
          await action(backTo(from, orderId), () => markPartialRefunded(c.var.db, orderId, c.var.dispatcher.id)),
          303,
        );
      })
      .post('/orders/:id/refunded', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { from } = await c.req.parseBody();
        return c.redirect(
          await action(backTo(from, orderId), () => markRefunded(c.var.db, orderId, c.var.dispatcher.id)),
          303,
        );
      })
      // Settles the client's report: who was right, a note for the client, an optional adjustment kept as text.
      .post('/orders/:id/resolve', async (c) => {
        const orderId = positiveId(c.req.param('id'));
        const { outcome, note, adjustment } = await c.req.parseBody();
        const chosen = DISPUTE_OUTCOMES.find((o) => o === outcome);
        return c.redirect(
          await action(`/admin/orders/${orderId}`, () => {
            if (!chosen || typeof note !== 'string') throw new HttpError(400, 'invalid_input');
            resolveDispute(
              c.var.db,
              orderId,
              c.var.dispatcher.id,
              chosen,
              note.slice(0, 1000),
              typeof adjustment === 'string' ? adjustment.slice(0, 200) : null,
            );
          }),
          303,
        );
      })
      .get('/disputes', (c) => c.html(disputesPage(openDisputes(c.var.db), flash(c))))
      .get('/refunds', (c) => c.html(refundsPage(refunds(c.var.db), flash(c))))
      .get('/cash', (c) =>
        c.html(cashPage(cashOwed(c.var.db), recentHandovers(c.var.db), recentCashReceipts(c.var.db), flash(c))),
      )
      .get('/payouts', (c) => c.html(payoutsPage(listPayouts(c.var.db), flash(c))))
      // The transfer's reference (paid) or the reason (rejected) is required; the cleaner gets a push either way.
      .post('/payouts/:id/:outcome{paid|rejected}', async (c) => {
        const id = positiveId(c.req.param('id'));
        const { text } = await c.req.parseBody();
        const paid = c.req.param('outcome') === 'paid';
        return c.redirect(
          await action('/admin/payouts', () => {
            const said = typeof text === 'string' ? text : '';
            if (paid) markPayoutPaid(c.var.db, id, c.var.dispatcher.id, said);
            else rejectPayout(c.var.db, id, c.var.dispatcher.id, said);
          }),
          303,
        );
      })
      // A manual correction (plus or minus, with a note) and the cash a cleaner pays in; both are in her ledger
      // with the dispatcher's name.
      .post('/cleaners/:id/:entry{adjustment|handover}', async (c) => {
        const cleanerId = positiveId(c.req.param('id'));
        getCleaner(c.var.db, cleanerId);
        const { amount, note, from } = await c.req.parseBody();
        const adjust = c.req.param('entry') === 'adjustment';
        const back = from === 'cash' ? '/admin/cash' : `/admin/cleaners/${cleanerId}`;
        return c.redirect(
          await action(back, () => {
            const n = Number(typeof amount === 'string' ? amount.replace(/\s/g, '') : NaN);
            const text = typeof note === 'string' ? note : '';
            if (adjust) addAdjustment(c.var.db, cleanerId, n, text, c.var.dispatcher.id);
            else recordCashHandover(c.var.db, cleanerId, n, c.var.dispatcher.id, text);
          }),
          303,
        );
      })
      .get('/promo', (c) => {
        const promos = listPromos(c.var.db);
        const promo = promos.find((p) => p.id === Number(c.req.query('id')));
        return c.html(promoPage(promos, promo ? { promo, orders: promoOrders(c.var.db, promo.id) } : null, flash(c)));
      })
      .post('/promo', async (c) => {
        const body = await c.req.parseBody();
        const text = (k: string) => String(body[k] ?? '').trim();
        const number = (k: string) => (text(k) ? Number(text(k)) : null);
        return c.redirect(
          await action('/admin/promo', () => {
            createPromo(c.var.db, {
              code: text('code'),
              kind: text('kind') as PromoKind,
              value: Number(text('value')),
              startsOn: text('startsOn') || null,
              endsOn: text('endsOn') || null,
              maxUses: number('maxUses'),
              maxPerClient: number('maxPerClient') ?? 1,
              firstOrderOnly: text('firstOrderOnly') === '1',
              note: text('note'),
            });
          }),
          303,
        );
      })
      .post('/promo/:id/:state{on|off}', (c) => {
        setPromoActive(c.var.db, positiveId(c.req.param('id')), c.req.param('state') === 'on');
        return c.redirect('/admin/promo', 303);
      })
      .get('/stats', (c) => {
        const days = Number(c.req.query('days'));
        const valid = (STATS_WINDOWS as readonly number[]).includes(days) ? days : DEFAULT_STATS_DAYS;
        return c.html(statsPage(computeStats(c.var.db, new Date(), valid)));
      })
      .get('/earnings', (c) => {
        // Default: this month so far.
        const today = yerevanDateKey();
        const qFrom = c.req.query('from');
        const qTo = c.req.query('to');
        const from = qFrom && isDateKey(qFrom) ? qFrom : `${today.slice(0, 8)}01`;
        const to = qTo && isDateKey(qTo) ? qTo : today;
        if (from > to) return c.html(earningsPage(from, to, [], ERRORS.invalid_period));
        return c.html(earningsPage(from, to, earnings(c.var.db, from, to)));
      })
      .get('/cleaners/:id', (c) => {
        const cleaner = getCleaner(c.var.db, positiveId(c.req.param('id')));
        const money = {
          balance: balanceOf(c.var.db, cleaner.id),
          pending: pendingOf(c.var.db, cleaner.id),
          entries: ledgerEntries(c.var.db, cleaner.id, 50),
        };
        return c.html(cleanerPage(cleaner, reliabilityOf(c.var.db, cleaner.id), money, flash(c)));
      })
      .post('/cleaners/:id', async (c) => {
        const cleanerId = positiveId(c.req.param('id'));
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
            // A cleaner with the app has no weekly hours on the page (her free time is set in the app): keep them.
            const current = getCleaner(c.var.db, cleanerId);
            updateCleaner(c.var.db, cleanerId, {
              name,
              phone,
              districts,
              schedule: current.userId !== null ? current.schedule : schedule,
              reserve: body.reserve === '1',
            });
          }).then((to) => (to.includes('?') ? to : '/admin/cleaners')),
          303,
        );
      })
      .get('/cleaners', (c) => {
        const cleaners = listCleaners(c.var.db);
        const reliability = new Map(cleaners.map((x) => [x.id, reliabilityOf(c.var.db, x.id)]));
        return c.html(cleanersPage(cleaners, listApplications(c.var.db), reliability, flash(c)));
      })
      .post('/cleaners/:id/approve', async (c) => {
        const cleanerId = positiveId(c.req.param('id'));
        return c.redirect(
          await action('/admin/cleaners', () => approveApplication(c.var.db, cleanerId, c.var.dispatcher.id)),
          303,
        );
      })
      .post('/cleaners/:id/reject', async (c) => {
        const cleanerId = positiveId(c.req.param('id'));
        return c.redirect(
          await action('/admin/cleaners', async () => {
            // Her ID and selfie aren't kept for someone who doesn't work with us.
            await deletePhotoFiles(c.var.photos, rejectApplication(c.var.db, cleanerId, c.var.dispatcher.id));
          }),
          303,
        );
      })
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
        const cleanerId = positiveId(c.req.param('id'));
        const { active } = await c.req.parseBody();
        setCleanerActive(c.var.db, cleanerId, active === '1');
        releaseStaleOffers(c.var.db);
        return c.redirect('/admin/cleaners', 303);
      })
      .get('/clients', (c) => {
        const phone = c.req.query('phone')?.trim() ?? '';
        return c.html(clientsPage(phone, phone ? findClient(c.var.db, phone) : null, flash(c), c.req.query('done')));
      })
      .post('/clients/:id/password', async (c) => {
        const userId = positiveId(c.req.param('id'));
        const { password, phone } = await c.req.parseBody();
        const back = `/admin/clients?phone=${encodeURIComponent(String(phone ?? ''))}`;
        try {
          await setClientPassword(c.var.db, userId, String(password ?? ''));
        } catch (err) {
          if (err instanceof HttpError && err.status !== 404) return c.redirect(`${back}&error=${err.code}`, 303);
          throw err;
        }
        return c.redirect(`${back}&done=client_password`, 303);
      })
      .get('/dispatchers', (c) =>
        c.html(dispatchersPage(listDispatchers(c.var.db), c.var.dispatcher, flash(c), c.req.query('done'))),
      )
      .post('/dispatchers', async (c) => {
        const body = await c.req.parseBody();
        const back = await action('/admin/dispatchers', async () => {
          await addDispatcher(c.var.db, String(body.username ?? ''), String(body.password ?? ''));
        });
        return c.redirect(back.includes('?') ? back : `${back}?done=added`, 303);
      })
      .post('/dispatchers/:id/remove', async (c) => {
        const dispatcherId = positiveId(c.req.param('id'));
        return c.redirect(
          await action('/admin/dispatchers', () => removeDispatcher(c.var.db, dispatcherId, c.var.dispatcher.id)),
          303,
        );
      })
      .post('/password', async (c) => {
        const body = await c.req.parseBody();
        const me = c.var.dispatcher;
        const back = await action('/admin/dispatchers', async () => {
          if (!(await authenticate(c.var.db, me.username, String(body.current ?? '')))) {
            throw new HttpError(400, 'wrong_password');
          }
          await setDispatcherPassword(c.var.db, me.id, String(body.password ?? ''), c.var.adminToken);
        });
        return c.redirect(back.includes('?') ? back : `${back}?done=password`, 303);
      })
  );
}
