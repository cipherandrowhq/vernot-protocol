#!/usr/bin/env bash
# Stages the first version of each npm signing kit that is not on npm yet (kit/PUBLISHING-KITS.md, step 1).
# Rehearses by default; --stage stages for real. Nothing is installable until a maintainer approves it on npmjs.com.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-}"
[ -z "$mode" ] || [ "$mode" = "--stage" ] || { echo "usage: kit/stage-new-kits.sh [--stage]" >&2; exit 2; }
sdk="$(node -p "require('./npm/package.json').version")"
if [ "$mode" = "--stage" ]; then
  [ -z "$(git status --porcelain)" ] || { echo "The checkout has changes; use a clean one." >&2; exit 1; }
  [ -n "$(npm view "@vernotprotocol/sdk@$sdk" version 2>/dev/null)" ] || { echo "@vernotprotocol/sdk@$sdk is not live yet; approve it first." >&2; exit 1; }
  echo "Signed in to npm as $(npm whoami)"
fi
npm ci
npm run build:npm
npm run smoke:kits
# The voice kit depends on the Twilio kit, so Twilio goes first.
for kit in twilio voice email chat browser pi actions n8n flowise activepieces; do
  dir="kit/vernot-$kit" name="$(node -p "require('./kit/vernot-$kit/package.json').name")"
  if [ -n "$(npm view "$name" name 2>/dev/null)" ]; then echo "$name is already on npm; skipping"; continue; fi
  if [ "$mode" = "--stage" ]; then (cd "$dir" && npm stage publish --access public); else (cd "$dir" && npm publish --dry-run --access public); fi
done
