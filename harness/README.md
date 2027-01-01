# VERNOT test and benchmark harness

Free, public test material run against the code VERNOT ships. Nothing here
calls a paid service or the live gateway.

| Command | What it runs | Result (3 Dec 2026) |
| --- | --- | --- |
| `npm run harness` | Everything below except workerd, Tamarin, bench and the comparison with Python | 2,130 pass |
| `npm run harness -- harness/agent-flows` | 14 scripted agent flows, one per vertical (see `agent-flows/README.md`) | pass |
| `npm run harness:workerd` | Wycheproof WebCrypto vectors inside workerd | 429 pass |
| `npm run harness:fuzz` | Property fuzzing (set `FUZZ_RUNS`, `FUZZ_SEED`) | pass, 100,000 runs |
| `npm run harness:fuzz:python` | The same random and broken input to the Node and Python code (needs `pip install -e kit/vernot-py`) | see `fuzz/node-python/README.md` |
| `npm run harness:tamarin` | Tamarin proofs plus mutant checks | 9 of 9 lemmas |
| `docs/spec/proofs/tamarin/run-expiry.sh` | Tamarin model with seen-set expiry | see `results-expiry.md` |
| `npm run harness:bench` | Performance suite (`-- --compare <json>`) | `bench/results/` |
| `npm run harness:vectors` | Re-download vectors, check SHA-256 against `vectors/sources.lock.json` | 31 files |
| `npm run harness:acvp -- --dry-run` | NIST ACVP demo client setup check | needs NIST creds |

## What is covered

- **NIST ACVP** (`kat/acvp-*.kat.ts`): ML-DSA-44 keyGen, sigGen (pure and
  internal, deterministic and hedged, external mu), sigVer; ML-KEM-768 keyGen,
  encaps, decaps (implicit rejection) and both key checks. Source:
  usnistgov/ACVP-Server at a pinned commit. `acvp-offline.kat.ts` also runs
  NIST's `prompt.json` through the live client's responder and diffs it with
  `expectedResults.json`. Pre-hash groups are skipped: VERNOT never pre-hashes.
- **ACVP client** (`acvp-client/`): registers the same algorithms on NIST's free
  demo server once you have NIST credentials. See its README for what to request.
- **Wycheproof** (C2SP, pinned): ML-KEM-768 (keygen, encaps with modulus
  checks, decaps), ML-DSA-44 (sign with and without seed, verify incl. hint and
  norm edge cases), X25519, AES-GCM, HKDF-SHA256, Ed25519. The WebCrypto ones run
  in Node and in workerd, since the runtime supplies them.
- **Crucible** (`crucible/crucible.kat.ts`): black-box checks ported from Symbolic
  Software's Crucible batteries (hint and z-norm malformations, every-byte bit flips,
  wrong key, wrong lengths, context separation, determinism and hedging, ML-KEM-768
  modulus and key-length checks). How to run upstream Crucible: `crucible/README.md`.
- **X-Wing** (`kat/xwing.kat.ts`): the draft's vectors against @noble's
  combiner and against VERNOT's cached decapsulation (`src/vernot/xwingKeys.ts`).
- **Tamarin** (`docs/spec/proofs/tamarin/`): replay (atomic seen-set),
  downgrade to suite 0x02 and 0x01, authenticity with recipient binding, and
  hybrid secrecy. Mutants prove the model can fail. A second model
  (\`vernot-bqe-expiry.spthy\`) adds seen-set expiry after the
  freshness window, with NONATOMIC and NOSTALE variants that must fail.
- **Fuzzing** (`fuzz/vernot.fuzz.ts`): unkeyed decoders on random and
  version-prefixed bytes; the conforming verifier on mutated NQ v2 and BQE 0x03
  wires (no mutation may verify); N round trip; replay once; ReplayGuard
  against a spec 11.2 reference model.
- **Node against Python** (`fuzz/node-python.fuzz.ts`): about 17,600 random and broken inputs per run go to both
  implementations, which must accept or refuse alike, with the same error code. Covered, and not:
  `fuzz/node-python/README.md`.
- **Bench** (`bench/bench.ts`): primitives, full seal/verify paths, sizes.

Vectors are trimmed to ML-DSA-44 and ML-KEM-768 and committed under
`vectors/data/` so the suite runs offline. `fetch.mjs` rebuilds them and fails
on any checksum change.

Findings and the optimization log are in `FINDINGS.md`.
