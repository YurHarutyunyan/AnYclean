// Server-rendered pages for the dispatcher panel. `html` escapes every interpolated value.
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

import { addDays } from '../../../shared/booking';
import { DISTRICT_NAMES, DISTRICTS, type District, type Location } from '../../../shared/districts';
import type { PhotoGuide } from '../../../shared/guided';
import {
  APARTMENT_SIZES,
  AREA_TOLERANCE,
  areaText,
  formatAMD,
  MAX_AREA_M2,
  MIN_AREA_M2,
  MIN_PAYOUT,
  pricedSize,
  SERVICE_FEE,
  serviceFee,
} from '../../../shared/pricing';
import { REMEASURE_STATUSES } from '../services/remeasure';
import type { PromoOrder, PromoRow } from '../services/promo';
import { STATS_WINDOWS, type Stats } from '../services/stats';
import { FREE_CANCEL_HOURS } from '../../../shared/policy';
import { KIT_ITEMS, KIT_NAMES_EN } from '../../../shared/kit';
import {
  ALLOWED_TRANSITIONS,
  CLEANER_DOCUMENTS,
  type CleanerDocument,
  type ClientConfirmation,
  CONFIRMATION_HOURS,
  type DisputeOutcome,
  ORDER_STATUSES,
  type OrderEvent,
  type OrderStatus,
  REQUIRED_DOCUMENTS,
} from '../../../shared/types';
import type { ClientAccount } from '../services/clients';
import type { OfferHistory } from '../services/dispatch';
import type { Dispatcher } from '../services/dispatchers';
import { RELIABILITY, type Reliability } from '../services/reliability';
import type {
  CleanerOption,
  CleanerProfile,
  DispatchListOrder,
  DispatchOrder,
  LateChange,
  OrderFilters,
  WeekSchedule,
} from '../services/orders';
import { type Handover, type LedgerEntry, maskIban, type Owing, type PayoutRow } from '../services/ledger';
import type { DisputeRow } from '../services/quality';
import type {
  CashReceipt,
  CleanerDay,
  CleanerEarnings,
  EarningsPart,
  RefundRow,
  ScheduleJob,
} from '../services/reports';

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export const STATUS_LABELS: Record<OrderStatus, string> = {
  searching: 'Needs a cleaner',
  assigned: 'Assigned',
  on_the_way: 'On the way',
  in_progress: 'Cleaning',
  done: 'Done',
  cancelled: 'Cancelled',
};

const SIZE_LABELS: Record<string, string> = {
  studio: 'Studio',
  '1': '1 room',
  '2': '2 rooms',
  '3': '3 rooms',
  '4plus': '4+ rooms',
};

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Yerevan',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

const dayFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Yerevan',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Yerevan', hour: '2-digit', minute: '2-digit' });

/** A YYYY-MM-DD Yerevan day as words, e.g. "Monday 26 October 2026". */
const dayTitle = (dateKey: string) => dayFormat.format(new Date(`${dateKey}T12:00:00+04:00`));

/**
 * A one-click money action, asking first; `from` says which page to come back to.
 * The question goes into inline JavaScript, so it is built only from numbers (never names).
 */
const moneyButton = (orderId: number, path: 'refunded' | 'partial-refunded', label: string, question: string, from: string) =>
  html`<form class="inline" method="post" action="/admin/orders/${orderId}/${path}" onsubmit="return confirm('${question}')">
    <input type="hidden" name="from" value="${from}" /><button class="secondary">${label}</button>
  </form>`;

const refundButton = (orderId: number, total: number, from = '') =>
  moneyButton(orderId, 'refunded', 'Mark refunded', `Refunded ${formatAMD(total)} for order #${orderId}?`, from);

const paymentBlock = (o: DispatchOrder) => {
  if (o.paymentMethod === 'cash') {
    if (o.status !== 'done' || !o.cleaner) return 'Cash to the cleaner';
    // Orders from before the fee model: the cleaner handed the whole cash over (kept readable).
    if (o.cashReceivedAt) {
      return html`Cash to the cleaner
        <div class="ok">
          Received from ${o.cleaner.name} ${when(o.cashReceivedAt)}${o.cashReceivedBy ? ` by ${o.cashReceivedBy}` : ''}
        </div>`;
    }
    return html`Cash to the cleaner
      <div class="muted">
        She keeps the cash; our ${formatAMD(serviceFee(o.total))} fee is taken off her balance when the client confirms.
      </div>`;
  }
  if (o.paymentStatus === 'refund_due') {
    return html`<b class="busy">Paid by card: refund needed</b>
      <div style="margin-top:6px">${refundButton(o.id, o.total)}</div>`;
  }
  if (o.paymentStatus === 'refunded') {
    return html`Paid by card, <span class="ok">refunded ${when(o.refundedAt)}${o.refundedBy ? ` by ${o.refundedBy}` : ''}</span>`;
  }
  if (o.paymentStatus === 'paid') {
    // The price was recalculated on site after the card paid.
    if (o.extraCash) {
      return html`Paid by card
        <div class="busy">+ ${formatAMD(o.extraCash)} in cash to the cleaner (price raised on site)</div>`;
    }
    if (o.refundOwed) {
      return o.partialRefundedAt
        ? html`Paid by card
            <div class="ok">${formatAMD(o.refundOwed)} sent back to the card ${when(o.partialRefundedAt)}</div>`
        : html`Paid by card
            <div class="busy">Price lowered on site: refund ${formatAMD(o.refundOwed)} to the card</div>
            <div style="margin-top:6px">
              ${moneyButton(o.id, 'partial-refunded', 'Mark sent back', `Sent ${formatAMD(o.refundOwed)} back for order #${o.id}?`, '')}
            </div>`;
    }
    return 'Paid by card';
  }
  return html`<span class="busy">Card, ${o.paymentStatus === 'failed' ? 'payment failed' : 'not paid yet'}</span>`;
};

const CONFIRMATION_LABELS = { pending: 'No answer yet', confirmed: 'Confirmed', declined: "Declined: can't come" };

const confirmationBlock = (o: DispatchOrder) =>
  html` <span class="${o.confirmation === 'confirmed' ? 'ok' : 'busy'}"
      >${CONFIRMATION_LABELS[o.confirmation ?? 'pending']}</span
    >
    <span class="muted"
      >${o.reminderSentAt ? `· reminder sent ${when(o.reminderSentAt)}` : '· reminder goes out at 19:00 the day before'}</span
    >
    <div style="margin-top:6px">
      ${(['confirmed', 'declined'] as const).map(
        (a) =>
          html`<form class="inline" method="post" action="/admin/orders/${o.id}/confirmation">
            <input type="hidden" name="answer" value="${a}" /><button class="secondary">
              ${a === 'confirmed' ? 'Mark confirmed' : 'Mark declined'}
            </button>
          </form> `,
      )}
    </div>`;

const LATE_LABELS: Record<LateChange, string> = {
  cancelled: `Late cancellation (less than ${FREE_CANCEL_HOURS} h before)`,
  moved: `Moved late (less than ${FREE_CANCEL_HOURS} h before)`,
};

const OUTCOME_LABELS: Record<DisputeOutcome, string> = {
  cleaner_right: 'cleaner was right',
  partial: 'partly right',
  client_right: 'client was right',
};

const RESULT_LABELS: Record<ClientConfirmation, string> = {
  pending: 'Waiting for the client to confirm',
  confirmed: 'Confirmed',
  disputed: 'Disputed',
  disputed_upheld: 'Disputed: the client was right',
};

const EDIT_FIELD_LABELS: Record<string, string> = {
  address: 'address',
  notes: 'notes',
  phone: 'phone',
  apartmentSize: 'size',
  areaM2: 'area',
  windows: 'window washing',
};

/** "size 1 room → 2 rooms; notes «…» → «…»" from an edited event's detail (JSON `{ field: [old, new] }`). */
const editedLabel = (detail: string | null) => {
  let changes: Record<string, [unknown, unknown]> = {};
  try {
    changes = JSON.parse(detail ?? '{}');
  } catch {
    return detail ?? '';
  }
  const show = (field: string, v: unknown) =>
    field === 'apartmentSize'
      ? (SIZE_LABELS[String(v)] ?? String(v))
      : field === 'areaM2' && v !== null && v !== ''
        ? `${String(v)} m²`
        : typeof v === 'boolean'
        ? v ? 'yes' : 'no'
        : v === null || v === ''
          ? '(empty)'
          : `«${String(v)}»`;
  return Object.entries(changes)
    .map(([f, [from, to]]) => `${EDIT_FIELD_LABELS[f] ?? f} ${show(f, from)} → ${show(f, to)}`)
    .join('; ');
};

/** "size 2 rooms → 3 rooms; area 70 m² → 95 m²; total 20 700 ֏ → 25 800 ֏" from a remeasured event's detail. */
const remeasuredLabel = (detail: string | null) => {
  try {
    const d = JSON.parse(detail ?? '{}') as { total?: [number, number] };
    const rest = { ...d } as Record<string, unknown>;
    delete rest.total;
    const parts = [editedLabel(JSON.stringify(rest))];
    if (d.total) parts.push(`total ${formatAMD(d.total[0])} → ${formatAMD(d.total[1])}`);
    return parts.filter(Boolean).join('; ');
  } catch {
    return detail ?? '';
  }
};

/** Enter what the cleaner measured: recalculates the price unless it is within the tolerance the client was promised. */
function remeasureCard(o: DispatchOrder): Html | string {
  if (!REMEASURE_STATUSES.includes(o.status) || o.clientConfirmation === 'confirmed') return '';
  const pct = Math.round(AREA_TOLERANCE * 100);
  return html`<div class="card">
    <h2 style="margin-top:0">Measured on site</h2>
    <p class="muted">
      The client gave ${SIZE_LABELS[o.apartmentSize] ?? o.apartmentSize}${o.areaM2 ? `, ${areaText(o.areaM2, o.areaExact !== false)} m²` : ', no area'}. Up to
      ${pct}% off the area is accepted at the booked price; beyond it the price follows the measurement. Agree it with the
      client by phone first: they are told by push.
    </p>
    <form method="post" action="/admin/orders/${o.id}/remeasure">
      <label>Rooms
        <select name="apartmentSize">
          ${APARTMENT_SIZES.map((s) => html`<option value="${s}" ${s === o.apartmentSize ? 'selected' : ''}>${SIZE_LABELS[s]}</option>`)}
        </select>
      </label>
      <label>Area, m²
        <input name="areaM2" type="number" min="${MIN_AREA_M2}" max="${MAX_AREA_M2}" step="1" required value="${o.areaM2 && o.areaExact !== false ? o.areaM2 : ''}" />
      </label>
      <button>Recalculate the price</button>
    </form>
  </div>`;
}

/** One line of the order's history: the status, and what the client or a repeat did. */
const eventLabel = (e: OrderEvent) => {
  if (e.kind === 'rescheduled') {
    const result = e.status === 'assigned' ? 'cleaner kept, asked to confirm again' : 'needs a cleaner again';
    return `Moved by the client from ${when(e.detail)}: ${result}`;
  }
  if (e.kind === 'edited') return `Changed by the client: ${editedLabel(e.detail)}`;
  if (e.kind === 'remeasured') return `Measured on site: ${remeasuredLabel(e.detail)}`;
  if (e.kind === 'offer_accepted') return `Assigned automatically: she accepted the offer (${e.detail} km away)`;
  if (e.kind === 'cleaner_declined') return `${e.detail ?? 'The cleaner'} can't come: the order is being offered again`;
  if (e.kind === 'expired') {
    return e.detail === 'unpaid'
      ? 'Cancelled automatically: the card payment was not made in time'
      : 'Cancelled automatically: no cleaner was found before the start time';
  }
  if (e.kind === 'confirmed') return 'The client confirmed the result';
  if (e.kind === 'auto_confirmed') return `Confirmed automatically: no answer from the client in ${CONFIRMATION_HOURS} h`;
  if (e.kind === 'disputed') return 'The client reported a problem';
  if (e.kind === 'dispute_resolved') return `Report settled: ${OUTCOME_LABELS[e.detail as DisputeOutcome] ?? e.detail}`;
  if (e.kind === 'by_cleaner') return `${STATUS_LABELS[e.status]} (by the cleaner, in the app)`;
  if (e.kind === 'late_cancel') return `Cancelled by the client less than ${FREE_CANCEL_HOURS} h before`;
  if (e.kind === 'repeat' || e.kind === 'repeat_no_capacity') {
    // The detail is "<repeat id>" or "<repeat id>: <note>".
    const note = e.detail?.split(': ').slice(1).join(': ');
    const label =
      e.kind === 'repeat' ? 'Created by a repeat booking' : 'Created by a repeat booking: no cleaner was free at that time';
    return note ? `${label}. ${note}` : label;
  }
  return STATUS_LABELS[e.status];
};

const districtName = (d: District | null) => (d ? DISTRICT_NAMES[d].en : '');
const yandexMapsUrl = (l: Location) => `https://yandex.com/maps/?pt=${l.lng},${l.lat}&z=17&l=map`;

const when = (iso: string | null) => (iso ? timeFormat.format(new Date(iso)) : 'As soon as possible');

const STYLE = raw(`<style>
:root { --bg:#f6f7f9; --card:#fff; --text:#1c1f24; --muted:#6b7280; --line:#e5e7eb; --accent:#1d6fe0;
  --warn-bg:#fff4e5; --warn:#b45309; --ok:#15803d; --bad:#b91c1c; }
@media (prefers-color-scheme: dark) { :root { --bg:#111317; --card:#1b1e24; --text:#e8eaed; --muted:#9aa0a6;
  --line:#2c3038; --accent:#6ea8ff; --warn-bg:#3a2a12; --warn:#fbbf24; --ok:#4ade80; --bad:#f87171; } }
* { box-sizing:border-box; }
body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
header { display:flex; gap:20px; align-items:center; padding:12px 16px; background:var(--card); border-bottom:1px solid var(--line); }
header b { margin-right:auto; }
main { max-width:1100px; margin:0 auto; padding:16px; }
a { color:var(--accent); text-decoration:none; }
h1 { font-size:20px; margin:0 0 12px; }
h2 { font-size:16px; margin:20px 0 8px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; margin-bottom:14px; }
table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
th, td { text-align:left; padding:9px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-size:13px; color:var(--muted); font-weight:600; }
tr.urgent td { background:var(--warn-bg); }
.tabs { display:flex; gap:8px; margin-bottom:12px; }
.tabs a { padding:6px 12px; border-radius:999px; border:1px solid var(--line); background:var(--card); }
.tabs a.on { background:var(--accent); color:#fff; border-color:var(--accent); }
.pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:13px; border:1px solid var(--line); }
.pill.searching { color:var(--warn); border-color:var(--warn); }
.pill.done { color:var(--ok); border-color:var(--ok); }
.pill.cancelled { color:var(--muted); }
.muted { color:var(--muted); }
.grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:14px; }
dl { display:grid; grid-template-columns:max-content 1fr; gap:6px 14px; margin:0; }
dt { color:var(--muted); }
dd { margin:0; }
form.inline { display:inline; }
button { font:inherit; padding:7px 14px; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#fff; cursor:pointer; }
button.secondary { background:transparent; color:var(--accent); }
button.danger { background:transparent; color:var(--bad); border-color:var(--bad); }
input, select { font:inherit; padding:7px 10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); }
.option { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--line); }
.option:last-child { border-bottom:0; }
.option.overdue { background:#fff4e5; border-left:4px solid #e08a00; padding-left:8px; }
.busy { color:var(--warn); font-size:13px; }
.badge { display:inline-block; min-width:18px; padding:0 6px; margin-left:4px; border-radius:999px; background:var(--bad); color:#fff; font-size:12px; text-align:center; }
.photos figure { margin:0; font-size:12px; color:var(--muted); }
textarea { font:inherit; padding:7px 10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); width:100%; box-sizing:border-box; }
.ok { color:var(--ok); font-size:13px; }
.photos { display:flex; flex-wrap:wrap; gap:8px; }
.photos img { width:110px; height:110px; object-fit:cover; border-radius:8px; border:1px solid var(--line); }
.flash { padding:10px 14px; border-radius:8px; background:var(--warn-bg); color:var(--warn); margin-bottom:14px; }
.checks { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:6px; }
.dayrow { display:flex; gap:8px; align-items:center; padding:4px 0; }
.dayrow label { width:70px; }
.filters { display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end; }
.filters label { display:flex; flex-direction:column; gap:3px; font-size:13px; color:var(--muted); }
.filters input[type=search] { min-width:220px; }
td.num, th.num { text-align:right; white-space:nowrap; }
tr.sum td { font-weight:600; }
.job { display:grid; grid-template-columns:62px 1fr; gap:4px 12px; padding:10px 0; border-bottom:1px solid var(--line); }
.job:last-child { border-bottom:0; }
.job .time { font-weight:600; font-variant-numeric:tabular-nums; }
.login { max-width:360px; margin:60px auto; }
.login form { display:flex; flex-direction:column; gap:10px; }
.stack { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
header { flex-wrap:wrap; row-gap:8px; }
header form button { padding:0; border:0; background:none; color:var(--accent); }
@media (max-width:700px) { .hide-sm { display:none; } th, td { padding:8px 6px; } }
</style>`);

/** The nav's count of open disputes: the route fills it in after rendering (see withDisputeBadge in routes.ts). */
export const DISPUTES_BADGE = '<!--disputes-badge-->';
export const PAYOUTS_BADGE = '<!--payouts-badge-->';

export function layout(title: string, body: Html, flash?: string, { nav = true } = {}): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} · AnYclean dispatch</title>
        ${STYLE}
      </head>
      <body>
        <header>
          <b>AnYclean dispatch</b>
          ${
            nav
              ? html`<a href="/admin">Orders</a>
                  <a href="/admin/today">Today</a>
                  <a href="/admin/disputes">Disputes${raw(DISPUTES_BADGE)}</a>
                  <a href="/admin/refunds">Refunds</a>
                  <a href="/admin/payouts">Payouts${raw(PAYOUTS_BADGE)}</a>
                  <a href="/admin/cash">Cash</a>
                  <a href="/admin/earnings">Earnings</a>
                  <a href="/admin/stats">Stats</a>
                  <a href="/admin/promo">Promo</a>
                  <a href="/admin/cleaners">Cleaners</a>
                  <a href="/admin/clients">Clients</a>
                  <a href="/admin/dispatchers">Dispatchers</a>
                  <form class="inline" method="post" action="/admin/logout"><button>Log out</button></form>`
              : ''
          }
        </header>
        <main>${flash ? html`<div class="flash">${flash}</div>` : ''}${body}</main>
      </body>
    </html>`;
}

const statusPill = (s: OrderStatus) => html`<span class="pill ${s}">${STATUS_LABELS[s]}</span>`;

const mapLink = (l: Location | null) =>
  l ? html`<a href="${yandexMapsUrl(l)}" target="_blank" rel="noopener">Map</a>` : html`<span class="muted">no pin</span>`;

export function loginPage(flash?: string, username = ''): Html {
  return layout(
    'Sign in',
    html`<div class="card login">
      <h1>Sign in</h1>
      <form method="post" action="/admin/login">
        <input name="username" placeholder="Name" value="${username}" autocomplete="username" required autofocus />
        <input name="password" type="password" placeholder="Password" autocomplete="current-password" required />
        <button>Sign in</button>
      </form>
    </div>`,
    flash,
    { nav: false },
  );
}

const STATUS_FILTERS: [string, string][] = [
  ['open', 'Open'],
  ['all', 'All'],
  ...ORDER_STATUSES.map((s): [string, string] => [s, STATUS_LABELS[s]]),
];

export function ordersPage(
  orders: DispatchListOrder[],
  f: OrderFilters,
  cleaners: CleanerProfile[],
  truncated = false,
  manual: DispatchListOrder[] = [],
): Html {
  const status = f.status ?? 'open';
  const tab = (s: string, label: string) =>
    html`<a class="${status === s && !f.from && !f.to && !f.district && !f.cleaner && !f.q ? 'on' : ''}" href="/admin?status=${s}"
      >${label}</a
    >`;
  const selected = (on: boolean) => (on ? 'selected' : '');
  return layout(
    'Orders',
    html`<h1>Orders</h1>
      ${
        manual.length
          ? html`<div class="card" style="border-color:var(--warn)">
              <strong class="busy">${manual.length} ${manual.length === 1 ? 'order needs' : 'orders need'} a dispatcher</strong>
              <ul>
                ${manual.map(
                  (o) =>
                    html`<li>
                      <a href="/admin/orders/${o.id}">#${o.id}</a> ${when(o.scheduledAt)} · ${o.address} ·
                      <a href="tel:${o.clientPhone}">${o.clientPhone}</a> ·
                      <span class="busy"
                        >${o.cleanerCancelled ? "the cleaner can't come" : o.noPin && !o.dispatchEnded ? 'no map pin, so no automatic offers' : 'nobody free within 25 km took it'}</span
                      >
                    </li>`,
                )}
              </ul>
            </div>`
          : ''
      }
      <div class="tabs">${tab('open', 'Open')}${tab('all', 'All')}</div>
      <form class="card filters" method="get" action="/admin">
        <label
          >Search
          <input type="search" name="q" value="${f.q ?? ''}" placeholder="Address or phone" />
        </label>
        <label
          >Status
          <select name="status">
            ${STATUS_FILTERS.map(([v, label]) => html`<option value="${v}" ${selected(status === v)}>${label}</option>`)}
          </select>
        </label>
        <label>From <input type="date" name="from" value="${f.from ?? ''}" /></label>
        <label>To <input type="date" name="to" value="${f.to ?? ''}" /></label>
        <label
          >District
          <select name="district">
            <option value="">Any</option>
            ${DISTRICTS.map((d) => html`<option value="${d}" ${selected(f.district === d)}>${districtName(d)}</option>`)}
          </select>
        </label>
        <label
          >Cleaner
          <select name="cleaner">
            <option value="">Any</option>
            <option value="none" ${selected(f.cleaner === 'none')}>No cleaner</option>
            ${cleaners.map((c) => html`<option value="${c.id}" ${selected(f.cleaner === c.id)}>${c.name}</option>`)}
          </select>
        </label>
        <button>Show</button>
        <a href="/admin" style="align-self:center">Clear</a>
      </form>
      ${truncated ? html`<p class="busy">Showing the first ${orders.length} orders. Narrow the filters to see the rest.</p>` : ''}
      ${
        orders.length === 0
          ? html`<p class="muted">No orders.</p>`
          : html`<table>
              <tr>
                <th>#</th>
                <th>When</th>
                <th>Address</th>
                <th class="hide-sm">Client</th>
                <th>Status</th>
                <th class="hide-sm">Cleaner</th>
                <th class="hide-sm">Total</th>
              </tr>
              ${orders.map(
                (o) =>
                  html`<tr class="${o.status === 'searching' ? 'urgent' : ''}">
                    <td><a href="/admin/orders/${o.id}">${o.id}</a></td>
                    <td>${when(o.scheduledAt)}</td>
                    <td>
                      <a href="/admin/orders/${o.id}">${o.address}</a
                      >${o.district ? html`<br /><span class="muted">${districtName(o.district)}</span>` : ''}
                    </td>
                    <td class="hide-sm">${o.clientName}<br /><a href="tel:${o.clientPhone}">${o.clientPhone}</a></td>
                    <td>
                      ${statusPill(o.status)}
                      ${o.status === 'assigned' && o.confirmation === 'declined' ? html`<div class="busy">Cleaner declined</div>` : ''}
                      ${o.status === 'assigned' && o.confirmation === 'confirmed' ? html`<div class="ok">Confirmed</div>` : ''}
                      ${o.paymentStatus === 'pending' || o.paymentStatus === 'failed' ? html`<div class="busy">Card not paid</div>` : ''}
                      ${o.paymentStatus === 'refund_due' ? html`<div class="busy">Refund needed</div>` : ''}
                      ${o.paymentStatus === 'refunded' ? html`<div class="muted">Refunded</div>` : ''}
                      ${o.lateChange === 'cancelled' ? html`<div class="busy">Late cancellation</div>` : ''}
                      ${o.lateChange === 'moved' ? html`<div class="busy">Moved late</div>` : ''}
                      ${o.dispatchEnded ? html`<div class="busy">Needs a cleaner by hand</div>` : ''}
                      ${o.cleanerCancelled ? html`<div class="busy">Cleaner can't come</div>` : ''}
                      ${o.noPin ? html`<div class="busy">No map pin: assign by hand</div>` : ''}
                      ${o.repeatNoCapacity && o.status === 'searching' ? html`<div class="busy">Repeat: no free cleaner</div>` : ''}
                      ${o.repeatId !== null ? html`<div class="muted">Repeat booking</div>` : ''}
                    </td>
                    <td class="hide-sm">${o.cleanerName ?? html`<span class="muted">—</span>`}</td>
                    <td class="hide-sm">${formatAMD(o.total)}</td>
                  </tr>`,
              )}
            </table>`
      }`,
  );
}

const NEXT_STEP_LABELS: Partial<Record<OrderStatus, string>> = {
  on_the_way: 'Mark on the way',
  in_progress: 'Mark cleaning started',
  done: 'Mark done',
};

const OFFER_STATUS: Record<string, string> = {
  pending: 'waiting for her answer',
  accepted: 'accepted',
  declined: 'declined',
  expired: 'no answer in time',
  withdrawn: 'taken back',
};

/** The automatic offers of the latest round, and what happens next. */
function offersCard(o: DispatchOrder, offers: OfferHistory[]): Html {
  const waiting = offers.some((f) => f.status === 'pending');
  return html`<div class="card">
    <h2 style="margin-top:0">Automatic offers</h2>
    ${o.preferredCleaner ? html`<p>Preferred: <b>${o.preferredCleaner}</b> (offered first)</p>` : ''}
    ${
      !o.location
        ? html`<p class="muted">No map pin, so nobody is asked automatically. Assign by hand.</p>`
        : o.paymentMethod === 'card' && o.paymentStatus !== 'paid'
          ? html`<p class="muted">Offered once the card payment goes through.</p>`
          : o.dispatchRound === 0
            ? html`<p class="muted">Not started.</p>`
            : ''
    }
    ${
      offers.length
        ? html`<table>
            <tr>
              <th>Cleaner</th>
              <th>Distance</th>
              <th class="hide-sm">Asked</th>
              <th>Answer</th>
            </tr>
            ${offers.map(
              (f) =>
                html`<tr>
                  <td>${f.cleaner}</td>
                  <td>${f.distanceKm} km <span class="muted">(within ${f.radiusKm})</span></td>
                  <td class="hide-sm">${clockFormat.format(new Date(f.offeredAt))}</td>
                  <td>${OFFER_STATUS[f.status] ?? f.status}</td>
                </tr>`,
            )}
          </table>`
        : ''
    }
    ${
      o.dispatchEnded && o.status === 'searching'
        ? html`<p class="busy">Nobody free within 25 km took it. Assign by hand below, or offer it again.</p>`
        : ''
    }
    ${
      o.status === 'searching' && o.location && !waiting
        ? html`<form method="post" action="/admin/orders/${o.id}/dispatch" style="margin-top:8px">
            <button class="secondary">${o.dispatchRound ? 'Offer again from the nearest' : 'Start automatic offers'}</button>
          </form>`
        : ''
    }
  </div>`;
}

const photoGroup = (title: string, urls: string[]) =>
  urls.length
    ? html`<h3>${title}</h3>
        <div class="photos">${urls.map((p) => html`<a href="${p}" target="_blank"><img src="${p}" alt="" /></a>`)}</div>`
    : html`<h3>${title}</h3>
        <p class="muted">No photos.</p>`;

/** Resolving a dispute: who was right, a note for the client, and (for "partly") an adjustment kept as text. */
const resolveForm = (o: DispatchOrder) =>
  html`<form method="post" action="/admin/orders/${o.id}/resolve" class="stack" style="align-items:stretch; flex-direction:column">
    <label>Note (the client sees it)<textarea name="note" rows="3" maxlength="1000" required></textarea></label>
    <label>Adjustment, if partly (text only, nothing is paid automatically)
      <input name="adjustment" maxlength="200" placeholder="e.g. 5000 AMD off the next order" /></label>
    <div class="stack">
      ${(Object.keys(OUTCOME_BUTTONS) as DisputeOutcome[]).map(
        (k) =>
          html`<button name="outcome" value="${k}" class="${k === 'client_right' ? 'danger' : k === 'partial' ? 'secondary' : ''}">
            ${OUTCOME_BUTTONS[k]}
          </button>`,
      )}
    </div>
    ${o.paymentMethod === 'card' && o.paymentStatus === 'paid'
      ? html`<p class="muted">"Client was right" also puts the card payment on the refunds list.</p>`
      : ''}
  </form>`;

const OUTCOME_BUTTONS: Record<DisputeOutcome, string> = {
  cleaner_right: 'Cleaner was right',
  partial: 'Partial',
  client_right: 'Client was right',
};

/** The result of a finished job: the client's check, the cleaner's before/after photos, the report and its decision. */
function resultCard(o: DispatchOrder): Html | string {
  if (!o.clientConfirmation) return '';
  const work = o.workPhotos ?? { before: [], after: [] };
  return html`<div class="card" id="result">
    <h2 style="margin-top:0">Result</h2>
    <p>
      <b>${RESULT_LABELS[o.clientConfirmation]}</b>
      ${o.confirmationDueAt && o.clientConfirmation === 'pending'
        ? html`<span class="muted">· confirms by itself ${when(o.confirmationDueAt)}</span>`
        : ''}
    </p>
    ${o.dispute
      ? html`<div class="flash" style="background:none; border:1px solid var(--warn)">
          <b>Client's report</b> <span class="muted">· ${when(o.dispute.at)}</span>
          <p style="white-space:pre-wrap">${o.dispute.text}</p>
          ${o.dispute.photos.length
            ? html`<div class="photos">
                ${o.dispute.photos.map((p) => html`<a href="${p}" target="_blank"><img src="${p}" alt="" /></a>`)}
              </div>`
            : ''}
        </div>`
      : ''}
    ${o.resolution
      ? html`<p>
          <b>Decision: ${OUTCOME_LABELS[o.resolution.outcome]}</b>
          <span class="muted">· ${o.resolution.by ? `by ${o.resolution.by}` : ''} ${o.resolution.at ? when(o.resolution.at) : ''}</span><br />
          ${o.resolution.note}${o.resolution.adjustment ? html`<br /><span class="muted">Adjustment: ${o.resolution.adjustment}</span>` : ''}
        </p>`
      : ''}
    ${photoGroup('Before (cleaner)', work.before)} ${photoGroup('After (cleaner)', work.after)}
    ${o.clientConfirmation === 'disputed' ? html`<h3>Settle the report</h3>${resolveForm(o)}` : ''}
  </div>`;
}

export function orderPage(o: DispatchOrder, options: CleanerOption[], offers: OfferHistory[], flash?: string): Html {
  const next = ALLOWED_TRANSITIONS[o.status];
  const canAssign = next.includes('assigned');
  const extras = [o.deep && 'deep cleaning', o.windows && 'windows'].filter(Boolean).join(', ');
  return layout(
    `Order #${o.id}`,
    html`<p><a href="/admin">← Orders</a></p>
      <h1>Order #${o.id} ${statusPill(o.status)}</h1>
      <div class="grid">
        <div class="card">
          <dl>
            <dt>When</dt>
            <dd>${when(o.scheduledAt)}</dd>
            <dt>Address</dt>
            <dd>
              ${o.address}${[o.district ? districtName(o.district) : '', o.city ?? '']
                .filter(Boolean)
                .map((part) => html` <span class="muted">· ${part}</span>`)}
            </dd>
            <dt>Map</dt>
            <dd>
              ${o.location ? html`<a href="${yandexMapsUrl(o.location)}" target="_blank" rel="noopener">Open the pin in Yandex Maps</a>` : html`<span class="muted">no pin</span>`}
            </dd>
            <dt>Home</dt>
            <dd>
              ${SIZE_LABELS[o.apartmentSize] ?? o.apartmentSize}${o.areaM2 ? `, ${areaText(o.areaM2, o.areaExact !== false)} m²` : ''}, ${o.hours} h${extras ? `, ${extras}` : ''}${pricedSize(o.apartmentSize, o.areaM2) !== o.apartmentSize ? html` <span class="muted">(priced as ${SIZE_LABELS[pricedSize(o.apartmentSize, o.areaM2)]} by area)</span>` : ''}
            </dd>
            <dt>Total</dt>
            <dd>
              ${formatAMD(o.total)}${o.weekendSurcharge ? html` <span class="muted">(incl. weekend ${formatAMD(o.weekendSurcharge)})</span>` : ''}
            </dd>
            ${
              o.promo
                ? html`<dt>Promo</dt>
                    <dd>
                      ${o.promo.code}: ${formatAMD(o.promo.discount)} off ${formatAMD(o.promo.originalTotal)}
                      <span class="muted">(paid by us, not the cleaner)</span>
                    </dd>`
                : ''
            }
            <dt>Payment</dt>
            <dd>${paymentBlock(o)}</dd>
            ${
              o.repeat
                ? html`<dt>Repeat</dt>
                    <dd>
                      Every ${o.repeat.everyDays === 7 ? 'week' : '2 weeks'}${o.repeat.active ? html`, next ${when(o.repeat.nextAt)}` : html` <span class="muted">· stopped by the client</span>`}
                      ${o.repeatNoCapacity ? html`<div class="busy">Created when no cleaner was free: find one</div>` : ''}
                    </dd>`
                : ''
            }
            ${
              o.lateChange
                ? html`<dt>Client change</dt>
                    <dd><span class="busy">${LATE_LABELS[o.lateChange]}</span></dd>`
                : ''
            }
            <dt>Client</dt>
            <dd>
              ${o.clientName} · ${o.clientPhone ? html`<a href="tel:${o.clientPhone}">${o.clientPhone}</a>` : html`<span class="muted">no phone</span>`} ·
              <a href="/admin/clients?phone=${encodeURIComponent(o.clientPhone ?? o.clientName)}">account</a>
            </dd>
            <dt>Cleaner</dt>
            <dd>
              ${o.cleaner ? html`${o.cleaner.name} · <a href="tel:${o.cleaner.phone}">${o.cleaner.phone}</a>` : html`<span class="muted">not assigned</span>`}
            </dd>
            ${
              o.cleanerOnTheWay
                ? html`<dt>On her way</dt>
                    <dd>
                      ${o.cleanerOnTheWay.distanceKm !== null
                        ? html`${o.cleanerOnTheWay.distanceKm} km away, about ${o.cleanerOnTheWay.etaMinutes} min ·`
                        : ''}
                      ${mapLink(o.cleanerOnTheWay.location)}
                      <span class="muted">(${o.cleanerOnTheWay.stale ? 'last seen' : 'updated'} ${clockFormat.format(new Date(o.cleanerOnTheWay.updatedAt))})</span>
                    </dd>`
                : ''
            }
            ${
              o.notes
                ? html`<dt>Notes</dt>
                    <dd>${o.notes}</dd>`
                : ''
            }
            ${
              o.rating
                ? html`<dt>Rating</dt>
                    <dd>${'★'.repeat(o.rating)}${o.ratingComment ? ` — ${o.ratingComment}` : ''}</dd>`
                : ''
            }
          </dl>
        </div>
        <div class="card">
          <h2 style="margin-top:0">History</h2>
          ${o.events.map(
            (e) =>
              html`<div>
                ${eventLabel(e)} <span class="muted">· ${when(e.at)}${e.by ? ` · by ${e.by}` : ''}</span>
              </div>`,
          )}
          ${
            next.some((s) => s in NEXT_STEP_LABELS || s === 'cancelled')
              ? html`<h2>Actions</h2>
                  ${next
                    .filter((s) => s in NEXT_STEP_LABELS)
                    .map(
                      (s) =>
                        html`<form class="inline" method="post" action="/admin/orders/${o.id}/status">
                          <input type="hidden" name="status" value="${s}" /><button>${NEXT_STEP_LABELS[s]}</button>
                        </form> `,
                    )}
                  ${
                    o.status === 'on_the_way'
                      ? html`<form
                          class="inline"
                          method="post"
                          action="/admin/orders/${o.id}/status"
                          onsubmit="return confirm('Take order #${o.id} back to assigned?')"
                        >
                          <input type="hidden" name="status" value="assigned" /><button class="secondary">
                            Back to assigned
                          </button>
                        </form> `
                      : ''
                  }
                  ${
                    next.includes('cancelled')
                      ? html`<form
                          class="inline"
                          method="post"
                          action="/admin/orders/${o.id}/status"
                          onsubmit="return confirm('Cancel order #${o.id}?')"
                        >
                          <input type="hidden" name="status" value="cancelled" /><button class="danger">
                            Cancel order
                          </button>
                        </form>`
                      : ''
                  }`
              : ''
          }
        </div>
      </div>
      ${remeasureCard(o)}
      ${o.status === 'searching' || offers.length ? offersCard(o, offers) : ''}
      ${
        canAssign
          ? html`<div class="card">
              <h2 style="margin-top:0">${o.cleaner ? 'Reassign' : 'Assign a cleaner'}</h2>
              ${
                options.length === 0
                  ? html`<p class="muted">No active cleaners. <a href="/admin/cleaners">Add one</a>.</p>`
                  : options.map(
                      (c) =>
                        html`<div class="option">
                          <div>
                            <b>${c.name}</b>
                            <span class="muted">★ ${c.rating} · <a href="tel:${c.phone}">${c.phone}</a></span>
                            ${
                              c.conflicts.length
                                ? html`<div class="busy">
                                    Busy at this time:
                                    ${c.conflicts.map((id, i) => html`${i ? ', ' : ''}<a href="/admin/orders/${id}">#${id}</a>`)}
                                  </div>`
                                : ''
                            }
                            ${c.inDistrict === false ? html`<div class="busy">Doesn't work in this district</div>` : ''}
                            ${c.fitsHours === false ? html`<div class="busy">Outside working hours</div>` : ''}
                            ${c.offDuty ? html`<div class="busy">Off duty (switched off in the app)</div>` : ''}
                            ${c.inDistrict && c.fitsHours ? html`<div class="ok">Works in this district at this time</div>` : ''}
                          </div>
                          ${
                            o.cleaner?.id === c.id
                              ? html`<span class="muted">current</span>`
                              : html`<form method="post" action="/admin/orders/${o.id}/assign">
                                  <input type="hidden" name="cleanerId" value="${c.id}" />
                                  <button
                                    class="${c.conflicts.length || c.inDistrict === false || c.fitsHours === false || c.offDuty ? 'secondary' : ''}"
                                  >
                                    Assign
                                  </button>
                                </form>`
                          }
                        </div>`,
                    )
              }
            </div>`
          : ''
      }
      ${resultCard(o)}
      ${
        o.photos.length
          ? html`<div class="card">
              <h2 style="margin-top:0">Photos</h2>
              <div class="photos">
                ${o.photos.map((p) => html`<a href="${p}" target="_blank"><img src="${p}" alt="" /></a>`)}
              </div>
            </div>`
          : ''
      }`,
    flash,
  );
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Monday first, as in Armenia.
const WEEK = [1, 2, 3, 4, 5, 6, 0];

const scheduleSummary = (s: WeekSchedule) =>
  WEEK.filter((d) => s[d])
    .map((d) => `${DAY_NAMES[d]} ${s[d]![0]}–${s[d]![1]}`)
    .join(', ') || 'not set';

const periodDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Yerevan', weekday: 'short', day: 'numeric', month: 'short' });
const periodClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Yerevan', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "Mon 3 Nov 09:00–18:00"; a period ending at midnight shows 24:00. */
const periodLabel = ([s, e]: [number, number]) => {
  const end = periodClock.format(new Date(e));
  return `${periodDay.format(new Date(s))} ${periodClock.format(new Date(s))}–${end === '00:00' ? '24:00' : end}`;
};
const upcoming = (c: CleanerProfile) => c.periods.filter(([, e]) => e > Date.now());

/** When she can work: her free periods if she uses the app, else her weekly hours. */
const hoursSummary = (c: CleanerProfile) => {
  if (c.userId === null) return scheduleSummary(c.schedule);
  const next = upcoming(c);
  if (next.length === 0) return 'no free time added';
  return next.length === 1 ? periodLabel(next[0]) : `${periodLabel(next[0])} (+${next.length - 1} more)`;
};

const appliedFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Yerevan',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

const DOCUMENT_NAMES: Record<CleanerDocument, string> = {
  selfie: 'Selfie',
  id_front: 'ID, front',
  id_back: 'ID, back',
  kit: 'Kit',
};

/** What the app says about how the selfie was taken. Only a hint: the dispatcher still compares the face. */
function selfieBadge(guide: PhotoGuide | null): Html | string {
  if (!guide) return '';
  if (guide.guided) {
    return html`<div class="ok">Guided face check passed (looked left, right, up and down; app says so).</div>`;
  }
  const why =
    guide.note === 'cannot'
      ? 'she chose the plain photo'
      : guide.note === 'unavailable'
        ? "her phone can't detect faces"
        : 'older app';
  return html`<div class="busy">Plain photo, not guided (${why}). Look at the face carefully.</div>`;
}

const missingDocuments = (c: CleanerProfile) => REQUIRED_DOCUMENTS.filter((k) => !c.documents.includes(k));

/** Her verification photos (open full size on click) and the kit list she ticked. */
function verification(c: CleanerProfile): Html {
  const missing = missingDocuments(c);
  const kitMissing = KIT_ITEMS.filter((i) => !c.kitItems.includes(i));
  return html`<div class="photos" style="margin-top:8px">
      ${CLEANER_DOCUMENTS.filter((k) => c.documents.includes(k)).map(
        (k) =>
          html`<figure style="margin:0; display:inline-block; text-align:center">
            <a href="/admin/cleaners/${c.id}/documents/${k}" target="_blank"
              ><img src="/admin/cleaners/${c.id}/documents/${k}" alt="${DOCUMENT_NAMES[k]}"
            /></a>
            <figcaption class="muted">${DOCUMENT_NAMES[k]}</figcaption>
          </figure>`,
      )}
    </div>
    ${selfieBadge(c.selfieGuide)}
    ${
      missing.length
        ? html`<div class="busy">Missing: ${missing.map((k) => DOCUMENT_NAMES[k]).join(', ')}</div>`
        : c.status === 'pending'
          ? html`<div class="ok">Photos complete: check the selfie is the person on the ID.</div>`
          : ''
    }
    <div class="muted">
      Kit: ${c.kitItems.length} of ${KIT_ITEMS.length} items${kitMissing.length
        ? html`; missing ${kitMissing.map((i) => KIT_NAMES_EN[i]).join('; ')}`
        : ''}
    </div>`;
}

/** An application waiting longer than this is marked in the list. */
export const APPLICATION_OVERDUE_MS = 24 * 3_600_000;

/** 'waiting 20 min', 'waiting 3 h', 'waiting 2 d': since she submitted (applied_at moves to the submission). */
export function waitingLabel(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `waiting ${minutes} min`;
  if (minutes < 48 * 60) return `waiting ${Math.floor(minutes / 60)} h`;
  return `waiting ${Math.floor(minutes / 1440)} d`;
}

/** People who applied in the app, waiting to be called and approved or rejected: the longest wait first. */
function applicationsCard(applications: CleanerProfile[], now: number): Html | string {
  if (applications.length === 0) return '';
  return html`<div class="card">
    <h2 style="margin-top:0">Applications (${applications.length})</h2>
    <p class="muted">
      Applied in the app. Call them first and compare the selfie with the ID. Approving makes them an active cleaner,
      on duty; rejecting deletes their photos.
    </p>
    ${applications.map((a) => {
      const overdue = a.appliedAt !== null && now - Date.parse(a.appliedAt) >= APPLICATION_OVERDUE_MS;
      return html`<div class="option${overdue ? ' overdue' : ''}">
          <div>
            <b><a href="/admin/cleaners/${a.id}">${a.name}</a></b>
            <span class="muted"
              >· <a href="tel:${a.phone}">${a.phone}</a>
              ${a.appliedAt ? html`· applied ${appliedFormat.format(new Date(a.appliedAt))} · <b>${waitingLabel(a.appliedAt, now)}</b>` : ''}</span
            >
            <div>
              ${a.districts.map(districtName).join(', ') || 'Anywhere'} · ${hoursSummary(a)}
            </div>
            ${a.home ? html`<div class="muted">Home: ${a.home.address || 'pin only'} · ${mapLink(a.home.location)}</div>` : ''}
            ${a.about ? html`<div class="muted">${a.about}</div>` : ''} ${verification(a)}
          </div>
          <div style="display:flex; gap:8px; align-items:flex-start">
            <form class="inline" method="post" action="/admin/cleaners/${a.id}/approve">
              <button ${missingDocuments(a).length ? 'disabled title="Waiting for her verification photos"' : ''}>
                Approve
              </button>
            </form>
            <form class="inline" method="post" action="/admin/cleaners/${a.id}/reject">
              <button class="secondary">Reject</button>
            </form>
          </div>
        </div>`;
    })}
  </div>`;
}

const percent = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

/** 'Reliability 82 · 41 jobs · accepts 90% · 4.8★': the stored score and the parts it was made of. */
function reliabilityLine(c: CleanerProfile, r: Reliability): string {
  return [
    `Reliability ${c.reliabilityScore}`,
    `${c.reliabilityJobs} jobs`,
    `accepts ${percent(r.acceptance)}`,
    r.stars === null ? 'no ratings' : `${r.stars.toFixed(1)}★`,
  ].join(' · ');
}

/** The parts of the score, for the cleaner's page. */
function reliabilityBreakdown(c: CleanerProfile, r: Reliability): string {
  const note = c.reliabilityJobs < RELIABILITY.minJobs ? ` (neutral until ${RELIABILITY.minJobs} jobs)` : '';
  return `${reliabilityLine(c, r)}${note} · completes ${percent(r.completion)} · on time ${percent(r.punctuality)}`;
}

export function cleanersPage(
  cleaners: CleanerProfile[],
  applications: CleanerProfile[],
  reliability: Map<number, Reliability>,
  flash?: string,
  now = Date.now(),
): Html {
  return layout(
    'Cleaners',
    html`<h1>Cleaners</h1>
      ${applicationsCard(applications, now)}
      <div class="card">
        <form method="post" action="/admin/cleaners" style="display:flex; gap:8px; flex-wrap:wrap">
          <input name="name" placeholder="Name" required />
          <input name="phone" placeholder="Phone, e.g. 091 234567" required />
          <button>Add cleaner</button>
        </form>
      </div>
      ${
        cleaners.length === 0
          ? html`<p class="muted">No cleaners yet.</p>`
          : html`<table>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th class="hide-sm">Districts</th>
                <th class="hide-sm">Hours</th>
                <th>Rating</th>
                <th></th>
              </tr>
              ${cleaners.map(
                (c) =>
                  html`<tr>
                    <td>
                      <a href="/admin/cleaners/${c.id}">${c.name}</a
                      >${c.active ? '' : html` <span class="muted">(inactive)</span>`}${c.active && !c.onDuty
                        ? html` <span class="muted">(off duty)</span>`
                        : ''}${c.reserve ? html` <span class="muted">(reserve)</span>` : ''}
                      <div class="muted" style="font-size:12px">${reliabilityLine(c, reliability.get(c.id)!)}</div>
                    </td>
                    <td><a href="tel:${c.phone}">${c.phone}</a></td>
                    <td class="hide-sm">
                      ${c.districts.map(districtName).join(', ') || html`<span class="muted">all</span>`}
                    </td>
                    <td class="hide-sm">${hoursSummary(c)}</td>
                    <td>★ ${c.rating}</td>
                    <td>
                      <form class="inline" method="post" action="/admin/cleaners/${c.id}/active">
                        <input type="hidden" name="active" value="${c.active ? '0' : '1'}" />
                        <button class="secondary">${c.active ? 'Deactivate' : 'Activate'}</button>
                      </form>
                    </td>
                  </tr>`,
              )}
            </table>`
      }`,
    flash,
  );
}

export function cleanerPage(c: CleanerProfile, reliability: Reliability, money: CleanerMoney, flash?: string): Html {
  const hourOptions = (selected: number | undefined) =>
    Array.from(
      { length: 25 },
      (_, h) =>
        html`<option value="${h}" ${selected === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`,
    );
  return layout(
    c.name,
    html`<p><a href="/admin/cleaners">← Cleaners</a></p>
      <h1>${c.name}</h1>
      ${c.status !== 'approved' ? html`<p><b>Application ${c.status}.</b></p>` : ''}
      ${c.about ? html`<div class="card"><h2 style="margin-top:0">About</h2><p>${c.about}</p></div>` : ''}
      ${
        c.userId !== null || c.documents.length
          ? html`<div class="card">
              <h2 style="margin-top:0">Verification</h2>
              ${verification(c)}
              ${c.decidedAt ? html`<p class="muted">Decided ${appliedFormat.format(new Date(c.decidedAt))}.</p>` : ''}
            </div>`
          : ''
      }
      ${c.userId !== null ? html`<p class="muted">Uses the app: she sets her free time and areas there (area changes here show there too).</p>` : ''}
      ${moneyCard(c.id, money)}
      <p class="muted">${reliabilityBreakdown(c, reliability)}</p>
      ${c.home ? html`<p>Home: ${c.home.address || 'pin only'} · ${mapLink(c.home.location)}</p>` : ''}
      <form method="post" action="/admin/cleaners/${c.id}">
        <div class="card" style="display:flex; gap:8px; flex-wrap:wrap">
          <input name="name" value="${c.name}" required />
          <input name="phone" value="${c.phone}" required />
        </div>
        <div class="card">
          <label
            ><input type="checkbox" name="reserve" value="1" ${c.reserve ? 'checked' : ''} /> Reserve: sent when nobody is
            found near the client</label
          >
        </div>
        <div class="card">
          <h2 style="margin-top:0">Districts and provinces</h2>
          <p class="muted">Leave all unticked if she works anywhere.</p>
          <div class="checks">
            ${DISTRICTS.map(
              (d) =>
                html`<label
                  ><input type="checkbox" name="districts" value="${d}" ${c.districts.includes(d) ? 'checked' : ''} />
                  ${districtName(d)}</label
                >`,
            )}
          </div>
        </div>
        ${
          c.userId !== null
            ? html`<div class="card">
                <h2 style="margin-top:0">Free time</h2>
                <p class="muted">She adds the times she is free in the app; she is booked only inside them.</p>
                ${
                  upcoming(c).length
                    ? html`<ul>
                        ${upcoming(c).map((p) => html`<li>${periodLabel(p)}</li>`)}
                      </ul>`
                    : html`<p>No free time added yet.</p>`
                }
              </div>`
            : html`<div class="card">
                <h2 style="margin-top:0">Working hours</h2>
                <p class="muted">Untick the days she doesn't work. Leave every day unticked if the hours are not known.</p>
                ${WEEK.map((d) => {
                  const h = c.schedule[d];
                  return html`<div class="dayrow">
                    <label><input type="checkbox" name="day${d}" value="1" ${h ? 'checked' : ''} /> ${DAY_NAMES[d]}</label>
                    <select name="from${d}">
                      ${hourOptions(h?.[0] ?? 9)}
                    </select>
                    <span class="muted">to</span>
                    <select name="to${d}">
                      ${hourOptions(h?.[1] ?? 18)}
                    </select>
                  </div>`;
                })}
              </div>`
        }
        <button>Save</button>
      </form>`,
    flash,
  );
}

const jobTime = (j: ScheduleJob) => (j.scheduledAt ? clockFormat.format(new Date(j.scheduledAt)) : 'ASAP');

const jobLine = (j: ScheduleJob) =>
  html`<div class="job">
    <div class="time">${jobTime(j)}<div class="muted" style="font-weight:400">${j.hours} h</div></div>
    <div>
      <a href="/admin/orders/${j.id}">#${j.id}</a> ${statusPill(j.status)}
      <div>
        ${j.address}${j.district ? html` <span class="muted">· ${districtName(j.district)}</span>` : ''} ·
        ${mapLink(j.location)}
      </div>
      <div>
        ${j.clientName} · <a href="tel:${j.clientPhone}">${j.clientPhone}</a>
        <span class="muted">· ${formatAMD(j.total)} ${j.paymentMethod === 'cash' ? 'cash' : 'card'}</span>
      </div>
      ${j.notes ? html`<div class="muted">${j.notes}</div>` : ''}
    </div>
  </div>`;

export function todayPage(day: string, s: { cleaners: CleanerDay[]; unassigned: ScheduleJob[] }): Html {
  return layout(
    'Today',
    html`<h1>${dayTitle(day)}</h1>
      <div class="tabs">
        <a href="/admin/today?date=${addDays(day, -1)}">← Previous day</a>
        <a href="/admin/today">Today</a>
        <a href="/admin/today?date=${addDays(day, 1)}">Next day →</a>
      </div>
      ${
        s.unassigned.length
          ? html`<div class="card" style="border-color:var(--warn)">
              <h2 style="margin-top:0">Still need a cleaner</h2>
              ${s.unassigned.map(jobLine)}
            </div>`
          : ''
      }
      ${s.cleaners.length === 0 ? html`<p class="muted">No cleaners yet.</p>` : ''}
      <div class="grid">
        ${s.cleaners.map(
          (c) =>
            html`<div class="card">
              <h2 style="margin-top:0">
                <a href="/admin?cleaner=${c.id}&status=all&from=${day}&to=${day}">${c.name}</a>
                <span class="muted" style="font-weight:400"
                  >· <a href="tel:${c.phone}">${c.phone}</a>${c.active ? '' : ' · inactive'}</span
                >
              </h2>
              ${c.jobs.length ? c.jobs.map(jobLine) : html`<p class="muted">No jobs.</p>`}
            </div>`,
        )}
      </div>`,
  );
}

export function refundsPage(r: { due: RefundRow[]; done: RefundRow[]; partial?: RefundRow[] }, flash?: string): Html {
  const total = r.due.reduce((sum, o) => sum + o.total, 0);
  return layout(
    'Refunds',
    html`<h1>Refunds</h1>
      <p class="muted">
        Card payments for cancelled orders. Send the money back through the payment provider (by its payment id),
        then mark it refunded here: the client sees it in the app.
      </p>
      ${
        r.due.length === 0
          ? html`<p class="ok">No refunds waiting.</p>`
          : html`<table>
              <tr>
                <th>#</th>
                <th>Client</th>
                <th class="hide-sm">Cancelled</th>
                <th class="hide-sm">Payment id</th>
                <th class="num">Amount</th>
                <th></th>
              </tr>
              ${r.due.map(
                (o) =>
                  html`<tr>
                    <td><a href="/admin/orders/${o.id}">${o.id}</a></td>
                    <td>${o.clientName}<br /><a href="tel:${o.clientPhone}">${o.clientPhone}</a></td>
                    <td class="hide-sm">${o.cancelledAt ? when(o.cancelledAt) : ''}</td>
                    <td class="hide-sm"><code>${o.paymentId ?? ''}</code></td>
                    <td class="num">${formatAMD(o.total)}</td>
                    <td>${refundButton(o.id, o.total, 'refunds')}</td>
                  </tr>`,
              )}
              <tr class="sum">
                <td colspan="2">To refund</td>
                <td class="hide-sm"></td>
                <td class="hide-sm"></td>
                <td class="num">${formatAMD(total)}</td>
                <td></td>
              </tr>
            </table>`
      }
      ${
        r.partial?.length
          ? html`<h2>Price lowered on site</h2>
              <p class="muted">Paid by card, then measured smaller: send the difference back, then mark it sent.</p>
              <table>
                <tr>
                  <th>#</th>
                  <th>Client</th>
                  <th class="hide-sm">Payment id</th>
                  <th class="num">To send back</th>
                  <th></th>
                </tr>
                ${r.partial.map(
                  (o) =>
                    html`<tr>
                      <td><a href="/admin/orders/${o.id}">${o.id}</a></td>
                      <td>${o.clientName}<br /><a href="tel:${o.clientPhone}">${o.clientPhone}</a></td>
                      <td class="hide-sm"><code>${o.paymentId ?? ''}</code></td>
                      <td class="num">${formatAMD(o.total)}</td>
                      <td>
                        ${moneyButton(o.id, 'partial-refunded', 'Mark sent back', `Sent ${formatAMD(o.total)} back for order #${o.id}?`, 'refunds')}
                      </td>
                    </tr>`,
                )}
              </table>`
          : ''
      }
      ${
        r.done.length
          ? html`<h2>Last refunds</h2>
              <table>
                <tr>
                  <th>#</th>
                  <th>Client</th>
                  <th>Refunded</th>
                  <th class="num">Amount</th>
                </tr>
                ${r.done.map(
                  (o) =>
                    html`<tr>
                      <td><a href="/admin/orders/${o.id}">${o.id}</a></td>
                      <td>${o.clientName}</td>
                      <td>
                        ${when(o.refundedAt)}${o.refundedBy ? html` <span class="muted">by ${o.refundedBy}</span>` : ''}
                      </td>
                      <td class="num">${formatAMD(o.total)}</td>
                    </tr>`,
                )}
              </table>`
          : ''
      }`,
    flash,
  );
}

/** A signed dram amount for the ledger: +1 000 ֏ in green, -1 000 ֏ in red. */
const signed = (n: number) =>
  n < 0 ? html`<span class="busy">-${formatAMD(-n)}</span>` : html`<span class="ok">+${formatAMD(n)}</span>`;

export function cashPage(owing: Owing[], handovers: Handover[], legacy: CashReceipt[], flash?: string): Html {
  const total = owing.reduce((sum, c) => sum + c.owed, 0);
  return layout(
    'Cash',
    html`<h1>Cash owed by cleaners</h1>
      <p class="muted">
        A cleaner keeps the cash she is paid; our ${Math.round(SERVICE_FEE * 100)}% fee is taken off her balance. When her
        balance is negative she owes us that much: record what she pays in. Fees are also covered by her card orders
        (a payout is only possible with a positive balance).
      </p>
      ${
        owing.length === 0
          ? html`<p class="ok">Nobody owes us.</p>`
          : html`<p><b>${formatAMD(total)}</b> in total.</p>
              ${owing.map(
                (c) =>
                  html`<div class="card">
                    <h2 style="margin-top:0; display:flex; justify-content:space-between; gap:10px">
                      <span
                        ><a href="/admin/cleaners/${c.id}">${c.name}</a>
                        <span class="muted" style="font-weight:400">· <a href="tel:${c.phone}">${c.phone}</a></span></span
                      >
                      <span class="busy">-${formatAMD(c.owed)}</span>
                    </h2>
                    ${handoverForm(c.id, c.owed, 'cash')}
                  </div>`,
              )}`
      }
      ${
        handovers.length
          ? html`<h2>Last handovers</h2>
              <table>
                <tr>
                  <th>Cleaner</th>
                  <th>Received</th>
                  <th class="num">Amount</th>
                </tr>
                ${handovers.map(
                  (r) =>
                    html`<tr>
                      <td>${r.cleanerName}</td>
                      <td>
                        ${when(r.at)}${r.by ? html` <span class="muted">by ${r.by}</span>` : ''}${r.note ? html` <span class="muted">· ${r.note}</span>` : ''}
                      </td>
                      <td class="num">${formatAMD(r.amount)}</td>
                    </tr>`,
                )}
              </table>`
          : ''
      }
      ${
        legacy.length
          ? html`<h2>Earlier records (the old rule: the cleaner handed over each order's cash)</h2>
              <table>
                <tr>
                  <th>#</th>
                  <th>Cleaner</th>
                  <th>Received</th>
                  <th class="num">Amount</th>
                </tr>
                ${legacy.map(
                  (r) =>
                    html`<tr>
                      <td><a href="/admin/orders/${r.id}">${r.id}</a></td>
                      <td>${r.cleanerName}</td>
                      <td>
                        ${when(r.receivedAt)}${r.receivedBy ? html` <span class="muted">by ${r.receivedBy}</span>` : ''}
                      </td>
                      <td class="num">${formatAMD(r.total)}</td>
                    </tr>`,
                )}
              </table>`
          : ''
      }`,
    flash,
  );
}

/** "Record cash handover": what a cleaner pays in; `from` brings the dispatcher back to the cash page. */
const handoverForm = (cleanerId: number, amount: number | '', from = '') =>
  html`<form class="stack" method="post" action="/admin/cleaners/${cleanerId}/handover">
    <input type="hidden" name="from" value="${from}" />
    <input name="amount" type="number" min="1" step="1" value="${amount}" placeholder="Amount, ֏" required style="width:140px" />
    <input name="note" placeholder="Note (optional)" maxlength="300" />
    <button class="secondary">Record cash handover</button>
  </form>`;

/** The ledger card on the cleaner's page: balance, pending, entries and the two manual forms. */
export type CleanerMoney = { balance: number; pending: number; entries: LedgerEntry[] };

const KIND_LABELS: Record<LedgerEntry['kind'], string> = {
  card_credit: 'Card order',
  cash_fee: 'Cash order fee',
  payout: 'Payout',
  payout_reversal: 'Payout rejected',
  cash_handover: 'Cash handover',
  adjustment: 'Adjustment',
};

function moneyCard(cleanerId: number, m: CleanerMoney): Html {
  return html`<div class="card">
    <h2 style="margin-top:0">Money</h2>
    <p>
      Balance: <b class="${m.balance < 0 ? 'busy' : ''}">${m.balance < 0 ? '-' : ''}${formatAMD(Math.abs(m.balance))}</b>
      ${m.balance < 0 ? html`<span class="busy">(she owes us)</span>` : ''}
      <span class="muted">· waiting for the client's confirmation: ${m.pending < 0 ? '-' : ''}${formatAMD(Math.abs(m.pending))}</span>
    </p>
    ${
      m.entries.length
        ? html`<table>
            <tr><th>When</th><th>What</th><th class="num">Amount</th></tr>
            ${m.entries.map(
              (e) =>
                html`<tr>
                  <td>${when(e.at)}</td>
                  <td>
                    ${KIND_LABELS[e.kind]}${e.orderId ? html` <a href="/admin/orders/${e.orderId}">#${e.orderId}</a>` : ''}
                    ${e.price !== null && e.fee !== null ? html`<span class="muted">· price ${formatAMD(e.price)}, fee ${formatAMD(e.fee)}, her share ${formatAMD(e.share ?? 0)}</span>` : ''}
                    ${e.note ? html`<span class="muted">· ${e.note}</span>` : ''}${e.by ? html` <span class="muted">· ${e.by}</span>` : ''}
                  </td>
                  <td class="num">${signed(e.amount)}</td>
                </tr>`,
            )}
          </table>`
        : html`<p class="muted">No entries yet.</p>`
    }
    <h3>Add manual adjustment</h3>
    <form class="stack" method="post" action="/admin/cleaners/${cleanerId}/adjustment">
      <input name="amount" type="number" step="1" placeholder="Amount, + or -" required style="width:140px" />
      <input name="note" placeholder="Why (required)" maxlength="300" required />
      <button class="secondary">Add adjustment</button>
    </form>
    <h3>Cash handover</h3>
    ${handoverForm(cleanerId, m.balance < 0 ? -m.balance : '')}
  </div>`;
}

/** Payout requests: pay (with the transfer's reference) or reject (with a reason). The full IBAN is shown here only. */
export function payoutsPage({ open, done }: { open: PayoutRow[]; done: PayoutRow[] }, flash?: string): Html {
  const resolveForm = (p: PayoutRow, outcome: 'paid' | 'rejected') =>
    html`<form class="stack" method="post" action="/admin/payouts/${p.id}/${outcome}">
      <input name="text" placeholder="${outcome === 'paid' ? 'Bank reference' : 'Reason'}" maxlength="300" required />
      <button class="secondary">${outcome === 'paid' ? 'Mark paid' : 'Reject'}</button>
    </form>`;
  return layout(
    'Payouts',
    html`<h1>Payouts</h1>
      <p class="muted">
        Cleaners ask to withdraw their balance (at least ${formatAMD(MIN_PAYOUT)}). Send the transfer from the bank, then
        mark it paid with the reference. Rejecting puts the money back on her balance.
      </p>
      ${
        open.length === 0
          ? html`<p class="ok">No requests waiting.</p>`
          : open.map(
              (p) =>
                html`<div class="card">
                  <h2 style="margin-top:0; display:flex; justify-content:space-between; gap:10px">
                    <span
                      ><a href="/admin/cleaners/${p.cleanerId}">${p.cleanerName}</a>
                      <span class="muted" style="font-weight:400">· <a href="tel:${p.cleanerPhone}">${p.cleanerPhone}</a></span></span
                    >
                    <span>${formatAMD(p.amount)}</span>
                  </h2>
                  <p>
                    Requested ${when(p.requestedAt)} · account <code>${p.iban}</code>
                    <span class="muted">(${maskIban(p.iban)})</span>
                  </p>
                  <div class="stack">${resolveForm(p, 'paid')} ${resolveForm(p, 'rejected')}</div>
                </div>`,
            )
      }
      ${
        done.length
          ? html`<h2>Recent</h2>
              <table>
                <tr><th>Cleaner</th><th>Requested</th><th>Result</th><th class="num">Amount</th></tr>
                ${done.map(
                  (p) =>
                    html`<tr>
                      <td><a href="/admin/cleaners/${p.cleanerId}">${p.cleanerName}</a></td>
                      <td>${when(p.requestedAt)}</td>
                      <td>
                        ${p.status === 'paid' ? html`<span class="ok">Paid</span>` : html`<span class="busy">Rejected</span>`}
                        ${p.resolvedAt ? when(p.resolvedAt) : ''}${p.resolvedBy ? html` <span class="muted">by ${p.resolvedBy}</span>` : ''}
                        <span class="muted">· ${p.status === 'paid' ? p.reference : p.rejectReason}</span>
                      </td>
                      <td class="num">${formatAMD(p.amount)}</td>
                    </tr>`,
                )}
              </table>`
          : ''
      }`,
    flash,
  );
}

/** Reports waiting for a dispatcher. */
export function disputesPage(rows: DisputeRow[], flash?: string): Html {
  return layout(
    'Disputes',
    html`<h1>Disputes</h1>
      <p class="muted">
        Orders the client reported after the job. They do not count in the cleaner's earnings until settled in her
        favour.
      </p>
      ${rows.length === 0
        ? html`<p class="muted">Nothing waiting.</p>`
        : html`<table>
            <tr><th>Order</th><th>Client</th><th>Cleaner</th><th>Report</th><th>Reported</th></tr>
            ${rows.map(
              (r) =>
                html`<tr>
                  <td><a href="/admin/orders/${r.id}#result">#${r.id}</a><br /><span class="muted">${r.address}</span></td>
                  <td>${r.clientName}<br /><a href="tel:${r.clientPhone}">${r.clientPhone}</a></td>
                  <td>${r.cleanerName ?? ''}</td>
                  <td style="white-space:pre-wrap">${r.text.length > 160 ? `${r.text.slice(0, 160)}…` : r.text}</td>
                  <td>${when(r.disputedAt)}</td>
                </tr>`,
            )}
          </table>`}`,
    flash,
  );
}

export function earningsPage(
  from: string,
  to: string,
  rows: CleanerEarnings[],
  flash?: string,
): Html {
  const sum = (k: 'jobs' | 'total' | 'fee' | 'share') => rows.reduce((s, r) => s + r[k], 0);
  const sumPart = (p: 'waiting' | 'disputed', k: 'jobs' | 'share') => rows.reduce((s, r) => s + r[p][k], 0);
  const part = (p: EarningsPart) => (p.jobs ? html`${p.jobs} · ${formatAMD(p.share)}` : html`<span class="muted">–</span>`);
  return layout(
    'Earnings',
    html`<h1>Cleaner earnings</h1>
      <form class="card filters" method="get" action="/admin/earnings">
        <label>From <input type="date" name="from" value="${from}" required /></label>
        <label>To <input type="date" name="to" value="${to}" required /></label>
        <button>Show</button>
      </form>
      <p class="muted">
        Done jobs by the day of the job, ${dayTitle(from)} to ${dayTitle(to)}. Only jobs the client confirmed count;
        jobs still waiting for the client (up to ${CONFIRMATION_HOURS} h) and disputed ones are shown apart. Gross is the
        orders' total; our fee is ${Math.round(SERVICE_FEE * 100)}% of it and the rest is the cleaner's net.
      </p>
      ${
        rows.length === 0
          ? html`<p class="muted">No done jobs in this period.</p>`
          : html`<table>
              <tr>
                <th>Cleaner</th>
                <th class="num">Confirmed jobs</th>
                <th class="num">Gross</th>
                <th class="num">Our fee (${Math.round(SERVICE_FEE * 100)}%)</th>
                <th class="num">Cleaner's net</th>
                <th class="num">Waiting for the client (jobs · share)</th>
                <th class="num">Disputed (jobs · share)</th>
              </tr>
              ${rows.map(
                (r) =>
                  html`<tr>
                    <td><a href="/admin?cleaner=${r.id}&status=done&from=${from}&to=${to}">${r.name}</a></td>
                    <td class="num">${r.jobs}</td>
                    <td class="num">${formatAMD(r.total)}</td>
                    <td class="num">${formatAMD(r.fee)}</td>
                    <td class="num">${formatAMD(r.share)}</td>
                    <td class="num">${part(r.waiting)}</td>
                    <td class="num">${part(r.disputed)}</td>
                  </tr>`,
              )}
              <tr class="sum">
                <td>All cleaners</td>
                <td class="num">${sum('jobs')}</td>
                <td class="num">${formatAMD(sum('total'))}</td>
                <td class="num">${formatAMD(sum('fee'))}</td>
                <td class="num">${formatAMD(sum('share'))}</td>
                <td class="num">${sumPart('waiting', 'jobs')} · ${formatAMD(sumPart('waiting', 'share'))}</td>
                <td class="num">${sumPart('disputed', 'jobs')} · ${formatAMD(sumPart('disputed', 'share'))}</td>
              </tr>
            </table>`
      }`,
    flash,
  );
}

const DONE_MESSAGES: Record<string, string> = { added: 'Dispatcher added.', password: 'Password changed.' };

/** Look up a client by phone, name or email; set a new password for one who forgot theirs and can't get a Telegram code. */
export function clientsPage(phone: string, client: ClientAccount | null, flash?: string, done?: string): Html {
  return layout(
    'Clients',
    html`<h1>Clients</h1>
      ${done === 'client_password' ? html`<p class="ok">New password set. Tell it to the client; they were signed out everywhere.</p>` : ''}
      <form method="get" action="/admin/clients" class="card" style="display:flex; gap:8px; flex-wrap:wrap">
        <input name="phone" value="${phone}" placeholder="Phone, name or email" required />
        <button>Find</button>
      </form>
      ${
        !phone
          ? ''
          : !client
            ? html`<p class="muted">No account with this phone, name or email.</p>`
            : html`<div class="card">
                <h2 style="margin-top:0">${client.name}</h2>
                <p>
                  ${client.username ? html`login <b>${client.username}</b> · ` : ''}${client.phone ? html`<a href="tel:${client.phone}">${client.phone}</a>` : html`<span class="muted">no phone</span>`}${client.email ? html` · ${client.email}` : ''} · since ${appliedFormat.format(new Date(client.createdAt))}
                  · ${client.phone ? html`<a href="/admin/orders?status=all&q=${encodeURIComponent(client.phone)}">${client.orders} orders</a>` : html`${client.orders} orders`}
                  (${client.openOrders} open)
                </p>
                <p class="muted">
                  ${client.phoneVerified ? 'Phone proved with a Telegram code.' : 'Signed up with a password: the phone, if any, was never proved.'}
                  ${client.hasPassword ? 'Has a password (signs in with name or email + password).' : 'No password: signs in with Telegram codes.'}
                </p>
                <form method="post" action="/admin/clients/${client.id}/password" style="display:flex; gap:8px; flex-wrap:wrap">
                  <input type="hidden" name="phone" value="${phone}" />
                  <input name="password" placeholder="New password, at least 8 characters" minlength="8" required />
                  <button>Set new password</button>
                </form>
                <p class="muted">
                  Only for someone who called from this number and forgot the password. They are signed out
                  everywhere; read the new password to them and ask them to change it in Account.
                </p>
              </div>`
      }`,
    flash,
  );
}

export function dispatchersPage(
  dispatchers: (Dispatcher & { createdAt: string })[],
  me: Dispatcher,
  flash?: string,
  done?: string,
): Html {
  return layout(
    'Dispatchers',
    html`<h1>Dispatchers</h1>
      ${done && DONE_MESSAGES[done] ? html`<p class="ok">${DONE_MESSAGES[done]}</p>` : ''}
      <p class="muted">
        Signed in as <b>${me.username}</b>. Everyone who dispatches gets their own login, so the order history shows
        who did what.
      </p>
      <table>
        <tr>
          <th>Name</th>
          <th class="hide-sm">Added</th>
          <th></th>
        </tr>
        ${dispatchers.map(
          (d) =>
            html`<tr>
              <td>${d.username}${d.id === me.id ? html` <span class="muted">(you)</span>` : ''}</td>
              <td class="hide-sm">${when(d.createdAt)}</td>
              <td>
                ${
                  d.id === me.id
                    ? ''
                    : html`<form
                        class="inline"
                        method="post"
                        action="/admin/dispatchers/${d.id}/remove"
                        onsubmit="return confirm('Remove this dispatcher? They are signed out at once.')"
                      >
                        <button class="danger">Remove</button>
                      </form>`
                }
              </td>
            </tr>`,
        )}
      </table>
      <div class="grid" style="margin-top:14px">
        <div class="card">
          <h2 style="margin-top:0">Add a dispatcher</h2>
          <form method="post" action="/admin/dispatchers" class="login" style="margin:0; max-width:none">
            <input name="username" placeholder="Login name, e.g. lilit" autocomplete="off" required />
            <input
              name="password"
              type="password"
              placeholder="Password, 10+ characters"
              autocomplete="new-password"
              minlength="10"
              required
            />
            <button>Add</button>
          </form>
        </div>
        <div class="card">
          <h2 style="margin-top:0">Change my password</h2>
          <form method="post" action="/admin/password" class="login" style="margin:0; max-width:none">
            <input name="current" type="password" placeholder="Current password" autocomplete="current-password" required />
            <input
              name="password"
              type="password"
              placeholder="New password, 10+ characters"
              autocomplete="new-password"
              minlength="10"
              required
            />
            <button>Change</button>
          </form>
        </div>
      </div>`,
    flash,
  );
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

/** Plain tables of the numbers for a window of Yerevan days (see computeStats). */
export function statsPage(s: Stats): Html {
  const row = (label: string, value: unknown) => html`<tr><td>${label}</td><td>${value}</td></tr>`;
  const assigned = s.assignedBy.auto + s.assignedBy.manual;
  return layout(
    'Stats',
    html`<h1>Stats</h1>
      <p>
        Last
        ${STATS_WINDOWS.map((d) => (d === s.days ? html`<b>${d} days</b> ` : html`<a href="/admin/stats?days=${d}">${d} days</a> `))}
        <span class="muted">(${s.from} to ${s.to}, Yerevan time; orders counted by when they were created)</span>
      </p>
      <table>
        ${row('Orders created', s.created)}
        ${row('Completed', s.completed)}
        ${row('Cancelled', html`${s.cancelled}${s.cancelRate === null ? '' : html` (${s.cancelRate}%)`}`)}
        ${row('Revenue of completed orders', formatAMD(s.revenue))}
        ${row('  of which platform fees', formatAMD(s.platformFees))}
        ${row('  of which cleaner shares', formatAMD(s.cleanerShares))}
        ${row('Paid in cash / by card', html`${s.payments.cash} / ${s.payments.card}`)}
        ${row('Refunds due / done', html`${s.refunds.due} / ${s.refunds.done}`)}
        ${row('Average client rating', s.averageRating === null ? '–' : html`${s.averageRating} (${s.ratings} rated)`)}
        ${row('Disputes opened / upheld', html`${s.disputes.opened} / ${s.disputes.upheld}`)}
      </table>
      <h2>Assignment</h2>
      <table>
        ${row('Minutes from created to assigned, median', s.assignMinutes ? s.assignMinutes.median : '–')}
        ${row('Minutes from created to assigned, 90th percentile', s.assignMinutes ? s.assignMinutes.p90 : '–')}
        ${row('Assigned by auto-dispatch', html`${s.assignedBy.auto} (${pct(s.assignedBy.auto, assigned)})`)}
        ${row('Assigned by hand', html`${s.assignedBy.manual} (${pct(s.assignedBy.manual, assigned)})`)}
        ${row('Needed a dispatcher (automatic search ended)', s.neededDispatcher)}
      </table>
      <h2>Orders per day</h2>
      <table>
        <tr><th>Day</th><th>Created</th></tr>
        ${s.perDay.map((d) => html`<tr><td>${d.date}</td><td>${d.created}</td></tr>`)}
      </table>
      <h2>Cleaners</h2>
      <p>${s.cleaners.active} active, ${s.cleaners.onDuty} on duty.</p>
      ${
        s.topCleaners.length === 0
          ? html`<p class="muted">No completed jobs.</p>`
          : html`<table>
              <tr><th>Cleaner</th><th>Completed</th><th>Reliability</th></tr>
              ${s.topCleaners.map(
                (c) => html`<tr><td><a href="/admin/cleaners/${c.id}">${c.name}</a></td><td>${c.completed}</td><td>${c.reliabilityScore}</td></tr>`,
              )}
            </table>`
      }`,
  );
}

const promoValue = (p: PromoRow) => (p.kind === 'percent' ? `${p.value}%` : formatAMD(p.value));

/** Promo codes with their uses, a form for a new one, and (for the chosen code) the orders that used it. */
export function promoPage(promos: PromoRow[], chosen: { promo: PromoRow; orders: PromoOrder[] } | null, flash?: string): Html {
  return layout(
    'Promo',
    html`<h1>Promo codes</h1>
      <p class="muted">
        The discount is taken off the order total, so the client pays (and the cleaner collects) the lower amount. We
        pay the discount. A use comes back when the order is cancelled before a cleaner is assigned. Dates are Yerevan.
      </p>
      <table>
        <tr>
          <th>Code</th>
          <th>Discount</th>
          <th class="hide-sm">Valid</th>
          <th>Uses</th>
          <th class="hide-sm">Per client</th>
          <th class="hide-sm">Note</th>
          <th></th>
        </tr>
        ${promos.map(
          (p) =>
            html`<tr>
              <td><a href="/admin/promo?id=${p.id}"><b>${p.code}</b></a>${p.first_order_only ? html` <span class="muted">first order</span>` : ''}</td>
              <td>${promoValue(p)}</td>
              <td class="hide-sm">${p.starts_on ?? '…'} to ${p.ends_on ?? '…'}</td>
              <td>${p.uses}${p.max_uses === null ? '' : ` / ${p.max_uses}`}</td>
              <td class="hide-sm">${p.max_per_client}</td>
              <td class="hide-sm">${p.note}</td>
              <td>
                <form class="inline" method="post" action="/admin/promo/${p.id}/${p.active ? 'off' : 'on'}">
                  <button class="${p.active ? 'danger' : 'secondary'}">${p.active ? 'Turn off' : 'Turn on'}</button>
                </form>
              </td>
            </tr>`,
        )}
      </table>
      ${
        chosen
          ? html`<h2>Orders with ${chosen.promo.code}</h2>
              <table>
                ${chosen.orders.map(
                  (o) =>
                    html`<tr>
                      <td><a href="/admin/orders/${o.id}">#${o.id}</a></td>
                      <td>${o.clientPhone}</td>
                      <td>${statusPill(o.status as OrderStatus)}</td>
                      <td>${formatAMD(o.total)} <span class="muted">(-${formatAMD(o.discount)})</span></td>
                      <td>${o.used ? '' : html`<span class="muted">use given back</span>`}</td>
                    </tr>`,
                )}
              </table>
              ${chosen.orders.length ? '' : html`<p class="muted">No orders yet.</p>`}`
          : ''
      }
      <div class="card" style="margin-top:14px">
        <h2 style="margin-top:0">New code</h2>
        <form method="post" action="/admin/promo" class="login" style="margin:0; max-width:none">
          <input name="code" placeholder="Code, 3-20 letters or numbers" pattern="[A-Za-z0-9]{3,20}" autocomplete="off" required />
          <select name="kind">
            <option value="percent">Percent (1-50)</option>
            <option value="fixed">Fixed amount (AMD)</option>
          </select>
          <input name="value" type="number" min="1" placeholder="Value" required />
          <label>From <input name="startsOn" type="date" /></label>
          <label>To <input name="endsOn" type="date" /></label>
          <input name="maxUses" type="number" min="1" placeholder="Max total uses (empty: unlimited)" />
          <input name="maxPerClient" type="number" min="1" value="1" placeholder="Max uses per client" />
          <label><input name="firstOrderOnly" type="checkbox" value="1" /> First order only</label>
          <input name="note" maxlength="200" placeholder="Note" />
          <button>Add</button>
        </form>
      </div>`,
    flash,
  );
}
