#!/usr/bin/env bash
# Makes a new iPhone build and puts it on TestFlight: checks → EAS build (production) → upload to App Store Connect.
# Usage: npm run testflight            (checks, build, upload; waits until the upload is done, ~20-30 min)
#        npm run testflight -- --skip-checks
# Apple processes the upload for another 5-15 min; then the build shows on
# https://appstoreconnect.apple.com/apps/6833611428/testflight/ios
set -euo pipefail
cd "$(dirname "$0")/.."

NODE26=~/.nvm/versions/node/v26.7.0/bin
[ -d "$NODE26" ] && export PATH="$NODE26:$PATH"

skip_checks=false
for a in "$@"; do
  case "$a" in
    --skip-checks) skip_checks=true ;;
    *) echo "Unknown option: $a" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }

# The build takes the folder as it is, so code changes must be committed (notes in *.md may stay uncommitted).
dirty=$(git status --porcelain | grep -v '\.md$' || true)
if [ -n "$dirty" ]; then
  echo "Uncommitted code changes; commit them first:" >&2
  echo "$dirty" >&2
  exit 1
fi
echo "Commit: $(git log -1 --format='%h %s')"

if ! $skip_checks; then
  step "Typecheck"; npx tsc --noEmit
  step "Lint"; npx expo lint
  step "App tests"; npx jest --silent
  step "Server tests"; (cd server && npm test --silent)
fi

step "Build on EAS and upload to App Store Connect"
npx eas-cli@latest build -p ios --profile production --auto-submit --non-interactive

step "Done"
echo "Uploaded. Apple processes it for 5-15 min, then testers get it in TestFlight:"
echo "https://appstoreconnect.apple.com/apps/6833611428/testflight/ios"
