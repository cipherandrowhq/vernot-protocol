#!/usr/bin/env bash
# Builds the dashboard in sample mode and runs every portal and staff console browser test against it.
# Usage: bash test/run-portal-tests.sh   (from site/vernot; needs node 20+ and playwright with chromium)
# Runs tests side by side, each with its own browser and (bar a few that only read the shared one) its own server.
# PORTAL_TEST_LANES sets how many; unset, it follows the machine's processors and memory. Tests that time motion run
# alone afterwards. The end checks that every test ran exactly once.
set -u
cd "$(dirname "$0")/.."
# One more than the processors, and 1 GB each, from 3 to 6. On 4 processors, 8 made tests time out.
lanes() {
  local cpu mem n
  cpu=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)
  mem=$(awk '/MemAvailable/ { print int($2 / 1048576) }' /proc/meminfo 2>/dev/null)
  n=$((cpu + 1)); [ -n "$mem" ] && [ "$mem" -lt "$n" ] && n=$mem
  [ "$n" -gt 6 ] && n=6; [ "$n" -lt 3 ] && n=3; echo "$n"
}
LANES=${PORTAL_TEST_LANES:-$(lanes)}
PORTAL_DEMO=1 ADMIN_DEMO=1 JOBS_PAGE=1 ANALYTICS_PAGE=1 node build.mjs >/dev/null || { echo "build failed"; exit 1; }
# Some tests expect the built site on :8787; the others start their own server.
(cd dist && exec python3 -m http.server 8787 >/dev/null 2>&1) & SRV=$!
export OUT; OUT=$(mktemp -d)
trap 'kill $SRV 2>/dev/null; rm -rf "$OUT"' EXIT
sleep 1
# One test, its output printed in one piece. $1 is the file, the rest its arguments.
one() {
  local f=$1 log s=$SECONDS; shift
  log="$OUT/$(basename "$f").$(IFS=.; echo "${*:-all}").log"
  if node "$f" "$@" >"$log" 2>&1; then r=ok; else r=FAILED; echo "$f $*" >>"$OUT/failed"; fi
  echo "$f${*:+ $*}" >>"$OUT/ran"
  { printf '== %s %s (%ss)\n' "$f" "$*" "$((SECONDS - s))"; cat "$log"; [ $r = ok ] || echo "FAILED: $f $*"; } >"$log.out"
  cat "$log.out"
}
export -f one
together=() alone=()
# The click-everything test is the slow one: one run per sample account and screen size, started first.
for sc in newteam payg calm sandbox; do for vp in desktop phone; do together+=("test/portal-clickall.browser.cjs $sc $vp"); done; done
# The next slowest start early too, so none is left running alone at the end.
together+=(test/portal-present.browser.cjs test/portal-test-run.browser.cjs)
for t in test/portal-*.browser.cjs test/admin-*.browser.cjs test/phone-390.browser.cjs test/call-booked.browser.cjs; do
  case $t in
    test/portal-clickall.browser.cjs|test/portal-present.browser.cjs|test/portal-test-run.browser.cjs) ;;
    test/portal-*-real.browser.cjs) echo "$t needs a local VERNOT Cloud: run-real-tests.sh runs it" ;;
    test/portal-live-*|test/portal-dust*|test/portal-tour*|test/portal-gateway-rules*) alone+=("$t") ;;
    *) together+=("$t") ;;
  esac
done
echo "${#together[@]} runs, $LANES at a time, then ${#alone[@]} alone"
printf '%s\n' "${together[@]}" | xargs -P "$LANES" -L 1 bash -c 'one "$@"' _
printf '%s\n' "${alone[@]}" | xargs -P 1 -L 1 bash -c 'one "$@"' _
# Nothing dropped, nothing run twice.
if ! diff <(printf '%s\n' "${together[@]}" "${alone[@]}" | sort) <(sort "$OUT/ran") >&2; then echo "The tests that ran are not the tests listed (above)."; exit 1; fi
[ ! -s "$OUT/failed" ] || { echo "Failed tests:"; cat "$OUT/failed"; exit 1; }
echo "All $((${#together[@]} + ${#alone[@]})) runs passed."
