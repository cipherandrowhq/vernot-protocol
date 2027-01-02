# VERNOT Protocol

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@vernotprotocol/sdk)](https://www.npmjs.com/package/@vernotprotocol/sdk)
[![PyPI](https://img.shields.io/pypi/v/vernot)](https://pypi.org/project/vernot/)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/cipherandrowhq/vernot-protocol/badge)](https://scorecard.dev/viewer/?uri=github.com/cipherandrowhq/vernot-protocol)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**When one AI agent sends another an order, a quote or a tool call, the receiver usually can't tell who really wrote it
or whether it was changed on the way. VERNOT signs each message, so the receiver can check before it acts.**

See it work, with no account and nothing to set up (Node 20.19 or newer):

```bash
npx @vernotprotocol/mcp demo
```

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/demo.png">
  <img src="docs/assets/demo.gif" width="820" alt="Terminal recording of the demo. A signed order is verified and runs. The same order with a changed quantity, a flipped bit, a second sending and a forged reply are each refused, with the reason.">
</picture>

Two agents trade a signed order while an attacker changes it, replays it and forges the reply. Each attempt is refused
with a reason. It runs on your machine with real keys, and saves its key and a signed log in `~/.vernot`.

Works with MCP tool calls, A2A messages and plain HTTP, in TypeScript and Python. Signing and checking are local.
Docs and spec: [vernot.dev](https://vernot.dev).

## How it compares

| | TLS or mTLS | OAuth bearer token | JWS or HTTP signatures | VERNOT |
| --- | --- | --- | --- | --- |
| Shows who wrote this message | The connection, not the message | Whoever holds the token | Yes | Yes |
| Catches a change made by a proxy or queue | No | No | In the parts you choose to sign | Anywhere in the message |
| Refuses a replayed message | Only within the connection | No | You build it | Built in |
| Refuses a message meant for someone else | No | Checks the token, not the message | You build it | Built in |
| Can be checked later, offline | No | No | If you keep what was signed | If you keep the message |
| Post-quantum signatures | Not in common certificates yet | Depends on the issuer | Available, you choose it | On by default (ML-DSA-44) |
| Long record in production | Yes | Yes | Yes | No: pre-1.0, no outside audit yet |

VERNOT works alongside TLS and OAuth, and does not replace them. More on
[why not JWS, COSE or Sigstore](#why-not-jws-cose-or-sigstore).

## How it works

```mermaid
flowchart LR
  A["Agent A<br/>(ML-DSA key)"] -- "signed envelope<br/>MCP _meta / A2A metadata / HTTP" --> B["Agent B"]
  B --> C{"verify()"}
  C -- "known key, untouched,<br/>fresh, first time, for B" --> OK["act on it"]
  C -- "anything else" --> NO["refuse, with a reason:<br/>bad_signature, replay, stale ..."]
```

Every message is signed with ML-DSA-44 (NIST FIPS 204). Private messages can also be encrypted with X-Wing
(X25519 + ML-KEM-768) and AES-256-GCM. [VERNOT Cloud](https://cipherandrow.com) by Cipher & Row is the optional hosted
service: rules and approvals for what agents may do, a stop switch, undo, and receipts that prove what happened.

**Contents:** [Spec and code](#internet-draft-draft-cipherandrow-vernot-and-code) ·
[Install](#install) ·
[Examples](#examples) ·
[Use it in your code](#use-it-in-your-code) ·
[Use it from an AI agent](#use-it-from-an-ai-agent) ·
[Why post-quantum now](#why-post-quantum-now) ·
[Why not JWS, COSE or Sigstore?](#why-not-jws-cose-or-sigstore) ·
[What's in this repo](#whats-in-this-repo) ·
[Status](#status) ·
[Writing your own implementation](#writing-your-own-implementation) ·
[Contributing](#contributing)

If VERNOT is useful to you, a star helps other developers find it.

## Internet-Draft (draft-cipherandrow-vernot) and code

- **Spec:** [docs/spec/VERNOT-SPEC.md](docs/spec/VERNOT-SPEC.md), also posted to the IETF as an individual
  Internet-Draft, [draft-cipherandrow-vernot](https://datatracker.ietf.org/doc/draft-cipherandrow-vernot/).
- **SDK:** TypeScript reference implementation in `src/vernot/`.
- **Python:** a second implementation in `kit/vernot-py/`.
- **Test kit:** positive and negative vectors in `test-vectors/`, plus a
  conformance harness in `harness/`.
- **Proofs:** ProVerif and Tamarin models in `docs/spec/proofs/`.
- **Website:** [vernot.dev](https://vernot.dev), with a checker that runs in your
  browser.

License: Apache-2.0.

Patents: Cipher & Row has filed a US patent application on VERNOT to protect
the protocol, and promises not to use its patents against anyone who implements
the spec, in any language: no fee, no sign-up. The promise is irrevocable and
binds anyone who later owns the patents. It ends only for someone who sues
claiming that implementing VERNOT infringes a patent. The full pledge is in
`PATENTS.md`.

## Install

```bash
npm install @vernotprotocol/sdk   # TypeScript and JavaScript, Node 20.19+
pip install vernot                # Python 3.10+
```

Upgrading? Read [UPGRADING.md](UPGRADING.md) first: it lists what changed for each older version. Every change is in
[CHANGELOG.md](CHANGELOG.md).

## Examples

From a clone of this repo, with Node 20.19 or newer:

```bash
npm ci
npm run quickstart
```

Two agents swap keys, one signs an order, and the other checks it four ways:

```
signed:    NQ2 envelope from e40fc6380f93...
verified:  true (actionable: true) "Order 40 units of SKU 1182 at $12.50"
replayed:  false (replay)
tampered:  false (bad_signature)
```

The code is in `examples/quickstart.ts`. More examples, each one command and
no network:

| Command | What it shows |
| --- | --- |
| `npm run example:mcp` | An MCP tool call and its result, signed with the `withVernot` wrapper. A changed argument is refused before the tool runs (`examples/mcp-tool-call.ts`). |
| `npm run example:wag` | An MCP tool call with a WAG access token and a VERNOT signature. A leaked token, a replayed call, a changed argument and a call moved onto another token are all refused (`examples/mcp-wag.ts`). |
| `npm run example:handoff` | A planner, an approver and an executor in two companies. The executor acts only on a signed order plus an approval that answers it. A forged approval and a message meant for someone else are refused (`examples/agent-handoff.ts`). |
| `npm run example:provenance` | Every record of an agent's trail names the model, version and prompt hashes that produced it. A run on a different system prompt is refused (`examples/model-provenance.ts`). |
| `npm run example:approval` | A person signs off on one tool call through an approval app that holds her grant. The trail passes; the same call without an approval fails, and the approval cannot be moved to another call (`examples/human-approval.ts`). |
| `npm run example:encrypt` | A message signed and then encrypted to one recipient (`examples/encrypt.ts`). |

## Why post-quantum now

NIST IR 8547 (final, October 2026) deprecates the quantum-vulnerable signature
algorithms, RSA, ECDSA and EdDSA, after 2030 and disallows them under NIST
standards after 2035. Agent messages that act on money, orders or approvals
are often kept as records for years, so VERNOT signs with ML-DSA (FIPS 204)
from the start rather than migrating later. You can add Ed25519 alongside it
(hybrid) if you want a classical signature too.

What this does not mean: a signature only shows who signed and that nothing
changed, and it holds only while ML-DSA-44 holds. ML-DSA-44 is NIST security
category 2, not CNSA 2.0 (ML-DSA-65 and 87 are options). The library has not
had an outside audit and is not a FIPS 140-3 validated module. See
[Status](#status).

## Why not JWS, COSE or Sigstore?

JWS and COSE are general signing formats, and RFC 9964 adds ML-DSA to both. HTTP
Message Signatures (RFC 9421) have registered ML-DSA names too. You could build
agent messaging on any of them. You would then have to choose the
message model, the algorithms, how the recipient is bound and how replays are
refused, and the other side would have to choose the same way.

VERNOT makes those choices once, for agent messages: one message model, ML-DSA
by default, a signed recipient, mandatory freshness and replay rules, and shared
test vectors.

Sigstore signs software artifacts. VERNOT signs messages between agents. Its
optional receipt log uses the same kind of Merkle log (RFC 9162).

For sizes and speed next to Protobuf, CBOR and MessagePack, see the
[format comparison](https://vernot.dev/format-comparison.html) on vernot.dev.

## Use it in your code

```ts
// ESM (top-level await): save as sign.mts, or set "type": "module" in package.json
import { createIdentity, newMessage, publicRecord, vernot } from "@vernotprotocol/sdk";

const me = await createIdentity();
const them = await createIdentity(); // in real use, the other agent makes its own key
const peers = [publicRecord(me, "my-agent", "my-company"), publicRecord(them, "their-agent", "their-company")];

const sender = vernot({ identity: me, peers });
const receiver = vernot({ identity: them, peers }); // make it once: it remembers what it has seen

const envelope = await sender.sign(newMessage("task_request", "Order 40 units of SKU 1182 at $12.50"), them.keyId);

const result = await receiver.verify(envelope, { from: me.keyId }); // the sender you expect
console.log(result.actionable, result.rejectReason); // true undefined
console.log((await receiver.verify(envelope, { from: me.keyId })).rejectReason); // replay
```

`newMessage(type, content, { metadata, confidence })` fills in the id, the
timestamp (`YYYY-MM-DDTHH:MM:SS.sssZ`) and the empty signature. `type` must be
one of `MESSAGE_TYPES` (for example `agent_message`, `tool_call`,
`task_request`, `approval_request`; the full list is in spec Section 5.1), and
`content` is text. For structured data, send JSON text and keep small fields in
`metadata`:

```ts
const order = { sku: "1182", qty: 40, price: 12.5 };
const call = newMessage("tool_call", JSON.stringify(order), { metadata: { tool: "place_order" } });
```

To give another process your public key, save it as JSON. `JSON.stringify(publicRecord(me))` is not enough:
the key is bytes and would be written as `{"0":227,...}`. Use the two helpers:

```ts
import { keyRecordToJson, keyRecordFromJson } from "@vernotprotocol/sdk";

const text = JSON.stringify(keyRecordToJson(publicRecord(me, "my-agent", "my-company"))); // send or save this
const peer = keyRecordFromJson(JSON.parse(text)); // on the other side, then vernot({ identity, peers: [peer] })
```

Python: `public_record(me).to_json()` and `KeyRecord.from_json(d)`. The TypeScript `secretKey` is the full
2,560 byte ML-DSA-44 secret key; the Python `secret_key` is the 32 byte seed. They are not interchangeable, so
move keys between languages as a seed, with `createIdentity({ seed })` and `create_identity(seed=...)`.

Act only on a result where `actionable` is true (it is `verified`, plus the sender and recipient you expect).
Also, `verify(envelope)` without `{ from }` can say `verified: true` and `actionable: false`, with no reject
reason: it checked the signature, not who you meant to hear from. Always pass `from`. Look up the sender's key by key
id from a source you trust (a pinned record or a registry), never from the
message itself.

Wrappers for MCP tool calls and A2A messages are in `src/vernot/wrap/`. The
envelope travels in `_meta["vernot/envelope"]` over MCP and in message
`metadata["vernot/envelope"]` over A2A. Draft bindings for x402, AP2, UCP and
ACP are in `src/vernot/x402RequestReceipt.ts` and `src/vernot/commerce/`, and
signed webhooks, API calls, responses and streams in `src/vernot/webhooks/`
(senders and receivers for Node, Python and Go in `kit/vernot-webhooks/`). None of these bindings is
endorsed by the projects they extend.

**MCP with WAG access tokens.** WAG
([draft-carleton-workload-authz-grant](https://datatracker.ietf.org/doc/draft-carleton-workload-authz-grant/))
gives each agent an OAuth access token whose `sub` is a fixed agent id. The
token is a bearer token, and the draft leaves proof of possession and replay
open. VERNOT closes both:

- **Bind `sub` to `key_id`.** The agent signs each call with its own key. The
  receiver checks that the key is one bound to the token's `iss` and `sub`
  (`checkWagCaller` in `src/vernot/wag.ts`). A leaked token sent with any
  other key is refused.
- **Bind the call to the token.** The signed message carries the token's hash
  (`wag_ath`), so a signed call cannot be moved onto another token.
- **Refuse replays.** The id, time and recipient are signed and the receiver
  remembers what it has seen, so a captured call cannot run twice.

The full flow is in `examples/mcp-wag.ts`.

**Model provenance.** Pass `model` to `vernot()` (Python: `Vernot(..., model=)`)
and every message it signs carries a `vernot.model` record: provider, model ID,
version and the SHA-256 of the prompt and system prompt, never their text
(spec 12.9). The signature covers it, so it cannot be added or changed later.
A receiver checks it with `checkProvenance(msg, { required: true, model: "..." })`,
and `verifyTrail(records, peers, { model: {...} })` checks every record and
lists the models a trail used.

```ts
const model = await modelProvenance({ provider: "anthropic", model: "claude-opus-5-5", systemPrompt: SYSTEM_PROMPT });
const v = vernot({ identity: me, peers, model });
```

**Human approvals.** A person signs off on one action with their own key, or
with an app key that holds their grant for `approve:<action>` (spec 12.10).
The approval names the agent, the action and the hash of exactly the call it
approves, and carries hashes only. `trail.approval(key, approval)` records it
between the call and its result, and
`verifyTrail(records, peers, { approvals: { approvers, require: ["transfer_funds"] } })`
refuses a required tool that ran without a verified approval, after a denial,
or after the approval expired. Outside a trail, sign against
`actionTarget(action, args)` and check with `verifyApproval`.

```ts
const call = await trail.call("c1", "transfer_funds", { to: "acct_9", amount: 900 });
const approval = await signApproval(jane, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256 });
await trail.approval("c1", approval);
```

For Python (`pip install vernot`):

```python
from vernot import Vernot, create_identity, new_message, public_record

me, them = create_identity(), create_identity()
peers = [public_record(me, "my-agent", "my-company"), public_record(them, "their-agent", "their-company")]

sender, receiver = Vernot(me, peers), Vernot(them, peers)  # make the receiver once: it remembers what it has seen

envelope = sender.sign(new_message("task_request", "Order 40 units of SKU 1182 at $12.50"), them.key_id)

result = receiver.verify(envelope, from_=me.key_id)  # the sender you expect
print(result.actionable, result.reject_reason)  # True None
print(receiver.verify(envelope, from_=me.key_id).reject_reason)  # replay
```

Identity objects use the language's own casing (`keyId` in TypeScript, `key_id`
in Python). On the wire and in key records the field is always `key_id`.

The two SDKs use the same wire, so a Python agent and a TypeScript agent verify
each other.

## Use it from an AI agent

The MCP server gives any MCP client four tools that work offline: check, sign,
encrypt and verify. Keys stay on your machine. Say "connect VERNOT Cloud" and the
same chat can also show your agents and stop one.

```bash
claude mcp add vernot -- npx -y @vernotprotocol/mcp
```

It can also wrap an existing MCP server with no code changes and keep a signed
trail of every tool call: see `kit/vernot-mcp/WRAP-ANY-SERVER.md`. For services
you cannot change, `kit/vernot-gateway/` signs the traffic between two gateways.

## What's in this repo

| Path | What |
| --- | --- |
| `docs/spec/` | The spec, the Internet-Draft source and the proofs |
| `src/vernot/` | TypeScript reference implementation and its tests |
| `kit/vernot-py/` | Python implementation and its tests |
| `kit/vernot-mcp/` | MCP server (`@vernotprotocol/mcp`): sign and verify tools, and a wrapper for any MCP server |
| `kit/vernot-gateway/` | Self-hosted gateway that signs traffic from tools you cannot change |
| `kit/vernot-voice/`, `kit/vernot-twilio/` | Sign both sides of a phone call: Twilio, Vapi, Retell, Deepgram, ElevenLabs. On npm as `@vernotprotocol/voice` and `@vernotprotocol/twilio` |
| `kit/vernot-chat/`, `kit/vernot-email/`, `kit/vernot-browser/` | Sign what chat, email and browser agents do |
| `kit/vernot-pi/`, `kit/vernot-actions/` | Sign tool calls in the Pi coding agent, Chatbase and Attio |
| `kit/vernot-n8n/`, `kit/vernot-flowise/`, `kit/vernot-activepieces/` | Sign steps in n8n, Flowise and Activepieces |
| `kit/vernot-dify/`, `kit/vernot-extension/` | A Dify plugin and a Chrome extension, not in their stores yet |
| `kit/vernot-evidence/`, `kit/vernot-mavlink/`, `kit/vernot-ros2/` | Signed logs and commands for robots and drones |
| `kit/vernot-webhooks/` | Signed webhooks for Node, Python and Go |
| `kit/create-vernot-app/` | `npx create-vernot-app my-agent`: a small signing agent to start from |
| `npm/` | Build of the `@vernotprotocol/sdk` package |
| `test-vectors/` | Vectors every implementation should pass |
| `harness/` | NIST ACVP, Wycheproof and X-Wing known answers, fuzzing, benchmarks |
| `examples/` | The quickstart, an MCP tool call, MCP with WAG tokens, a three-agent handoff and encryption |
| `site/` | Source of vernot.dev, including the browser checker |

The proofs (Tamarin and ProVerif) cover signed binary messages (NQ versions 1
to 3), encrypted messages (BQE suites `0x02` to `0x04`), key registration,
rotation and revocation, and replay. They do not model the hybrid forms (NQ
version 4, BQE suite `0x05`), signed JSON (SJ1) or the receipt log yet; spec
Section 15.13 lists what they leave out.

## Message forms

| Form | What | Algorithms |
| --- | --- | --- |
| VERNOT-J | JSON message | none |
| VERNOT-N | compact binary | none |
| VERNOT-NQ | signed | ML-DSA-44 (FIPS 204), or ML-DSA-44 with Ed25519 (hybrid) |
| VERNOT-BQE | signed and encrypted | ML-DSA-44, X-Wing (X25519 + ML-KEM-768), HKDF-SHA256, AES-256-GCM |
| SJ1 | signed JSON people and models can read | ML-DSA-44, or hybrid |

A verifier checks the signer's key status before it trusts a signature. By
default it refuses a message older than 5 minutes, more than 30 seconds in the
future, or already seen.

For high volume there are opt-in modes: batch signing for logs (spec 8.6),
stream signing for telemetry (spec 8.7) and a pre-hashed signature for large
messages (spec 8.4). Actions such as tool calls and approvals always get their
own signature.

## Run every check

```bash
npm run typecheck
npm test            # SDK tests and vectors
npm run harness     # ACVP, Wycheproof, X-Wing, fuzzing
```

Python:

```bash
cd kit/vernot-py
pip install -e ".[dev]"
pytest
```

CI runs the same steps on every pull request (`.github/workflows/ci.yml`).

## Status

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18455/badge)](https://www.bestpractices.dev/projects/18455)
[![npm provenance](https://img.shields.io/badge/npm-provenance-brightgreen)](https://www.npmjs.com/package/@vernotprotocol/sdk#provenance)
[![Spec: draft-cipherandrow-vernot](https://img.shields.io/badge/spec-draft--cipherandrow--vernot-informational)](docs/spec/VERNOT-SPEC.md)
[![M8ven Score](https://m8ven.ai/badge/mcp/cipherandrowhq-vernot-protocol-ghdc47?v=5a9d1d9e5720d9a86e30e14e3e97acef)](https://m8ven.ai/mcp/cipherandrowhq-vernot-protocol-ghdc47?s=readme)

Pre-1.0. The format may still change before the first stable release.

You can pilot it today. Signing and verifying run locally, need no account and
send nothing to anyone, so a team can try it on a staging workflow or beside an
existing audit log: sign what your agents send, verify what they receive, and
keep the signed messages as the record. Message text never has to leave your
systems. Start with the [examples](#examples) or the
[quickstart](https://vernot.dev/quickstart.html).

- It has had internal review only, no independent audit yet.
- In TypeScript the post-quantum code comes from `@noble/post-quantum`, which
  has not had an independent audit. In Python it comes from
  `pyca/cryptography`, plus `slh-dsa` for the optional SLH-DSA extra.
  None of the crypto is a FIPS 140-3 validated module.
- ML-DSA-44 is NIST security category 2. It is not CNSA 2.0.

Until it reaches 1.0, do not make it the only thing between you and a loss you
cannot afford. A signature
proves which key signed a message and that it is unchanged, not that what it
says is true. `SECURITY.md` lists what VERNOT does not protect against.

## Hosted infrastructure (VERNOT Cloud)

The SDKs, the MCP server and the self-hosted gateway in this repo sign, encrypt
and verify locally, with no dependency on us. Everything here is Apache-2.0.

Teams whose agents work across company lines can also use shared infrastructure
that does not belong inside a library. VERNOT Cloud, run by Cipher & Row, is the
hosted service for that:

- **Agent controls:** rules for what an agent may do, holds that wait for a person's
  approval, a stop switch and undo. They run in your own gateway.
- **Key registry and revocation:** look up and check a counterparty's agent keys
  without pinning each one by hand.
- **Receipt log:** stamps recorded in an append-only Merkle log (RFC 9162) with
  signed checkpoints, so a message can be proven years later. It keeps message
  hashes and results, not message text. Every hour, outside services timestamp
  the log (DigiCert, FreeTSA, OpenTimestamps and Sigstore Rekor), and seven
  outside witnesses cosign it (Markovian Protocol, Mullvad's test witness,
  TrustFabric, Geomys, IPng Networks, GDB Security and idgipa). The witness
  network is still in staging, so count the witnesses as extra evidence. They
  confirm the log's history, not the time.

VERNOT Cloud is open, with a free plan. Sign up, or see prices, at
[cipherandrow.com](https://cipherandrow.com). Nothing in this repo needs it.

## Writing your own implementation

You do not need this code. Implement the spec in any language: for the crypto,
verifying signed messages needs only a FIPS 204 (ML-DSA) library. Every
implementation is covered by the patent pledge in `PATENTS.md`.

Which test vector files a conforming implementation must pass (spec Section 19):

| File | Status |
| --- | --- |
| `vernot-core.json` | Required: reproduce every VERNOT-J digest and VERNOT-N byte string, accept every valid NQ and BQE vector |
| `vernot-negative.json` | Required: return the listed result for every vector |
| `xwing-kem-11.json` | Required |
| `vernot-prehash.json` | Required if you offer the pre-hash formats |
| `vernot-bqe5-stream.json` | Required for the parts you offer: suite `0x05`, signed A2A streams |
| `vernot-sj-nq4.json`, `rfc10073-mldsa44-ed25519.json`, `composite-small-order.json`, `vernot-batch-stream.json`, `vernot-gaps.json`, `vernot-blind.json` | Recommended tests for SJ1, the hybrid key, batch and stream signing, edge cases and blind stamps; not part of a version 0.1 conformance claim |
| `vernot-custody.json`, `vernot-custody-log.json`, `vernot-proof-package.json`, `vernot-audit-pack.json`, `vernot-file-anchor.json` | Recommended tests if you make custody proofs or read proof packages, audit packs or file anchors; not part of a version 0.1 conformance claim |
| `vernot-b.json` | Covers an encoding outside the spec; ignore it |

Then run the conformance suite. Write a small adapter in your language, a program that answers on
stdout or a URL that answers POST requests, and test it without cloning this repo:

```bash
npx @vernotprotocol/conformance test <your program or URL>

node conformance/run.mjs test <your program or URL>          # the same, from a clone
```

It reports every area as pass or fail, with the spec section of each failure. The TypeScript and Python implementations here both
pass it; see `conformance/README.md`.

Signing is randomised, so check signatures by verifying them, not by comparing
bytes. Conformance is self-declared: there is no fee and no certification mark.

## Learn more

Packages: [@vernotprotocol/sdk on npm](https://www.npmjs.com/package/@vernotprotocol/sdk),
[vernot on PyPI](https://pypi.org/project/vernot/) and
[@vernotprotocol/mcp on npm](https://www.npmjs.com/package/@vernotprotocol/mcp).

On vernot.dev:

- [Quickstart](https://vernot.dev/quickstart.html): the same `vernot()` API as
  above, in five steps, in TypeScript or Python.
- [Receipts walkthrough](https://vernot.dev/blog/getting-started-vernot.html):
  sign, verify and get a receipt using the lower-level modules in `src/vernot/`.
- [How it works](https://vernot.dev/how-it-works.html): the life of one message,
  from publishing keys to verifying years later.
- [Security](https://vernot.dev/security.html): the threat model and its limits.
- [FAQ](https://vernot.dev/faq.html) and [extensions](https://vernot.dev/extensions.html)
  for MCP, A2A, x402, AP2, UCP, ACP and webhooks.
- [Blog](https://vernot.dev/blog/): tutorials and use cases by industry.
- [llms.txt](https://vernot.dev/llms.txt) sums up the protocol for AI coding
  assistants.

## Website

`site/` builds vernot.dev, the protocol site (docs, spec summary, browser
checker, blog): `node site/build.mjs`. See `site/README.md`.

## Security

Please report security issues privately. See `SECURITY.md`.

## Contributing

New here? Start with a [good first issue](https://github.com/cipherandrowhq/vernot-protocol/issues?q=is%3Aopen+label%3A%22good+first+issue%22).
See `CONTRIBUTING.md` and, for how decisions are made, `GOVERNANCE.md`. Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT.md). Changes are listed in `CHANGELOG.md`.

## The name

VERNOT stands for Verified Notation. Say it ver·NOH, like Merlot with a V: the
T is silent.

## License and patents

Code and spec are licensed under Apache-2.0 (`LICENSE`). The patent pledge is
in `PATENTS.md`. VERNOT and Cipher & Row are trademarks of CIPHERANDROW LLC
(`NOTICE`).
