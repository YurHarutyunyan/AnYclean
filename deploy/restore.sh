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
docker compose run --rm --no-deps --user root --entrypoint chown api -R node:node /data

echo "Starting everything again..."
docker compose up -d
echo "Done. Check: curl https://\$DOMAIN/health"
