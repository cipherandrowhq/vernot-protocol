# Python ↔ TypeScript parity

Checked on 6 Dec 2026, comparing the TypeScript SDK
(`kit/vernot-sdk/src/index.ts`) with this package. "Interop" means one language signs or
encrypts and the other verifies or opens, in `tests/test_interop.py` (needs `npm ci` at the
repo root). "Vectors" means published files under `test-vectors/`.

Legend: ✅ same on the wire and tested · ⚠️ partly · ❌ gap (has a failing test below) · — won't do (reason given)

| Feature | Spec | TypeScript | Python | How it is checked |
|---|---|---|---|---|
| VERNOT-J, canonical JSON (JCS), strict I-JSON | 4, 6.1 | ✅ | ✅ | vectors: `vernot-core.json`, `vernot-gaps.json` (JCS numbers and objects, I-JSON numbers) |
| SJ1 signed JSON | 6.6 | ✅ | ✅ | interop both ways, for 44, hybrid, 65 and 87; `vernot-sj-nq4.json` |
| Binary envelope (spec 6.3) parsing | 6.3 | ✅ | ✅ | `vernot-gaps.json` `envelope_wire` |
| VERNOT-N (unsigned binary) | 7 | ✅ | ✅ | `vernot-core.json` decode and encode; `vernot-gaps.json` decode precedence |
| NQ2 (ML-DSA-44) | 8.2 | ✅ | ✅ | interop both ways; `vernot-negative.json` |
| NQ3 (HashML-DSA-44, pre-hash) | 8.4 | ✅ | ✅ | `vernot-prehash.json` NQ3 cases and `vernot-gaps.json` HashML-DSA known answers (TS → Py); interop Py → TS |
| NQ4 hybrid (ML-DSA-44 + Ed25519) | 8.5 | ✅ | ✅ | interop both ways; RFC 10073 Appendix E vectors |
| NQ5 / NQ6 (ML-DSA-65 / 87) | 8.8 | ✅ | ✅ | interop both ways |
| NB batch signing | 8.6 | ✅ | ✅ | `vernot-batch-stream.json` (TS → Py); interop Py → TS (new) |
| NS stream signing | 8.7 | ✅ | ✅ | `vernot-batch-stream.json` (TS → Py); interop Py → TS (new) |
| Batch and stream with ML-DSA-65 / 87 | 8.8 | — | — | Neither SDK does it ("not supported yet (spec 8.8)" in both) |
| BQE suite 0x03 (X-Wing, ML-DSA-44) | 9.5 | ✅ | ✅ | interop Py → TS; `vernot-prehash.json` relabel cases |
| BQE suite 0x04 (X-Wing, pre-hash) | 9.7 | ✅ | ✅ | `vernot-prehash.json` suite 0x04 cases (TS → Py); interop Py → TS |
| BQE suite 0x05 (X-Wing, composite) | 9.8 | ✅ | ✅ | interop Py → TS; `vernot-bqe5-stream.json` (TS → Py) |
| BQE suite 0x01 | 9.4 | decode only | — | Legacy, decode only (spec 5.6). Python refuses it with `legacy_suite`. |
| BQE suite 0x02 | 9.1 to 9.3 | ✅ | — | "Supported by policy only" (spec 5.6, 15.8). Python refuses it with `legacy_suite`. Won't do: 0x03 replaced it, and a Python sender never produces it. |
| BQE disclosure key | 9.6 | ✅ | ✅ | `vernot-bqe5-stream.json` |
| BQE framing order of checks | 9.5, 13 | ✅ | ✅ | `vernot-gaps.json` `bqe_framing_precedence` |
| X-Wing keys | 9.5 | ✅ | ✅ | `vernot-bqe5-stream.json` public key match |
| Replay guard (window, skew, cap) | 11 | ✅ | ✅ | `vernot-negative.json` deliveries; `test_replay_cap.py` |
| Key formats policy (`formats`) | 12.2 | ✅ | ✅ | `vernot-negative.json`, `vernot-prehash.json` |
| MCP wrapper (`withVernot` / `with_vernot`) and bindings | 6.4 | ✅ | ⚠️ | Same envelopes as above (interop). The binding checks (tool call, result, tools/list, resources) are tested in each language, not across languages. |
| A2A client and server, signed SSE streaming | 6.5 | ✅ | ⚠️ | `vernot-bqe5-stream.json` streaming (TS → Py). Python-signed A2A streams are not checked by TypeScript. |
| A2A Agent Card signing | 12.5 | ✅ | ✅ | `scripts/card-interop.ts` |
| Delegation grants | 12.8 | ✅ | ✅ | `scripts/delegation-interop.ts` |
| SPIFFE caller check, owner domain document | 12.7 | ✅ | ✅ | Unit tests in each language |
| Stamper (queued stamping) and blind stamp request | — | ✅ | ✅ | `vernot-blind.json` |
| Receipt and log proof checks (`verifyReceipt`, `verifyCheckpoint`, `verifyInclusion`, `verifyConsistency`) | 10.4 | ✅ | ✅ | `test_receipts.py`: receipts from the TypeScript receipt log (NQ2, NQ3, NQ v1, BQE 0x03 / 0x04, blind), 26 tampered or re-scoped cases with the same verdict as TypeScript, RFC 9162 proofs over a 17-leaf tree |
| Outside anchors on a receipt (TSA time-stamps, Rekor) | 10.6 | ✅ | ❌ | Not ported. `verify_receipt(require_anchor=True)` refuses with `unanchored`, as TypeScript does when no anchor is given. |
| Remote-key signing (AWS KMS, `externalMu`, `kmsIdentity`) | — | ✅ | ❌ | No test yet. `cryptography` ≥ 50 has `sign_mu`, so it can be built. Not planned for 0.1. |
| Self-hosted gateway (`createGateway`) | — | ✅ | — | It's a service (Docker image) that any language talks to over HTTP. A Python port adds nothing. |
| Webhooks kit (`kit/vernot-webhooks`) | — | ✅ | — | Not compared here. Out of scope for this check. |
| Legacy VERNOT-B and NQ version 1 | — | legacy | — | Read-only legacy formats. `test-vectors/verify_vectors.py` already checks B independently. |

## Known gaps and their tests

A gap with a test has it marked `xfail(strict=True)` in `tests/test_parity_vectors.py`. On
6 Dec 2026 none is open: both remaining gaps below have no test yet.
Strict means the suite goes red as soon as a gap is closed, so whoever closes it removes the
marker in the same pull request. No existing test was loosened or skipped.

1. **Outside anchors (TSA, Rekor).** Receipts check offline in Python, but a TSA or Rekor
   anchor that dates the receipt from outside is TypeScript only. No test yet.
2. **Remote-key signing (KMS).** Not planned for 0.1, so it has no test yet.

## Run it

```sh
npm ci                                   # repo root: interop needs the TypeScript side
pip install "./kit/vernot-py[dev]"
pytest kit/vernot-py/tests               # 6 Dec 2026: 384 passed
```

## Closed gaps

- **NQ3 and BQE suite 0x04 (HashML-DSA-44), 6 Dec 2026.** Python signs and verifies both
  (`mldsa44.sign_prehash` / `verify_prehash`, built on `cryptography`'s `sign_mu` /
  `verify_mu`). `encode_nq(..., version=NQ3)` sends NQ3 and `Vernot.encrypt(..., suite=0x04)`
  sends suite 0x04. Like TypeScript, NQ3 verifies only in pre-hash mode, and a key has to list
  `NQ3` or `BQE4` in its `formats`. Checked by the 3 known answers and 11 verify cases above,
  plus `test_interop.py::test_typescript_verifies_python_prehash`.
- **Receipt and log proof checks, 6 Dec 2026.** `vernot.receipts` has `verify_receipt`,
  `verify_checkpoint`, `verify_inclusion` and `verify_consistency`, same checks in the same
  order as TypeScript. `scripts/receipt-interop.ts` runs a real TypeScript receipt log, and
  `tests/test_receipts.py` checks Python gives TypeScript's verdict on every receipt it prints.
