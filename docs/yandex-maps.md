# Yandex Maps (map pin and address)

The order map (`src/app/order/map.tsx`) is a small web page built in `src/lib/mapHtml.ts`. With
`EXPO_PUBLIC_YANDEX_MAPS_KEY` and `EXPO_PUBLIC_YANDEX_GEOCODER_KEY` set, it uses the Yandex JavaScript API v3 for
the map and the Yandex HTTP Geocoder for the address and district under the pin. Without a key it falls back to OpenStreetMap, which is fine for
development but not allowed for a production app.

## Keys (set up on 2026-10-26)

The account is the owner's Yandex ID; console: https://yandex.ru/maps-api/console/keys.
Country: Armenia (cannot be changed). Both products are on the **Free** plan:

| Key name | Product | Free daily limit | Env variable |
| --- | --- | --- | --- |
| Havaqarar app | JavaScript API | 100 map loads | `EXPO_PUBLIC_YANDEX_MAPS_KEY` |
| Havaqarar geocoder | Geocoder API | 1 000 lookups | `EXPO_PUBLIC_YANDEX_GEOCODER_KEY` |

Both keys are restricted by HTTP Referer to `havaqarar.am` and `localhost` (Key → Actions → Configure). JS API v3
only accepts keys with a referer restriction. Yandex says changes apply within 15 minutes; the new keys took
about 50 minutes, with "Invalid api key" now and then for a while after.

**The Free plan is for testing only.** Its terms (https://yandex.ru/legal/maps_api/en/) allow free use only in
projects that are free and open to everyone (4.1.1), forbid keeping Geocoder results longer than 30 days (5.1.5;
orders keep the address) and dispatching people (5.1.3). Before launch, either buy a commercial plan (the console
showed about 195 000 ₽/year each for the JS API at 500 loads/day and the Geocoder at 1 000 lookups/day) or move
to another provider. Free use also requires (4.1.3) leaving the Yandex logo, copyright and "Open in Maps" button
visible, and a "Terms of Use of the Yandex.Maps service" link in the app's About section.

## Turn it on

1. The project `.env` (git ignores it) has:
   ```
   EXPO_PUBLIC_YANDEX_MAPS_KEY=<Havaqarar app key>
   EXPO_PUBLIC_YANDEX_GEOCODER_KEY=<Havaqarar geocoder key>
   ```
2. Restart `npx expo start` (or `npm run remote`) so the variables are picked up, open a new order and then the map.
3. Check a few spots (Kentron, Nor Nork, a Kotayk village, Gyumri): the address and the district or province must
   appear under the pin.
4. For EAS builds: expo.dev → the project → Environment variables → add both variables (plain text) for `preview`
   and `production`.

## Good to know

- The key is part of the app bundle; that is normal for map keys. The HTTP Referer restriction is what protects it.
  On phones, the map page is loaded with the base URL `https://havaqarar.am` (`src/components/MapPicker.tsx`) so
  its requests carry that referer.
- If the map stays blank or the panel says "Couldn't find the address" everywhere, a key is not active yet, the
  referer list is wrong, or the day's free limit is used up (see Statistics in the console).
- Once Yandex is chosen, the privacy policy (`server/src/legal/privacy.ts`) must name Yandex Maps instead of
  "[OpenStreetMap / Yandex Maps]".
- Cleaner SMS reminders and the dispatcher panel already link pins to Yandex Maps; they need no key.
