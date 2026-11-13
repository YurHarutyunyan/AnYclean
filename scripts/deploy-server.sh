#!/usr/bin/env bash
# Puts the server code on the production VPS and rebuilds it (deploy/DEPLOY.md, section 5).
# Usage: npm run deploy:server                 deploy the current commit (checks first)
#        npm run deploy:server -- <commit>     deploy that commit or tag (e.g. to go back to an older version)
#        npm run deploy:server -- --status     show which commit is live
#        add --skip-checks to skip the server tests
# The server's deploy/.env and the database are left alone; a backup of /opt/havaqarar and a database snapshot
# (/data/before-deploy-*.db in the data volume, last 5 kept) are made first.
set -euo pipefail
cd "$(dirname "$0")/.."

HOST=anyclean@167.71.60.36   # root login is off; anyclean has sudo
DIR=/opt/havaqarar
HEALTH=https://api.maven-corp.site/health
KEEP_BACKUPS=5

NODE26=~/.nvm/versions/node/v26.7.0/bin
[ -d "$NODE26" ] && export PATH="$NODE26:$PATH"

ref=HEAD skip_checks=false
for a in "$@"; do
  case "$a" in
    --status) ssh "$HOST" "cat $DIR/DEPLOYED 2>/dev/null || echo 'unknown (deployed before this script)'"; exit 0 ;;
    --skip-checks) skip_checks=true ;;
    -*) echo "Unknown option: $a" >&2; exit 2 ;;
    *) ref=$a ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }

commit=$(git rev-parse --verify --quiet "$ref^{commit}") || { echo "No such commit: $ref" >&2; exit 1; }
label="$(git log -1 --format='%h %s' "$commit")"
if [ "$ref" = HEAD ]; then
  dirty=$(git status --porcelain -- server shared deploy | grep -v '\.md$' || true)
  [ -z "$dirty" ] || { echo "Uncommitted server changes; commit them first:" >&2; echo "$dirty" >&2; exit 1; }
fi
echo "Deploying: $label"
echo "Live now:  $(ssh "$HOST" "cat $DIR/DEPLOYED 2>/dev/null || echo unknown")"

if ! $skip_checks; then
  step "Server tests (on this commit)"
  if [ "$commit" = "$(git rev-parse HEAD)" ]; then
    (cd server && npm test --silent)
  else
    echo "Skipped: $ref isn't the checked-out commit (it was tested when it was made)."
  fi
fi

step "Backup of $DIR on the server"
ssh "$HOST" "set -e; f=/root/havaqarar-before-\$(date +%Y%m%d-%H%M%S).tgz; sudo tar -czf \$f -C /opt havaqarar; echo \$f;
  sudo sh -c 'ls -1t /root/havaqarar-before-*.tgz | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm --'"

step "Database snapshot (before new migrations run)"
# The database lives in a Docker volume, not in /opt/havaqarar; VACUUM INTO makes a consistent copy while the server runs.
ssh "$HOST" "set -e; cd $DIR/deploy; f=/data/before-deploy-\$(date +%Y%m%d-%H%M%S).db;
  sudo docker compose exec -T api node -e \"require('better-sqlite3')(process.env.DB_FILE).exec(\\\"VACUUM INTO '\$f'\\\")\";
  echo \$f; sudo docker compose exec -T api sh -c 'ls -1t /data/before-deploy-*.db | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm --'"

step "Send code"
git archive --format=tar "$commit" -- . ':!deploy/.env.example' | ssh "$HOST" "sudo tar -x --no-same-owner -C $DIR"

step "Rebuild and restart"
ssh "$HOST" "cd $DIR/deploy && sudo docker compose up -d --build"

step "Health check"
for i in $(seq 1 30); do
  if curl -fsS --max-time 5 "$HEALTH" >/dev/null 2>&1; then
    printf '%s (deployed %s)\n' "$label" "$(date '+%Y-%m-%d %H:%M')" | ssh "$HOST" "sudo tee $DIR/DEPLOYED >/dev/null"
    echo "Live: $label"
    exit 0
  fi
  sleep 2
done
echo "Server didn't answer $HEALTH within 60 s. Logs: ssh $HOST 'cd $DIR/deploy && sudo docker compose logs --tail 50 api'" >&2
echo "To go back: npm run deploy:server -- <previous commit>, or restore the newest /root/havaqarar-before-*.tgz" >&2
exit 1
