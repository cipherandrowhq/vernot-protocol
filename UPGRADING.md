# Upgrading to 0.8.0: cancelled delegations are checked by default

This changes something only if your code checks delegation grants: `checkDelegation` in the MCP or A2A wrapper,
`checkMessageDelegation`, or a gateway with `requireDelegation`. No wire format changes, and signatures, receipts and
approvals are checked offline as before.

**What changes.** Before it accepts a delegated call, the receiver asks `https://api.vernot.dev` whether each grant was
cancelled. It sends the issuer's key id and the grant's id, never the message. No account or key is needed. The answer is
signed, and it is used for 30 seconds.

**Allow the connection.** If your firewall limits outgoing traffic, allow HTTPS to `api.vernot.dev`.

**If VERNOT Cloud can't be reached.** The last answer is used until it is 5 minutes old. After that, calls under that
grant are refused with `unavailable` until it answers again. A grant it was never asked about is refused at once. A
receiver that has not reached VERNOT Cloud since it started works as before this version and logs one warning. Grants with
`live_status` are refused without an answer, as before.

| Setting | What happens |
| --- | --- |
| left out | As above. |
| `"every"` | The same, but also refuses when VERNOT Cloud was never reached. |
| `"risky"` | Asks for A2A messages, and for other calls that look like they move money or can't be undone. This is a guess from names and limits. |
| `"warn"` | Doesn't ask. Logs it once. |
| `"off"` | Doesn't ask. This is how earlier versions behaved. |
| your own function | Used as is. VERNOT Cloud is never contacted. `staticGrantStatus(list)` serves your own list. |

```ts
checkDelegation: { trustedRoots: [person.keyId], grantStatus: "off" }
```

```python
DelegationPolicy(trusted_roots=[person.key_id], grant_status="off")
```

```json
{ "control": { "roots": [], "requireDelegation": true, "grantStatus": "off" } }
```

**Busy receivers.** One address can make 600 lookups a minute. Past that, new grants are refused as if VERNOT Cloud could
not be reached. Each grant in a chain is one lookup, about every 30 seconds (every time with `live_status`). The chains under one
first grant get at most 300 of them. If you accept more new grants than that, pass your own function.

**Old records.** With `at` more than 5 minutes ago, `checkMessageDelegation` and `check_message_delegation` judge the record
alone and ask nobody, as before.

In Python, `check_message_delegation` and `check_policy` wait for the network. In async code use `check_policy_async`.

# Upgrading from 0.6.x to 0.7.0

0.7.0 changes no wire format, and receipts, keys, grants and approvals you already have still verify. Two things
behave differently.

## 1. `stamp: "required"` needs a Stamper

A trail or wrapper made with `stamp: "required"` and no Stamper now throws when you make it (`TypeError` in
TypeScript, `ValueError` in Python). Before, the tool ran and nothing was stamped, although you had asked for it.
Pass a Stamper, or leave `stamp` out if a missing stamp is fine.

```ts
// before: ran, but stamped nothing
new Trail(v, { stamp: "required" });
// after
new Trail(v, { stamp: "required", stamper });
```

With `stamp: "required"`, a Stamper in background mode now waits for each receipt instead of refusing every call.

## 2. `vernot --help` exits 0

It prints to standard output. It used to print to standard error and exit 2, so a script that expected 2 needs a change.

The npm package now installs the `vernot` command itself: `npx -p @vernotprotocol/sdk vernot --help`. Name the
package as shown. The plain name `vernot` on npm is not ours.

From 0.3.x, 0.4.x or 0.5.x there is nothing more to change, unless you use the voice or Twilio kits: from 0.6.1
their webhook handlers refuse a request they cannot verify.

# Earlier: upgrading from 0.2.x to 0.3.0

0.3.0 changes no wire format and no existing error code. Four calls now refuse input that 0.2.x
accepted. Most code needs no change: if you sign with the SDKs' own ids (128 random bits) and keep
numbers inside JavaScript's safe range, you can upgrade as is. Receipts you already hold still
verify.

## 1. Blind stamps need a random message id

Stamps are blind by default, and a blind digest of a guessable message is guessable (spec
10.4.1). The SDKs now refuse to stamp a message whose id is in the 7-byte compact form
(`<prefix>_<12 hex digits>`, 48 bits) with `blind_low_entropy_id`. TypeScript `Stamper.stamp`
throws it, Python `Stamper.stamp` raises `ValueError`, and the gateway records the stamp as
`failed` with that reason. Ids from `newMessage` / `new_message` and `fresh_id` carry 128 random
bits and are not affected, and neither is any id you drew from a CSPRNG with 96 or more bits.
Counter ids and ids derived from content are not safe to stamp blind either, whatever their length.

Who is affected: only code that chose its own short ids. Check with
`grep -rn "_[0-9a-f]\{12\}\b"` over your id generators, or watch for the error in a test run.

TypeScript, before:

```ts
const msg = newMessage("support_response", content, { id: `resp_${counter.toString(16).padStart(12, "0")}` });
```

After (a random 128 bit id, which is also the default when you pass no `id`):

```ts
const msg = newMessage("support_response", content, { id: freshId("resp") });
```

Python, before:

```python
msg = new_message("support_response", content, id=f"resp_{counter:012x}")
```

After:

```python
msg = new_message("support_response", content, id=fresh_id("resp"))
```

If you cannot change the ids, stamp them in full where the account allows it
(`blind: false`; the account owner chooses on the Security page). Verifying is unchanged: a
receipt made before this release for a compact id still checks.

## 2. Integers beyond 2^53 - 1 are refused in TypeScript

The canonical JSON step (`jcs`, internal to the SDK; you meet it through signing, trails and salted value digests) used to round `9007199254740993` to
`9007199254740992` and hash a number nobody sent. It now throws `not_ijson`, as the Python SDK
already did. Python also refuses an integral float beyond the bound, such as `9.007199254740994e15`.
Send 64-bit counts, offsets and ids as decimal strings:

```ts
// before: { offset: 9007199254740993 }   // rounded without a word
const body = { offset: "9007199254740993" };
```

## 3. Trail problem strings start with a code

`verifyTrail` / `verify_trail` report a bad kept value as `values.<name> bad_salt: ...`,
`values.<name> digest_mismatch: ...` or `values.<name> not_ijson: ...`. They were free text
("has no salt", "does not match its signed digest", "is not JSON"). If you matched on the old
wording, match on the code. `checkValueDigest` / `check_value_digest` return the bare verdict.

## 4. verify() without `from` is refused

In 0.2.x `verify(envelope)` with no sender named returned `verified: true` and `actionable: false`,
and used up the message's replay slot, so checking it again with the sender named failed as a
replay. The SDKs' `verify` now refuses a live check that names no sender: `verified` is false with
`rejectReason: "sender_mismatch"` (no new error code), and nothing is consumed, so you can retry
with `from`.

TypeScript, before:

```ts
const r = await v.verify(envelope);          // verified: true, actionable: false
```

After:

```ts
const r = await v.verify(envelope, { from: partner.keyId });   // from: string or string[]
```

Python: `v.verify(envelope, from_=partner.key_id)`.

A relay or wrapper that cannot know the sender ahead passes `anySender: true` (Python
`any_sender=True`). The result can be `verified` but is never `actionable`, and
`notActionableReason` is `"sender_not_named"` (TypeScript). The MCP and A2A wrappers and the
gateway do this for you. The low-level `verifyVernot` / `verify_envelope` calls are unchanged.

## 5. Optional: check for a split view

No action needed. 0.3.0 adds opt-in checks that a receipt log is not showing different clients
different checkpoints (spec 10.5.1 and 15.14). To use them:

- Gateway: set `stamp.checkpoints` with the log's key and origin. `requireWitness` fails a stamp with
  `witness_missing` unless the checkpoint carries the cosignatures you name; `monitorUrl` sends each
  new checkpoint to a monitor; `onConflict: "halt"` refuses further stamps (`split_view_detected`)
  if the monitor reports two views.
- Offline: `vernot verify ... --require-witness <vkey> [--witness-quorum N]`. A receipt whose
  checkpoint lacks the cosignatures exits 1 with status `witness_missing`.
- Running a witness or monitor: `WitnessService` and `CheckpointMonitor` are libraries with
  in-memory and SQLite stores. A witness that loses its state must be given a new key.

## What is new

See [CHANGELOG.md](CHANGELOG.md): the offline `vernot verify` command, stamp idempotency keys, the
gateway's retry queue and wire log, and the blind-stamping negative vectors.

---

# Earlier: upgrading from 0.1.0 to 0.2.0

0.2.0 has breaking changes, taken now while the protocol is pre 1.0. Nothing was
removed from the TypeScript or Python API; what changed is how some calls behave. Wire formats
and error codes are frozen from this release (spec 18, `docs/spec/formats-frozen.json`).

Upgrade both ends of a conversation when you can. A 0.2.0 verifier reads everything a 0.1.0
signer sends. The one exception the other way is MCP tool calls with signed `_meta` (item 5).

## 1. Name the sender you expect, or nothing is actionable

`verify` takes the sender key ID (or IDs) you expect. A message from any other key is refused
with `sender_mismatch`. A result is `actionable` only when you named the sender and it matched;
in 0.1.0 every verified live result was actionable.

TypeScript, before:

```ts
const r = await v.verify(envelope);
if (r.actionable) act(r.msg);
```

After:

```ts
const r = await v.verify(envelope, { from: partner.keyId });
if (r.actionable) act(r.msg);
```

Python, before:

```python
r = v.verify(envelope)
if r.actionable:
    act(r.msg)
```

After:

```python
r = v.verify(envelope, from_=partner.key_id)
if r.actionable:
    act(r.msg)
```

The MCP and A2A wrappers check the peers you give them and need no change.

## 2. Stamps are blind by default

VERNOT Cloud now keeps hashes only. The `Stamper` sends a blind request (key ID, message digest
and signature, never the content) unless you turn it off, so it needs the signer's public key.
New Cloud accounts refuse full wires with `blind_required`; accounts made before 0.2.0 keep
taking them until the owner chooses on the Security page.

TypeScript, before:

```ts
const stamper = new Stamper({ apiUrl: "https://api.vernot.dev", apiKey });
await stamper.stamp(wire);
```

After:

```ts
const stamper = new Stamper({ apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: me.publicKey });
await stamper.stamp(envelope); // a wire, an envelope or { wire } all work
```

Python, before:

```python
stamper = Stamper("https://api.vernot.dev", api_key)
stamper.stamp(wire)
```

After:

```python
stamper = Stamper("https://api.vernot.dev", api_key, signer_public_key=me.public_key)
stamper.stamp(wire)
```

`blind: false` (Python `blind=False`) still sends the full wire where the account allows it.
A 0.1.0 SDK keeps working only against accounts that take full wires.

Blind requests cover NQ version 2 and 3 wires (ML-DSA-44 keys). A hybrid identity
(`createIdentity({ hybrid: true })`, NQ version 4), an ML-DSA-65 or -87 identity (NQ 5 and 6) and
encrypted BQE wires cannot be stamped blind: the `Stamper` throws `blind_unsupported_format`. Stamp
those with `blind: false`, on an account whose owner allows full wires on the Security page.

## 3. The API lives under /v1

The public API moved from `/api/vernot/<route>` to `/v1/<route>` (stamp, verify, keys,
public-keys, registry, registry-keys, trust-keys, revocations, anchors, receipts, account). The
old paths still answer, with `Deprecation: true` and a `Link` to the new one. The SDK, the Python
kit and the gateway use `/v1`. Change any hand-written calls:

```sh
# before
curl -X POST https://api.vernot.dev/api/vernot/stamp ...
# after
curl -X POST https://api.vernot.dev/v1/stamp ...
```

## 4. Every key is post-quantum

There is no classic-only signing path. A key record whose algorithm is not ML-DSA (or the
ML-DSA-44 + Ed25519 composite) is refused for every format (spec 15.8). If you registered an
Ed25519-only key for testing, make a new identity with `createIdentity()` /
`create_identity()`.

## 5. MCP tool calls can carry signed `_meta`

A `tools/call` may now sign `vernot.*` members of `_meta` (delegation chains, model provenance,
approvals). Calls without them are byte for byte the same as before. A 0.1.0 receiver refuses an
NQ or SJ1 call that carries signed meta, so upgrade the server before clients send it.
`bindToolCall` / `bind_tool_call` return the verified meta, and the MCP binding helpers are now
exported from the package (`toolCallMessage`, `bindToolCall`, `MCP_META_KEY` and the rest).

## 6. Receipts

- `verifyReceipt` (TypeScript) and `verify_receipt` (Python) accept batched receipts, where one
  signature covers a Merkle root of up to 4,096 attestations. 0.1.0 refuses them. Batching is off
  on VERNOT Cloud until 0.2.0 has been out for a while.
- Receipts can name NQ versions 4, 5 and 6, and the signer's algorithm must fit the format.
- Every verdict is listed in spec 14.2.

## 7. MCP server (`@vernotprotocol/mcp`)

- One signing key in `identity.json`, shared with the SDK and Python. A 0.1.0 `keys.json` is
  still used if it is the only key, so peers that pinned it keep verifying.
- `vernot_sign` and `vernot_encrypt` return a spec 6.3 `envelope` next to `wire_b64`.
- Unknown or mismatched pinned senders report `key_unknown` and `key_mismatch`. If you matched on
  the old codes, update them.

## 8. Self-hosted gateway

`/v1/sign` is for the operator only: it needs `VERNOT_GATEWAY_SIGN_TOKEN`, sets the message ID and
time itself, and refuses route types and caller-supplied `vernot.*` metadata.

## What is new

See [CHANGELOG.md](CHANGELOG.md): human approvals, model provenance, redactable trails in
Python, receipt checks in the SDK, framework wrappers, the conformance suite and more.
