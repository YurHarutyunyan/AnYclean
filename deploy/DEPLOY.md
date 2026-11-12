# Putting AnYclean on a server

This runs the API and the dispatcher panel on one small Linux server, with HTTPS and continuous backups.
Three programs run side by side (Docker starts and restarts them):

- **api**: the AnYclean server and the panel at `/admin`.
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
git clone <the AnYclean repository address> havaqarar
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
| `TELEGRAM_GATEWAY_TOKEN` | the token from gateway.telegram.org (without it nobody can sign in) |
| `RESEND_API_KEY`, `EMAIL_FROM` | from resend.com: an API key, and a sender such as `AnYclean <no-reply@your-domain>` on a domain you verified there (without them nobody can reset a forgotten password) |
| `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID` | optional: a Telegram bot from @BotFather and your chat id, so you hear at once about a new cleaner application, an order needing a dispatcher, a dispute or a payout request (`docs/owner-alerts.md`) |
| `YANDEX_ROUTING_API_KEY` | optional: the Distance Matrix key from the Yandex developer console, for the driving-time arrival estimate (`docs/yandex-routing.md`; without it clients see a straight-line estimate) |
| `SUPPORT_EMAIL`, `SUPPORT_PHONE`, `SUPPORT_HOURS` | the contact details on `https://api.havaqarar.am/support` (the Support URL for the app stores); set at least an email or a phone, the server warns at startup if neither is set |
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
`docker compose exec api node dist/scripts/dispatch.js set-password <login>` (it asks for the new password; a password on the command line still works but is warned about). Add cleaners in the panel, or:

```bash
docker compose exec api node dist/scripts/dispatch.js add-cleaner "Name" +37491000000
```

The app must be built with `EXPO_PUBLIC_API_URL=https://api.havaqarar.am`.

If the API keeps restarting, `docker compose logs api` says why (for example "Not starting: ... ADMIN_PASSWORD").

## 5. Update to a new version

If the server has a git checkout:

```bash
cd ~/havaqarar && git pull
cd deploy && docker compose up -d --build
```

The pilot server (`/opt/havaqarar`, no git there) is updated from a computer with the repository with one command:

```bash
npm run deploy:server                 # the current commit (server tests first)
npm run deploy:server -- <commit>     # another version, e.g. to go back
npm run deploy:server -- --status     # which commit is live
```

It does the steps below and then checks `/health`. By hand: back up the
folder, send the committed code (the server's `deploy/.env` and `deploy/.env.example` are left alone) and rebuild:

```bash
ssh anyclean@<server-ip> 'sudo tar -czf /root/havaqarar-before-$(date +%Y%m%d-%H%M).tgz -C /opt havaqarar'
git archive --format=tar HEAD -- . ':!deploy/.env.example' | ssh anyclean@<server-ip> 'sudo tar -x --no-same-owner -C /opt/havaqarar'
ssh anyclean@<server-ip> 'cd /opt/havaqarar/deploy && sudo docker compose up -d --build'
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

If a step fails (for example the backup cannot be downloaded), the script prints `RESTORE FAILED`, puts the original
database back, starts the API again and exits non-zero: the site keeps running on the old data. `./restore.sh --dry-run`
prints the docker commands without running them.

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
night. Two safeguards (`photo-backup.sh`) keep a mistake on the server from wiping the backup: the job refuses to
run (and exits non-zero, so the log shows it) when `/data/uploads` is empty or missing while the backup still has
files, for example after a fresh volume or a wrong mount; and one run deletes at most `PHOTO_BACKUP_MAX_DELETE`
files (default 100, set it in `.env`) from the backup, rclone stops past that. If you really removed that many
photos on purpose, raise the limit for one run: `PHOTO_BACKUP_MAX_DELETE=100000 docker compose run --rm photo-backup`.
`./restore.sh` brings the photos back together with the database.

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

## App crash reports (optional)

The app can report crashes and errors to Sentry too (`@sentry/react-native`). It is off unless the build has
`EXPO_PUBLIC_SENTRY_DSN`, and it never runs in Expo Go (use a development, preview or production build).
It sends unhandled errors and screens that failed to draw (the user sees "Something went wrong — Restart"), tagged
with the app version and language. Phone numbers, names, addresses, notes, sign-in codes, tokens, map coordinates,
request contents and query strings are removed first (`src/lib/errorScrub.ts`); there is no performance tracing,
no screenshots and no session replay.

1. At sentry.io create a second project, platform **React Native** (e.g. `havaqarar-app`; keep the server's
   project separate). Note its DSN, the organisation slug and the project slug. In the project's settings, under
   Security & Privacy, turn on "Prevent storing of IP addresses" (and keep "Data scrubber" on).
2. Create an Organization Auth Token (Settings → Auth Tokens); it may upload source maps and create releases.
   It is a secret: never put it in the repository, `app.json` or `eas.json`.
3. On expo.dev → the project → Environment variables, for the `preview` and `production` environments add:

   | Variable | Visibility | Value |
   | --- | --- | --- |
   | `EXPO_PUBLIC_SENTRY_DSN` | plain text | the DSN (it ends up in the app; that is normal for a DSN) |
   | `SENTRY_AUTH_TOKEN` | secret | the auth token |
   | `SENTRY_ORG` | plain text | organisation slug |
   | `SENTRY_PROJECT` | plain text | project slug, e.g. `havaqarar-app` |
   | `EXPO_PUBLIC_SENTRY_ENVIRONMENT` | plain text | optional, e.g. `preview`; defaults to `production` (`development` in dev builds) |

   (Or from the terminal: `npx eas-cli@latest env:set --name SENTRY_AUTH_TOKEN --value <token> --environment production --visibility secret`.)
4. In `eas.json`, delete the `"env": { "SENTRY_DISABLE_AUTO_UPLOAD": "true" }` blocks of `preview` and
   `production`. They are there so builds succeed while no Sentry token is set; once removed, every release
   build uploads its JavaScript source maps (and iOS debug symbols) to Sentry, so stack traces show the real code.
5. Build (`npx eas-cli@latest build --profile preview --platform android`), open the app, and check Sentry
   for the app's first session. To test a report, temporarily throw an error in a screen of a preview build.

After an over-the-air update (`eas update`), upload that update's source maps by hand:
`npx eas-cli@latest update --branch production && npx sentry-expo-upload-sourcemaps dist`
(with `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` in your shell or in `.env.local`, which git ignores).

Locally, `EXPO_PUBLIC_SENTRY_DSN=<dsn> npx expo run:android` (or a development build) sends reports from a dev
build; leave it unset normally.

## Everyday commands

```bash
docker compose logs -f api        # live server log (sign-in, orders, cleaner SMS until a provider is connected)
docker compose up -d              # apply a changed .env (restarts what changed)
docker compose down               # stop everything (data is kept)
```

Never run `docker compose down -v`: `-v` deletes the database and photos on the server.

## Server security (pilot server, 2026-11-12)

- Log in as `anyclean` (SSH key, passwordless sudo, in the docker group). **Root login is off**, and so are passwords
  (`/etc/ssh/sshd_config.d/00-hardening.conf`: also MaxAuthTries 3, no X11/agent/TCP forwarding).
- Firewall (ufw): only 22, 80, 443 open. The API port isn't published; Caddy is the only way in.
- **fail2ban** bans an address for 1 h (growing for repeat offenders) after 5 failed SSH logins in 10 min
  (`/etc/fail2ban/jail.local`; on Ubuntu 24.04 the unit is `ssh.service`, hence the `journalmatch` line).
  Check: `sudo fail2ban-client status sshd`.
- Security updates install by themselves (unattended-upgrades). When `/var/run/reboot-required` exists, reboot at a
  quiet time (`sudo systemctl reboot`, ~1 min down; the containers come back by themselves).
- Audit: `sudo lynis audit system` (hardening index 64 on 2026-11-12, before the SSH changes).
