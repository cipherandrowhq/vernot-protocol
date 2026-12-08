#!/usr/bin/env bash
# Seen-set expiry model (vernot-bqe-expiry.spthy): each lemma on its own, then the
# two broken variants that must give a replay trace. Writes results-expiry.md.
# Needs tamarin-prover 1.10 and Maude. TIMEOUT bounds each lemma (default 600 s).
set -u
export LANG=C.UTF-8 LC_ALL=C.UTF-8
cd "$(dirname "$0")"
T="${TAMARIN:-tamarin-prover}"
TIMEOUT="${TIMEOUT:-600}"
LEMMAS="exec_suite3 exec_suite2 exec_expire_then_new_message replay_at_most_once suite3_agreement suite3_injective_agreement no_downgrade_3_to_2 no_downgrade_to_legacy hybrid_secrecy legacy_misattribution_attack"
tmp=$(mktemp -d)
run() { # variant flag lemma
  local flag=""; [ -n "$2" ] && flag="-D=$2"
  timeout "$TIMEOUT" "$T" --derivcheck-timeout=100 --prove="$3" $flag vernot-bqe-expiry.spthy > "$tmp/out" 2>&1
  local v; v=$(grep -E "^  $3 \(" "$tmp/out" | sed -E 's/^ +//' | head -1)
  echo "| $1 | ${v:-$3: no result (timeout ${TIMEOUT}s)} |"
}
{
  echo "| Variant | Result |"
  echo "| --- | --- |"
  for l in $LEMMAS; do run spec "" "$l"; done
  run NONATOMIC NONATOMIC replay_at_most_once
  run NOSTALE NOSTALE replay_at_most_once
} | tee results-expiry.md
rm -rf "$tmp"
