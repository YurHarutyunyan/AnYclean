# Havaqarar backlog: from simulation to a real service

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
| A3 | Card payments: adapter for the chosen bank/wallet (Ameriabank/Inecobank vPOS, Idram, Telcell) | developer, security | blocked (owner: contract) |
| A4 | Cleaner SMS: adapter for the chosen two-way SMS provider + inbound webhook mapping | developer | blocked (owner: provider) |
| A5 | Yandex Maps key + domain restriction | owner | blocked (owner) |
| A6 | Fiscal receipts (e-HDM) for card and cash sales | owner, developer | blocked (owner: accountant) |

## B. Production and launch

| # | Item | Agent | Status |
|---|------|-------|--------|
| B1 | Deploy kit: Dockerfile, Caddy (HTTPS), Litestream backups, `.env.example`, DEPLOY.md, health checks | developer | done |
| B2 | Photo storage outside the server disk (S3-compatible), with cleanup of orphaned files | developer | done |
| B3 | Error tracking and uptime monitoring hooks (Sentry DSN optional via env) | developer | done |
| B9 | App-side error tracking (Sentry React Native SDK; needs a native package and a development build) | developer | todo |
| B4 | Store-ready app config: bundle ids, `eas.json` build profiles, version numbers | developer | done |
| B5 | App icon and splash screen in the tuff/ink identity | designer | done |
| B6 | Store listings: descriptions and screenshots in hy/ru/en | ui-ux, designer | todo |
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

## C. Legal and store requirements

| # | Item | Agent | Status |
|---|------|-------|--------|
| C1 | Delete account in the app (Apple and Google require it): removes personal data, keeps anonymised order totals | developer, security | done |
| C2 | Privacy policy and terms pages (hy/ru/en), served by the server and linked from the app; drafts for a lawyer to check | ui-ux | done |
| C3 | Consent text at sign-up linking to the terms and privacy policy | ui-ux | done |

## D. Booking that matches real capacity

| # | Item | Agent | Status |
|---|------|-------|--------|
| D1 | Time slots come from real cleaner availability (hours, districts, existing jobs) instead of always-open slots | developer | done |
| D2 | Booking dates use Yerevan time, not the phone's time zone | developer | done |
| D3 | Client can reschedule or cancel with a clear cancellation rule | developer, ui-ux | todo |
| D4 | Repeat bookings (weekly / every 2 weeks) | developer | todo |

## E. Keeping the client informed

| # | Item | Agent | Status |
|---|------|-------|--------|
| E1 | Push notifications on status changes (expo-notifications; needs an Expo project id for production) | developer | todo |
| E2 | Clear loading and error states everywhere (home list, retry buttons) | ui-ux | todo |

## F. Dispatcher panel for daily operations

| # | Item | Agent | Status |
|---|------|-------|--------|
| F1 | Refunds: mark a refund as done; list of refunds due | developer | todo |
| F2 | Separate dispatcher logins instead of one shared password | security | todo |
| F3 | Search and filters (date, district, status, cleaner), today's schedule per cleaner | developer | todo |
| F4 | Cleaner earnings per period (for paying cleaners) | developer | todo |
| F5 | Cash collected by cleaners: record and reconcile | developer | todo |

## G. Security leftovers from the audit

| # | Item | Agent | Status |
|---|------|-------|--------|
| G1 | Daily cap on sign-in codes per phone | security | done |
| G2 | Limit on open orders and photos per client | security | done |
| G3 | Store session tokens hashed, without signing anyone out | security | done |

## Order of work

1. Now, in parallel: **B1** deploy kit · **C1+C2+C3** account deletion and legal pages ·
   **D1+D2** real slots and Yerevan time · **G1–G3** security · **B4+B5** store config and icon · **B8** tunnel restart.
2. Next: E1 push, F1–F5 panel, D3–D4, E2, B2–B3, B6.
3. As soon as the owner delivers accounts: A1–A6, B7.
