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
| B1 | Deploy kit: Dockerfile, Caddy (HTTPS), Litestream backups, `.env.example`, DEPLOY.md, health checks | developer | todo |
| B2 | Photo storage outside the server disk (S3-compatible), with cleanup of orphaned files | developer | todo |
| B3 | Error tracking and uptime monitoring hooks (Sentry DSN optional via env) | developer | todo |
| B4 | Store-ready app config: bundle ids, `eas.json` build profiles, version numbers | developer | todo |
| B5 | App icon and splash screen in the tuff/ink identity | designer | todo |
| B6 | Store listings: descriptions and screenshots in hy/ru/en | ui-ux, designer | todo |
| B7 | Domain, VPS, Apple and Google developer accounts, Google 14-day closed test | owner | blocked (owner) |
| B8 | `npm run remote` survives Expo tunnel drops (auto-restart Expo when its tunnel fails) | developer | todo |

## C. Legal and store requirements

| # | Item | Agent | Status |
|---|------|-------|--------|
| C1 | Delete account in the app (Apple and Google require it): removes personal data, keeps anonymised order totals | developer, security | todo |
| C2 | Privacy policy and terms pages (hy/ru/en), served by the server and linked from the app; drafts for a lawyer to check | ui-ux | todo |
| C3 | Consent text at sign-up linking to the terms and privacy policy | ui-ux | todo |

## D. Booking that matches real capacity

| # | Item | Agent | Status |
|---|------|-------|--------|
| D1 | Time slots come from real cleaner availability (hours, districts, existing jobs) instead of always-open slots | developer | todo |
| D2 | Booking dates use Yerevan time, not the phone's time zone | developer | todo |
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
