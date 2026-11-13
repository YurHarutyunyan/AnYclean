// Alerts to the owner's phone, by Telegram: a cleaner applied, an order needs a dispatcher, a dispute was opened, a
// payout was requested. A plain text message through the Bot API (ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID);
// without them an alert is only logged in one line. An alert never breaks the request that caused it, and carries no
// personal data beyond a first name, a district and the end of a phone number (3 numerals). Setup: docs/owner-alerts.md.
import { DISTRICT_NAMES, type District } from '../../../shared/districts';
import type { DB } from '../db';

export type AlertTransport = { send: (text: string) => Promise<void> };

/** Telegram gets this long to answer. */
export const ALERT_TIMEOUT_MS = 10_000;
/** At most this many messages go out per minute; the last slot of the minute is the "too many alerts" notice. */
export const ALERTS_PER_MINUTE = 20;

/** The error says only what failed: the token (part of the URL) is never put in a message or a log line. */
export function telegramAlertTransport(
  token: string,
  chatId: string,
  {
    fetch: doFetch = globalThis.fetch,
    timeoutMs = ALERT_TIMEOUT_MS,
  }: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): AlertTransport {
  return {
    send: async (text) => {
      const res = await doFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        signal: AbortSignal.timeout(timeoutMs),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      }).catch(() => null);
      if (!res?.ok) throw new Error(`Telegram alert failed: ${res ? res.status : 'no response'}`);
    },
  };
}

type State = {
  transport: AlertTransport | null;
  /** The panel's address, for links in the messages. */
  panelUrl: string;
  sentAt: number[];
  pending: Set<Promise<void>>;
};
const states = new WeakMap<DB, State>();

/** Turns alerts on for this database (null: only logged). Called when the app starts. */
export function setOwnerAlerts(db: DB, transport: AlertTransport | null, publicUrl = '') {
  states.set(db, { transport, panelUrl: `${publicUrl.replace(/\/$/, '')}/admin`, sentAt: [], pending: new Set() });
}

/** Resolves when the alerts in flight are done (tests). */
export async function ownerAlertsIdle(db: DB) {
  const state = states.get(db);
  while (state?.pending.size) await Promise.all([...state.pending]);
}

/** Sends one alert. Never throws and never waits for the network. */
export function alertOwner(db: DB, text: string, now = Date.now()) {
  const state = states.get(db);
  if (!state) return;
  if (!state.transport) {
    console.log(`Owner alert (Telegram not set up): ${text.split('\n')[0]}`);
    return;
  }
  state.sentAt = state.sentAt.filter((t) => now - t < 60_000);
  let message = text;
  if (state.sentAt.length >= ALERTS_PER_MINUTE - 1) {
    // Over the cap: one notice for the minute, then silence until it has passed.
    if (state.sentAt.length >= ALERTS_PER_MINUTE) return;
    message = `Too many alerts in a minute, some are held back. Check the panel: ${state.panelUrl}`;
  }
  state.sentAt.push(now);
  const job = state.transport
    .send(message)
    .catch((err) => console.error('Owner alert failed:', err instanceof Error ? err.message : 'unknown error'))
    .finally(() => state.pending.delete(job));
  state.pending.add(job);
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || '?';
const phoneEnd = (phone: string) => `...${phone.replace(/\D/g, '').slice(-3)}`;

/** Builds the text and sends it; building may read the database, and that must never break the caller. */
function safely(db: DB, build: (panel: string) => string | null) {
  const state = states.get(db);
  if (!state) return;
  try {
    const text = build(state.panelUrl);
    if (text) alertOwner(db, text);
  } catch (err) {
    console.error('Owner alert failed:', err instanceof Error ? err.message : 'unknown error');
  }
}

/** A cleaner application was submitted. */
export function alertApplicationSubmitted(db: DB, cleanerId: number) {
  safely(db, (panel) => {
    const c = db.prepare('SELECT name, phone, districts FROM cleaners WHERE id = ?').get(cleanerId) as
      | { name: string; phone: string; districts: string }
      | undefined;
    if (!c) return null;
    const first = (JSON.parse(c.districts) as District[])[0];
    const waiting = (
      db.prepare("SELECT COUNT(*) AS n FROM cleaners WHERE status = 'pending' AND submitted_at IS NOT NULL").get() as {
        n: number;
      }
    ).n;
    const area = first ? DISTRICT_NAMES[first].en : 'no area';
    return `New cleaner application: ${firstName(c.name)}, ${area}, phone ends ${phoneEnd(c.phone)}, ${waiting} waiting.\n${panel}/cleaners`;
  });
}

/** An order has nobody to do it and needs a dispatcher: the search ran out of cleaners, or the cleaner cancelled. */
export function alertOrderNeedsDispatcher(db: DB, orderId: number, reason: 'no_cleaner' | 'cleaner_cancelled') {
  const why = reason === 'no_cleaner' ? 'no cleaner is available' : 'the cleaner cancelled';
  safely(db, (panel) => `Order #${orderId} needs a dispatcher: ${why}.\n${panel}/orders/${orderId}`);
}

/** A client opened a dispute about a finished job. */
export function alertDisputeOpened(db: DB, orderId: number) {
  safely(db, (panel) => `Dispute opened on order #${orderId}.\n${panel}/disputes`);
}

/** A cleaner asked for her balance to be paid out. */
export function alertPayoutRequested(db: DB, cleanerId: number, amount: number) {
  safely(db, (panel) => {
    const c = db.prepare('SELECT name, phone FROM cleaners WHERE id = ?').get(cleanerId) as
      | { name: string; phone: string }
      | undefined;
    if (!c) return null;
    const sum = amount.toLocaleString('en-US').replace(/,/g, ' ');
    return `Payout requested: ${sum} AMD by ${firstName(c.name)}, phone ends ${phoneEnd(c.phone)}.\n${panel}/payouts`;
  });
}

/** An earlier payment of an order went through after a newer one paid it: the client paid twice, one is to be refunded. */
export function alertExtraPayment(db: DB, orderId: number, paymentId: string) {
  safely(db, (panel) => `Order #${orderId} was paid twice: refund the earlier payment ${paymentId}.\n${panel}/orders/${orderId}`);
}
