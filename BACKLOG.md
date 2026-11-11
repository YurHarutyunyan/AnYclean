# Maven backlog: from simulation to a real service

What runs today is a working simulation: sign-in codes are shown on screen, card payments use a test page,
cleaner SMS go to the server log, maps use OpenStreetMap, and everything runs on a laptop.
This list is what it takes to run it for real. **Owner** items need an account, contract or decision
from Yuri (details in the vault note "Cleaning service - owner to-do"); everything else the agents can build.

Status: `todo` · `doing` · `done` · `blocked (owner)`

## A. Make the simulated parts real

| # | Item | Agent | Status |
|---|------|-------|--------|
| A1 | Telegram Gateway: real codes (code is ready; needs the token in `server/.env`) | owner | blocked (owner) |
| A2 | SMS fallback for customers without Telegram (same SMS provider as A4) | developer | blocked (owner: provider) |
| A3 | Card payments: adapter for the chosen bank/wallet (Ameriabank/Inecobank vPOS, Idram, Telcell); must also implement the hosted card setup page and `chargeToken` that replace the saved-card mock (H46) | developer, security | blocked (owner: contract) |
| A4 | Cleaner SMS: adapter for the chosen two-way SMS provider + inbound webhook mapping | developer | blocked (owner: provider) |
| A5 | Yandex Maps key + domain restriction | owner | blocked (owner) |
| A6 | Fiscal receipts (e-HDM) for card and cash sales | owner, developer | blocked (owner: accountant) |
| A7 | Yandex routing key for arrival times: connect Distance Matrix API in the Yandex console, put the key in `server/.env` as `YANDEX_ROUTING_API_KEY`, restart the API (the Maps and Geocoder keys do not cover routing; until then the client sees the straight-line estimate). Buy a commercial plan before launch. Steps: `docs/yandex-routing.md` | owner | blocked (owner: key) |

## B. Production and launch

| # | Item | Agent | Status |
|---|------|-------|--------|
| B1 | Deploy kit: Dockerfile, Caddy (HTTPS), Litestream backups, `.env.example`, DEPLOY.md, health checks | developer | done |
| B2 | Photo storage outside the server disk (S3-compatible), with cleanup of orphaned files | developer | done |
| B3 | Error tracking and uptime monitoring hooks (Sentry DSN optional via env) | developer | done |
| B9 | App-side error tracking (Sentry React Native SDK; needs a native package and a development build) | developer | done |
| B4 | Store-ready app config: bundle ids, `eas.json` build profiles, version numbers | developer | done |
| B5 | App icon and splash screen in the tuff/ink identity | designer | done |
| B6 | Store listings: descriptions and screenshots in hy/ru/en | ui-ux, designer | done |
| B7 | Domain, VPS, Apple and Google developer accounts, Google 14-day closed test | owner | blocked (owner) |
| B8 | `npm run remote` survives Expo tunnel drops (auto-restart Expo when its tunnel fails) | developer | done |

**B2 notes.** Photos are private: served by the API at `/photos/<id>` with a signed address (6–12 hours) or the
owner's sign-in, and in the panel at `/admin/photos/<id>`; the public `/uploads/` route is gone (old paths in the
database were migrated to storage keys, so old app builds keep working: they show `API_URL + path`).
Storage is the server disk by default or a private S3-compatible bucket (`PHOTOS_S3_*`, works with R2). A daily
cleanup removes orphaned files and rows. Disk photos are copied nightly to the backup bucket by the `photo-backup`
job and restored by `restore.sh`. Owner: decide disk or bucket; if bucket, create it and fill `PHOTOS_S3_*`
(DEPLOY.md, "Photos in a bucket"). Possible later: the app could send its sign-in header with image requests
instead of relying on signed addresses.

**B3 notes.** Optional Sentry for server errors and failed scheduled jobs (`SENTRY_DSN`), with personal data
scrubbed; `/health` checks the database; DEPLOY.md explains an UptimeRobot monitor. Owner: create the Sentry
project and the uptime monitor. App-side crash reporting is B9.

**B4 notes.** Bundle id and package are `am.havaqarar.app` (cannot be changed after the first store upload).
`eas.json` has `development` (dev client, internal), `preview` (internal: Android APK, iOS ad hoc) and
`production` (store builds; build numbers kept by EAS with `appVersionSource: remote` and `autoIncrement`).
The user-facing `version` in `app.json` is raised by hand for each store release.
iPad is off (`supportsTablet: false`), so App Store Connect needs no iPad screenshots.
Owner steps left before the first build (part of B7):
1. Create an Expo account (an organisation such as `havaqarar` is best), then `npx eas-cli@latest login`.
2. `npx eas-cli@latest init` in the project root: creates the EAS project and writes
   `extra.eas.projectId` and `owner` into `app.json` (commit that change; E1 push also needs the project id).
3. `npx eas-cli@latest build --profile preview --platform android` for a first test APK;
   iOS builds need the Apple Developer account (EAS creates the certificates and profiles on first build,
   ad hoc builds need the test iPhones registered with `eas device:create`).
4. For store builds: `--profile production`, then `eas submit` once the App Store Connect app and the
   Play Console app (plus its service-account key) exist.

**B5 notes.** Artwork is in `assets/source/*.svg` (Masis and Sis in tuff on ink, the same silhouette idea as
the hero illustration); `bash scripts/render-icons.sh` re-renders every PNG with headless Chrome and writes
`assets/source/contact-sheet.png`. The splash is the mark on ink (`#262A55`) and stays up until fonts,
language and session are loaded. Test the splash on a preview build: Expo Go and dev builds don't show it.

**B6 notes.** `store/listing.md` has the name, subtitle, short and full description, keywords and 1.0 notes in
hy/ru/en, the store fields, and the App Store privacy label and Google Play data-safety answers derived from the code.
Screenshots: `store/screens/ios/` (1320×2868) and `store/screens/android/` (1080×1920), 5 each in hy and en,
made from mocked web captures (`store/screens/src/capture.mjs`, then `render.sh`). App Store Connect has no
Armenian locale: English primary plus Russian there; Armenian is the default on Google Play.
Owner to confirm before submitting (marked [confirm] in the file): the prices (placeholders, shown in the
screenshots too, so recapture if they change); card payment lines only once A3 is live; any claim about how
cleaners are vetted and whether they bring supplies; support (`/support` is built: set `SUPPORT_EMAIL`/`SUPPORT_PHONE`), contact and account-deletion URLs (Google needs a
web page); whether cleaners are staff/contractors (decides "shared" on Google's form); a review account
that can sign in without Telegram for Apple review (email + password works now: create the account on the
production server and put it in the review notes).

**B9 notes.** Optional Sentry in the app (`@sentry/react-native`, config plugin in `app.json`, Debug IDs through
`metro.config.js`): off unless the build has `EXPO_PUBLIC_SENTRY_DSN`, and never in Expo Go. `src/lib/errorTracking.ts`
loads the SDK lazily and starts it from the root layout; Sentry's handlers catch unhandled errors and promise
rejections, and the root layout's `ErrorBoundary` shows "Something went wrong — Restart" (`CrashScreen`, hy/ru/en)
and reports the render error. Reports carry the app version and language tags. `src/lib/errorScrub.ts` (same rules
as the server's, plus coordinates, 6-digit codes, push tokens) cleans every report: no user, device name, request
body, headers or query strings; tap breadcrumbs are dropped, request breadcrumbs keep only method, path and status.
No performance tracing, screenshots, view hierarchy or replay. Native crashes are caught by the native SDK and
carry no app data. Owner steps (DEPLOY.md, "App crash reports"):
1. Create a Sentry project of platform React Native and turn on "Prevent storing of IP addresses".
2. Add `EXPO_PUBLIC_SENTRY_DSN`, `SENTRY_AUTH_TOKEN` (secret), `SENTRY_ORG`, `SENTRY_PROJECT` to the EAS
   `preview` and `production` environments.
3. Remove the `SENTRY_DISABLE_AUTO_UPLOAD` lines from `eas.json` so release builds upload source maps.
4. When it is on in store builds: declare crash data in the store privacy forms (`store/listing.md`) and add a
   line about crash reports (Sentry, scrubbed) to the privacy policy (`server/src/legal/privacy.ts`).

## C. Legal and store requirements

| # | Item | Agent | Status |
|---|------|-------|--------|
| C1 | Delete account in the app (Apple and Google require it): removes personal data, keeps anonymised order totals | developer, security | done |
| C2 | Privacy policy and terms pages (hy/ru/en), served by the server and linked from the app; drafts for a lawyer to check | ui-ux | done |
| C3 | Consent text at sign-up linking to the terms and privacy policy | ui-ux | done |
| C4 | Privacy policy update: photo backups keep a copy up to a day; name processors (photo bucket e.g. Cloudflare R2, Sentry, Expo push) | ui-ux | done |

**C4 notes.** Privacy policy and terms (hy/ru/en, still drafts) now match the code: private photos (client and
dispatchers only, links expire within 12 h), every recipient (SMS provider, Telegram, payment provider, Expo push via
Apple/Google, maps, hosting and backup storage, Sentry with scrubbed reports), repeat bookings, order history with
late-change flags and the dispatcher who made each change, refunds, cash handed in, and honest retention (database
backups keep 7 days of history; disk photos are copied nightly, so a deleted photo lasts about a day in the backup).
Terms have new sections: Repeat bookings, Changing the time and cancelling, Refunds. The free-change hours and the
repeat lead time are read from `shared/policy.ts` (`src/legal/numbers.ts`), so the pages follow the constants.
Note: a stopped repeat schedule stays with the account (inactive) until the account is deleted; the policy says so.
Placeholders for the owner/lawyer (highlighted on the pages):
- Operator: legal name, tax ID, address, email, phone; "last updated" date; server location.
- Providers: payment provider (A3), SMS provider (A4), hosting provider (B7), backup storage provider, photo storage
  (server disk or bucket, e.g. Cloudflare R2), maps (OpenStreetMap or Yandex, A5).
- Retention: accounting period for anonymised orders; Sentry retention (e.g. 90 days).
- Basis for transferring data outside Armenia (Telegram, Expo, Apple/Google, Sentry, storage).
- Terms: late-change fee (none today, only a flag); rule for cancelling once the cleaner is on the way; what happens
  if a repeat card cleaning is not paid before it starts; refund time [N] working days; cleaner can't get in;
  fiscal receipt details (A6); complaint/damage windows [24 hours] and liability limits.

## D. Booking that matches real capacity

| # | Item | Agent | Status |
|---|------|-------|--------|
| D1 | Time slots come from real cleaner availability (hours, districts, existing jobs) instead of always-open slots | developer | done |
| D2 | Booking dates use Yerevan time, not the phone's time zone | developer | done |
| D3 | Client can reschedule or cancel with a clear cancellation rule | developer, ui-ux | done |
| D4 | Repeat bookings (weekly / every 2 weeks) | developer | done |

**D3/D4 notes.** Rules and numbers are in `shared/policy.ts` (free cancellation until 24 h before, repeats created
7 days ahead); details in `server/README.md` ("Moving, cancelling and repeating orders"). "Change time" on the order
screen uses the same picker as the new order form (`src/components/SlotPicker.tsx`). Late cancellations and late
moves carry no fee, only a flag in the panel. Not done yet: cleaners aren't texted when a client moves or cancels
their job (the dispatcher sees it in the history; needs the SMS provider, A4), and a repeat card order asks the client
to pay each time in the app (push notifications, E1, would tell them).

## E. Keeping the client informed

| # | Item | Agent | Status |
|---|------|-------|--------|
| E1 | Push notifications on status changes (expo-notifications; needs an Expo project id for production) | developer | done |
| E2 | Clear loading and error states everywhere (home list, retry buttons) | ui-ux | done |

**E2 notes.** Shared pieces live in `src/components/states.tsx`: `ListSkeleton` / `DetailSkeleton` (pulsing
placeholders, still when the system asks for reduced motion), `ErrorState` (message plus "Try again"; reads
"No connection" when `ApiError` code is `network`) and `Notice` / `ErrorNotice` (a strip next to a button or over
content that stays on screen; `role=alert` with a live region). `Button` ignores presses while the promise its
`onPress` returned is pending, so double taps can't submit twice. Home keeps the last loaded list when a refresh
fails; the order screen keeps the last known order and says "Can't refresh, retrying…" while polling goes on.
Submit errors on the order form, sign-in, cancel, rating, payment and delete account sit right above the button
that retries; cancel and delete keep their confirmation open on failure. The code boxes dim with "Checking the
code…" while the code is checked. The map says when the address lookup failed (e.g. offline) instead of
"No address here".


**E1 notes.** The client is notified (hy/ru/en, the app's language on that phone) when a cleaner is assigned (with
her name), is on the way, starts, finishes (asks for a rating), when we cancel, and when a card payment goes
through or fails; tapping opens the order. The app asks for permission once, after the first order (cash: right
away; card: after the payment page). Moving an order (D3) sends "Time changed", saying whether the cleaner stays or a
new one is being found. There is no "repeat order created" push yet: the scheduler creates repeat orders 7 days
ahead, and the client hears about them when a cleaner is assigned.
Details in `server/README.md` ("Push notifications").
Owner steps:
1. `npx eas-cli@latest init` (B4 step 2) writes `extra.eas.projectId` into `app.json`. Until then the app skips
   push registration (logs once) and nothing is sent.
2. Push works only in a development, preview or production build (Expo Go on Android has no remote push since
   SDK 53). Android needs FCM V1 credentials uploaded with `eas credentials`; iOS push keys are made by EAS on the
   first build with the Apple Developer account.
3. Optional: turn on "enhanced push security" in the Expo dashboard and set `EXPO_ACCESS_TOKEN` on the server.
Follow-up (designer): a 96x96 all-white Android notification icon (`icon` in the expo-notifications plugin);
until then Android uses the app icon.

## F. Dispatcher panel for daily operations

| # | Item | Agent | Status |
|---|------|-------|--------|
| F1 | Refunds: mark a refund as done; list of refunds due | developer | done |
| F2 | Separate dispatcher logins instead of one shared password | security | done |
| F3 | Search and filters (date, district, status, cleaner), today's schedule per cleaner | developer | done |
| F4 | Cleaner earnings per period (for paying cleaners) | developer | done |
| F5 | Cash collected by cleaners: record and reconcile (now: the cleaner keeps the cash, the fee is a minus on her balance and she pays in a negative balance, H15) | developer | done |

**F1–F5 notes.** Panel pages: Orders (search and filters), Today, Refunds, Cash, Earnings, Cleaners, Dispatchers.
Details in `server/README.md` (Dispatching). Two new migrations: `dispatchers` + `dispatcher_sessions` +
`order_events.dispatcher_id`; `orders.refunded_at/by` and `cash_received_at/by`. New payment status `refunded`
(shown in the app). New env `CLEANER_SHARE_PERCENT` (default 50). Owner steps after deploying:
1. Sign in as `admin` with `ADMIN_PASSWORD`, add a login per dispatcher under Dispatchers. Changing `ADMIN_PASSWORD`
   afterwards does not change the `admin` password (change it on the Dispatchers page, or remove `admin` once
   another login exists). A forgotten password: `dispatch.js set-password <login> <password>` (see DEPLOY.md).
2. (Replaced by H15: `CLEANER_SHARE_PERCENT` is gone, our fee is 15%.)
3. "Mark refunded" only records the refund; the money is sent back in the payment provider's cabinet (A3).

## G. Security leftovers from the audit

| # | Item | Agent | Status |
|---|------|-------|--------|
| G1 | Daily cap on sign-in codes per phone | security | done |
| G2 | Limit on open orders and photos per client | security | done |
| G3 | Store session tokens hashed, without signing anyone out | security | done |
| G4 | Hardening round: password and panel-login guesses counted before the slow check, IPv6 /64 counted as one client, unknown emails count too, 10-15 s timeouts on Telegram/Resend/Expo, photo signatures and webhook secret kept out of the request log, upload magic-byte check, graceful shutdown, loud startup warnings (`PAYMENTS=test`, `SHOW_CODES=1`, missing `TRUST_PROXY`) | security | done |
| G5 | `POST /orders` idempotency key (server) and `GET /orders?limit&before` paging with `X-Has-More` (server). The app sends the key already | developer | done (server) |
| G6 | App adopts the order-list paging (`/orders?limit=20`, "Show older" by `before`); today the app loads the whole list and only the home screen hides old orders | developer | done |
| G7 | Panel login lockout per user: today 10 wrong passwords block the client address for 15 minutes, a spread-out guess at one login is not stopped | security | todo (owner: decide) |
| G8 | Backups: `restore.sh` puts the original database back if a restore fails and has `--dry-run`; the photo backup refuses an empty source over a non-empty backup and caps deletions per run | developer | done |

## H. Cleaners in the app (phase 2) and sign-in without Telegram

| # | Item | Agent | Status |
|---|------|-------|--------|
| H1 | Phone + password sign-in next to the Telegram code; set/change it in Account | developer, security | done |
| H2 | Apply as a cleaner in the app; dispatcher approves or rejects in the panel | developer | done |
| H3 | Areas: Yerevan districts and the 10 provinces; orders outside Yerevan get their province from the map | developer | done |
| H4 | Dated free periods (days + hours); cleaners with the app are booked only inside them | developer | done |
| H5 | Verification: selfie, ID, kit checklist and photo; Approve only once they are in | developer, security | done |
| H6 | On-duty switch | developer | done |
| H7 | Her jobs in the app: confirm / can't come, On my way → Start → Finish with a timer, cash to collect | developer | done |
| H8 | Pushes to cleaners (new job, moved, cancelled, taken off) and to applicants (approved, rejected) | developer | done |
| H9 | Panel: Clients page (look up by phone, set a new password for someone who forgot it) | developer | done |
| H10 | Cleaner pay: our fee is 20% of the final price of each job (after any on-site recalculation), whatever it comes to; the cleaner gets the rest. No pay by the timer. Orders settled before the change keep their stored 15% fee. The real bank split needs the payment provider (A3) | developer | done |
| H15 | Service fee 15% on each confirmed order, cleaner ledger (card credit, cash fee), balance and payout requests (cleaner API, panel Payouts page, manual adjustments, cash handover), stats split into fees and shares | developer | done |
| H11 | Automatic dispatch: offer a new order to the nearest free cleaner (home pin), one at a time, 3 → 25 km | developer | done |
| H30 | Cleaner screen: earnings card (balance, waiting for confirmation, ledger rows), payout IBAN and Withdraw with confirmation; cash/card fee lines on job and offer cards (card share is worked out from size and add-ons, as the job has no price field) | developer | done |
| H12 | Cleaner's home pin ("where you start from"), needed to apply | developer | done |
| H13 | Order form: "Use my current location"; the map also finds the town (saved on the order) | developer | done |
| H14 | Live cleaner location while on duty, for dispatch (instead of the home pin) | developer | todo (blocked: Yandex free terms forbid showing mobile employees live on the map; needs a paid JS API licence) |
| H16 | Sign-in without Telegram by email + password; forgot password by an emailed code (Resend) | developer, security | done (owner: Resend account + verified sender domain for real emails) |
| H15 | Client sees the cleaner on the way: map + estimated minutes; her phone shares location in the background | developer | done |
| H17 | Guided face capture for the selfie, like in banks: the camera detects a face, asks her to look up, down, left and right to get the whole face, and to take off glasses, hat and similar; refuses photos with no face, several faces, a covered face or a bad picture; ID photos get a framing guide and a sharpness check. Today the selfie accepts any photo | developer, security, ui-ux | done (on the phone; needs a development build to test; owner: test on two real phones, check the hy/ru texts). Selfie only: ID photo framing and sharpness check is H18 |
| H19 | A cleaner application is a draft until the selfie and ID front are uploaded; "Submit application" sends it; drafts untouched for 14 days are deleted; waiting applicants without both photos became drafts | developer | done |
| H20 | Free time per day: own hours per day, several ranges a day, presets, copy to other days, day overview with edit/remove (`POST /cleaner/periods` with `days`) | developer, ui-ux | done |
| H21 | Dispatch edge cases: offers taken back when a cleaner goes off duty, is deactivated or loses her time; atomic accept; rounds resume after a restart; a cleaner who can't come sends the order back to searching (client pushed); orders the offers gave up on, and orders without a pin, are in the panel banner; the client is told an operator will call | developer | done |
| H22 | Stuck and stale orders: the scheduler cancels unpaid card orders after 30 min and searching orders past their start (client pushed); the dispatcher can cancel on-the-way/in-progress jobs and send an on-the-way back to assigned (client pushed "hasn't left yet"); a cleaner can't tap "On my way" more than 3 hours early (`too_early`); an unpaid card order can't be assigned or finished | developer | done (owner to confirm the 30-minute, 3-hour and auto-cancel rules) |
| H23 | Payment safety: the order is reserved while a payment is created (no double charge), price changes blocked meanwhile, provider idempotency key per attempt, the scheduler sweeps pending payments and recent failed ones of cancelled orders into `refund_due` and closes unpaid pages | developer, security | done (reservation is per process: run one API process) |
| H24 | Yandex route time on "on the way" (Distance Matrix, refreshed every 5 min), stale ("location not updating") and estimate states; the card says "updated HH:MM" | developer | done (needs the A7 key) |
| H25 | Booking window is 14 days and refreshes at midnight and on return to the app; "Book again" fills only untouched fields; deleting a cleaner's account returns her jobs to dispatch | developer | done |
| H26 | Dispatchers get no push or email when an order needs a cleaner by hand (only the panel banner) | developer | done (Telegram alert to the owner, H49) |
| H27 | Privacy policy and store forms name the ML Kit face detector's diagnostics sent to Google (store forms done in `store/listing.md`; the policy text in `server/src/legal/privacy.ts` now says it) | ui-ux | done (privacy policy names it in hy/ru/en; owner accepts the hy/ru wording for now) |
| H28 | Reliability score per cleaner (0-100 from her last 50 jobs and offers: completion, acceptance, client rating, lateness; neutral 50 under 5 jobs), stored, recomputed on events and nightly, shown on the panel's Cleaners page | developer | done |
| H29 | Smarter automatic dispatch: inside a radius ring, offers rank by arrival minutes less a reliability bonus (at most 8 min), fairness tie-break within 3 min, distance from her previous job when it ended within 3 h | developer | done |
| H30 | Travel-aware availability: gap between a cleaner's jobs of drive time + 15 min (flat 30 min without pins), in offers and booking slots (slots shown before an address is picked use the flat gap) | developer | done |
| H31 | Quality loop, work photos: the cleaner takes before (optional) and after (at least one, `after_photo_required`) photos in the app, up to 6 each, in private photo storage; the client sees them on the order screen once done, the dispatcher in the panel | developer, ui-ux | done (camera steps untested on a phone) |
| H32 | Quality loop, confirmation: after done the client has 24 h to confirm ("Looks good", with the rating) or report a problem (text of at least 10 characters, up to 4 photos); reminder push after 12 h; the scheduler confirms by itself; the cleaner is pushed | developer, ui-ux | done (24 h / 12 h are owner-confirmable constants in `shared/types.ts`; hy/ru texts need a native check) |
| H33 | Quality loop, disputes: panel list with a count badge, report and photos beside the cleaner's, settle as cleaner right / partial / client right (card payment goes to `refund_due`); earnings count confirmed jobs only, waiting and disputed shown apart | developer | done (no automatic money moves for "partial") |
| H34 | Panel stats page `/admin/stats` (7/30/90 days): orders, cancel rate, time to assign, auto vs hand, rating, disputes, payments, revenue, refunds, top cleaners | developer | done |
| H18 | ID photos (front/back): a framing overlay and a blur/too-dark check. Needs an own camera screen and pixel analysis; the face detector chosen for H17 does not give them | developer, ui-ux | todo |

**H17 notes (decided: on the phone).** The owner chose a free on-device check, no paid verification service for now.
Built with Vision Camera 5 + ML Kit face detection (`react-native-vision-camera-face-detector`): needs a development
build, not Expo Go (Expo Go and the web fall back to the plain camera, flagged for the dispatcher). Never run on a
phone yet. Details, thresholds, limits and the device test list: `docs/face-capture.md`. Liveness is easy to cheat and
the server can't re-check it, so the dispatcher's manual check stays. If cheating shows up, option 2 is a verification
service (Sumsub, Veriff, Onfido, Persona or a local one): real liveness, ID reading and selfie-to-ID matching, a cost per
check, photos sent to a third party (privacy policy and store forms must say so). The capture flow lives in
`src/components/FaceCapture.tsx`, used by `src/components/CleanerVerification.tsx`.

**H notes.** Details are in `server/README.md` (Sign-in; Cleaners: "Cleaners in the app", "Verification").
Decisions taken: password sign-ups don't prove the phone (a Telegram code later takes the account back);
verification photos are checked by a dispatcher, not a paid KYC service, and kept while she works with us.
A cleaner in the app sees address, district, pin, time, job and cash to collect, but not the client's name,
phone or notes (the privacy policy says so); if cleaners should see notes (door codes), change the policy too.
Dispatch (H11): offers go out one at a time, 2 min to answer for "as soon as possible", 15 min for a booked time;
numbers in `server/src/services/dispatch.ts`. Cleaners added in the panel (no app, no home pin) are only assigned
by hand. Owner to-do: the hy/ru texts of these screens were written by the agent and need a native check; test the
camera steps on a development build (Expo Go can't be used for the store build anyway).

## Order of work

1. Now, in parallel: **B1** deploy kit · **C1+C2+C3** account deletion and legal pages ·
   **D1+D2** real slots and Yerevan time · **G1–G3** security · **B4+B5** store config and icon · **B8** tunnel restart.
2. Next: E1 push, F1–F5 panel, D3–D4, E2, B2–B3, B6.
3. As soon as the owner delivers accounts: A1–A6, B7.
| H34 | Trusted cleaner card for the client: Verified badge (approved with selfie + ID on file), jobs done, with us since month/year, her short bio (140 chars shown, 200 saved via `PUT /cleaner/about`, editor with counter on her screen), on the order screen in every state; additive fields, no phone/pin/documents added | developer | done |
| H35 | Promo codes (retention): dispatchers create codes in the panel `/admin/promo` (percent 1-50 or fixed AMD, Yerevan dates, max total and per-client uses, first order only, on/off, note) with uses and the orders per code; the order form has a Promo code field with Apply (`POST /orders/promo`, rate-limited) showing the discounted total; `POST /orders` takes `promoCode`, re-checks it and counts the use in the same transaction; cancelling before assignment gives the use back | developer | done (the discount is paid by the platform and kept in `orders.discount`; whether cleaner pay counts it is an owner decision; repeat bookings do not carry the code) |
| H36 | Same cleaner again: heart on a done job (up to 5 favourites, cleaner sees only a count), "Prefer" chips on the order form (Book again preselects), preferred cleaner offered first ignoring the radius, slots for her, panel note | developer, ui-ux | done |
| H37 | Order form: an info button next to Deep cleaning and Window washing opens the list of what each includes (hy/ru/en). The lists follow what cleaning services commonly include (deep: oven, microwave and hood, cabinets, limescale, tile joints, baseboards and doors, radiators and switches, light fittings and cobwebs, behind movable furniture; windows: glass, frames and sashes, tracks and seals, mosquito nets, balcony glazing) | ui-ux | done |
| H38 | App colours: blue #2563EB (primary), green #16A34A, soft blue #DBEAFE, soft green #DCFCE7, page #F8FAFC, dark text #0F172A (`src/theme.ts`; darker blue/green only for small text on the soft fills, for contrast). Still old ink/tuff: app icon, splash and adaptive icon (`app.json`, `assets/source`, re-render with `scripts/render-icons.sh`), store screenshots, the panel and the legal/support pages | designer | done (owner: icon, splash, screenshots, panel colours) |
| H39 | Bottom tab menu: Home (active orders, Order a cleaning card, Your jobs for approved cleaners), Services (a card per service from `src/lib/services.ts`: included, add-ons with info, from price), History (Active then Past cards, Show older, pull-to-refresh), Profile (the old account screen); `/account` redirects to Profile; order, map and cleaner screens stay stack screens above the tabs (hy/ru/en) | developer, ui-ux | done |
| H40 | The app is called Maven: every visible text (app name, texts in hy/ru/en, emails, pushes, SMS, legal and support pages, panel title, card payment description, store listing) says Maven. Technical names still say havaqarar: Expo slug and scheme `havaqarar`, bundle id and Android package `am.havaqarar.app` (cannot change after the first store upload: decide now), secure-storage keys, the database file `havaqarar.db`, the panel cookie, the placeholder domain havaqarar.am, the Docker names. Icon, splash and store screenshots still show the old name/art | owner, developer | done (owner: bundle id, domain, icon and splash) |
| H41 | Order form simplified and General cleaning split out: no photo upload and no promo code field when ordering (server photo and promo endpoints, the panel Promo page and `api.checkPromo`/`uploadPhoto` stay, unused by the app; the order screen still shows photos an order already has); General cleaning (`deep`) is its own service card on Home and Services (`/order/new?service=general`, from price includes the surcharge), the form for Cleaning has no deep toggle (Window washing stays an add-on); Book again takes the service from the old order. Order cards in History cannot say "General cleaning" yet because `OrderSummary` has no `deep` field (needs a server change); the order screen title does | developer | done |
| H42 | Service descriptions say what is NOT included (Services cards and the order form's What's included): regular cleaning excludes oven/fridge/cabinet insides, windows, post-renovation cleaning, laundry/ironing/dishes, mould and hazardous waste, heavy furniture and ladder work; general cleaning excludes windows and the rest. The lists are my wording: owner to confirm, then edit `notIncluded.*` in `src/i18n/*.json` | ui-ux | done (owner: confirm the lists) |
| H43 | Guest mode: the app opens without signing in. Home is the greeting plus one Order a cleaning button (active orders live on History, Your jobs on Profile); a guest sees a "You are a guest" card with Register / Sign in on Home, History and Profile (Profile keeps language, help and the legal pages, no account actions). `/order/new` is open to guests (prices, slots; no favourites or Book again); pressing Book saves the form in `useOrderDraft` and opens login, and the form is restored after signing in. Everything else stays behind `Stack.Protected` in `src/app/_layout.tsx`; sign-out and account deletion land on Home. Server: `GET /slots` is public read-only (guests limited to 600 lookups per address and hour; `exclude`/`preferred` need a session), noted in `server/README.md`. | developer | done |
| H44 | Placeholder prices that look like prices but are not round: every price the client sees (size prices 10 200 / 15 800 / 20 700 / 25 800 / 30 200, windows 4 700, the deep add-on, the weekend surcharge, the total) is a multiple of 100 whose hundreds figure is 2, 3, 7 or 8 (`snapPrice` in `shared/pricing.ts`); the total is snapped, promo-discounted totals too (floor 1 200), and the snapping difference is folded into the last line when that keeps it allowed, else `Price.rounding` (not stored: total = lines + rounding). Owner to confirm the real prices | developer | done |
| H45 | Registration needs only a name, a password and its repeat: the name is the unique login (case-insensitive, Unicode-aware, `name_taken`), no phone and no email. Login takes a name or an email (old email shape still works). `users.phone` and `email` are nullable (users table rebuilt, tested on a database with data); the phone is a required field on the order form (prefilled, editable, kept in the guest draft) sent inside `POST /orders` (`phone_required`, `phone_taken`), with a per-order `contact_phone`. Forgot password says it needs an email and offers the Telegram code; Profile can add an email and choose a login name. Panel Clients finds by phone, name or email and copes with no phone. Decisions in `server/README.md` (Sign-in). The saved card in Profile is a separate task. | developer | done |
| H46 | Saved card (mock): Profile "Payment card" (add with number/expiry/CVC and the Test mode hint, or see `Visa •••• 4242, expires 08/29` and Remove; guests see none); server `saved_cards` keeps only brand, last4, expiry and an opaque token, test mode accepts only the known test numbers (`card_test_only`), card fields are in the scrub lists; an order paid by card with a saved card is charged at once (`useSavedCard`, `chargeToken` on the test provider) and the order form shows `Card •••• 4242` or an "Add a card in Profile" link. See `server/README.md` (Saved card) | developer, security | done (mock: the real adapter in A3 replaces tokenizing) |
| H47 | Welcome dialog on first launch (Home): what Maven is, every cleaner is verified (selfie + ID), the price is fixed and shown before booking, pay cash or card; buttons Order a cleaning / Got it; shown once per device (hy/ru/en). Owner: confirm the wording, esp. the claim that every cleaner is verified (true for cleaners who applied in the app; panel-added ones have no documents) | ui-ux | done (owner: confirm wording) |
| H48 | Reserve cleaners: a panel checkbox marks a cleaner as reserve; when no one is found within 25 km one reserve round asks them at any distance, the client gets a `no_worker_nearby` push and an order `fromReserve` flag, and the app shows a "No worker found near you" dialog once per order (hy/ru/en) | developer | done |
| H49 | Faster cleaner applications, heard at once: a "Step N of 5" progress card in the app (tappable checklist, one next action; draft or pending without kit), push reminders to a draft applicant after 2 h / 2 d / 7 d (3 at most, daytime, `draft_reminders`), Telegram alerts to the owner for a submitted application, an order needing a dispatcher, a dispute and a payout request (`services/ownerAlerts.ts`, `ALERT_TELEGRAM_*`, `docs/owner-alerts.md`; 20 per minute at most), and the panel's applications list shows "waiting 3 h", oldest first, highlighted after 24 h. Owner: create the bot and set the two variables | developer | done |
| H50 | What a regular cleaning covers now follows the owner's own cleaner interview notes (vault, 'Հարցեր հավաքարարին'): dusting all areas and furniture, vacuuming and washing all floors, kitchen surfaces, stove and sink, fridge inside and outside (moved from general cleaning), the whole bathroom with all fixtures and tiles, mirrors and glass, emptying the trash. General cleaning keeps oven and cabinet insides, limescale, baseboards, doors and frames, behind and under furniture. Owner: confirm | ui-ux | done |
| H51 | UX review fixes: splash and Android icon background in owner blue #2563EB (icon art re-rendered), 44pt language toggle, 12pt tab labels and chip captions, History tab renamed Orders, readable disabled buttons, dialogs focus their title, `tuff` tokens renamed `heroSoft` (a `tuff` alias stays only for the frozen `mapHtml.ts`), danger red #DC2626 with `dangerDark` for text, one word for cleaners (cleaner / հավաքարար / клинер). Checked 2026-11-11: the Armenian Services tab label (105 px) was wider than a tab on a 360 dp phone, now shrinks to fit; three Russian phrases fixed to agree with клинер. Still on a real phone: the splash shows the icon art as a dark square on the green background. | developer | done |
| H52 | Visual review fixes (390 px web): tab bar sized for the 12pt label plus the bottom safe-area inset; language toggle compact and inside the 16 px margin (Armenian chip ՀԱՅ); Services cards with price and Order under the title, collapsible What's included (open) and Not included (closed), plain check icons; guest cards on Orders and Profile with an icon and one more line; order form reordered (size and price first, note a collapsed row); on-the-way ages in hours and days, and no map or old estimate for a position older than 3 hours (call button); cleaner screen titled "My work" once approved, Withdraw looks secondary when unavailable | developer, ui-ux | done |
| H53 | Services cards: every section (What's included, Not included, each add-on) starts closed; the client opens the one she wants. Edit order: `POST /orders/:id/edit` and an Edit order screen (hy/ru/en) change the address text, notes and contact phone until the order is done or cancelled, and the size and window washing while it is still waiting for a cleaner or assigned (same capacity, card-payment and keep-the-cleaner rules as Change time; `promo_price_change` on a promo order; the map pin stays). Every change is an `edited` event with old and new values; each client order event now says who made it (`actor`: you, Maven team, cleaner, automatically) and the order screen has an Order history card, newest first. The panel history shows the changes; the cleaner gets a "Job details changed" push | developer, ui-ux | done (owner: the cleaner does not confirm again after a size change) |
| H54 | Apartment area: the order form asks for the area in m² (required) next to the rooms; the larger of the two sets the price and hours (caps: studio ≤35, 1 room ≤50, 2 ≤75, 3 ≤100, 4+ ≤130 m²; above 130 m² +230 ֏ per m² and +1 h per 30 m²). A note under the field says an approximate area is enough, up to 15% off is fine, more and the price is recalculated on site; another says when the area prices it as a larger size. Saved on the order (`area_m2`) and repeat bookings, editable in Edit order before the job starts, shown on the order screen, the cleaner's job, the reminder and the panel; free times use the longer job. Older app builds without an area are priced by rooms. Owner: confirm the area caps and the per-m² price; recalculating the price on site has no flow yet (neither the cleaner nor the panel can change the size or area; only the client in Edit order) | developer | done (owner: confirm caps and price) |
| H55 | Price recalculated on site: the panel order page has a Measured on site card (rooms + m²) while a cleaner is on the job or it is done and not yet settled. Within the 15% the client was promised (same rooms) it is refused; otherwise the price and hours follow the measurement (add-ons, weekend rule and a promo's discount in dram kept), recorded as a `remeasured` event by the team, and the client and cleaner get a push. The dispatcher agrees it with the client by phone first. A paid card order keeps `card_charged`: a higher price is paid to the cleaner in cash (her job card and the client's order say how much; her ledger counts her share less that cash), a lower one is a refund listed on the panel's Refunds page until marked sent. Owner: the numbers (caps, per-m² price) are still placeholders | developer | done |
| H56 | Area picker: the order form and Edit order show area range buttons (0–35, 36–50, 51–75, 76–100, 101–130, 130+ m², one per price) with an optional exact m² field on the right; a typed figure wins, and 130+ needs the exact figure. A picked range is saved as its max with `area_exact` = 0 and shown as the range ("51–75 m²") to the client, cleaner, reminder and panel; on-site recalculation accepts 15% under the range's min to 15% over its max. History stores the area as text | developer, ui-ux | done |
