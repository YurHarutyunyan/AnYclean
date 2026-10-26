// Server-rendered pages for the dispatcher panel. `html` escapes every interpolated value.
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

import { DISTRICT_NAMES, DISTRICTS, type District, type Location } from '../../../shared/districts';
import { formatAMD } from '../../../shared/pricing';
import { FREE_CANCEL_HOURS } from '../../../shared/policy';
import {
  ALLOWED_TRANSITIONS,
  type Cleaner,
  type OrderEvent,
  type OrderStatus,
  type OrderSummary,
} from '../../../shared/types';
import type { CleanerOption, CleanerProfile, DispatchOrder, LateChange, WeekSchedule } from '../services/orders';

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

const paymentLabel = (o: { paymentMethod: string; paymentStatus: string; status: OrderStatus }) => {
  if (o.paymentMethod === 'cash') return 'Cash to the cleaner';
  if (o.paymentStatus === 'refund_due') return html`<b class="busy">Paid by card: refund needed</b>`;
  if (o.paymentStatus === 'paid') return 'Paid by card';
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

/** One line of the order's history: the status, and what the client or a repeat did. */
const eventLabel = (e: OrderEvent) => {
  if (e.kind === 'rescheduled') {
    const result = e.status === 'assigned' ? 'cleaner kept, asked to confirm again' : 'needs a cleaner again';
    return `Moved by the client from ${when(e.detail)}: ${result}`;
  }
  if (e.kind === 'late_cancel') return `Cancelled by the client less than ${FREE_CANCEL_HOURS} h before`;
  if (e.kind === 'repeat') return 'Created by a repeat booking';
  if (e.kind === 'repeat_no_capacity') return 'Created by a repeat booking: no cleaner was free at that time';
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
.busy { color:var(--warn); font-size:13px; }
.ok { color:var(--ok); font-size:13px; }
.photos { display:flex; flex-wrap:wrap; gap:8px; }
.photos img { width:110px; height:110px; object-fit:cover; border-radius:8px; border:1px solid var(--line); }
.flash { padding:10px 14px; border-radius:8px; background:var(--warn-bg); color:var(--warn); margin-bottom:14px; }
.checks { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:6px; }
.dayrow { display:flex; gap:8px; align-items:center; padding:4px 0; }
.dayrow label { width:70px; }
@media (max-width:700px) { .hide-sm { display:none; } th, td { padding:8px 6px; } }
</style>`);

export function layout(title: string, body: Html, flash?: string): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} · Havaqarar dispatch</title>
        ${STYLE}
      </head>
      <body>
        <header>
          <b>Havaqarar dispatch</b>
          <a href="/admin">Orders</a>
          <a href="/admin/cleaners">Cleaners</a>
        </header>
        <main>${flash ? html`<div class="flash">${flash}</div>` : ''}${body}</main>
      </body>
    </html>`;
}

const statusPill = (s: OrderStatus) => html`<span class="pill ${s}">${STATUS_LABELS[s]}</span>`;

type OrderRow = OrderSummary & {
  clientName: string;
  clientPhone: string;
  cleanerName: string | null;
  confirmation: string | null;
  paymentStatus: string;
  lateChange: LateChange | null;
  repeatId: number | null;
  repeatNoCapacity: boolean;
};

export function ordersPage(orders: OrderRow[], filter: 'open' | 'all'): Html {
  const tab = (f: string, label: string) =>
    html`<a class="${filter === f ? 'on' : ''}" href="/admin?show=${f}">${label}</a>`;
  return layout(
    'Orders',
    html`<h1>Orders</h1>
      <div class="tabs">${tab('open', 'Open')}${tab('all', 'All')}</div>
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
                      ${o.lateChange === 'cancelled' ? html`<div class="busy">Late cancellation</div>` : ''}
                      ${o.lateChange === 'moved' ? html`<div class="busy">Moved late</div>` : ''}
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

export function orderPage(o: DispatchOrder, options: CleanerOption[], flash?: string): Html {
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
            <dd>${o.address}${o.district ? html` <span class="muted">· ${districtName(o.district)}</span>` : ''}</dd>
            <dt>Map</dt>
            <dd>
              ${o.location ? html`<a href="${yandexMapsUrl(o.location)}" target="_blank" rel="noopener">Open the pin in Yandex Maps</a>` : html`<span class="muted">no pin</span>`}
            </dd>
            <dt>Home</dt>
            <dd>${SIZE_LABELS[o.apartmentSize] ?? o.apartmentSize}, ${o.hours} h${extras ? `, ${extras}` : ''}</dd>
            <dt>Total</dt>
            <dd>
              ${formatAMD(o.total)}${o.weekendSurcharge ? html` <span class="muted">(incl. weekend ${formatAMD(o.weekendSurcharge)})</span>` : ''}
            </dd>
            <dt>Payment</dt>
            <dd>${paymentLabel(o)}</dd>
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
            <dd>${o.clientName} · <a href="tel:${o.clientPhone}">${o.clientPhone}</a></dd>
            <dt>Cleaner</dt>
            <dd>
              ${o.cleaner ? html`${o.cleaner.name} · <a href="tel:${o.cleaner.phone}">${o.cleaner.phone}</a>` : html`<span class="muted">not assigned</span>`}
            </dd>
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
          ${o.events.map((e) => html`<div>${eventLabel(e)} <span class="muted">· ${when(e.at)}</span></div>`)}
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
                            ${c.inDistrict && c.fitsHours ? html`<div class="ok">Works in this district at this time</div>` : ''}
                          </div>
                          ${
                            o.cleaner?.id === c.id
                              ? html`<span class="muted">current</span>`
                              : html`<form method="post" action="/admin/orders/${o.id}/assign">
                                  <input type="hidden" name="cleanerId" value="${c.id}" />
                                  <button
                                    class="${c.conflicts.length || c.inDistrict === false || c.fitsHours === false ? 'secondary' : ''}"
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

export function cleanersPage(cleaners: CleanerProfile[], flash?: string): Html {
  return layout(
    'Cleaners',
    html`<h1>Cleaners</h1>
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
                      >${c.active ? '' : html` <span class="muted">(inactive)</span>`}
                    </td>
                    <td><a href="tel:${c.phone}">${c.phone}</a></td>
                    <td class="hide-sm">
                      ${c.districts.map(districtName).join(', ') || html`<span class="muted">all</span>`}
                    </td>
                    <td class="hide-sm">${scheduleSummary(c.schedule)}</td>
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

export function cleanerPage(c: CleanerProfile, flash?: string): Html {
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
      <form method="post" action="/admin/cleaners/${c.id}">
        <div class="card" style="display:flex; gap:8px; flex-wrap:wrap">
          <input name="name" value="${c.name}" required />
          <input name="phone" value="${c.phone}" required />
        </div>
        <div class="card">
          <h2 style="margin-top:0">Districts</h2>
          <p class="muted">Leave all unticked if she works anywhere in Yerevan.</p>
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
        <div class="card">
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
        </div>
        <button>Save</button>
      </form>`,
    flash,
  );
}
