#!/usr/bin/env bash
# Brings the database back from the Litestream backup (see DEPLOY.md, "Restore from backup").
# The current database, if any, is kept in the data volume under /data/before-restore-<time>/.
set -euo pipefail
cd "$(dirname "$0")"

echo "Stopping the API and the backup..."
docker compose stop api litestream

stamp="$(date +%Y%m%d-%H%M%S)"
echo "Moving the current database aside (before-restore-$stamp)..."
docker compose run --rm --no-deps --user root --entrypoint sh api -c \
  "mkdir -p /data/before-restore-$stamp && for f in /data/havaqarar.db /data/havaqarar.db-wal /data/havaqarar.db-shm; do [ ! -e \"\$f\" ] || mv \"\$f\" /data/before-restore-$stamp/; done"

echo "Downloading the latest backup..."
docker compose run --rm --no-deps --user root litestream restore -o /data/havaqarar.db /data/havaqarar.db

# Photos on the server disk come back from their daily copy (none when they live in a bucket: PHOTOS_S3_BUCKET).
if ! grep -q '^PHOTOS_S3_BUCKET=.' .env; then
  echo "Downloading the photo backup..."
  bucket="$(grep '^LITESTREAM_BUCKET=' .env | cut -d= -f2-)"
  docker compose run --rm --no-deps --user root photo-backup copy "backup:${bucket:-havaqarar-backup}/photos" /data/uploads \
    || echo "No photo backup found (or it failed); the database is restored anyway."
fi
docker compose run --rm --no-deps --user root --entrypoint chown api -R node:node /data

echo "Starting everything again..."
docker compose up -d
echo "Done. Check: curl https://\$DOMAIN/health"
