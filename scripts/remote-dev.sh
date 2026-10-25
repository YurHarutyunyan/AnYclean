#!/usr/bin/env bash
# Test the app on your phone from any network (mobile data, another Wi-Fi), with Expo Go.
#
#  1. A temporary public address for the API (Cloudflare quick tunnel, no account needed).
#  2. The API on that address, in test mode (sign-in codes shown in the app, test card payments).
#  3. Expo with its own tunnel for the app bundle: scan the QR code with Expo Go. Expo is restarted when
#     its tunnel drops, and the exp:// address is printed again.
#
# Anyone who learns the random tunnel address can reach this test server, so stop it (Ctrl+C) when done.
# The panel password is random unless you set ADMIN_PASSWORD.
set -euo pipefail
cd "$(dirname "$0")/.."

# Expo SDK 58 needs Node 22.13+. Switch to the version in .nvmrc when nvm is installed.
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ] && [ -s "$HOME/.nvm/nvm.sh" ]; then
  set +u
  . "$HOME/.nvm/nvm.sh"
  nvm use >/dev/null
  set -u
fi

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

# Wait for the API itself, then for the tunnel to reach it (a new trycloudflare name takes a few seconds to resolve).
api_up=""
for _ in $(seq 1 30); do
  if curl -sf "http://localhost:$PORT/health" >/dev/null; then api_up=1; break; fi
  sleep 1
done
if [ -z "$api_up" ]; then
  echo "The API didn't start on port $PORT. Last lines of $LOGS/api.log:"
  tail -n 40 "$LOGS/api.log"
  exit 1
fi

# A new tunnel address can take up to a minute to appear in DNS. Ask Cloudflare's DNS directly, so a
# "not found" cached by this computer's resolver during the first seconds doesn't hide it.
tunnel_up=""
for _ in $(seq 1 60); do
  if curl -sf --max-time 5 --doh-url https://1.1.1.1/dns-query "$API/health" >/dev/null 2>&1 ||
    curl -sf --max-time 5 "$API/health" >/dev/null 2>&1; then
    tunnel_up=1
    break
  fi
  sleep 1
done
if [ -z "$tunnel_up" ]; then
  echo "The API runs, but $API/health doesn't answer through the tunnel. Last lines of $LOGS/tunnel.log:"
  tail -n 40 "$LOGS/tunnel.log"
  exit 1
fi

echo
echo "  API:    $API"
echo "  Panel:  $API/admin   (user: admin, password: $ADMIN_PASSWORD)"
echo "  Logs:   $LOGS/api.log (sign-in codes and cleaner SMS appear here)"
echo

EXPO_PORT="${EXPO_PORT:-8081}"

# Asks Expo for its manifest until it reports the tunnel address (not 127.0.0.1 or a local IP), then prints it.
# Expo only prints a QR code in an interactive terminal, and the address can change after a restart.
print_app_url() {
  local host
  for _ in $(seq 1 90); do
    host="$(curl -s --max-time 3 -H 'expo-platform: ios' -H 'Accept: application/expo+json,application/json' \
      "http://localhost:$EXPO_PORT" 2>/dev/null |
      grep -oE '"hostUri" *: *"[^"]+"' | head -1 | sed -E 's/.*"([^"]+)"$/\1/' || true)"
    if [ -n "$host" ] && [[ ! "$host" =~ ^(localhost|[0-9.]+)(:[0-9]+)?$ ]]; then
      echo
      echo "  App:    exp://$host   (Expo Go: open this address or scan the QR code)"
      echo
      return
    fi
    sleep 2
  done
  echo "Expo's tunnel address hasn't appeared after 3 minutes; Expo will be restarted if its tunnel failed."
}

# Expo's tunnel sometimes drops ("Unexpected server response: 409") and Expo exits. Start it again each time;
# the API and the Cloudflare tunnel keep running. Ctrl+C stops everything.
trap 'exit 130' INT TERM
# Values set here win over the local-network address in .env. --clear (first start only) drops the bundler
# cache, so the app doesn't keep the API address inlined from an earlier run.
clear_cache=1
while true; do
  print_app_url &
  watcher=$!
  status=0
  EXPO_PUBLIC_API_URL="$API" npx expo start --tunnel ${clear_cache:+--clear} --port "$EXPO_PORT" || status=$?
  kill "$watcher" 2>/dev/null || true
  clear_cache=""
  echo
  echo "Expo stopped (exit code $status), probably its tunnel dropped. Starting it again in 3 seconds (Ctrl+C to quit)..."
  sleep 3
done
