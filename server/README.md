# AnYclean API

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
Customers without Telegram sign up with just a name and a password. "Create an account" is
`POST /auth/password/register` with `{name, password}` (the app also asks to repeat the password and checks it
matches). The NAME is the login: 2-40 characters, letters of any script, digits, space, dot, dash and underscore
(spaces trimmed and collapsed, NFC); it is unique case-insensitively and Unicode-aware (`users.username` as written,
`users.username_key` NFC lower-cased with a unique index); a taken one answers `409 name_taken`, a bad one
`400 invalid_name`. The account has no phone and no email. "Sign in with password" is `POST /auth/password/login` with
`{login, password}`: a login with an `@` is an email, otherwise a name (the old `{email, password}` body still works).
Errors: `no_account`, `wrong_password`, `password_not_set` (Telegram-only account). Older app builds still register with
`{name, email, phone, password}` (`email_taken`, `phone_taken`; their name is only a display name, no login name).
Accounts that came through the Telegram code have no login name until they choose one (`POST /auth/username`
`{name}`, also for changing it; Profile > password section). Existing password users keep their email logins.

**Phone when ordering.** `users.phone` and `email` are nullable (migration rebuilds the `users` table with foreign keys
off, checked with `foreign_key_check`). The phone is asked on the order form and sent inside `POST /orders` as `phone`
(chosen over a separate `PUT /me/phone` so a failed order never leaves a half-saved account and the 409 refuses the
order itself). It is required unless the account already has a phone (`400 phone_required`; `400 invalid_phone`). It
is a contact number only, not verified. If it belongs to another account the answer is `409 phone_taken` and no order is
created (the owner signs in with the Telegram code for that number). An account with no phone, or a password sign-up
(`phone_verified = 0`), takes the number as its phone; an account that signed in with a Telegram code keeps its own
phone (that is how it signs in) and the given number is kept only on the order (`orders.contact_phone`). Panel, SMS
and cleaner views show `COALESCE(orders.contact_phone, users.phone)` and cope with none ("no phone"); applying as a
cleaner needs a phone (`phone_required`). A password-only account taken over by a Telegram code also loses its login
name, so the name is free again. The panel Clients page finds an account by phone, email or login name.
The Telegram-code takeover of unverified password accounts stays as before. Wrong passwords are limited as below; the
per-login limit counts the email or name typed (an unknown name counts the same as a known one). Passwords are
at least 8 and at most 128 characters.
A signed-in client sets or changes the
password (and the email, if none yet; an account with a login name needs no email) in Account (`POST /auth/password`, at least 8 characters, scrypt hash); their
other sessions end. Wrong passwords are limited to 10 an hour per login (email or name) and 30 an hour (with sign-ups) per client
address, in memory. Guesses are counted before the slow password check (and given back on success), so a burst sent
at once cannot beat the limit, and a login with no account counts the same as one with an account. Per-address
limits (codes, passwords, resets and the panel login) count an IPv6 address by its /64 prefix as one client, since a
home connection owns the whole /64; IPv4-mapped addresses count as plain IPv4. Calls to Telegram, Resend and Expo give
up after 10-15 s (a Telegram failure answers `502 code_send_failed`), so a stuck provider cannot hold a phone's sign-in.
The request log hides the SMS webhook secret and the signature of photo addresses (`sig=`).

**Forgot password.** `POST /auth/password/forgot` emails a 6-digit code (valid 15 minutes, one a minute, five an hour
per email, 5 wrong tries) to an email that has a password; the answer is the same for any valid email, and sends and
limits are silent too, so nobody can find out who has an account. `POST /auth/password/reset` with the code sets a new
password, ends every session and signs in. Mail goes through Resend's HTTP API: set `RESEND_API_KEY` and `EMAIL_FROM`
(an address on a domain verified in Resend); without them the code is printed in the log (and shown in the app in test
mode). Accounts with only Telegram codes, or made by name without an email, can't reset: they sign in with a Telegram code (the app says so on the Forgot password screen).
Sessions end 180 days after sign-in. The database stores only a SHA-256 hash of each session token.
A client can have at most 5 open orders (not done or cancelled) and 30 photos per order.

**Idempotent order creation.** `POST /orders` with an `Idempotency-Key` header (at most 200 characters; the app sends
one per booking attempt) is remembered per user for 24 hours (`order_idempotency`, cleaned by the daily job). A repeat
with the same key from the same user returns the order made the first time, `201` and the same body, and creates
nothing, even when the body differs (the key, not the body, identifies the attempt; the repeat is answered before any
validation, since its time slot is now taken by that very order). Another user's identical key is independent. After
24 hours the key can be used again for a new order. Without the header every request creates an order.

**Paging the order list.** `GET /orders` still returns every order as a JSON array, newest first. Two optional query
parameters make it a page: `limit` (1 to 100) and `before` (an order id: only older orders, ids grow with creation time,
so it is the `created_at`/`id` cursor). With `limit` the response carries `X-Has-More: 1` or `0` (exposed to the web app
through CORS); the body stays a plain array so old app builds are unaffected. Bad values give `400 invalid_input`. How
the app can adopt it: request `/orders?limit=20`, show the array, and while `X-Has-More` is `1` request
`/orders?limit=20&before=<id of the last order shown>` for the next page (infinite scroll or a "Show older" button);
refresh the first page for pull-to-refresh and merge by id.

| Variable | Meaning |
| --- | --- |
| `TELEGRAM_GATEWAY_TOKEN` | Token from gateway.telegram.org. Without it codes are only printed in the server log. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend API key and a verified sender address, e.g. `AnYclean <no-reply@havaqarar.am>`. Without them password reset codes are only printed in the server log. |
| `YANDEX_ROUTING_API_KEY` | Yandex Distance Matrix key for the arrival time (see below, `docs/yandex-routing.md`). Optional: without it the client sees the straight-line estimate. |
| `SHOW_CODES=1` | Test mode: also return the code to the app (ignored when a Telegram token is set). |
| `TRUST_PROXY=1` | Behind a reverse proxy or tunnel: take the client address from `X-Forwarded-For` (for the per-address limit). |

## Deleting an account and the legal pages

`DELETE /auth/account` (signed in) deletes the client's sessions, sign-in codes, photos (rows and files) and the
user row. Orders stay for accounting, moved to one placeholder user (phone `deleted`, name "Deleted account", never
able to sign in) with the address, map pin, notes, rating comment and payment return addresses removed. Orders still
waiting for a cleaner are cancelled first (a card payment already taken becomes `refund_due`). While a cleaner is
assigned, on the way or cleaning, the answer is `409 active_order`. For an approved cleaner's account, her assigned
jobs go back to automatic dispatch without her (the clients are told, the history says she can't come), her cleaner
record is kept and switched off, and while one of her jobs is on the way or in progress the answer is
`409 active_job`.

The privacy policy and terms are at `/legal/privacy` and `/legal/terms` (`?lang=hy|ru|en`, Armenian by default),
written in `src/legal/`. They are drafts for a lawyer to review; `[placeholders]` are highlighted on the page.

## Support page

`/support` (`?lang=hy|ru|en`, `src/legal/support.ts`) is the Support URL for the app stores, linked from the app's
Account screen and the legal pages. It explains how to get help and shows the contact details from `SUPPORT_EMAIL`,
`SUPPORT_PHONE` and `SUPPORT_HOURS` (set at least an email or a phone before submitting to the stores).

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
  An order that is on the way or in progress can be cancelled by the dispatcher (a no-show, a mis-tap; a paid card
  order becomes `refund_due`), and an "on the way" can be taken back to assigned ("Back to assigned": the cleaner
  stays, the client is told by push that she hasn't left yet). The client still cancels only while searching or assigned. A card order that
  isn't paid can't be assigned or marked done (`card_unpaid`, 409; the panel says so).
- **Refunds.** Cancelled card orders that were paid (`refund_due`). After sending the money back through the payment
  provider, "Mark refunded" sets the payment to `refunded` (who and when are kept); the app tells the client.
- **Cash.** Cleaners with a negative balance (they owe us the fee on cash orders, see "Earnings, fee and payouts"),
  with a "Record cash handover" form; the last handovers, and the earlier per-order receipts of the old rule (the
  cleaner handed over each order's cash; `orders.cash_received_*` stay readable, nothing writes them any more).
- **Payouts.** The nav link shows how many requests wait. Each shows the cleaner, the amount and the account (masked
  and in full: dispatchers only); "Mark paid" needs the bank reference, "Reject" a reason.
- **Earnings.** Per cleaner for a period (by the job's date): done jobs, gross (order totals), our fee (20%) and the
  cleaner's net. Only jobs the client confirmed count (see "Quality loop");
  jobs waiting for the client and disputed ones have their own columns.
- **Disputes.** The nav link shows how many reports wait. The order page has a "Result" card: the client's text and photos
  beside the cleaner's before/after photos, and the buttons "Cleaner was right", "Partial" and "Client was right" with a
  note for the client (and, for "Partial", an adjustment kept as text only).

The CLI does most of it from a terminal (status changes made here are recorded without a dispatcher name):

```bash
npm run dispatch -- orders                     # all orders
npm run dispatch -- cleaners
npm run dispatch -- add-cleaner "Name" +37491000000
npm run dispatch -- assign <orderId> <cleanerId>
npm run dispatch -- status <orderId> on_the_way|in_progress|done|cancelled
npm run dispatch -- set-password <login>              # reset a forgotten panel password (adds the login if new); asks for it, or reads stdin
```

**Stats page.** `/admin/stats?days=7|30|90` (default 30; any other value falls back to 30) shows plain tables for
the last N Yerevan days, today included, counted from the orders created in that window: created, completed,
cancelled (and the cancel rate), orders per day for the last 14 days, minutes from created to first assigned (median and
90th percentile, from `order_events`), assigned by auto-dispatch (`offer_accepted` event) or by hand, orders whose
automatic search ended (`dispatch_ended`), the average rating, disputes opened and upheld, the cash/card split,
revenue of completed orders (split into platform fees and cleaner shares), refunds due and done, active and on-duty cleaners, and the top 5 cleaners by completed jobs
with their reliability score. The SQL is `computeStats(db, now, days)` in `src/services/stats.ts`; it adds no migration.

**Clients page.** `/admin/clients?phone=…` finds a client account by phone (orders, whether it has a password,
whether the phone was ever proved with a code) and lets a dispatcher set a new password for someone who called
from that number and forgot theirs (at least 8 characters; every session of the account ends).

## Cleaners: districts, hours, reminders

Each cleaner has the districts she works in and her weekly hours (cleaner page in the panel). Suggestions put
free cleaners first, then those working in the order's district at that time, then by rating.

**Cleaners in the app.** Any signed-in user can apply under Account → "Work as a cleaner" (`POST /cleaner/apply`
with the areas they work in, at least one, and a few words about themselves). Areas are Yerevan's 12 districts and
the 10 provinces (`shared/districts.ts`; the code calls both "district"). An order outside Yerevan gets its province
from the map's address lookup. `POST /cleaner/apply` saves a draft (`pending`, `submitted: false`): she can upload
photos and change her details, but the panel does not show her. The application is sent with `POST /cleaner/submit`,
refused with `selfie_required` / `id_required` until the selfie and the ID front are stored. Then it waits at the top
of the panel's Cleaners page, where a dispatcher approves (active, on duty) or rejects it (a draft can't be decided:
`not_pending`); a draft untouched for 14 days is deleted with its photos by the daily photo cleanup; a rejected person can apply again, and deleting the account
removes an application not taken up. Pending and approved cleaners change their areas (`PUT /cleaner/districts`)
and add the dated times they are free (`POST /cleaner/periods` with `{ days: [{ date, ranges: [{ from, to }], replace? }] }`:
each Yerevan date, today to 30 days ahead, has its own whole-hour ranges, up to 6 per day; the older
`{ dates, from, to }` (the same hours on every date) still works. Everything is checked before anything is saved:
`invalid_period` (date, hours, empty or duplicate day), `period_over` (today's hours already past),
`periods_overlap` (two ranges of one day overlap; touching is fine). A range that overlaps or touches one she
already has joins it; `replace: true` on a day swaps that day's periods for the new ranges, which is how the app
edits a day; `DELETE /cleaner/periods/:id`).
**A cleaner with the app is booked only inside her free periods**; cleaners added in the panel keep their weekly
hours. Approved cleaners have an "On duty" switch (`PUT /cleaner/duty`): off duty, they are not counted for new
bookings and the panel's suggestions mark them, while jobs already assigned stay theirs. The panel's
Activate/Deactivate stays the office's own switch.

**Verification.** While pending (draft or submitted), the applicant sends photos from the camera (`PUT /cleaner/documents/:kind`,
multipart `photo`; kinds `selfie`, `id_front`, `id_back` (optional: a passport has one page), `kit`; sending a
kind again replaces it) and ticks her kit (`PUT /cleaner/kit`, items in `shared/kit.ts`). The photos live in the
same private photo storage as order photos (the daily cleanup and the bucket copy know them) and the panel shows
them at `/admin/cleaners/:id/documents/:kind`. Approve is refused (`verification_incomplete`) until the selfie,
ID front and kit photo are in; the dispatcher compares the selfie with the ID. Who decided and when is kept
(`decided_by`, `decided_at`). Photos are kept while she works with us; rejecting the application or deleting
the account deletes them.

**Draft reminders.** The scheduler (each run, daytime only: 9:00 to 21:00 in Yerevan) pushes a draft applicant who hasn't
submitted: 2 hours, 2 days and 7 days after she applied, three at most (`cleaners.draft_reminders`,
`draft_reminded_at`; two are never closer than 12 h, and applying again starts the count over), in her app language:
"You are N steps from starting to earn with AnYclean. Finish your application." N counts the five steps of
`shared/applicationSteps.ts` she has left (areas, home pin, selfie, ID, submit). Nothing after she submits or after the
draft is 14 days old (it is deleted then).

The app takes the selfie with a guided face check on the phone (look at the camera, eyes visible, turn left, right,
up, down; `docs/face-capture.md`). The selfie upload may carry extra multipart fields saying how it was taken:
`guided=1` with `steps` (comma-separated, all of `face,clear,left,right,up,down,photo` or it does not count), or
`note` = `cannot` (she asked for the plain photo) / `unavailable` (no face detector in her build: Expo Go, web).
They are stored per photo (`cleaner_documents.guided`, `guided_steps`, `guided_note`; `shared/guided.ts`) and the
panel's application view shows "Guided face check passed" or "Plain photo, not guided (why)". Builds that send no
fields count as plain photos ("older app"). **This is a hint for the dispatcher, not security**: the app says it, and
any client can send the same fields. The dispatcher still compares the face with the ID.

**Her jobs.** An approved cleaner sees her jobs in the app (`GET /cleaner/jobs`: open ones soonest first, then
those finished in the last 3 days): time, address, district, pin, job and the cash to collect, never the client's
name, phone or notes. She answers like the SMS 1/2 (`POST /cleaner/jobs/:id/answer` with `confirmed` or
`declined`) and moves the job along (`POST /cleaner/jobs/:id/status` with `on_the_way`, `in_progress`, `done`):
the same status changes as the panel's, so the client's screen and pushes follow, and the history marks them
"by the cleaner". Going on the way confirms the job, and is refused with `too_early` (409) more than 3 hours before a booked time (the panel isn't limited); answering `declined` (also SMS reply 2, or "Mark declined" in the panel) sends the order back to searching: a new round of offers without her, the history says why, and the panel banner lists it. Pushes reach a cleaner with the
app when a job is assigned, moved, cancelled or given to someone else, and an applicant when she is approved or
rejected (`notifyOrder`, `notifyCleaner`, `notifyApplicant` in `services/push.ts`). Still to come: pay by the
timer (BACKLOG.md H10).

**Arrival time.** When she taps "On my way" the server (after the status change is saved, without making her wait)
asks Yandex's Distance Matrix API for the driving time with traffic from her phone's last position, else her home
pin, to the address (`services/routing.ts`; `YANDEX_ROUTING_API_KEY`, optional). The result is stored on the order
(`eta_*` columns) and sent to the client as `eta: { minutes, distanceM, source: 'yandex' | 'estimate', updatedAt }`;
the scheduler recomputes it every 5 minutes while the order is on the way, and it is cleared with the position when
the order moves on. At most one Yandex call per order per 5 minutes, 30 a minute overall, a pause of 5 minutes after
5 failures in a row, 8 s timeout; only coordinates are sent. Without the key, or when Yandex fails, the status change
is unaffected and the client keeps the straight-line estimate (`source: 'estimate'` after a failure, no `eta` without
a key). Cost and setup: `docs/yandex-routing.md`.

From 19:00 Yerevan time the server texts each cleaner about tomorrow's assigned jobs (address, district, job,
map link) and asks her to reply 1 (confirm) or 2 (can't come). A job today starting within 18 hours, or an
"as soon as possible" one, that she hasn't been told about (assigned late, or the server was down at 19:00) is
texted at the next check, every 5 minutes. Until an SMS provider is connected the messages are
printed in the server log, and the dispatcher marks the answer in the panel. The provider's incoming-message
webhook is `POST /sms/inbound?secret=$SMS_WEBHOOK_SECRET` with `{ from, text }`.

## Automatic dispatch

A new order is offered to one free cleaner at a time (`services/dispatch.ts`). Her distance is measured from where
she starts: her previous job's pin when that job ended at most 3 hours before the new one, else her home pin ("where
you start from", set in the app, `PUT /cleaner/home`; needed to apply). Asked are cleaners who are
approved, active, on duty, work in the order's area, are free then (free times, no overlapping job, enough travel time
from her other jobs, no open offer for an overlapping order) and weren't asked yet in this round, up to 25 km. The
search widens ring by ring (3, 6, 12, 25 km); the panel shows each
offer with the ring it fell in. She gets a push and answers in the app (`GET /cleaner/offers`,
`POST /cleaner/offers/:id/accept|decline`) within 2 minutes for "as soon as possible" or 15 for a booked time;
no answer counts as a decline (passed on every 15 s by `expireOffers` in `index.ts`). Accepting assigns the job,
already confirmed ("Assigned automatically" in the history). When nobody is left the order waits for the
dispatcher (`orders.dispatch_ended`); the order page lists the offers and has "Offer again from the nearest"
(`POST /admin/orders/:id/dispatch`, a new round). Such orders are listed in a banner at the top of the panel's orders page and marked in the list; the client's order
(`searchingManually`) tells the app to say that an operator will call the phone number on the order to find a match. There is no push or
email to dispatchers yet (BACKLOG). Orders without a map pin (the app lets the client skip it) are never offered automatically, so they are in the same banner ("no map pin") from the start; card
orders are offered once paid; repeats are offered when created, and a moved order that lost its cleaner is offered
again. Assigning by hand, cancelling or moving an order takes an open offer back. Cleaners added in the panel have
no home pin and are only assigned by hand.

**Reserve round.** A cleaner ticked "Reserve: sent when nobody is found near the client" on her panel page
(`cleaners.reserve`) is a normal approved cleaner who is also asked after the 25 km round found nobody. Then ONE
reserve round runs (`orders.reserve_round = 1`) before the order goes to the dispatcher: reserve cleaners with the app,
active, on duty, free then (same availability and travel-gap rules), at any distance, ranked as usual, asked one at a
time with the normal timeouts. A reserve cleaner without the app (added in the panel) cannot answer an offer, so she is
never offered automatically; she is in the panel's manual list. The reserve round starts only after the radius rounds;
a far cleaner who is not a reserve is never asked. When the first reserve offer goes out the client gets the push
`no_worker_nearby` ("No worker found near you. We are sending you a worker from our reserve."), once per search; the
order payload has `fromReserve` (true while the reserve round runs and after a reserve cleaner took the order; false
when it found nobody, then `searchingManually` and the "operator will call you" text apply as before). With no
reserve candidate nothing changes and no push is sent. "Offer again" and a released job start a new round and reset it.
The app shows a dialog once per order (`NoWorkerDialog`, remembered per order id, the last 20) when the searching order
has `fromReserve`.

**Who is asked first (`services/reliability.ts`, all weights in the `RELIABILITY` and `RANKING` constants).**
Inside the first ring that has anyone free, candidates are ranked by estimated minutes (straight-line km x 1.4 / 25 km/h,
`travelMinutes` in `shared/geo.ts`) minus a reliability bonus of `(score - 50) / 50 x 8` minutes (so +/-8 at most);
ties go to the nearer, then the lower id. Fairness: among candidates within 3 minutes of the best, the one with the
fewest jobs started in the last 7 days goes first. The rings, timeouts and "nobody left" behaviour are unchanged.

**Reliability score.** 0-100, stored on the cleaner (`reliability_score`, `reliability_jobs`, `reliability_updated_at`)
and shown on the panel's Cleaners page ("Reliability 82 · 41 jobs · accepts 90% · 4.8★"; her own page adds completion
and on-time shares). From her last 50 jobs (done, or dropped after being assigned: "can't come", flagged by
`job_offers.released`) and last 50 answered offers: completion rate (weight 40), acceptance rate (accepted vs declined or
expired, 20), average client rating (1 star = 0, 5 = 1; 25) and punctuality (15: "on the way" tapped no later than 5
minutes after the booked start, from `order_events`; "as soon as possible" jobs are skipped). A part with no data is
left out and the others are scaled up. Fewer than 5 jobs: a neutral 50. Recomputed when a job is done or cancelled, an
offer is accepted, declined or expires, a job is dropped, a rating arrives, and nightly by the scheduler
(`reliability-refresh`). Chosen without the owner (defaults): the weights above, the 5-minute grace, a dropped job
counting only against the cleaner who dropped it (not dispatcher cancellations).

**Travel between jobs.** A cleaner who has a home pin (the ones dispatch offers to) needs, between the end of one of her
jobs and the start of the next, the drive between the two order pins (same straight-line estimate) plus 15 minutes; the
flat gap is 30 minutes when either job has no pin (`TRAVEL`, `travelGapMs` in `services/slots.ts`). It applies to offers,
accepting an offer, moving an order, and booking capacity. Slot lists (`GET /slots`) are shown before an address is
picked, so they use the flat 30 minutes; creating or moving an order checks the real pins. Cleaners without a home pin
keep the plain overlap rule.

**Abandoned orders.** The scheduler (every 5 minutes, after the payment check) cancels, with a push to the client and
the history entry "Cancelled automatically" (`expired`): card orders still unpaid 30 minutes after they were made
(not the ones a repeat created ahead of time), and orders still searching after their start time has passed (a paid
card order becomes `refund_due`). Orders whose time has passed are never offered to cleaners, and the panel's
"Offer again" refuses them (`start_passed`). "As soon as possible" orders have no start time and are left to the
dispatcher.

**On the way.** From "I'm on my way" until "Start cleaning" the cleaner's phone sends its position
(`POST /cleaner/position`, at most every 20 s; in the background with the "Always" permission through
`expo-location` + `expo-task-manager`, otherwise while the app is open). The server keeps only the latest one
(`orders.cleaner_lat/lng/position_at`) and clears it when the order leaves "on the way". The client's order
(`cleanerOnTheWay`) always has the last position while the order is on the way, with the straight-line distance and
an estimate of the minutes (×1.4 for roads at 25 km/h, `shared/geo.ts`); `stale: true` (and `positionAt`, the same
as `updatedAt`) once it is older than 15 minutes, so the app shows it as "last seen N min ago" (the app already warns
after 5). If her phone never reported, `cleanerOnTheWay` is null and `cleanerEstimate` is set instead: `basis: 'home'`
(distance and minutes from her home pin to the address; `start` is the pin rounded to about 1 km, never the exact
one), `'schedule'` (only `expectedAt`, the booked time) or `'none'` (an as-soon-as-possible order without her home
pin). Both fields are additive: older app builds ignore `cleanerEstimate` and keep working. The panel shows the
position as text.

The order's town (`orders.city`, from the map: Yandex `locality`, OpenStreetMap city/town/village) is shown in
the panel next to the district. The order form's "Use my current location" opens the map at the phone's position.

## Free time slots

The order form asks `GET /slots?date=YYYY-MM-DD&size=2&deep=1&windows=0&district=kentron` (public read-only: it only reveals free times, so guests can browse the order form; guests are limited to 600
lookups per address and hour, and `exclude` / `preferred` need a session; `size`
defaults to the shortest job, no `district` means any cleaner) and gets `{ date, hours, slots: [{ time, available }] }`.
All times are Yerevan time (UTC+4, no daylight saving), whatever the phone's or the server's time zone.
A start time is free when it is at least 2 hours after the current hour and an active cleaner can do the whole
job: she works in that district (no districts set = everywhere), works those hours that weekday (no hours set =
always) and has no overlapping assigned job. An order still waiting for a cleaner holds one such cleaner.
Creating a scheduled order for a time without a free cleaner fails with `409 slot_unavailable`;
"as soon as possible" is always accepted.

**While there are no cleaners in the database at all, every slot is open** and nothing is refused, so the app
works before the owner adds cleaners. Once any cleaner exists (even an inactive one), the rules above apply.

## Moving, cancelling and repeating orders

The numbers live in `shared/policy.ts` (`FREE_CANCEL_HOURS`, `REPEAT_EVERY_DAYS`, `REPEAT_CREATE_DAYS_AHEAD`).

- Start times (`POST /orders`, reschedule) must be one of the booking slots (`TIME_SLOTS` in `shared/booking.ts`,
  Yerevan time), at least `MIN_LEAD_HOURS` ahead and within the days the form offers (today and the next
  `BOOKING_DAYS_AHEAD - 1`), else `400 invalid_time`. `scheduledAt: null` is "as soon as possible".
- `POST /orders/:id/reschedule { scheduledAt }` moves an order that is still waiting for a cleaner or assigned, with
  the same capacity rules as booking (`GET /slots?...&exclude=<orderId>` leaves the order itself out, so it doesn't
  hold a cleaner against itself; orders still waiting for a cleaner do hold one each, so the move is refused with
  `409 slot_unavailable` if it would leave one of them with nobody). An assigned order keeps its cleaner if she is
  free at the new time (she is asked to confirm again and gets a new reminder); otherwise it goes back to "needs a
  cleaner". Moving one order of a repeat doesn't move the repeat: later cleanings keep the original weekday and time. The price follows the new time (weekend surcharge); a card payment
  already paid or opened can't change amount: `409 card_price_change`. Not movable any more: `409 invalid_transition`.
- `POST /orders/:id/cancel` is free until 24 h before the start. Later it is still allowed, with no fee, but the
  panel shows "Late cancellation". Moving an order less than 24 h before its start shows "Moved late". An "as soon as
  possible" order counts as late once a cleaner is assigned. Cancelling the first booking of a repeat before the
  repeat created any later cleaning also stops the repeat (server only; the app shows `repeat.active: false`).
- `POST /orders` with `repeatEvery: 7 | 14` (needs `scheduledAt`, else `400 repeat_needs_time`) saves a repeat.
  The 5-minute scheduler creates each next order 7 days before its cleaning, with the same capacity check; when no
  cleaner is free it creates it anyway and the panel shows "Repeat: no free cleaner". Cleanings missed while the
  server was down are skipped. Repeat orders don't count against the 5-open-orders limit. A new card-paid repeat
  order sends the client a push asking to pay in the app; with card payments off (`PAYMENTS` unset) a card repeat's
  order is created as cash, noted in its history.
  `POST /orders/:id/repeat/stop` stops the repeat (orders already created stay). Deleting the account deletes repeats.
- Cleaners are not texted when a client moves or cancels a job: the dispatcher sees it in the order history.
- `POST /orders/:id/edit { address?, notes?, phone?, apartmentSize?, windows? }` changes an order's details. Address
  text, notes and contact phone change until the order is done or cancelled (the map pin stays; another place is a
  new order). Size and window washing change only while it is waiting for a cleaner or assigned, with the same rules
  as moving it (`slot_unavailable`, `card_price_change`, keep the cleaner if she is free for the new length, else back
  to "needs a cleaner"); a promo order keeps its size (`409 promo_price_change`). Each change is recorded as an
  `edited` event with the old and new values, and the cleaner on the job gets a "Job details changed" push.
- Every event in `GET /orders/:id` carries `actor` (`client`, `team`, `cleaner`, `system`), worked out from the
  dispatcher id and the event kind (`eventActor` in services/orders.ts), so the app's Order history says who made
  each change and when.

## Earnings, fee and payouts

Decisions taken (the owner asked for a 15% fee, raised to 20% of the final price in 2026-11, card money landing in our account and cleaners withdrawing it; the
real bank split needs the payment provider, A3, so for now the dispatcher sends payouts from the bank by hand):

- **Fee.** `SERVICE_FEE = 0.15` in `shared/pricing.ts` (with `serviceFee(total)` and `MIN_PAYOUT = 5000`). When an
  order is confirmed (the client confirms, the 24 h timeout, or the dispatcher decides for the cleaner), `settleOrder`
  stores `orders.fee_amount = round(total * 0.15)` (whole dram, not snapped) and `cleaner_amount = total - fee_amount`,
  sets `settled_at` and posts the ledger entry, once (settling again does nothing). `total` is the stored, possibly
  promo-discounted price. `CLEANER_SHARE_PERCENT` is gone.
- **Ledger.** `cleaner_ledger` (cleaner, optional order or payout, `kind`, signed `amount`, note, dispatcher): card order
  `card_credit` `+cleaner_amount` (the money is in our account); cash order `cash_fee` `-fee_amount` (she keeps the
  cash); `payout` (debit), `payout_reversal` (a rejected payout), `cash_handover` (+, she pays in), `adjustment` (manual,
  or the reversal of an order). One entry per (order, kind) and per (payout, kind) is a unique index. Balance = sum of
  her entries; negative means she owes us. `pending` = what her done orders still waiting for the client (or disputed)
  will add, shown apart.
- **Reversals.** Earnings, stats and refunds keep using `total`. A refund before settlement posts nothing (a report the
  client wins is never settled). If a settled order is refunded or decided for the client, one `adjustment` undoes its
  entry, so the refund comes off her balance.
- **Old orders.** The migration marks orders confirmed before it as settled with fee and amounts but posts no entries
  (the safer choice: history is not rewritten and no cleaner starts with a surprise balance); orders still pending then
  settle normally.
- **Cleaner API.** `GET /cleaner/balance` -> `{ balance, pending, minPayout, canWithdraw, payoutAccount (masked),
  entries (last 50: orderId, payoutId, kind, amount, note, at, price/fee/share for order kinds) }`.
  `PUT /cleaner/payout-account { iban }` (`AM` and 18 digits, spaces and case ignored, else `invalid_iban`).
  `POST /cleaner/payouts` withdraws the whole positive balance in one transaction (a `payouts` row with status
  `requested` and the `payout` debit together, one open request per cleaner by a unique index); 409 `payout_pending`,
  `no_payout_account`, `negative_balance`, `below_minimum` (5 000 AMD), 429 after 10 calls an hour. 404 for
  accounts that are not cleaners. The account (`cleaners.payout_iban`) belongs to the cleaner row, so cleaners added in
  the panel (no app account) work everywhere except for these endpoints.
- **Panel.** Payouts page (mark paid with reference / reject with reason, `payout_not_open` if already answered), the
  cleaner page's Money card (balance, red with a minus when negative, entries, "Add manual adjustment" with a required
  note, "Record cash handover"); entries keep the dispatcher's name. The cleaner gets a push (hy/ru/en) when a payout is
  paid or rejected.

## Quality loop

Decisions taken (the owner was away; change the constants in `shared/types.ts` if wanted):

- **Work photos.** `PUT /cleaner/jobs/:id/photos/:kind` (`before` or `after`, multipart `photo`, 10 MB, magic-byte
  check) on her own job: `before` while the job is on the way or in progress, `after` while in progress; `wrong_status`
  (409), `too_many_photos` (400, at most 6 per kind), `job_declined`, `404` for other jobs. Rows are in `order_work_photos`
  (`kind` is `before`, `after` or, for the client's report, `dispute`), the files in the same private storage as order
  photos (orphan cleanup, bucket copy and account deletion know them). Finishing her job in the app is refused with
  `after_photo_required` (409) without an `after` photo; the dispatcher's panel can still finish an order.
- **Signed addresses.** Photos are opened as `/photos/work/<id>?exp&sig` (same signing as order photos; without a
  signature only the order's client may open them), and in the panel as `/admin/photos/work/<id>`. The client's order
  has `workPhotos` ({before, after}) and the cleaner's job has `photos`.
- **Confirmation.** The column is `orders.client_confirmation` (not `confirmation`, which is the cleaner's answer to the
  job): null until done, then `pending` for 24 h (`confirmation_due_at`), `confirmed`, `disputed` or `disputed_upheld`.
  Orders done before the migration count as confirmed. `POST /orders/:id/confirm` takes an optional `{stars, comment}`
  (the rating card is part of this step; `POST /orders/:id/rating` still works). `POST /orders/:id/dispute` is multipart:
  `text` (at least 10 characters, else `dispute_text_short`), up to 4 `photo` files, optional `stars` and `comment`; the
  files are stored only if the report is saved. One answer only (`already_answered`; `not_done` before done). The history
  gets `confirmed`, `auto_confirmed`, `disputed` and `dispute_resolved` events.
- **Timeouts.** The scheduler's `confirmations` job confirms orders still pending after 24 h and sends the client one
  reminder push 12 h after done.
- **Pushes.** Client: "Please check the result" at done and 12 h later, "Your report was answered". Cleaner: "Job
  confirmed" (also after the timeout or a decision in her favour), "The client reported a problem".
- **Settling.** `POST /admin/orders/:id/resolve` (`outcome` = `cleaner_right`, `partial` or `client_right`, a required
  `note` the client sees, an optional `adjustment` text for `partial`). The first two confirm the order, `client_right`
  sets `disputed_upheld`; a paid card order then becomes `refund_due` (the usual "Mark refunded" follows), a cash order is
  only recorded. Nothing is paid or taken back automatically for `partial`.
- **Earnings.** `earnings()` counts `confirmed` jobs; `waiting` (pending) and `disputed` come apart in the panel;
  `disputed_upheld` jobs never count. The cleaner's app marks finished jobs "Waiting for the client to confirm",
  "Confirmed" or "Disputed".
- **Account deletion** removes the work photos of the client's orders and the report text.

### The cleaner card on the client's order

`GET /orders/:id` gives `cleaner` as `{ id, name, phone, rating, verified, jobsDone, since, about }` (the last four
are additive: older app builds ignore them), built from existing data only. `verified`: approved, with the selfie and
the ID front on file (panel-added cleaners without documents are not); `jobsDone`: her `done` orders; `since`:
`YYYY-MM` of the approval in Yerevan time, `null` when unknown (panel-added); `about`: her bio, trimmed and cut to 140
characters (whole words, then `…`), plain text. No home pin, documents, last name or user data. She edits the bio
with `PUT /cleaner/about` `{ about }` (trimmed, at most 200 characters, else 400; `not_cleaner` if she never applied).

## Promo codes

Dispatchers manage codes at `/admin/promo`: code (3-20 letters or numbers, case-insensitive, stored upper case), percent
(1-50) or fixed AMD, optional start and end date (Yerevan, inclusive), max total uses, max uses per client (default 1),
"first order only" (the client has no other order that is not cancelled), on/off and a note. The page lists uses per
code and, for a chosen code, the orders that used it.

- Prices (`shared/pricing.ts`, AMD, placeholders to confirm): a fixed price per size (studio 10 200, 1 room 15 800, 2 rooms
  20 700, 3 rooms 25 800, 4+ rooms 30 200), windows 4 700, general cleaning (`deep`) about 60% of the base, weekend about
  10% of the subtotal. Every price, including the total, is a round hundred whose hundreds figure is 2, 3, 7 or 8
  (`snapPrice`: nearest, ties down). The total is snapped; the difference goes into the last non-zero line when that stays
  allowed, otherwise the stored lines do not add up exactly and `total = lines + rounding` (`Price.rounding`, not stored).
  Payment, cash to collect, earnings and refunds all use the stored `total`.
- `POST /orders/promo` `{ promoCode, apartmentSize, deep, windows, scheduledAt }` checks a code against the price
  computed now and answers `{ code, discount, originalTotal, total }` without using it. Limited to 20 checks per user
  and 60 per address per hour (`too_many_promo_checks`, 429). Errors: `promo_unknown` (404), `promo_expired` (inactive,
  not started or ended), `promo_used_up`, `promo_already_used` (client's limit), `promo_not_applicable` (first-order
  code on a later order, or no discount left), all 409.
- `POST /orders` takes the same `promoCode`; it checks again, takes the use in the order's transaction (the count rises
  only while below the limit, so concurrent orders cannot overuse a code) and stores `promo_code`, `discount` and
  `original_total` on the order. `orders.total` is the discounted price, so card payments, the cash the cleaner
  collects, earnings, cash held, stats and refunds all use it with no further change. The discount is paid by the
  platform and is kept apart (`orders.discount`) for a future cleaner pay rule. The discounted total is snapped to an allowed price like every total (so the saving can differ from the
  exact percentage by up to a few hundred AMD), and a discount never takes an order below 1 200 AMD. A repeated create with the same `Idempotency-Key` returns the first order and takes no second use.
- A cancelled order gives its use back only if no cleaner was assigned yet (`promo_used` goes to 0). Repeat bookings
  do not carry the code.

### Same cleaner again (favourites)

After a job is `done` the client can keep the cleaner as a favourite: `GET /favourites` -> `{ favourites: [{ id, name,
rating }] }` (nothing more than the order's cleaner card shows), `PUT /favourites/:cleanerId` (only a cleaner who has a
`done` order for this client, else 404; adding twice is fine; at most 5, else 409 `favourites_full`) and
`DELETE /favourites/:cleanerId` answer with the new list. The cleaner never learns who: `GET /cleaner` carries only
`favouritedBy`, a count ("3 clients asked for you"). `POST /orders` takes `preferredCleanerId` (one of the client's
favourites, else 400 `not_favourite`; stored in `orders.preferred_cleaner_id`). In `offerNext` the preferred cleaner is
asked FIRST when she is approved, active, on duty, has a home pin, isn't already asked this round and is free for the
whole job (free time, district, travel gap, no open offer); the 3/6/12/25 km radius is ignored for her. The timeout is
the normal one (2 min as soon as possible, 15 min booked), and her push says "A client asked for you"
(`job_offer_preferred`). If she declines, doesn't answer or isn't free, the normal search goes on and the order is
never blocked. `GET /slots?...&preferred=<id>` lists only the times she is free (flat 30-minute gap, no address yet; a
non-favourite is 400); the app adds "or let anyone come", which asks for the plain list. The panel's order page says
"Preferred: Anna (offered first)". Migration: table `favourite_cleaners` and `orders.preferred_cleaner_id`.

## Payments

`PAYMENTS=test` (on in `npm run dev`) enables card payment with a test page that charges nothing. A real provider
implements `PaymentProvider` in `src/services/payments.ts` (create a payment page, report a status). `create` gets
`returnBase` (`PUBLIC_URL/payments/return`) and must send the client back to `returnBase/<paymentId>`; the server
checks the status there and redirects to the app link the app asked for. Notices go to `/payments/notify`.
Asking to pay again while the provider still reports the payment as pending reopens the same page. While a payment is being created at the provider the order is reserved: a second Pay request
gets `payment_in_progress` (409), and moving the order to a time with another price gets `card_price_change`, so the
amount of a payment is always the order's total. The reservation lives in the process's memory, so the server must run
as a single process (two instances could both create a payment for one order). `create` also gets an
`idempotencyKey`, `order-<id>-<attempt>`: it stays the same when the server crashed after the provider created the
payment but before saving it, and changes after each saved payment, so a provider that honours keys returns the
payment it already made instead of a second one.
Every 5 minutes the scheduler checks all payments still pending at the provider, cancelled orders included (the client
may have paid at the bank and never come back); a provider can also implement the optional `cancel` to close the
page of a cancelled order's unpaid payment. Failed payments of orders cancelled in the last 48 hours are checked
too (a bank can settle late), each provider call gives up after 8 seconds, and a card order whose payment page was
opened in the last 10 minutes is not cancelled as unpaid; if the payment check fails, unpaid orders aren't
cancelled in that run. A server-cancelled order's payment page is closed right away.
If a paid order is cancelled (or the money arrives after cancelling) the payment becomes `refund_due` and the
panel shows "refund needed".

### Saved card (mock)

The Profile's "Payment card" is a mock until the real provider (A3) is connected. `GET /me/card` returns
`{ card: null | { brand, last4, expMonth, expYear } }`, `PUT /me/card` takes `{ number, expMonth, expYear, cvc }`, and
`DELETE /me/card` removes it (one card per account; deleting the account removes it too; there is no data export).
PUT is limited to 10 tries per account and 30 per address an hour (`too_many_card_tries`).

- **What is stored** (`saved_cards`): brand (Visa, Mastercard, Arca, other), last four digits, expiry and an opaque
  token from the provider. The number and CVC exist only inside the `PaymentProvider.tokenizeCard` call; they are
  never written to the database or logged (the request logger prints only method and path; `card`, `cvc`, `expiry`,
  `holder` keys are in the Sentry scrub lists here and in the app). The cardholder name is not sent at all.
- **Test mode only.** After the Luhn, expiry (this month or later) and CVC (3-4 digits) checks (`invalid_card`,
  `invalid_card_expiry`, `card_expired`, `invalid_card_cvc`), the test provider takes only 4242 4242 4242 4242,
  5555 5555 5555 4444 and the Arca-style 9051 1111 1111 1112; any other number is refused with `card_test_only`
  ("Test mode: use 4242 4242 4242 4242"). A real card number is never accepted.
- **One-tap payment.** `POST /orders/:id/pay` with `{ useSavedCard: true }` (no `returnUrl` needed) charges the token
  through `chargeToken`, saves the payment and runs the normal status check, so the order becomes paid through the same
  transition (push, dispatch, idempotency key, reservation; refunds and sweeps see a normal paid card order). The answer
  is `{ url: null, paymentStatus }`. `no_saved_card` (409) if there is none. Without a saved card the hosted/test page
  flow is unchanged.
- **What the real provider replaces.** `tokenizeCard` becomes a hosted card-setup page (the number must never reach
  this server), returning the same brand/last4/expiry/token to store; `chargeToken` charges that token and reports the
  result through `status`. Remove the test-number list with it.

| Variable | Meaning |
| --- | --- |
| `PUBLIC_URL` | This server's public address (default `http://localhost:PORT`). |
| `APP_WEB_ORIGINS` | Comma-separated web addresses of the app, e.g. `https://havaqarar.am,http://192.168.15.81:8081`. Their pages may be the return page after paying, besides app links and localhost. |

## Push notifications

After the first order the app asks to allow notifications and registers its Expo push token with
`POST /push/tokens` `{ token, language }` (signed in; `language` is `hy|ru|en`, the app's language, sent again when it
changes). `DELETE /push/tokens` `{ token }` removes it; the app does that before signing out, and the token is also
dropped when its session ends (sign-out, the 180-day expiry) or the account is deleted. A phone has one token, so it
belongs to whoever signed in on it last.

The client is told, in each phone's language, when a cleaner is assigned (with her name, also on reassigning), is on
the way, starts, finishes (asking her to check the result; again 12 h later if she hasn't, and when the dispatcher answers
her report), when the dispatcher cancels the order (not when the client does),
when the client moves the order (whether the cleaner stays or a new one is being found), and when a card payment goes
through or fails, when the assigned cleaner can't come and the order goes back to searching, when the dispatcher takes
"on the way" back ("the cleaner hasn't left yet"), and when the server cancels an unpaid card order or one nobody took
before its time (see "Abandoned orders"). Tapping opens the order. Sending goes through the
[Expo push service](https://docs.expo.dev/push-notifications/sending-notifications/) in the background (batches of
100); a failed push is only logged. Tokens Expo reports as `DeviceNotRegistered` (app uninstalled) are dropped, at
once from the ticket or from the delivery receipt checked every 15 minutes.

| Variable | Meaning |
| --- | --- |
| `EXPO_ACCESS_TOKEN` | Needed only once "enhanced push security" is on for the project in the Expo dashboard. |

Data lives in `data/havaqarar.db` and photos in `uploads/` (both git-ignored; `DB_FILE` and `UPLOAD_DIR` move them).

## Owner alerts

`services/ownerAlerts.ts` sends the owner a plain Telegram message (Bot API `sendMessage`, 10 s timeout, injectable
transport like push and email: `createApp(db, { ownerAlerts })`) for: a submitted cleaner application, an order that
needs a dispatcher (the search ran out of cleaners, or the cleaner cancelled), an opened dispute and a payout request.
Messages hold a first name, a district and the last 3 numerals of a phone only, with a link built from `PUBLIC_URL`.
Set up in `docs/owner-alerts.md`.

| Variable | Meaning |
| --- | --- |
| `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID` | The bot and the chat. Both optional; without them an alert is one log line. |

A failed send is logged without the token and never fails the request; over 20 messages a minute the rest is held back
after one "too many alerts" message. The panel's applications list shows how long each has waited (since she
submitted), oldest first, and marks those waiting more than 24 hours.

## Photos

Photos are private. Each row of `order_photos` keeps a storage key (`<32 hex>.jpg`); the files are in a
`PhotoStorage` (`src/services/photoStorage.ts`): the folder `UPLOAD_DIR` by default, or an S3-compatible bucket
(Cloudflare R2 and others) when `PHOTOS_S3_BUCKET` is set (`src/services/s3.ts`, a small signed-request client with no
SDK; photos go under `photos/` in the bucket, which stays private).

Uploads (order photos and cleaner documents, `src/services/uploads.ts`) are at most 10 MB and are judged by their
bytes, not by the type the client claims: JPEG, PNG, WebP or HEIC/HEIF headers must match the claimed type, otherwise
`400 invalid_photo` (`413 photo_too_large` over the limit). Test uploads need a real minimal header (`test/images.ts`).

Orders list photos as `/photos/<id>?exp=..&sig=..`: signed for 6–12 hours, so an image view can open them without
the sign-in (the app shows `API_URL + path`). `/photos/<id>` without a signature needs the owner's sign-in;
another client gets `404`. The panel shows them at `/admin/photos/<id>` behind its password. The old public
`/uploads/...` addresses are gone; rows that stored them were turned into keys by a migration.

Once a day (from the 5-minute scheduler, remembered in `job_runs`) the server deletes files no row points to
(older than an hour) and rows of orders that no longer exist. `npm run photos -- cleanup` does it now;
`npm run photos -- copy-to-s3` copies photos from the disk to the bucket when switching.

| Variable | Meaning |
| --- | --- |
| `PHOTOS_S3_BUCKET` | Bucket for photos; empty = server disk (`UPLOAD_DIR`). |
| `PHOTOS_S3_ENDPOINT` | e.g. `https://<account-id>.r2.cloudflarestorage.com` |
| `PHOTOS_S3_REGION` | Default `auto` (R2). |
| `PHOTOS_S3_ACCESS_KEY_ID`, `PHOTOS_S3_SECRET_ACCESS_KEY` | A key for that bucket only. |
| `PHOTO_URL_SECRET` | Key for signing photo addresses; random at each start when empty. |

## Errors and health

`GET /health` answers `{ ok: true }`, or `503 { ok: false, error: 'database' }` when the database can't be read.
With `SENTRY_DSN` set, unexpected errors (`500` answers) and failed scheduled jobs are sent to Sentry
(`src/services/errorReporting.ts`, plain HTTP, no SDK): error type, scrubbed message, stack, and
`{ source, method, path }` or `{ source, job }`. Phone numbers, tokens, secrets and e-mail addresses are removed;
query strings, headers and bodies are never sent. At most 30 reports a minute. `SENTRY_ENVIRONMENT` names the server
(default `production`).

## Production

`deploy/` has the Docker setup (API, Caddy for HTTPS, Litestream backups) and `deploy/DEPLOY.md` the steps.
With `NODE_ENV=production` (set in the image) the server refuses to start unless `ADMIN_PASSWORD` has at least
16 characters. It prints a loud warning when `SHOW_CODES=1` or `PAYMENTS=test` (the no-money card page: any client can mark an order paid) is used with a public `PUBLIC_URL`, and another when `NODE_ENV=production` or a
public `PUBLIC_URL` is used without `TRUST_PROXY=1` (behind a proxy all clients would share one rate-limit bucket).

**Shutdown.** On SIGTERM or SIGINT (`docker stop`, a deploy) the server stops accepting connections, lets in-flight
requests and a running scheduler job finish for up to 8 seconds (then cuts the connections), stops its timers, flushes
error reports, checkpoints the database WAL, closes the database and exits 0 (`src/shutdown.ts`).
