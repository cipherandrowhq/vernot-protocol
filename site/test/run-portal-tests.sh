#!/usr/bin/env bash
# Builds the dashboard in sample mode and runs every portal and staff console browser test against it.
# Usage: bash test/run-portal-tests.sh   (from site/vernot; needs node 20+ and playwright with chromium)
set -u
cd "$(dirname "$0")/.."
PORTAL_DEMO=1 ADMIN_DEMO=1 node build.mjs >/dev/null || { echo "build failed"; exit 1; }
# Some tests expect the built site on :8787; the others start their own server.
(cd dist && exec python3 -m http.server 8787 >/dev/null 2>&1) & SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1
fail=0
for t in test/portal-*.browser.cjs test/admin-*.browser.cjs test/phone-390.browser.cjs; do
  [ "$t" = test/portal-clickall.browser.cjs ] && continue   # runs last: it is the slow one
  printf '== %s\n' "$t"; node "$t" || { echo "FAILED: $t"; fail=1; }
done
printf '== test/portal-clickall.browser.cjs\n'; node test/portal-clickall.browser.cjs || { echo "FAILED: portal-clickall"; fail=1; }
exit $fail
