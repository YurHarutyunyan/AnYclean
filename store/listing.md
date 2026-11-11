# AnYclean store listings (App Store and Google Play)

Texts for App Store Connect and the Google Play Console in Armenian (primary), Russian and English.
Everything here describes what the app does today. **[confirm]** marks a fact the owner must check
before submitting; delete the marker (and the sentence, if it is not true) when pasting.

**Locales.** Google Play has Armenian (`hy-AM`), so Armenian can be the default listing there, with `ru-RU` and
`en-US` added. App Store Connect has **no Armenian localization**: use English (U.S.) as the primary language
and add Russian. Armenian text can still go into the English description below the English text
if wanted, and the Armenian screenshots can be used in any App Store locale. App Store keyword limits are
counted by App Store Connect; if it rejects a list as too long, drop the last words.

Facts the texts rely on, from the code:

- Prices are fixed by apartment size (`shared/pricing.ts`): studio 10 200, 1 room 15 800, 2 rooms 20 700,
  3 rooms 25 800, 4+ rooms 30 200 ֏; deep cleaning about +60%, windows +4 700 ֏, Saturday and Sunday about +10%.
  Every price is a round hundred whose hundreds figure is 2, 3, 7 or 8 (placeholders).
  **These are placeholders** [confirm]. If they change, fix the "from" price below and recapture the
  screenshots (they show the prices).
- Sign-in: phone number and a 6-digit code sent **through Telegram**, or phone number and a password
  (no SMS fallback yet, backlog A2).
- Payment: cash to the cleaner after the job. Card before the job only once the merchant contract is live
  (backlog A3) [confirm]. Until then leave the card sentences out.
- Area: all 12 districts of Yerevan. Start times 09:00 to 18:00, or "as soon as possible".
- Photos (optional), notes, a map pin, rating after the job, in-app account deletion.
- Cleaners who apply in the app send a selfie, their ID and their kit, and a dispatcher checks them before
  approving (Account › Work as a cleaner). Cleaners added in the panel skip this. A claim like "ID-checked
  cleaners" is only true if every cleaner goes through the app [confirm]; training or insurance claims need the
  owner [confirm].

Store fields that are the same in every language:

| Field | Value |
|---|---|
| Bundle id / package | `am.havaqarar.app` |
| Version | 1.0.0 |
| Primary category | App Store: **Lifestyle**; Google Play: **House & Home** |
| Secondary category (App Store) | Utilities (or leave empty) |
| Age rating | 4+ (App Store) / Everyone (IARC questionnaire: no violence, no user-to-user chat, no gambling) |
| Price | Free, no in-app purchases (the cleaning is a physical service, so a payment through a bank page is allowed outside Apple/Google billing) |
| Privacy policy URL | `https://[api domain]/legal/privacy` (add `?lang=hy` / `?lang=ru` / `?lang=en` per locale) |
| Terms (EULA) URL | `https://[api domain]/legal/terms` |
| Support URL | `https://[api domain]/support` (served by the API server; add `?lang=` per locale; set `SUPPORT_EMAIL` / `SUPPORT_PHONE` / `SUPPORT_HOURS` in `deploy/.env` first, the page shows only what is set) |
| Marketing URL | `https://[domain]` (optional) |
| Contact email / phone (Google Play) | `[email]`, `[phone]` [confirm] |
| Account deletion URL (Google Play, required) | `https://[api domain]/support` (it has a "Deleting your account" section) [confirm: Google may want a page about deletion alone] |
| Review notes (App Store) | Sign in with a password: on the sign-in screen tap "Sign in with password" and use a review account made beforehand, e.g. `091 000 000` / a long password [confirm: create it on the production server and put the number and password here]. Telegram codes are the other way in. |

Screenshots: `store/screens/ios/` (1320×2868, App Store 6.9") and `store/screens/android/` (1080×1920,
Google Play phone), `hy-1…5.png` and `en-1…5.png`. How to redo them: start `npx expo start --web --port 8092`, run
`node store/screens/src/capture.mjs` (mocks the API in the browser, writes `store/screens/src/raw/`), then
`store/screens/src/render.sh "hy en" "ios android"`. Russian: `LANGS=ru` for the capture and `"ru"` for the render
(the Russian headlines are already in `frame.html`).

---

## Հայերեն (hy, primary)

**App name** (≤30): `Հավաքարար — տան մաքրում`

**iOS subtitle** (≤30): `Տան մաքրում Երևանում`

**Google Play short description** (≤80):
`Պատվիրեք տան մաքրում Երևանում։ Ֆիքսված գին, հարմար ժամ, կանխիկ վճարում։`

**Full description** (≤4000):

```
Հավաքարարը տան մաքրման ծառայություն է Երևանում։ Պատվերը տևում է մեկ րոպե, գինը տեսնում եք նախապես, վճարում եք մաքրումից հետո։

ԻՆՉՊԵՍ Է ԱՇԽԱՏՈՒՄ
1. Նշեք ձեր շենքը քարտեզի վրա և գրեք հասցեն։
2. Ընտրեք բնակարանի չափը՝ գինն անմիջապես երևում է։
3. Ընտրեք ժամը կամ «Հնարավորինս շուտ»։
4. Մենք նշանակում ենք հավաքարար։ Հավելվածում տեսնում եք, երբ նա նշանակված է, ճանապարհին է և երբ ավարտեց։
5. Վճարում եք կանխիկ՝ մաքրումից հետո։

ԳԻՆԸ
Ֆիքսված գին՝ ըստ բնակարանի չափի, ոչ թե ժամավճար։
• Ստուդիա՝ 10 200 ֏
• 1 սենյակ՝ 15 800 ֏
• 2 սենյակ՝ 20 700 ֏
• 3 սենյակ՝ 25 800 ֏
• 4 և ավելի սենյակ՝ 30 200 ֏
Խորը մաքրում՝ +60%, պատուհանների լվացում՝ +4 700 ֏, շաբաթ և կիրակի՝ +10%։ [confirm]

ԻՆՉ Է ՆԵՐԱՌՎԱԾ
• Փոշու մաքրում բոլոր մակերեսներից և կահույքից
• Բոլոր հատակների փոշեկուլում և լվացում
• Խոհանոցի սեղանների, սալօջախի և լվացարանի մաքրում
• Լոգասենյակի և զուգարանի մաքրում ու ախտահանում
• Ապակե դռներ, հայելիներ և փայլուն մակերեսներ
• Մահճակալների հարդարում և աղբի դուրսբերում

ՈՐՏԵՂ
Երևանի բոլոր 12 վարչական շրջաններում՝ Աջափնյակ, Արաբկիր, Ավան, Դավթաշեն, Էրեբունի, Քանաքեռ-Զեյթուն, Կենտրոն, Մալաթիա-Սեբաստիա, Նոր Նորք, Նորք-Մարաշ, Նուբարաշեն, Շենգավիթ։
Մաքրումը կարելի է սկսել ժամը 9:00-ից 18:00-ն։

ՀԱՐՄԱՐ Է
• Մուտք՝ հեռախոսահամարով և Telegram-ով ուղարկված կոդով կամ գաղտնաբառով։
• Լուսանկարներ ավելացրեք, որ հավաքարարը նախապես իմանա, ինչ է սպասվում։
• Նշումներում գրեք մուտքի կոդը, հարկը կամ ընտանի կենդանու մասին։
• Զանգեք հավաքարարին անմիջապես հավելվածից։
• Մինչև հավաքարարի ճանապարհ ընկնելը պատվերը կարող եք չեղարկել անվճար։
• Մաքրումից հետո գնահատեք աշխատանքը։

Հավելվածը հասանելի է հայերեն, ռուսերեն և անգլերեն։
```

**Keywords** (iOS, ≤100, comma-separated, no spaces):
`մաքրում,հավաքարար,տնային,բնակարան,Երևան,уборка,клининг,cleaning,cleaner,Yerevan`

**What's new (1.0)**:
`Առաջին տարբերակ․ պատվիրեք տան մաքրում Երևանում, տեսեք գինը նախապես և հետևեք պատվերին։`

---

## Русский (ru)

**App name** (≤30): `AnYclean — уборка квартир`

**iOS subtitle** (≤30): `Клининг в Ереване`

**Google Play short description** (≤80):
`Уборка квартир в Ереване: фиксированная цена, удобное время, оплата наличными.`

**Full description** (≤4000):

```
AnYclean — сервис уборки квартир в Ереване. Заказ занимает минуту, цену вы видите сразу, а платите после уборки.

КАК ЭТО РАБОТАЕТ
1. Отметьте дом на карте и укажите адрес.
2. Выберите размер квартиры — цена видна сразу.
3. Выберите время или «Как можно скорее».
4. Мы назначаем клинера. В приложении видно, когда он назначен, в пути и когда закончил.
5. Вы платите наличными после уборки.

ЦЕНА
Фиксированная цена по размеру квартиры, а не почасовая оплата.
• Студия — 12 000 ֏
• 1 комната — 15 000 ֏
• 2 комнаты — 20 000 ֏
• 3 комнаты — 25 000 ֏
• 4 комнаты и больше — 30 000 ֏
Генеральная уборка: +60%, мытьё окон: +5 000 ֏, суббота и воскресенье: +10%. [confirm]

ЧТО ВХОДИТ
• Удаление пыли со всех поверхностей и мебели
• Пылесос и влажная уборка всех полов
• Столешницы, варочная панель и раковина на кухне
• Уборка и дезинфекция ванной и туалета
• Стеклянные двери, зеркала и глянцевые поверхности
• Заправка кроватей и вынос мусора

ГДЕ
Во всех 12 районах Еревана: Аджапняк, Арабкир, Аван, Давташен, Эребуни, Канакер-Зейтун, Кентрон, Малатия-Себастия, Нор-Норк, Норк-Мараш, Нубарашен, Шенгавит.
Начало уборки — с 9:00 до 18:00.

УДОБНО
• Вход по номеру телефона и коду в Telegram или по паролю.
• Добавьте фото, чтобы клинер заранее знал, что его ждёт.
• В заметках укажите код двери, этаж или про домашних животных.
• Звоните клинеру прямо из приложения.
• Пока клинер не выехал, заказ можно отменить бесплатно.
• После уборки поставьте оценку.

Приложение на армянском, русском и английском.
```

**Keywords** (iOS, ≤100):
`уборка,клининг,квартира,генеральная,окна,Ереван,մաքրում,հավաքարար,cleaning,Yerevan`

**What's new (1.0)**:
`Первая версия: заказ уборки в Ереване, цена заранее и статус заказа в приложении.`

---

## English (en)

**App name** (≤30): `AnYclean: Home Cleaning`

**iOS subtitle** (≤30): `Home cleaning in Yerevan`

**Google Play short description** (≤80):
`Book a home cleaning in Yerevan. Fixed prices, a time that suits you, pay cash.`

**Full description** (≤4000):

```
AnYclean is a home-cleaning service in Yerevan. Booking takes a minute, you see the price up front, and you pay after the cleaning.

HOW IT WORKS
1. Pin your building on the map and add the address.
2. Choose the apartment size and see the price straight away.
3. Pick a time, or "As soon as possible".
4. We assign a cleaner. The app shows when they're assigned, on the way and done.
5. Pay the cleaner in cash after the cleaning.

PRICES
A fixed price by apartment size, not by the hour.
• Studio: 12 000 ֏
• 1 room: 15 000 ֏
• 2 rooms: 20 000 ֏
• 3 rooms: 25 000 ֏
• 4+ rooms: 30 000 ֏
Deep cleaning +60%, window washing +5 000 ֏, Saturdays and Sundays +10%. [confirm]

WHAT'S INCLUDED
• Dusting all surfaces and furniture
• Vacuuming and mopping all floors
• Kitchen countertops, stove top and sink
• Bathroom and toilet cleaning and disinfection
• Glass doors, mirrors and shiny surfaces
• Making the beds and taking out the trash

WHERE
All 12 districts of Yerevan: Ajapnyak, Arabkir, Avan, Davtashen, Erebuni, Kanaker-Zeytun, Kentron, Malatia-Sebastia, Nor Nork, Nork-Marash, Nubarashen and Shengavit.
Cleanings start between 9:00 and 18:00.

HANDY
• Sign in with your phone number and a code sent to your Telegram, or with a password.
• Add photos so the cleaner knows what to expect.
• Leave notes: door code, floor, pets.
• Call your cleaner straight from the app.
• Cancel free of charge until the cleaner is on the way.
• Rate the cleaning afterwards.

The app is in Armenian, Russian and English.
```

**Keywords** (iOS, ≤100):
`cleaning,cleaner,house,apartment,maid,deep clean,windows,Armenia,Yerevan,մաքրում,уборка`

**What's new (1.0)**:
`First release: book a home cleaning in Yerevan, see the price up front and follow your order.`

### Card payment lines, for when card payments go live (A3)

Add to "How it works" step 5 and the short descriptions:

- hy: `Վճարեք կանխիկ՝ մաքրումից հետո, կամ քարտով՝ պատվիրելիս։`
- ru: `Платите наличными после уборки или картой при заказе.`
- en: `Pay in cash after the cleaning, or by card when you book.`

### Optional lines, only if true [confirm]

- en: `Every cleaner has passed an interview and a trial cleaning with us.` /
  hy: `Յուրաքանչյուր հավաքարար անցել է հարցազրույց և փորձնական մաքրում։` /
  ru: `Каждый клинер прошёл собеседование и пробную уборку.`
- Cleaning supplies: say whether the cleaner brings them (and the vacuum) — customers ask this first.

---

## Privacy answers

Derived from the code: `server/src/db.ts` (what is stored), `server/src/routes` and `src/lib/api.ts` (what the
app sends), `app.json` (permissions), `server/src/legal/privacy.ts` (the policy). Push notifications (E1) store
the phone's Expo push token, so it is declared as a device id. Crash reports (B9) are declared only for a build
with `EXPO_PUBLIC_SENTRY_DSN` set. Not in the app, so **not** declared: analytics, advertising ids, contacts,
background location, card numbers.

### What the app collects

| Data | Where in the code | Why | Linked to the user | Shared outside AnYclean |
|---|---|---|---|---|
| Phone number | `users.phone`, `/auth/code` | Sign-in, contact about the order | Yes | Telegram (delivers the code). Dispatchers see it in `/admin`; the cleaner SMS does not include it |
| Name | `users.name` | So the cleaner knows who to ask for | Yes | Dispatchers only; the cleaner SMS does not include it today |
| Address, apartment details | `orders.address` | Where the cleaner goes | Yes | Assigned cleaner (SMS) |
| Precise location (map pin) | `orders.latitude/longitude`; GPS only when "Find me" is tapped, never in the background | Where the cleaner goes | Yes | Assigned cleaner (SMS); the map provider sees the viewed area |
| Photos | `order_photos`, `/orders/:id/photos` (optional) | Show the rooms to the cleaner | Yes | Not sent to cleaners today [confirm] |
| Notes, rating and comment | `orders.notes`, rating | Job details, service quality | Yes | Dispatchers; the cleaner SMS does not include notes today |
| Order history (size, extras, time, price, payment method and status) | `orders` | Run the order, accounting | Yes | Payment provider learns the amount for card orders |
| Card details | Never touched: the provider's own page takes them | Payment | — | Collected by the payment provider, not by the app |
| Password (optional) | `users.password_hash` (scrypt hash only), `/auth/password/login` | Sign-in without Telegram | Yes | No |
| Session token | SecureStore on the phone, SHA-256 hash on the server | Keep you signed in | Yes | No |
| Cleaner applicants only: selfie, ID photos, kit photo | `cleaner_documents`, `/cleaner/documents/:kind` (camera) | Check who the applicant is before she works in people's homes | Yes | Dispatchers only; kept while she works with us, deleted on rejection or account deletion |
| Cleaner applicants only: areas, free times, a note about herself, kit list | `cleaners`, `cleaner_periods`, `/cleaner/*` | Offer her jobs where and when she can work | Yes | Dispatchers only |
| Cleaners only: home pin | `cleaners.home_lat/home_lng`, `/cleaner/home` | Offer her the nearest jobs | Yes | Dispatchers only |
| Cleaners only: live location on the way (also in the background) | `orders.cleaner_lat/lng`, `/cleaner/position`; only between "I'm on my way" and "Start cleaning", latest position only | Show the client where she is and when she'll arrive | Yes | That order's client sees it |
| Expo push token | `push_tokens`, `/push` (only after the user allows notifications) | Order status notifications | Yes | Expo and Apple/Google push services deliver the notification |
| Crash reports (only with `EXPO_PUBLIC_SENTRY_DSN`) | `src/lib/errorTracking.ts` (Sentry), personal data scrubbed | App stability | No (no user id is sent) | Sentry (service provider) |
| IP addresses in server logs | Reverse proxy / server logs, kept briefly | Security, abuse limits | Not used to identify | No |

Note: the cleaner SMS (`reminderText` in `server/src/services/reminders.ts`) holds the address, district, map link, time,
size and extras. A cleaner using the app sees the same for her assigned jobs (`/cleaner/jobs`), plus the cash to
collect; not the client's name, phone or notes. The privacy policy also mentions notes and that the cleaner "may call you"; recheck both forms
if the SMS starts carrying the client's name, phone or notes (A4).

### App Store: App Privacy ("nutrition label")

Tracking: **No** (no data is used for tracking, no third-party ads or data brokers).

| Apple data type | Collected | Linked to identity | Used for tracking | Purposes |
|---|---|---|---|---|
| Contact Info › Name | Yes | Yes | No | App Functionality |
| Contact Info › Phone Number | Yes | Yes | No | App Functionality |
| Contact Info › Physical Address | Yes | Yes | No | App Functionality |
| Location › Precise Location | Yes (the map pin; cleaners: home pin and location on the way, also in the background) | Yes | No | App Functionality |
| User Content › Photos or Videos | Yes (optional for clients; cleaner applicants' selfie, ID and kit photos) | Yes | No | App Functionality; for applicants also "Other Purposes" (identity check) [confirm] |
| User Content › Other User Content (notes, rating comments) | Yes | Yes | No | App Functionality |
| Purchases › Purchase History (orders, amounts) | Yes | Yes | No | App Functionality |
| Identifiers › User ID (account id) | Yes | Yes | No | App Functionality |
| Identifiers › Device ID (Expo push token) | Yes | Yes | No | App Functionality |
| Financial Info › Payment Info | **No** (the provider's page collects card data; Apple does not count data the provider collects) | | | |
| Diagnostics › Crash Data, Other Diagnostic Data | **Yes** in builds with the guided selfie check: the Google ML Kit face detector reports technical diagnostics (device model, OS, app id, latency, errors; no images) to Google, see `docs/face-capture.md`. Sentry crash data is added once the build has `EXPO_PUBLIC_SENTRY_DSN` (B9) | No (no user id is sent; personal data is scrubbed) | No | App Functionality, Analytics |
| Usage Data, Contacts, Browsing, Search, Health, Sensitive Info | No | | | |

Other App Store items:
- Account deletion: in the app (Account › Delete account) — meets guideline 5.1.1(v).
- Permission strings are in `app.json` (photos, camera, location when in use); they are English only.
  Localized `InfoPlist.strings` for hy/ru would be nicer for review [nice to have].
- Export compliance: `usesNonExemptEncryption: false` is already set (HTTPS only).

### Google Play: Data safety

General answers:
- Does the app collect or share any of the required user data types? **Yes**.
- Is all user data encrypted in transit? **Yes** (HTTPS; the production API must be HTTPS only, B1 Caddy).
- Do you provide a way for users to request that their data be deleted? **Yes**: in the app, and the
  account deletion URL above (Google requires a web link too).
- Shared data: transfers to service providers that act on your behalf (Telegram for the code, the payment
  provider, the SMS provider, cleaners working for AnYclean) do **not** count as "sharing" in Google's form.
  If cleaners are independent businesses rather than AnYclean's staff or contractors, mark Name, Address and
  Location as **shared** for App functionality [confirm].

| Google data type | Collected | Shared | Optional | Purposes |
|---|---|---|---|---|
| Personal info › Name | Yes | No (see above) | Required | App functionality, Account management |
| Personal info › Phone number | Yes | No | Required | App functionality, Account management, Fraud prevention/security (code limits) |
| Personal info › Address | Yes | No | Required | App functionality |
| Personal info › User IDs | Yes | No | Required | Account management |
| Location › Precise location | Yes (cleaners: also in the background, only on the way to a client) | No | Optional (the pin and "Find me" are optional) | App functionality |
| Location › Approximate location | No (the district is derived from the pin; declare only if you prefer to be broad) | | | |
| Photos and videos › Photos | Yes | No | Optional (required only to apply as a cleaner) | App functionality; Fraud prevention, security, and compliance (applicants' ID check) |
| Personal info › Other info (ID document, via its photo) | Yes, cleaner applicants only [confirm] | No | Optional | Fraud prevention, security, and compliance |
| App activity › Other user-generated content (notes, ratings) | Yes | No | Optional | App functionality |
| Financial info › Purchase history | Yes | No | Required | App functionality |
| Financial info › Payment info | No (the provider's page) | | | |
| App info and performance (crash logs, diagnostics) | Diagnostics **Yes** in builds with the guided selfie check (ML Kit reports technical diagnostics to Google; `docs/face-capture.md`). Crash logs **Yes** once the build has `EXPO_PUBLIC_SENTRY_DSN` (B9) | No (Sentry and Google ML Kit act as service providers) | Required | Analytics (app stability) |
| Device or other IDs (Expo push token) | Yes | No (Expo, Apple and Google deliver it as service providers) | Optional (only if notifications are allowed) | App functionality |
| Messages, Contacts, Calendar, Health, Web browsing, Audio, Files | No | | | |

Background location (cleaners): Google Play asks for a **location permissions declaration** and a short video
of the feature (a cleaner taps "I'm on my way", the client sees her on the map) [owner: record it on a test
build]; Apple reviews the "Always" permission text in `app.json` (`locationAlwaysAndWhenInUsePermission`). The app
asks for it only when a cleaner first goes on her way; clients are never asked.

Ephemeral processing: GPS coordinates from "Find me" only move the map; the stored item is the pin the
user confirms, which is why Precise location is declared as collected.
