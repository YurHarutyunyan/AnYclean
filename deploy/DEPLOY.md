# Putting Havaqarar on a server

This runs the API and the dispatcher panel on one small Linux server, with HTTPS and continuous backups.
Three programs run side by side (Docker starts and restarts them):

- **api**: the Havaqarar server and the panel at `/admin`.
- **caddy**: the front door. It gets the HTTPS certificate by itself and passes requests to the API.
- **litestream**: copies every change of the database to cloud storage within seconds.

Customer photos are private: the app and the panel get them through the API, which checks who is asking.
They are kept either on the server disk (`/data/uploads` in the `data` volume, copied to the backup bucket once a
day, see "Photo backups") or in a private S3-compatible bucket of their own (see "Photos in a bucket").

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
| `SENTRY_DSN` | optional, see "Error tracking and uptime" |
| `PHOTOS_S3_*` | optional, see "Photos in a bucket" |

Leave `SHOW_CODES` and `PAYMENTS` empty on the real server. Only ports 22, 80 and 443 need to be open.

## 4. Start

```bash
docker compose up -d --build
```

The first start takes a few minutes (it builds the server). Then check:

```bash
docker compose ps                                # all three "Up", api "(healthy)"
curl https://api.havaqarar.am/health             # {"ok":true} (it also checks the database)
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
downloads the latest backup, brings back the photos from their last daily copy (only when they are on the server
disk; photos in a bucket stay where they are), and starts everything again. Then check `/health` and the panel.
Litestream keeps a week of history; the photo copy is the state of last night.

## Photo backups (photos on the server disk)

Litestream backs up only the database. While photos are on the server disk (`PHOTOS_S3_BUCKET` empty), copy them
to the same backup bucket (under `photos/`) once a day. Test it once by hand (the first run fails with
"directory not found" until a customer has uploaded a photo):

```bash
cd ~/havaqarar/deploy && docker compose run --rm photo-backup
```

Then add a daily job: run `crontab -e` and add this line (03:30 server time every night):

```
30 3 * * * cd /root/havaqarar/deploy && docker compose run --rm photo-backup >> /var/log/havaqarar-photo-backup.log 2>&1
```

The copy mirrors the server: photos removed there (deleted accounts, the cleanup) disappear from the backup the next
night. `./restore.sh` brings the photos back together with the database.

## Photos in a bucket (optional)

Instead of the server disk, photos can live in a private S3-compatible bucket, so a lost server loses no photos
and the disk doesn't fill up. Cloudflare R2 works well (free up to 10 GB, no download fees):

1. Create a **second** bucket, e.g. `havaqarar-photos` (not the backup bucket), keep it private (no public access),
   and an access key that may read and write only that bucket.
2. In `.env` set `PHOTOS_S3_BUCKET`, `PHOTOS_S3_ENDPOINT`, `PHOTOS_S3_ACCESS_KEY_ID`, `PHOTOS_S3_SECRET_ACCESS_KEY`
   (`PHOTOS_S3_REGION=auto` for R2).
3. Copy the photos already on the disk to the bucket, then restart:

   ```bash
   docker compose run --rm api node dist/scripts/photos.js copy-to-s3   # safe to run again
   docker compose up -d
   docker compose logs api | grep Photos                                # "Photos: S3 bucket havaqarar-photos"
   ```

4. Remove the cron line of "Photo backups" (it is not needed any more). After a few days, when the app shows all
   photos, the old copies on the disk can go: `docker compose exec api sh -c 'rm -f /data/uploads/*'`.

Once a day the server removes photo files that no order points to any more (older than an hour) and photo records
of orders that no longer exist, on the disk or in the bucket. It only touches its own files (32-character names
under `photos/` in the bucket). To run it now: `docker compose exec api node dist/scripts/photos.js cleanup`.

## Error tracking and uptime

**Errors (optional).** Create a free project at sentry.io (platform "Node.js"), copy its DSN into `SENTRY_DSN` in
`.env` and run `docker compose up -d`. Unexpected server errors (an answer `500`) and failures of the background
jobs (cleaner reminders, photo cleanup) then show up in Sentry with an e-mail to you. Only the error message,
where in the code it happened, and the request method and path are sent; phone numbers, tokens, secrets and
e-mail addresses are removed from messages, and request contents (addresses, notes, names) are never sent.
The log says `Error tracking: Sentry` when it is on.

**Uptime.** `https://api.havaqarar.am/health` answers `{"ok":true}` when the API runs and can read the database,
and `503` otherwise. Let an outside service open it every few minutes and e-mail or text you when it fails, for
example UptimeRobot (free: 50 monitors, every 5 minutes) or Better Stack:

1. Sign up at uptimerobot.com, "Add New Monitor", type **HTTP(s)**.
2. URL `https://api.havaqarar.am/health`, interval 5 minutes, alert contact = your e-mail (and the Telegram
   integration if you want a message on the phone).
3. Optionally a second monitor of type **Keyword** on the same URL with the keyword `"ok":true`.

It also catches what Sentry can't see: the server or Caddy being down, an expired certificate, a DNS mistake.

## Everyday commands

```bash
docker compose logs -f api        # live server log (sign-in, orders, cleaner SMS until a provider is connected)
docker compose up -d              # apply a changed .env (restarts what changed)
docker compose down               # stop everything (data is kept)
```

Never run `docker compose down -v`: `-v` deletes the database and photos on the server.
