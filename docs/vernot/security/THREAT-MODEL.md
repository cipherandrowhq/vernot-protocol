# Threat model

This is a map from "what could go wrong" to "where it is handled and where it is checked". The
normative text is Section 15 of [the spec](../../spec/VERNOT-SPEC.md); this page points to it and to
the tests. It covers the open protocol and its SDKs (`src/vernot/`, `kit/vernot-py/`, the MCP server and
the self-hosted gateway). VERNOT Cloud, the hosted service, is a separate web application and is not
covered here.

## What VERNOT is for

Two agents, possibly in different companies, exchange messages. VERNOT lets the receiver check, offline
and without trusting the network, **who signed a message, that it is unchanged, that it was meant for
this receiver, and that it is fresh and not a replay**. The encrypted form (BQE) also keeps the content
from everyone but the recipient.

## Assets

1. A message's authenticity: only the holder of a signing key can produce a message that verifies.
2. Confidentiality of BQE content for the recipient's lifetime of keys.
3. Signing and decapsulation secret keys.
4. The signer's accountability: a signed record that the signer cannot later deny and a third party can check.
5. The key registry and revocation feed: what tells a verifier which key belongs to which agent.

## Who we assume attacks

| Attacker | Can do | Cannot do |
| --- | --- | --- |
| Path attacker | Read, drop, delay, replay, reorder, edit or strip bytes in transit | Sign, or break ML-DSA, ML-KEM, X25519, AES-GCM or SHA-2/3 |
| Malicious peer | Sign anything with its own key, send any content, fill a seen-set | Sign as another agent, make a message verify for a different recipient |
| Stolen-key holder | Sign as the victim until the key is revoked | Anything before the key was stolen (past signatures stay valid by design) |
| Malicious registry or log operator | Serve a false key record or a split view of the log | Forge a signature without a signing key; hide a conflict from a monitor that compares two views |
| Parser attacker | Send malformed, ambiguous or oversized input to a verifier | See a different verdict from two correct implementations (this is a bug if it happens) |
| Quantum attacker (later) | Run Shor's algorithm against classic public-key crypto | Break the ML-DSA signature or the ML-KEM half of X-Wing |

## Threats and where they are handled

| # | Threat | Defence | Spec | Checked by |
| --- | --- | --- | --- | --- |
| T1 | Forged or altered message | ML-DSA-44 signature over every byte of the signed form; the verifier fails closed | 8, 13 | `test-vectors/vernot-negative.json`, `harness/fuzz/vernot.fuzz.ts` (no mutation may verify), Tamarin authenticity lemmas |
| T2 | Replay | `sent_at` freshness window (5 minutes back, 30 seconds forward by default) and a seen-set that is atomic and refuses when it cannot be reached | 11 | `src/vernot/replayGuard.ts` tests, fuzz against a reference model, Tamarin replay model with expiry |
| T3 | Message sent to the wrong recipient | NQ v2 and BQE suite 3 sign the recipient; `recipient_mismatch` | 8, 15.6 | negative vectors, Tamarin |
| T4 | Downgrade to a weaker suite or format | Suite byte is signed; senders pick the suite from the recipient's trusted key record; receivers refuse legacy suites by policy; no classic-only signature exists | 15.8 | negative vectors, Tamarin downgrade lemmas |
| T5 | Attacker's key presented as the sender's | Keys are looked up by `key_id` from a trusted registry; a carried key must equal the resolved key byte for byte (`key_mismatch`) | 15.4 | negative vectors, Tamarin registry model with proof of possession |
| T6 | Small-order or non-canonical Ed25519 key in the hybrid | Strict RFC 8032 verification; registry refuses non-canonical and small-order keys | 15.1, 15.4 | `test-vectors/composite-small-order.json`, RFC 10073 vectors |
| T7 | Two implementations disagree on one message | One frozen format set, shared vectors, canonical JSON (RFC 8785) with strict parsing, a conformance suite both the TypeScript and Python code pass | 6, 18, 19 | `conformance/`, `npm run conformance`, `npm run conformance:py`, `npm run conformance:test` (the runner itself), and random and broken input to both (`npm run harness:fuzz:python`) |
| T8 | Reader of ciphertext learns content | X-Wing (X25519 plus ML-KEM-768) and AES-256-GCM with a fresh key per message | 9, 15.1 | NIST ACVP and Wycheproof vectors, X-Wing vectors, Tamarin confidentiality lemmas |
| T9 | Recipient cannot prove what a message said | Suite 3 key commitment `kc`, signed, so the content can be shown to a third party | 15.5 | Vectors, Tamarin disclosure lemma |
| T10 | Revoked or rotated key still accepted | Verifier checks key status before trusting a signature; refuses when the registry cannot be reached; grant revocation with a live status check | 12 | Registry and grant tests, Tamarin revocation and compromise models |
| T11 | Operator shows different clients different log views | Signed checkpoints, optional witness cosignatures, public timestamp anchors; a conflict becomes provable when two views are compared | 10.4, 10.5, 15.14 | Receipt tests, witness test against `litewitness`. **Open:** no client-to-monitor hand-off yet (spec 17.3) |
| T12 | Denial of service through costly crypto | Check framing first, decapsulate only after the signature verifies, cap the seen-set per `key_id` | 15.9 | Fuzz decoders on random bytes |
| T13 | Unsigned attachment swapped | Only attachments whose SHA-256 and size are in signed metadata count | 15.12 | Vectors |
| T14 | Prompt injection through a message | Out of scope for the protocol: a signature is accountability, not truth. The validators of Section 10 must not be able to change what gets signed | 10, 15.11 | Validator tests |
| T15 | Agent does more than it was allowed, or passes on more than it got | Signed grants that only narrow down the chain, checked in full by the receiver; an unknown limit is refused | 12.8 | Delegation tests and vectors in TypeScript and Python. Not in the formal models (spec 15.13) |

Exact states for T2, T10 and T15 are drawn in [STATE-MACHINES.md](STATE-MACHINES.md), with a test that walks every
arrow.

## What VERNOT does not protect against

These are limits of the design, not bugs. They are the same list as in [SECURITY.md](../../../SECURITY.md).

- A stolen key, until it is revoked.
- A restart of a receiver that keeps its records only in memory. A message can pass again inside the freshness window
  (5 minutes by default, 24 hours at most), and `once` and `budget` limits start over. Use stores that survive a
  restart ([R9](STATE-MACHINES.md#1-replay-protection)).
- A false message from a legitimate signer.
- Attachments not listed in signed metadata.
- Side channels. `@noble/post-quantum` makes no constant-time guarantee in JavaScript (spec 15.10).
- A bad key source, such as a key found over MCP or A2A and never confirmed from a trusted registry.
- Group delivery (each message names one recipient) and deniability.
- Metadata privacy: the MCP tool name and, in BQE, the type, both key ids, the padded size and the send time are in clear.
- Forward secrecy for BQE: the recipient key is static (spec 15.7).

## Trust boundaries and dependencies

- Crypto libraries: `@noble/post-quantum` 0.8.1, `@noble/curves` 2.5.2, `@noble/hashes` 2.5.1, pinned to
  exact versions and moved by hand with the vectors rerun. Their maintainer lists independent audits for
  `curves` and `hashes`, and none yet for `post-quantum`. Web Crypto supplies SHA-256 and AES-GCM.
- Python: a second implementation in `kit/vernot-py/` over
  `pyca/cryptography` (ML-DSA, ML-KEM, X25519, AES-GCM);
  a parser difference between the two implementations is itself a finding.
- Supply chain: npm provenance on the published packages, `npm audit signatures` in CI, actions pinned
  by commit, Dependabot, CodeQL and OpenSSF Scorecard.

## Open items

Listed in spec Section 17.3: no witness cosigning on the revocation feed, no restart test for witness
conflict refusal, no client-to-monitor hand-off, and the SCITT mapping is a sketch.
