#!/usr/bin/env bash
# Brings the database back from the Litestream backup (see DEPLOY.md, "Restore from backup").
# The current database, if any, is kept in the data volume under /data/before-restore-<time>/.
# If anything fails after the API is stopped, the original files are put back and the API is started again.
#
#   ./restore.sh            restore
#   ./restore.sh --dry-run  print the docker commands instead of running them
#
# COMPOSE overrides the "docker compose" command (the tests of this script use a fake one).
set -euo pipefail
cd "$(dirname "$0")"

dry_run=0
case "${1:-}" in
  --dry-run) dry_run=1 ;;
  "") ;;
  *) echo "Usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

read -r -a compose <<< "${COMPOSE:-docker compose}"
stamp="$(date +%Y%m%d-%H%M%S)"
aside="/data/before-restore-$stamp"
db_files="/data/havaqarar.db /data/havaqarar.db-wal /data/havaqarar.db-shm"
stopped=0
moved=0

# Runs a compose command, or only prints it with --dry-run.
dc() {
  if [ "$dry_run" = 1 ]; then
    echo "[dry-run] ${compose[*]} $*"
  else
    "${compose[@]}" "$@"
  fi
}

# A shell snippet run inside the API container (as root, on the data volume).
in_volume() {
  dc run --rm --no-deps --user root --entrypoint sh api -c "$1"
}

# On failure: delete what the failed restore left, put the original files back, start the API again.
rollback() {
  status=$?
  trap - EXIT
  [ "$status" -ne 0 ] || exit 0
  echo "" >&2
  echo "RESTORE FAILED (exit $status). Putting the original database back and starting the API again..." >&2
  if [ "$moved" = 1 ]; then
    # Rollback steps must not abort each other.
    in_volume "for f in $db_files; do rm -f \"\$f\"; done; for f in $aside/*; do [ ! -e \"\$f\" ] || mv \"\$f\" /data/; done; rmdir $aside" \
      || echo "Could not put the files back by script: they are in $aside inside the data volume." >&2
  fi
  if [ "$stopped" = 1 ]; then
    dc up -d || echo "Could not start the services: run 'docker compose up -d' in the deploy folder." >&2
  fi
  echo "The site runs on the original database again. Nothing was restored." >&2
  exit "$status"
}
trap rollback EXIT

echo "Stopping the API and the backup..."
stopped=1
dc stop api litestream

echo "Moving the current database aside (before-restore-$stamp)..."
moved=1
in_volume "mkdir -p $aside && for f in $db_files; do [ ! -e \"\$f\" ] || mv \"\$f\" $aside/; done"

echo "Downloading the latest backup..."
dc run --rm --no-deps --user root litestream restore -o /data/havaqarar.db /data/havaqarar.db

# Photos on the server disk come back from their daily copy (none when they live in a bucket: PHOTOS_S3_BUCKET).
if ! grep -q '^PHOTOS_S3_BUCKET=.' .env 2>/dev/null; then
  echo "Downloading the photo backup..."
  bucket="$(grep '^LITESTREAM_BUCKET=' .env 2>/dev/null | cut -d= -f2- || true)"
  dc run --rm --no-deps --user root --entrypoint rclone photo-backup copy "backup:${bucket:-havaqarar-backup}/photos" /data/uploads \
    || echo "No photo backup found (or it failed); the database is restored anyway."
fi
dc run --rm --no-deps --user root --entrypoint chown api -R node:node /data

# The restore worked: from here on there is nothing to roll back.
moved=0
stopped=0
echo "Starting everything again..."
dc up -d
echo "Done. Check: curl https://\$DOMAIN/health"
