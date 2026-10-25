# Havaqarar API (phase 1)

Node + Hono + SQLite. The app talks to it via `EXPO_PUBLIC_API_URL` (see the root `.env`).

```bash
npm install
npm run seed       # adds 3 sample cleaners
npm run dev        # http://0.0.0.0:3000, restarts on change, TEST MODE: anyone can sign in
npm run dev:real-auth   # same, with real phone + password checks
npm test
```

## Dispatching (until the dispatcher panel exists)

```bash
npm run dispatch -- orders                     # all orders
npm run dispatch -- cleaners
npm run dispatch -- add-cleaner "Name" +37491000000
npm run dispatch -- assign <orderId> <cleanerId>
npm run dispatch -- status <orderId> on_the_way|in_progress|done|cancelled
```

Data lives in `data/havaqarar.db` and photos in `uploads/` (both git-ignored).
