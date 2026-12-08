#!/usr/bin/env bash
# Prove every lemma, then check two broken variants are caught.
# Usage: TAMARIN=/path/to/tamarin-prover ./run.sh   (needs Maude 3.2.1+)
# Writes out-tamarin.txt (main model) and out-mutants.txt (the two mutants).
set -euo pipefail
cd "$(dirname "$0")"
export LANG=C.UTF-8 LC_ALL=C.UTF-8
T="${TAMARIN:-tamarin-prover}"
"$T" --derivcheck-timeout=0 --prove vernot-bqe.spthy > out-tamarin.txt 2>&1
grep -A20 "summary of summaries" out-tamarin.txt | grep -E "WARNING|verified|falsified"
if grep -q "wellformedness checks failed" out-tamarin.txt; then echo "wellformedness warning"; exit 1; fi

tmp=$(mktemp -d)
exec > >(tee out-mutants.txt)
# Mutant 1: seen-set check not atomic / absent. no_replay must fail.
sed '/^restriction SeenOnce:/d' vernot-bqe.spthy > "$tmp/m1.spthy"
"$T" --prove=no_replay "$tmp/m1.spthy" 2>&1 | grep -E "^  no_replay" | sed 's/^/mutant no-seen-set: /'
# Mutant 2: key derived from the X25519 half only. Hybrid secrecy must fail.
sed "s/h(<'xwing', ~ssM, ~ssX, ctM, ctX>)/h(<'xwing', ~ssX, ctX>)/; s/h(<'xwing', ssM, ssX, ctM, ctX>)/h(<'xwing', ssX, ctX>)/g" \
  vernot-bqe.spthy > "$tmp/m2.spthy"
"$T" --prove=secrecy_needs_both_halves "$tmp/m2.spthy" 2>&1 | grep -E "^  secrecy" | sed 's/^/mutant x25519-only: /'
rm -rf "$tmp"
