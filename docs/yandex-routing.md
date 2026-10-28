# Yandex routing (the cleaner's arrival time)

While a cleaner is on her way the client sees "About N min away, updated 14:05, by road, with traffic". The time
comes from Yandex; the server asks for it, never the app (so the key stays on the server and the phones never talk
to Yandex for this). Code: `server/src/services/routing.ts`.

## What happens

1. The cleaner taps "On my way" (or the dispatcher does). The status change is saved and answered first; then, in the
   background, the server asks Yandex for the driving time from the cleaner's latest phone position (her home pin
   when no position has arrived yet, which is normal right at the start) to the order's map pin.
2. The result is stored on the order: `eta_minutes`, `eta_distance_m`, `eta_source` (`yandex` or `estimate`),
   `eta_at` (when it was computed) and what it started from (`eta_origin`, `eta_origin_lat/lng`).
3. The scheduler (every 5 minutes, `server/src/scheduler.ts`) recomputes it for every order still on the way, from her
   latest position. The client's order screen polls every 5 s and picks the new value up.
4. When the order leaves "on the way" the stored time is cleared together with her position.

The API adds `eta: { minutes, distanceM, source, updatedAt }` to the client's order (older app builds ignore it).
When there is no stored time (no key, or nothing computed yet) the older straight-line estimate and its
stale/no-position states work as before. If Yandex fails, the stored time is the straight-line one with
`source: 'estimate'`.

Safety: one Yandex call per order per 5 minutes (the check uses the stored `eta_at`, so it survives a restart), at
most 30 calls a minute overall, a pause of 5 minutes after 5 failures in a row, an 8 second timeout, one log line
when Yandex starts failing (never the key or the URL), and a failure never fails the status change. Only two
coordinates are sent: no names, phones or addresses.

## Which API, and why

Yandex Routing API family, product **Distance Matrix API** (synchronous):

- Overview: https://yandex.com/maps-api/docs/distancematrix-api/index.html
- Quick start: https://yandex.com/maps-api/docs/distancematrix-api/quickstart.html
- Request: https://yandex.com/maps-api/docs/distancematrix-api/request.html
- Response: https://yandex.com/maps-api/docs/distancematrix-api/response.html

Request (`GET`, key in the query, no headers):

```
https://api.routing.yandex.net/v2/distancematrix?origins=<lat>,<lon>&destinations=<lat>,<lon>&mode=driving&apikey=<key>
```

- Points are **latitude,longitude** (latitude first), several separated by `|`; we send one origin and one destination.
- `mode=driving` is the default. `departure_time` (UNIX time, not in the past) is optional; without it traffic is
  forecast for the moment the request is processed, which is what we want. `traffic=disabled` would switch traffic off;
  we do not use it.
- Answer: `rows[0].elements[0]` with `status` (`OK` or `FAIL`, e.g. no road near a point), `distance.value` in meters
  and `duration.value` in seconds. Errors: 400 missing parameters, 401 missing/invalid key, 429 too many requests,
  500/504 retry later; the body then has an `errors` array.
- Limits: 40 requests/second (synchronous API), matrices up to 100 cells. Far above what we use.
- A new key takes up to 15 minutes to start working.

Why this one and not "Route details" (Router API, https://yandex.com/maps-api/docs/router-api/index.html,
`/v2/route`): both use the same key style, traffic and limits-of-the-same-kind, but the Router returns a route made of
legs and steps (we would have to add up step durations and lengths and download the polyline we never use), while the
Distance Matrix returns exactly the two numbers we need for one origin and one destination, with traffic taken into
account. (The Router's documentation lists no separate "duration in traffic" field either; `traffic_type` says
which traffic data was used.)

## Cost

About 1 + minutes/5 calls per order: one when she sets off and one every 5 minutes on the way (a 20 minute drive is
about 5 calls). Check the price per request in the console for your plan; the volume is small (a few calls per
order).

## Setting it up (owner)

1. Sign in at https://developer.tech.yandex.com (the Developer's Dashboard) or the console used for the other keys
   (https://yandex.ru/maps-api/console/keys), with the same Yandex ID.
2. Connect the product **Distance Matrix API** (Routing API family) and create a key for it. Name it e.g.
   "Havaqarar routing".
3. Leave the key unrestricted by HTTP Referer: it is used by the server, not by a browser. If the console offers an
   IP restriction, restrict it to the server's IP.
4. Put the key in `deploy/.env` on the server as `YANDEX_ROUTING_API_KEY=<key>` and restart the API
   (`docker compose up -d`). The startup log says "Arrival times: Yandex Distance Matrix" when it is on. Wait up to
   15 minutes after creating the key. Never put the key in the app, in git or in `EXPO_PUBLIC_*` variables.
5. Without the variable everything keeps working with the straight-line estimate.

## Terms warning

Like the other keys (see `yandex-maps.md`), a key on the **Free** plan is for testing only: Yandex's terms
(https://yandex.ru/legal/maps_api/en/) allow free use only in projects that are free and open to everyone, and forbid
using the service to dispatch people. Havaqarar is a paid service that sends cleaners to customers, so before
launch buy a commercial plan for the Distance Matrix API (or switch provider; the transport is one small function in
`routing.ts`). Check the current terms and price in the console.

## Privacy

Coordinates of the cleaner's position (or home pin) and of the order's map pin go to Yandex. The privacy policy
(`server/src/legal/privacy.ts`) says so; its placeholders still need the lawyer's review.
