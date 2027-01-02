# Python ↔ TypeScript parity

Checked on 6 Dec 2026 (MCP, A2A, x402, WAG, commerce and framework rows on 10 Dec 2026), comparing the TypeScript SDK
(`src/vernot/`) with this package. "Interop" means one language signs or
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
| MCP wrapper (`withVernot` / `with_vernot`), bindings and `checkDelegation` / `check_delegation` | 6.4, 12.8 | ✅ | ✅ | `tests/test_mcp_interop.py` over real stdio, both ways: tool lists, calls, resource reads and their results for ML-DSA-44 and hybrid, binary and SJ1; refusals for a call to another key; a person's grant issued in one language and checked by the other's server. Also `tests/test_wire_interop.py` |
| A2A client and server, signed SSE streaming, task reads, signer headers, `checkDelegation` / `check_delegation` | 6.5, 12.8 | ✅ | ✅ | `tests/test_a2a_interop.py` over real HTTP, both ways (TypeScript `vernotFetch` / `withVernotA2A`, Python transport / middleware around a2a-sdk): sends, `GetTask` reads, signed SSE streams, the verified signer header reaching the agent, refusals for a message to another key, grants checked across languages, for ML-DSA-44 and hybrid, binary and SJ1. `tests/test_a2a_parity.py`: edited or unsigned task reads refused, forged signer headers removed, sends in a batch refused, A2A 0.3 role names. Also `tests/test_wire_interop.py` |
| Framework trails: LangChain, OpenAI Agents | — | ✅ | ✅ | Same trail records; `scripts/trail-interop.ts` |
| Framework trails: Google ADK, CrewAI, LlamaIndex, Haystack, smolagents, DSPy, Langflow, Letta, Instructor, Upsonic, AutoGen, Claude Agent SDK, PydanticAI, LiteLLM, any tool function | — | — | ✅ | Python only (these frameworks are Python first). Real framework run with a scripted model in each test |
| Spending limit (`spendLimit` / `SpendLimit`), alone or on a trail | — | ✅ | ✅ | Same codes, sentences and saved total: `src/vernot/__tests__/spendLimit.spec.ts`, `tests/test_spend_limit.py` |
| Tools that never run without word from Cloud (`blockIfUnsure` / `block_if_unsure`) on a trail and in `connect()` | — | ✅ | ✅ | Same code and sentence: `src/vernot/__tests__/trailStop.spec.ts`, `connect.spec.ts`, `tests/test_trail_stop.py`, `test_connection.py` |
| Which two receipts belong to a call in `connect()` | — | ✅ | ✅ | Same field (`receipts`): `src/vernot/__tests__/connect.spec.ts`, `tests/test_connection.py` |
| Who asked for a call (`askedBy` / `asked_by`) in `connect()` | — | ✅ | ✅ | Same field in the record: `src/vernot/__tests__/connect.spec.ts`, `tests/test_connection.py` |
| Tries without a connection or a key, unsent receipts kept (`trails/unsent`), `redactable` in `connect()` | — | ✅ | ✅ | Same files and words, one queue file in Python and one per stamp in Node: `src/vernot/__tests__/connectOffline.node-test.ts`, `tests/test_connection.py` |
| Receipts that come after a trail is closed (`late-receipts.ndjson`) | — | ✅ | ✅ | Same file and lines: `src/vernot/__tests__/lateReceipts.node-test.ts`, `lateReceipts.spec.ts`, `tests/test_late_receipts.py` |
| Card numbers taken out of a waiting call and a readable line | — | ✅ | ✅ | Same digits hidden: `src/vernot/__tests__/hideCards.spec.ts`, `tests/test_hide_cards.py` |
| Stop from the dashboard (`stopCheck` / `stop_check`) on a trail | — | ✅ | ✅ | Same code and sentence: `src/vernot/__tests__/trailStop.spec.ts`, `tests/test_trail_stop.py` |
| Coding agent trails (`vernot hooks`): Claude Code, Codex, GitHub Copilot CLI, Cursor, OpenCode, OpenClaw | — | — | ✅ | Python only. `tests/test_hooks.py`, `tests/test_hooks_agents.py` |
| Framework trails: Vercel AI SDK | — | ✅ | — | TypeScript only (`vernotTools`, and `vernotModel` for model answers, unreleased), `src/vernot/__tests__/vercelAi.spec.ts`, `vercelAiModel.spec.ts` |
| A2A Agent Card signing | 12.5 | ✅ | ✅ | `scripts/card-interop.ts` |
| x402 `request-receipt` extension (`vernot.x402`) | x402 ext | ✅ | ✅ | `tests/test_x402_wag.py`: TypeScript client to Python server and back; request bound to method, URL, body and payment; response bound to bytes and settlement |
| WAG binding (`checkWagCaller` / `check_wag_caller`) | WAG draft | ✅ | ✅ | `tests/test_x402_wag.py`: same token hash, each side checks the other's bound message |
| Commerce evidence: AP2 mandates and receipts, UCP checkout cosigning, ACP request signatures, x402 evidence, witnessed records (`vernot.commerce`) | commerce | ✅ | ✅ | `tests/test_commerce_interop.py`: each language verifies the other's AP2 chains, receipts, UCP checkouts (ES256 + VERNOT cosignature), ACP signatures and witnessed records, and both write byte-identical evidence for the same artifact |
| Delegation grants | 12.8 | ✅ | ✅ | `scripts/delegation-interop.ts` |
| Cancelled grants checked by default (`grantStatus` / `grant_status`) | 12.8.1 | ✅ | ✅ | `grantStatusDefault.spec.ts`; `tests/test_grant_status_default.py` |
| Grant revocation, `once`, `budget` and `live_status` caveats | 12.8.1, 12.8.2 | ✅ | ✅ | `conformance/vectors/delegation-verify.json` (both languages); `tests/test_delegation_cross_org.py` |
| Signed acceptance (`vernot.accepts`) | 12.12 | ✅ | ✅ | `conformance/vectors/acceptance-check.json` (both languages); `tests/test_delegation_cross_org.py` |
| SPIFFE caller check, owner domain document | 12.7 | ✅ | ✅ | Unit tests in each language |
| Stamper (queued stamping) and blind stamp request, blind by default | — | ✅ | ✅ | `vernot-blind.json` |
| Background stamping (`mode: "background"`), session stamps (`SessionStamper`, `verifySession` / `verify_session`), trail `stamp: "ends"` | — | ✅ | ✅ | Same session chain; shared head vector in `tests/test_latency_stamp.py` and `src/vernot/__tests__/latencyStamp.spec.ts` |
| Stamp any record (`stampRecord` / `stamp_record`, `verifyRecord` / `verify_record`, scope presets) | — | ✅ | ✅ | Same bundle JSON; `scripts/record-interop.ts`: each side verifies the other's bundles (both key types, binary and JSON), Python checks a TypeScript receipt, TypeScript stamps a Python bundle blind and checks its receipt. The `vernot stamp` / `vernot verify record` commands are in both (`tests/test_cli_record.py`: stamped, not stamped, `--no-stamp`, duplicate names, no overwrite, scope skips, edited file, unsafe names never opened, `--allow-missing`, `--json`) |
| Witness for an agreement step (`witnessStep` / `vernot.agreement_witness.witness_step`) | — | ✅ | ✅ | `tests/test_agreement_witness.py`: the TypeScript agreement accepts the Python statement. The rest of VERNOT Agreements is TypeScript only: Python uses the MCP server |
| Redactable trails (salted digests, `redactTrail` / `redact_trail`) | — | ✅ | ✅ | `scripts/trail-interop.ts redactable`: each side verifies the other's full and redacted trails; one shared digest |
| Receipt and log proof checks (`verifyReceipt`, `verifyCheckpoint`, `verifyInclusion`, `verifyConsistency`) | 10.4 | ✅ | ✅ | `test_receipts.py`: receipts from the TypeScript receipt log (NQ2, NQ3, NQ v1, BQE 0x03 / 0x04, blind, batched), 37 tampered or re-scoped cases (11 on batch proofs) with the same verdict as TypeScript, RFC 9162 proofs over a 17-leaf tree |
| Outside anchors on a receipt (TSA time-stamps, OpenTimestamps file shape, Rekor) and the `vernot verify` command (`vernot.anchor`, `vernot.offline_verify`, `vernot.cli`) | 10.6 | ✅ | ✅ | `tests/test_offline_verify.py`: the recorded TSA tokens, OpenTimestamps replies and Rekor entries verify the same way; the TypeScript and Python commands give the same exit code, stdout and stderr on 47 cases (the cross check runs in the development repository) (receipt and folder mode, blind stamps, missing and mismatched wires, signed signer records, a revocation feed snapshot, anchors). `verify_receipt(require_anchor=True)` still refuses with `unanchored`: anchors are checked by `offline_verify.verify_one`. |
| Signed stamp-rules fingerprint on a receipt (`vernot verify ... --policy <rules.json>`, `vernot.stamp_policy`) | 10.4 | ✅ | ✅ | `tests/test_offline_verify.py`: 8 policy cases (ok, settings-file shape, blind, not supplied, mismatch, rule broken, no wire, bad file) give the same exit code, stdout and stderr in both commands; the rules hash is pinned to the same bytes in both. Rate rules are not re-run. |
| Registry snapshot with a max age, fail closed (`vernot verify ... --snapshot <file> --max-age 24h`, `load_trust(snapshot=, max_age_ms=)`) | 12.4.1 (draft) | ✅ | ✅ | `tests/test_offline_verify.py`: 17 cases (fresh, stale, dated ahead, tampered record, tampered feed, wrong registry or log key, revoked after, missing max age) give the same exit code, stdout and stderr in both commands. `vernot snapshot pull` is in both (`tests/test_cli_record.py`: pages the feed until an empty page, the saved snapshot passes `--snapshot --max-age`, a tampered feed is refused and nothing written, no `VERNOT_API_KEY` exits 2) |
| Checked key custody in the public log (`vernot.custody_log`: `check_custody_log`, `check_custody_in_feed`; the feed client's `custody`) | 12.2.1 | ✅ | ✅ | `tests/test_custody_log.py`: 43 single proofs and 6 feeds from `test-vectors/vernot-custody-log.json`, the same result and reason as TypeScript. Checking the hardware maker's own proof, and `lookupCustody`, are TypeScript only. |
| Checking a proof package (`verifyProofPackage` / `verify_proof_package`, `vernot verify-pack`, `vernot-proof-package/1`) | — | ✅ | ✅ | `test-vectors/vernot-proof-package.json`: the same verdict on 53 cases (`tests/test_proof_package.py`, `src/vernot/__tests__/proofPackage.node-test.ts`). Python rebuilds the cover, PDF, table and text pages byte for byte. |
| Making a proof package (`vernot pack`) | — | ✅ | ❌ | Not built in Python. Use the TypeScript command, the MCP tool or the dashboard. |
| Checking a file against its self-run anchor (`vernot verify-anchor`, `checkFileAnchor` / `check_file_anchor`) | — | ✅ | ✅ | `tests/test_file_anchor.py`: the same verdict on every case of `test-vectors/vernot-file-anchor.json`, with ML-DSA and SLH-DSA (FIPS 205, `vernot[slh]`) time-stamp authorities you pin yourself. |
| Making a self-run anchor (`vernot anchor`, `selfAnchor.ts`) | — | ✅ | ❌ | Not built in Python yet. The record holds an ordinary RFC 3161 token and `.ots` file, which openssl and the `ots` client can check too. |
| Checking an audit pack or a folder of scheduled exports (`vernot verify-pack`, `verifyAuditPack` / `verify_audit_pack`, `verifyAuditExports` / `verify_audit_exports`) | — | ✅ | ✅ | `test-vectors/vernot-audit-pack.json`: the same verdict on 44 cases (`tests/test_audit_check.py`, `src/vernot/__tests__/auditPackVectors.node-test.ts`), and both commands print the same words. |
| How scheduled exports are going, and sending past days (`vernot exports`) | — | ✅ | ❌ | Not built in Python. Use the TypeScript command, the MCP tools or the HTTP API. |
| Remote-key signing (AWS KMS, `externalMu`, `kmsIdentity`) | — | ✅ | ❌ | No test yet. `cryptography` ≥ 50 has `sign_mu`, so it can be built. Not in 0.2.0. |
| OpenTelemetry link (trace ids in signed metadata, `vernot.*` span attributes) | — | ✅ | ✅ | Same metadata keys (`vernot.trace_id`, `vernot.span_id`) and attribute names; `src/vernot/__tests__/otel.node-test.ts` and `tests/test_otel.py`. Not an interop test: both are plain metadata on a signed message. |
| Self-hosted gateway (`createGateway`) | — | ✅ | — | It's a service (Docker image) that any language talks to over HTTP. A Python port adds nothing. |
| Several approvers (`check_approval_quorum` / `checkApprovalQuorum`, spec 12.10) | — | ✅ | ✅ | Same rule and reasons on both sides: `tests/test_approval.py`, `src/vernot/__tests__/approvalQuorum.spec.ts`; `conformance/vectors/approval_quorum-check.json` (22 cases, both languages) |
| `Vernot-Receipt` HTTP header (`formatReceiptHeader` / `format_receipt_header`, `parseReceiptHeader` / `parse_receipt_header`) | 10.4.2 | ✅ | ✅ | `conformance/vectors/receipt_header-parse.json` (12 cases, both languages); `tests/test_receipt_header.py` |
| Twilio voice-agent plug-in and approval proofs (`vernot.twilio`, `vernot.twilio_proof` / `@vernotprotocol/twilio`) | — | ✅ | ✅ | `tests/test_twilio.py` mirrors `kit/vernot-twilio/test/line.spec.ts` (signed calls, approval gating, forged trail fails, no number or values in the shareable copy). Both sides build on `Trail`, whose records each language verifies in the other (`tests/test_trail_interop.py`, redactable too); there is no separate Twilio interop test. Stamp scope (`stamp_scope`: spoken turns, transcript, recording as one record bundle; `vernot.twilio_stamp`) mirrors `kit/vernot-twilio/src/stamp.ts` and `test/stamp.spec.ts` in `tests/test_twilio_stamp.py`; both sides use the same bundle JSON (`stamp_record` / `stampRecord`), so each verifies the other's. The Twilio Agent Connect adapter (`withCall`, `vernotTool`) is TypeScript only; Python has `with_call` / `active_call`. |
| Webhooks kit (`kit/vernot-webhooks`) | — | ✅ | — | Not compared here. Out of scope for this check. |
| Legacy VERNOT-B and NQ version 1 | — | legacy | — | Read-only legacy formats. `test-vectors/verify_vectors.py` already checks B independently. |

## Known gaps and their tests

A gap with a test has it marked `xfail(strict=True)` in `tests/test_parity_vectors.py`. On
10 Dec 2026 none is open: the remaining gaps below have no test yet.
Strict means the suite goes red as soon as a gap is closed, so whoever closes it removes the
marker in the same pull request. No existing test was loosened or skipped.

1. **Remote-key signing (KMS).** Not in 0.2.0, so it has no test yet.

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
