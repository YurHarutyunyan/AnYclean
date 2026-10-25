#!/usr/bin/env bash
# Test the app on your phone from any network (mobile data, another Wi-Fi), with Expo Go.
#
#  1. A temporary public address for the API (Cloudflare quick tunnel, no account needed).
#  2. The API on that address, in test mode (sign-in codes shown in the app, test card payments).
#  3. Expo with its own tunnel for the app bundle: scan the QR code with Expo Go.
#
# Anyone who learns the random tunnel address can reach this test server, so stop it (Ctrl+C) when done.
# The panel password is random unless you set ADMIN_PASSWORD.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-3100}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(openssl rand -hex 6)}"
LOGS="$(mktemp -d)"

if ! command -v cloudflared >/dev/null; then
  echo "cloudflared is not installed. Install it with:"
  echo "  curl -fsSL -o ~/.local/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x ~/.local/bin/cloudflared"
  exit 1
fi

trap 'kill $(jobs -p) 2>/dev/null || true' EXIT INT TERM

cloudflared tunnel --no-autoupdate --url "http://localhost:$PORT" >"$LOGS/tunnel.log" 2>&1 &
API=""
for _ in $(seq 1 40); do
  API="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1 || true)"
  [ -n "$API" ] && break
  sleep 1
done
if [ -z "$API" ]; then
  echo "The tunnel didn't start:"
  cat "$LOGS/tunnel.log"
  exit 1
fi

(
  cd server
  PORT="$PORT" PUBLIC_URL="$API" TRUST_PROXY=1 SHOW_CODES=1 PAYMENTS=test ADMIN_PASSWORD="$ADMIN_PASSWORD" \
    npx tsx src/index.ts >"$LOGS/api.log" 2>&1
) &

echo
echo "  API:    $API"
echo "  Panel:  $API/admin   (user: admin, password: $ADMIN_PASSWORD)"
echo "  Logs:   $LOGS/api.log (sign-in codes and cleaner SMS appear here)"
echo

# Values set here win over the local-network address in .env.
EXPO_PUBLIC_API_URL="$API" npx expo start --tunnel
