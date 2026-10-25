# Havaqarar API (phase 1)

Node + Hono + SQLite. The app talks to it via `EXPO_PUBLIC_API_URL` (see the root `.env`).

```bash
npm install
npm run seed       # adds 3 sample cleaners
npm run dev        # http://0.0.0.0:3000, restarts on change, TEST MODE: anyone can sign in, panel password: admin
npm run dev:real-auth   # same, with real phone + password checks
npm test
```

## Dispatching

The dispatcher panel is at http://localhost:3000/admin (user `admin`). It lists open orders soonest first,
suggests cleaners (free ones first, then by rating, warning about overlapping jobs), assigns them,
moves orders through the statuses, and manages cleaners. It is on only when `ADMIN_PASSWORD` is set;
`npm run dev` sets it to `admin`. In production use a long password and HTTPS.

The CLI does the same from a terminal:

```bash
npm run dispatch -- orders                     # all orders
npm run dispatch -- cleaners
npm run dispatch -- add-cleaner "Name" +37491000000
npm run dispatch -- assign <orderId> <cleanerId>
npm run dispatch -- status <orderId> on_the_way|in_progress|done|cancelled
```

Data lives in `data/havaqarar.db` and photos in `uploads/` (both git-ignored).
