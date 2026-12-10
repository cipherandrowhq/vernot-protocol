# Upgrading from 0.1.0 to 0.2.0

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
