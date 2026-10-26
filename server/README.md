# Havaqarar API

Node + Hono + SQLite. The app talks to it via `EXPO_PUBLIC_API_URL` (see the root `.env`).

```bash
npm install
npm run seed       # adds 3 sample cleaners
npm run dev        # http://0.0.0.0:3000, restarts on change, TEST MODE: sign-in codes shown in the app, panel password: admin
npm run dev:telegram    # same, but reads server/.env and sends real codes through Telegram
npm test
```

## Sign-in

Customers sign in with their phone number: the server sends a 6-digit code through the
[Telegram Gateway API](https://core.telegram.org/gateway) and the app verifies it. A new number is also asked for a name.
Codes last 5 minutes, can be resent after 60 s (at most 5 per hour and 10 per 24 hours) and lock after 5 wrong attempts.
One client address can request at most 30 codes an hour (each one is a paid Telegram message).
Sessions end 180 days after sign-in. The database stores only a SHA-256 hash of each session token.
A client can have at most 5 open orders (not done or cancelled) and 30 photos per order.

| Variable | Meaning |
| --- | --- |
| `TELEGRAM_GATEWAY_TOKEN` | Token from gateway.telegram.org. Without it codes are only printed in the server log. |
| `SHOW_CODES=1` | Test mode: also return the code to the app (ignored when a Telegram token is set). |
| `TRUST_PROXY=1` | Behind a reverse proxy or tunnel: take the client address from `X-Forwarded-For` (for the per-address limit). |

## Deleting an account and the legal pages

`DELETE /auth/account` (signed in) deletes the client's sessions, sign-in codes, photos (rows and files) and the
user row. Orders stay for accounting, moved to one placeholder user (phone `deleted`, name "Deleted account", never
able to sign in) with the address, map pin, notes, rating comment and payment return addresses removed. Orders still
waiting for a cleaner are cancelled first (a card payment already taken becomes `refund_due`). While a cleaner is
assigned, on the way or cleaning, the answer is `409 active_order`.

The privacy policy and terms are at `/legal/privacy` and `/legal/terms` (`?lang=hy|ru|en`, Armenian by default),
written in `src/legal/`. They are drafts for a lawyer to review; `[placeholders]` are highlighted on the page.

## Dispatching

The dispatcher panel is at http://localhost:3000/admin. It lists open orders soonest first,
suggests cleaners (free ones first, then by rating, warning about overlapping jobs), assigns them,
moves orders through the statuses, and manages cleaners. It is on only when `ADMIN_PASSWORD` is set;
`npm run dev` sets it to `admin`. In production use a long password and HTTPS.

- **Logins.** Each dispatcher has their own login (Dispatchers page: add, remove, change your password; passwords
  are scrypt hashes, at least 10 characters). While no dispatcher exists, `ADMIN_PASSWORD` is the password of the
  login `admin`; once one exists, changing the variable changes nothing. Sessions are an HttpOnly, SameSite=Strict
  cookie for `/admin` (Secure when the request came over HTTPS: directly, through the proxy with `TRUST_PROXY=1`
  and `X-Forwarded-Proto`, or at the https `PUBLIC_URL`), last 7 days and end at logout, on removal or when the
  password changes. Posts from other sites are refused (Origin / Sec-Fetch-Site check). After 10 wrong passwords
  an address must wait 15 minutes. The order history shows which dispatcher made each assignment and status change.
- **Orders.** Search by address or phone (client's or cleaner's, typed any way) and filter by status, job date
  (Yerevan days), district and cleaner. **Today** shows each cleaner's jobs for a day in time order with address,
  map link and phones, plus that day's orders still without a cleaner.
- **Refunds.** Cancelled card orders that were paid (`refund_due`). After sending the money back through the payment
  provider, "Mark refunded" sets the payment to `refunded` (who and when are kept); the app tells the client.
- **Cash.** Done cash orders whose money the cleaner still holds, per cleaner; "Cash received from cleaner" records
  who received it and when.
- **Earnings.** Per cleaner for a period (by the job's date): done jobs, their order totals and the cleaner's share,
  `CLEANER_SHARE_PERCENT` of the total (default 50).

The CLI does most of it from a terminal (status changes made here are recorded without a dispatcher name):

```bash
npm run dispatch -- orders                     # all orders
npm run dispatch -- cleaners
npm run dispatch -- add-cleaner "Name" +37491000000
npm run dispatch -- assign <orderId> <cleanerId>
npm run dispatch -- status <orderId> on_the_way|in_progress|done|cancelled
npm run dispatch -- set-password <login> <password>   # reset a forgotten panel password (adds the login if new)
```

## Cleaners: districts, hours, reminders

Each cleaner has the districts she works in and her weekly hours (cleaner page in the panel). Suggestions put
free cleaners first, then those working in the order's district at that time, then by rating.

From 19:00 Yerevan time the server texts each cleaner about tomorrow's assigned jobs (address, district, job,
map link) and asks her to reply 1 (confirm) or 2 (can't come). A job today starting within 18 hours, or an
"as soon as possible" one, that she hasn't been told about (assigned late, or the server was down at 19:00) is
texted at the next check, every 5 minutes. Until an SMS provider is connected the messages are
printed in the server log, and the dispatcher marks the answer in the panel. The provider's incoming-message
webhook is `POST /sms/inbound?secret=$SMS_WEBHOOK_SECRET` with `{ from, text }`.

## Free time slots

The order form asks `GET /slots?date=YYYY-MM-DD&size=2&deep=1&windows=0&district=kentron` (signed in; `size`
defaults to the shortest job, no `district` means any cleaner) and gets `{ date, hours, slots: [{ time, available }] }`.
All times are Yerevan time (UTC+4, no daylight saving), whatever the phone's or the server's time zone.
A start time is free when it is at least 2 hours after the current hour and an active cleaner can do the whole
job: she works in that district (no districts set = everywhere), works those hours that weekday (no hours set =
always) and has no overlapping assigned job. An order still waiting for a cleaner holds one such cleaner.
Creating a scheduled order for a time without a free cleaner fails with `409 slot_unavailable`;
"as soon as possible" is always accepted.

**While there are no cleaners in the database at all, every slot is open** and nothing is refused, so the app
works before the owner adds cleaners. Once any cleaner exists (even an inactive one), the rules above apply.

## Payments

`PAYMENTS=test` (on in `npm run dev`) enables card payment with a test page that charges nothing. A real provider
implements `PaymentProvider` in `src/services/payments.ts` (create a payment page, report a status). `create` gets
`returnBase` (`PUBLIC_URL/payments/return`) and must send the client back to `returnBase/<paymentId>`; the server
checks the status there and redirects to the app link the app asked for. Notices go to `/payments/notify`.
Asking to pay again while the provider still reports the payment as pending reopens the same page.
If a paid order is cancelled (or the money arrives after cancelling) the payment becomes `refund_due` and the
panel shows "refund needed".

| Variable | Meaning |
| --- | --- |
| `PUBLIC_URL` | This server's public address (default `http://localhost:PORT`). |
| `APP_WEB_ORIGINS` | Comma-separated web addresses of the app, e.g. `https://havaqarar.am,http://192.168.15.81:8081`. Their pages may be the return page after paying, besides app links and localhost. |

Data lives in `data/havaqarar.db` and photos in `uploads/` (both git-ignored; `DB_FILE` and `UPLOAD_DIR` move them).

## Production

`deploy/` has the Docker setup (API, Caddy for HTTPS, Litestream backups) and `deploy/DEPLOY.md` the steps.
With `NODE_ENV=production` (set in the image) the server refuses to start unless `ADMIN_PASSWORD` has at least
16 characters. It prints a loud warning when `SHOW_CODES=1` is used with a public `PUBLIC_URL`.
