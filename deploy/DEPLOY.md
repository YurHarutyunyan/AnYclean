# Putting Havaqarar on a server

This runs the API and the dispatcher panel on one small Linux server, with HTTPS and continuous backups.
Three programs run side by side (Docker starts and restarts them):

- **api**: the Havaqarar server and the panel at `/admin`.
- **caddy**: the front door. It gets the HTTPS certificate by itself and passes requests to the API.
- **litestream**: copies every change of the database to cloud storage within seconds.

Customer photos are kept on the server disk (`/data/uploads` in the `data` volume) and are **not** in the
Litestream backup yet (backlog item B2).

## 1. What to buy

- **A server (VPS)**: Ubuntu 24.04, 1–2 CPU, 2 GB RAM, 20+ GB disk. Hetzner CX22, DigitalOcean, or a local
  Armenian host all work (about $5–10 a month).
- **A domain** (e.g. `havaqarar.am`). The API will live at a subdomain such as `api.havaqarar.am`.
- **Backup storage**, S3-compatible: Cloudflare R2 (free up to 10 GB), Backblaze B2 or Hetzner Object Storage.
  Create a bucket (e.g. `havaqarar-backup`) and an access key that may read and write only that bucket.
  Write down: bucket name, endpoint address, access key id, secret key.

## 2. Point the domain at the server

At your domain registrar's DNS settings, add an **A record**: name `api`, value = the server's IP address.
Wait until `ping api.havaqarar.am` shows that IP (minutes, sometimes an hour).

## 3. Prepare the server (once)

Log in (`ssh root@<server-ip>`) and run:

```bash
curl -fsSL https://get.docker.com | sh            # installs Docker and "docker compose"
git clone <the Havaqarar repository address> havaqarar
cd havaqarar/deploy
cp .env.example .env
nano .env                                        # fill it in, see below; save with Ctrl+O, exit with Ctrl+X
```

In `.env` fill in at least:

| Setting | What to put |
| --- | --- |
| `DOMAIN` | `api.havaqarar.am` |
| `ACME_EMAIL` | your email |
| `PUBLIC_URL` | `https://api.havaqarar.am` |
| `ADMIN_PASSWORD` | switches the panel on and is the first login (`admin`), 16+ characters: run `openssl rand -hex 16` and paste the result |
| `CLEANER_SHARE_PERCENT` | the cleaners' share of each order total on the earnings page (default 50) |
| `TELEGRAM_GATEWAY_TOKEN` | the token from gateway.telegram.org (without it nobody can sign in) |
| `LITESTREAM_*` | the bucket, endpoint and keys from step 1 |

Leave `SHOW_CODES` and `PAYMENTS` empty on the real server. Only ports 22, 80 and 443 need to be open.

## 4. Start

```bash
docker compose up -d --build
```

The first start takes a few minutes (it builds the server). Then check:

```bash
docker compose ps                                # all three "Up", api "(healthy)"
curl https://api.havaqarar.am/health             # {"ok":true}
docker compose logs litestream | tail            # "snapshot written" means the backup works
```

Open `https://api.havaqarar.am/admin` and sign in as `admin` with `ADMIN_PASSWORD`. Under Dispatchers give every
dispatcher their own login (then you can change or stop using `admin`; changing `ADMIN_PASSWORD` later does not change
the `admin` password). A forgotten password is reset with
`docker compose exec api node dist/scripts/dispatch.js set-password <login> <new password>`. Add cleaners in the panel, or:

```bash
docker compose exec api node dist/scripts/dispatch.js add-cleaner "Name" +37491000000
```

The app must be built with `EXPO_PUBLIC_API_URL=https://api.havaqarar.am`.

If the API keeps restarting, `docker compose logs api` says why (for example "Not starting: ... ADMIN_PASSWORD").

## 5. Update to a new version

```bash
cd ~/havaqarar && git pull
cd deploy && docker compose up -d --build
```

The database is kept; new database changes are applied when the server starts. Requests in the few
seconds of the restart fail and the app retries.

## 6. Restore from backup

When the server's disk is lost or the database is broken, on the same or a **new** server (steps 2–3 done,
same `.env`):

```bash
cd ~/havaqarar/deploy
./restore.sh
```

It stops the API, moves any current database aside (into `before-restore-<time>` inside the data volume),
downloads the latest backup, and starts everything again. Then check `/health` and the panel.
Litestream keeps a week of history.

## Everyday commands

```bash
docker compose logs -f api        # live server log (sign-in, orders, cleaner SMS until a provider is connected)
docker compose up -d              # apply a changed .env (restarts what changed)
docker compose down               # stop everything (data is kept)
```

Never run `docker compose down -v`: `-v` deletes the database and photos on the server.
