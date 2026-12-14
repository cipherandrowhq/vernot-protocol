# Changelog

All notable changes to this repo. Versions follow [Semantic Versioning](https://semver.org);
until 1.0 a minor version may change the API.

## 0.3.0

No message or receipt format changed: every NQ, SJ and receipt byte is as in 0.2.x, and
`formats-frozen.json` is unchanged. One new input exists for the stamp service (the stream stamp
wire, see Added); nothing that already verifies is affected. Four calls now refuse input they used to accept. Read the "Upgrading from 0.2.x
to 0.3.0" section of [UPGRADING.md](UPGRADING.md) first; most code needs no change.

### Breaking

- Blind stamping refuses a message with a compact (7-byte, 48-bit) id: `blindStampRequest` /
  `blind_stamp_request` throw `blind_low_entropy_id`, so `Stamper.stamp` (TypeScript and Python)
  throws it too, and the gateway records the stamp as `failed` with that reason. A blind digest of
  a guessable message is guessable (spec 10.4.1). The SDKs' own ids carry 128 random bits and are
  not affected. Receipts already issued still verify.
- TypeScript `jcs` throws `not_ijson` for an integer beyond 2^53 - 1 instead of silently rounding
  it, as the Python SDK already did. Python now also refuses an integral float beyond that bound.
  Send 64-bit counts, offsets and ids as decimal strings.
- `verifyTrail` / `verify_trail` problem strings for kept values now start with a code:
  `bad_salt`, `digest_mismatch` or `not_ijson` (they were free text such as "has no salt").
  Match on the code, not the old wording.
- The SDKs' `verify` refuses a live check that names no sender (`verified: false`, `rejectReason:
  "sender_mismatch"`, replay slot not used). Pass `from` (`from_`), or `anySender: true`
  (`any_sender=True`) for a relay: verified but never actionable. See UPGRADING.md item 4.

### Added

- Batch and stream stamping (spec 10.4.4): stamp one message of a batch (NB) or a stream (NS) as its own
  receipt. A stream frame has no signature of its own, so the sender builds a stream stamp wire
  (`0x15 0x04`: checkpoint, chain value, the frame, hashes of later frames) that the attester checks
  against the checkpoint. `stampMany` (TypeScript) and `stamp_many` (Python) call `POST /api/vernot/stamp-many`,
  which is a Vernot Cloud route; each message logged is one billed stamp. Vectors:
  `test-vectors/vernot-stream-stamp.json`.
- Split-view checks for the receipt log (spec 10.5.1, 15.14), all opt in. A witness server
  (`WitnessService`, C2SP add-checkpoint) cosigns a checkpoint only as an extension of the last one
  it cosigned, refuses a second checkpoint of the same size with a different root, keeps both
  signed notes as evidence, and keeps that across a restart. A checkpoint monitor
  (`CheckpointMonitor`) takes signed checkpoints that clients were shown, including ones never
  anchored, and reports `equivocation` when two views of one size disagree. The gateway has
  `stamp.checkpoints`: `requireWitness` fails a stamp closed (`witness_missing`), `monitorUrl`
  hands each new checkpoint to a monitor, and `onConflict: "halt"` stops stamping on a split view.
  `vernot verify` (Python) takes `--require-witness <vkey>` and `--witness-quorum N`, and
  `@vernotprotocol/mcp` gets an optional `vernot_report_checkpoint` tool when `VERNOT_MONITOR_URL`
  is set (`VERNOT_MONITOR_API_KEY` and the gateway's `monitorApiKey` send a VERNOT Cloud key to the account watch route). `GET /api/vernot/trust-keys` now carries `monitor_url` (null when no monitor runs). Nothing changes unless you turn it on. The COSE/SCITT form is not part of 0.3.0.
- `vernot verify` (Python): checks receipts offline from files you saved, with no network.
  `vernot verify receipt <file> --trust trust.json [--wire f] [--anchors a.json] [--require-anchor]`
  and `vernot verify dir <receipts> --wires <wires> --trust trust.json`. Exit 0 all ok, 1 a receipt
  failed or a wire is missing, 2 bad usage. It also runs as `python -m vernot verify`. From code:
  `vernot.offline_verify` (`load_trust`, `load_anchors`, `verify_one`, `verify_folder`) and
  `vernot.anchor` (TSA time-stamps, Sigstore Rekor entries, OpenTimestamps file summaries; it never uses the network). Guide:
  [docs/vernot/VERIFY-WITHOUT-CLOUD.md](docs/vernot/VERIFY-WITHOUT-CLOUD.md).
- `checkBlindRequest` / `check_blind_request`: the verdict the stamp service gives a blind
  request under a signer key (`ok`, `unknown_version`, `truncated`, `blind_unsupported_format`,
  `key_mismatch`, `bad_signature`). `checkValueDigest` / `check_value_digest`: the verdict for one
  kept value and salt against the digest a redactable record signs.
- Stamps send an `Idempotency-Key` (TypeScript and Python): `hex(mu)` for a blind request,
  `<message id>.<signer key id>` for a full wire. A stamp retried after a lost answer, or signed
  again after a crash, is billed once.
- Test vectors `test-vectors/vernot-blind-negative.json`: bad blind requests, bad salted digests
  and receipt key rotation, run by both SDKs.
- Gateway: `VERNOT_GATEWAY_WIRE_LOG=<file>` appends each stamped wire to a JSON Lines file (owner
  only; it holds message content). Off by default. A blind receipt proves nothing without its wire.
  Embedders can pass `stamp.wireSink` instead.
- Gateway, best-effort stamping: a stamp that fails because VERNOT Cloud is down or busy is queued
  and retried in the background (15 s, doubling, up to 15 min) until it is stamped or refused. With
  `VERNOT_GATEWAY_RECEIPT_DIR` set the queue is a folder of files and survives a restart; without
  it the queue is in memory and the startup line says so. A queued stamp has status `queued`.
  See [docs/vernot/OUTAGES.md](docs/vernot/OUTAGES.md).
- `revokedKeyMessage` is exported, and a revoked key's message says whether it was superseded
  (rotated) or compromised.

### Changed

- Spec 10.4, 10.4.1 and 16: a log may answer a byte-identical repeat with the original receipt;
  hash algorithms change only with a new version byte; blind is not a blind signature, the log
  can link `mu` to the receipt; a blind-stamped id needs at least 96 CSPRNG bits; keep the wire;
  the stamp service learns each key's stamp times and volume.
- Billing counts stamp requests, and a stamp's time is when VERNOT Cloud first saw the message,
  not when the work ran or an independent clock (docs and site copy in every language).

## 0.2.1

Additions only. No frozen format or error code changed, and nothing was removed.

### Added

- `Stamper` background mode (TypeScript and Python): `stamp()` signs locally and returns, and the
  stamp is sent in the background. New `flush()`, `close()`, `stats()` and `onError` (`on_error`).
- `SessionStamper` (TypeScript and Python): stamp only the start and the end of a run with
  `start()`, `add()`, `end()` and `flush()`. Every step in between is chained by hash, so no step
  waits on the network. Check a run with `verifySession` (`verify_session`) and read its head with
  `sessionHead` (`session_head`).
- `Trail` option `stamp: "ends"` stamps the first and last entry only; `requireStampedEnds` checks
  that a trail was stamped that way.
- `create-vernot-app` can sign you in through the browser and save your key (`--no-browser` skips
  it), and ends with a link to your first receipt.

### Changed

- The spec and `rekor.ts` pin the production anchor key, so anchored receipts from VERNOT Cloud
  check against it.

## 0.2.0

Wire formats and error codes freeze with this release. Read
[UPGRADING.md](UPGRADING.md) first; nothing was removed from the API, but some calls behave
differently.

### Breaking

- `verify(env, { from })` (Python `from_=`): name the sender you expect. Any other sender is
  refused with `sender_mismatch`, and a result is `actionable` only when the sender was named and
  matched.
- Stamps are blind by default: the `Stamper` (TypeScript and Python) and the gateway send a blind
  request (key ID, digest, signature) and need the signer's public key. `blind: false` sends the
  full wire. New VERNOT Cloud accounts refuse full wires with `blind_required`.
- The public API is under `/v1`; the old `/api/vernot` paths still answer, marked deprecated.
- No classic-only signing: every format needs an ML-DSA key (or the ML-DSA-44 + Ed25519
  composite). Spec 15.8.
- MCP `tools/call` may carry signed `vernot.*` members of `_meta`. A 0.1.0 receiver refuses such a
  call; calls without them are unchanged on the wire.
- Self-hosted gateway: `/v1/sign` is operator only (`VERNOT_GATEWAY_SIGN_TOKEN`), sets the ID and
  time itself, and refuses route types and `vernot.*` metadata from the caller.
- A human approval signed under a grant chain must carry `expires_at`, no later than the earliest
  grant expiry. `signApproval` fills it in; a chained approval without it is refused with
  `approval_untrusted`. Spec 12.10.
- Python: timestamps and other number fields accept ASCII digits only and no trailing newline.

### Frozen

- Wire formats and error codes are frozen from 0.2.0 (spec 18). `docs/spec/formats-frozen.json`
  lists the version bytes, BQE suites, signing contexts and the SHA-256 of every vector file;
  `docs/spec/error-codes.json` lists spec 14 (verify codes, now with `bad_trusted_time`), 14.1
  (WAG and SPIFFE caller checks) and 14.2 (receipt verdicts). Tests fail if either drifts.

### Added

- Human approvals (spec 12.10): `signApproval`, `verifyApproval` and friends, in TypeScript and
  Python, with `approval_*` error codes.
- Model provenance (spec 12.9): `modelProvenance`, `checkProvenance`, `MODEL_META_KEY`; the
  `provenance_*` codes.
- Receipts in the SDK: `verifyReceipt`, `verifyCheckpoint`, `verifyInclusion`,
  `verifyConsistency`, `inspectWire`, the `Vernot-Receipt` header helpers, and batched receipts
  (one signature over up to 4,096 attestations) in TypeScript and Python.
- Redactable trails in Python (`Trail(redactable=True)`, `redact_trail`, `value_digest`) and
  TypeScript (`redactTrail`, `valueDigest`).
- The MCP binding helpers are exported: `toolCallMessage`, `bindToolCall`, `attachToolCall`,
  `toolResultMessage`, `attachToolResult`, `bindToolResultChecked`, `MCP_META_KEY`, envelope
  helpers and types.
- WAG caller binding (`checkWagCaller`, `wagTokenHash`; Python `check_wag_caller`).
- `registerAgentKey` (Python `register_agent_key`) registers an agent key with VERNOT Cloud.
- Python framework drop-ins: Google ADK, CrewAI, LlamaIndex, AutoGen, plus `vernot.x402`,
  `vernot.wag`, `vernot.tools.signed_tool`. Extras `vernot[adk|crewai|llamaindex|autogen]`.
  TypeScript: `vernotTools` for the Vercel AI SDK.
- The SDK bundles for browsers: no Node built-ins load at import.
- `npx create-vernot-app`: a working agent in one command (TypeScript or Python).
- Gateway plugins: `openPaths` (signature checked POST paths with no token, rate limited by
  `VERNOT_GATEWAY_OPEN_PATH_PER_MIN`, 64 KiB body cap), a `localAuth` hook per path, and
  `handler.tokens`. Plugin inbound hooks also run on inbound A2A routes and MCP notifications.
  `VERNOT_GATEWAY_TRUSTED_PROXIES` names the proxies whose `X-Forwarded-For` counts.
- `wrap/mcp` gains `signerOf(id)`. A2A: `metadata` in the options, or `{ metadata }` as the third
  argument of a `vernotFetch` call, signs extra metadata into the message.
- Conformance suite (`conformance/`): one case format, any language, required and recommended
  areas. The TypeScript and Python kits both pass every required area.
- Examples run against the packed npm package in CI, so they cannot drift from what ships.

### Fixed

- `verifyTrail` (TypeScript and Python) reports a trail line that is not an object instead of
  throwing.
- Receipts may name NQ versions 4, 5 and 6, and the signer's algorithm must fit the format.
- `verify` returns `recipient_mismatch` for a BQE wire with no recipient key, instead of throwing.
- The MCP wrapper answers a request that fails inside its queue with `invalid_message`, instead
  of dropping it. `bindToolCall` returns `invalid_message` for arguments it cannot canonicalize.
- The `vernot_verify` MCP tool refuses legacy NQ wires (`legacy_version`, `legacy_suite`) like the
  SDK does.
- Python delegation: a chain that is present but null is `delegation_invalid`, as in TypeScript,
  and NaN or Infinity in a chain is refused.
- Blind stamps cover NQ2 and NQ3 (ML-DSA-44); the docs now say hybrid and ML-DSA-65/87 wires need
  `blind: false`.
- Packages build on `npm pack` (`prepack`), and the Python build needs setuptools 77 or newer.

### Also in this release (from the pre-launch review)

- Trail: `seal()` / `Trail.seal()` signs a closing record with the record count. `verifyTrail`
  takes `requireSealed` and `head` (Python: `require_sealed`, `head`), so records cut off the end
  are caught. With receipt keys and logs (`receipts` / `receipt_resolver`, `receipt_logs`), each
  record's receipt is checked and the signing key is judged at the receipt's trusted time, so a
  stamped trail still verifies after the key expires.
- MCP server (`@vernotprotocol/mcp`):
  - One signing key: the tools and the CLI both use `identity.json` (the same file as the SDK and
    Python). An older `keys.json` signing key is kept and used if it is the only one.
  - `vernot_sign` and `vernot_encrypt` return a spec 6.3 `envelope` beside `wire_b64`;
    `vernot_verify` accepts either.
  - Unknown or mismatched pinned senders now report the spec codes `key_unknown` and
    `key_mismatch` (were non-spec codes). If you matched on the old codes, update them.
  - The replay log is shared safely by several processes on one `~/.vernot` (file lock).
  - `WRAP-ANY-SERVER.md` ships in the package, so the README link works on npm.
- Checker page: with no live registry configured, pasted messages are no longer checked against
  the page's sample keys, so a message signed with a published sample seed shows
  "Unknown signer" instead of "Valid".

## 0.1.0

First public release.

- Spec: draft-cipherandrow-vernot-00, with ProVerif and Tamarin models.
- TypeScript reference SDK (`src/vernot/`): VERNOT-J, N and NQ signed encodings,
  BQE encryption to one recipient (X-Wing), replay guard, MCP and A2A bindings,
  receipt log proof checks.
- Optional hybrid signing (ML-DSA-44 with Ed25519): NQ version 4, SJ1 readable signed
  JSON with either key, and BQE suite `0x05`.
- Opt-in batch signing for logs and stream signing for telemetry (spec 8.6, 8.7), and
  pre-hashed signatures for large messages (spec 8.4).
- `newMessage` / `new_message` builds a ready-to-sign message; `MESSAGE_TYPES` lists the
  allowed types.
- Python implementation (`kit/vernot-py/`), checked against the same vectors.
- MCP server `@vernotprotocol/mcp` (`kit/vernot-mcp/`): check, sign, encrypt and verify
  tools, and `run` to wrap any MCP server with a signed trail.
- Self-hosted gateway (`kit/vernot-gateway/`) that signs traffic between two gateways.
- Test kit: positive and negative vectors, NIST ACVP and Wycheproof runners,
  X-Wing known-answer tests, fuzzing.
