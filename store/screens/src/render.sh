#!/usr/bin/env bash
# Renders the framed store screenshots from frame.html and the raw app screens (capture.mjs).
#   store/screens/src/render.sh [langs] [devices]    e.g. render.sh "hy en" "ios android"
# Output: store/screens/<device>/<lang>-<n>.png  (ios 1320×2868, android 1080×1920)
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
OUT="$(dirname "$SRC")"
CHROME="${CHROME:-/usr/bin/google-chrome}"
LANGS="${1:-hy en}"
DEVICES="${2:-ios android}"

for device in $DEVICES; do
  if [ "$device" = ios ]; then size=1320,2868; else size=1080,1920; fi
  mkdir -p "$OUT/$device"
  for lang in $LANGS; do
    for n in 1 2 3 4 5; do
      "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-color-profile=srgb \
        --force-device-scale-factor=1 --allow-file-access-from-files --virtual-time-budget=4000 \
        --user-data-dir="/tmp/havaqarar-render" --window-size="$size" \
        --screenshot="$OUT/$device/$lang-$n.png" \
        "file://$SRC/frame.html?lang=$lang&n=$n&device=$device" 2>/dev/null
      echo "$device/$lang-$n.png"
    done
  done
done
