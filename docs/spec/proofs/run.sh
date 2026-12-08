#!/usr/bin/env bash
# Regenerate the three leak variants and run ProVerif 2.05 on each.
# Usage: PROVERIF=/path/to/proverif ./run.sh
set -euo pipefail
cd "$(dirname "$0")"
PV="${PROVERIF:-proverif}"
for L in none x25519 mlkem; do
  case $L in none) line="";; x25519) line="out(c, skRx);";; mlkem) line="out(c, skRm);";; esac
  sed "s|LEAK_LINE|$line|" bqe-v2.pv.m4 > "bqe-v2-leak-$L.pv"
  "$PV" "bqe-v2-leak-$L.pv" > "out-$L.txt" 2>&1
  echo "== attacker given: $L"; grep -E "^RESULT" "out-$L.txt"
done
