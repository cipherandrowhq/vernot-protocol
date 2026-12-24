#!/usr/bin/env bash
# Builds the dashboard in sample mode and runs every portal and staff console browser test against it.
# Usage: bash test/run-portal-tests.sh   (from site/vernot; needs node 20+ and playwright with chromium)
# Runs a few tests at once (PORTAL_TEST_LANES, 3 by default). The ones that time motion run alone afterwards.
set -u
cd "$(dirname "$0")/.."
PORTAL_DEMO=1 ADMIN_DEMO=1 node build.mjs >/dev/null || { echo "build failed"; exit 1; }
# Some tests expect the built site on :8787; the others start their own server.
(cd dist && exec python3 -m http.server 8787 >/dev/null 2>&1) & SRV=$!
export OUT; OUT=$(mktemp -d)
trap 'kill $SRV 2>/dev/null; rm -rf "$OUT"' EXIT
sleep 1
# One test, its output printed in one piece. $1 is the file, $2 an optional argument.
one() {
  local log="$OUT/$(basename "$1").${2:-all}.log" s=$SECONDS
  if node "$1" ${2:+"$2"} >"$log" 2>&1; then r=ok; else r=FAILED; echo "$1 ${2:-}" >>"$OUT/failed"; fi
  { printf '== %s %s (%ss)\n' "$1" "${2:-}" "$((SECONDS - s))"; cat "$log"; [ $r = ok ] || echo "FAILED: $1 ${2:-}"; } >"$log.out"
  cat "$log.out"
}
export -f one
together=() alone=()
# The click-everything test is the slow one: one lane per sample account, started first.
for sc in newteam calm sandbox payg; do together+=("test/portal-clickall.browser.cjs $sc"); done
for t in test/portal-*.browser.cjs test/admin-*.browser.cjs test/phone-390.browser.cjs; do
  case $t in
    test/portal-clickall.browser.cjs) ;;
    test/portal-live-*|test/portal-dust*|test/portal-tour*) alone+=("$t") ;;
    *) together+=("$t") ;;
  esac
done
printf '%s\n' "${together[@]}" | xargs -P "${PORTAL_TEST_LANES:-3}" -L 1 bash -c 'one "$@"' _
printf '%s\n' "${alone[@]}" | xargs -P 1 -L 1 bash -c 'one "$@"' _
[ ! -s "$OUT/failed" ] || { echo "Failed tests:"; cat "$OUT/failed"; exit 1; }
echo "All $((${#together[@]} + ${#alone[@]})) runs passed."
