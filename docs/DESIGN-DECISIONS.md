# VERNOT design decisions

Why the protocol looks the way it does, and what was tried or considered and turned down.
Each entry gives the decision, the reasons, what was rejected, and where the details live.
New entries go at the end with a date. An entry is never rewritten after the fact: if a
decision changes, a new entry says so and points back.

The specification (`docs/spec/VERNOT-SPEC.md`) is normative. This log is not; it records reasoning.

Entries D1 to D10 were written on 19 Dec 2026 from the spec, the design notes and the session logs
kept since March 2026, so they record decisions made earlier. Later entries are written when the
decision is made.

---

## D1. ML-DSA-44 as the default signature

**Decision.** Every signed format signs with ML-DSA-44 (FIPS 204) by default.

**Why.**
- Agent messages need to stay verifiable after large quantum computers exist, so a
  classical-only signature (Ed25519, ECDSA) was not enough on its own.
- ML-DSA is the NIST primary post-quantum signature standard, with a stable FIPS, published
  test vectors and several independent implementations.
- Category 2 (ML-DSA-44) is the smallest parameter set: 1,312-byte public keys and
  2,420-byte signatures. Agent traffic is many small messages, so size and speed per
  message matter more than extra margin.
- A signature only has to resist forgery until the message is accepted or attested.
  Confidentiality has to last for years, so the encryption side uses a stronger,
  category 3 KEM (D3). Spec 15.1.

**Rejected or deferred.**
- ML-DSA-65 / ML-DSA-87 as the default: larger on every message for margin most senders do
  not need. Kept as optional versions 5 and 6 for parties that require category 3 or 5
  (spec 8.8).
- FALCON-512 (now FN-DSA): much smaller signatures (666 bytes), but it needs constant-time
  Gaussian sampling that is hard to do safely in JavaScript and WASM, and there were patent
  concerns. (Decided 11 Mar 2026, when the signed formats were first designed.)
- SPHINCS+ / SLH-DSA-128s as the default: about three times the signature size (7,856 bytes).
  Kept later as an optional backup (D2).
- XMSS and other stateful hash-based schemes: reusing a key index breaks security completely,
  which is not acceptable for autonomous agents that may run many copies of one key.
- Ed25519 only: not post-quantum. Kept as the classical half of the optional hybrid (D2).
- Pre-hashed signing as the default: it adds reliance on SHA-256 collision resistance, so a
  collision would let one signature cover two messages. Optional only (NQ version 3, spec 15.1).

## D2. Hybrid and hash-based signatures are optional, never required

**Decision.** NQ version 4 and SJ1 `MLDSA44-Ed25519` offer an ML-DSA-44 + Ed25519 composite
(RFC 10073). NQ version 7 offers SLH-DSA as a hash-based backup. Neither is the default.

**Why.** A composite means a forger has to break both algorithms, which hedges against a flaw in
a young lattice scheme. SLH-DSA rests only on hash functions, so it survives a break of lattices
altogether. Both cost size and speed, so they are available to parties that want the hedge
rather than charged to everyone.

## D3. X-Wing (X25519 + ML-KEM-768) for encryption

**Decision.** VERNOT-BQE encrypts with the X-Wing KEM and AES-256-GCM, with a fresh key per message.

**Why.** X-Wing keeps confidentiality if either X25519 or ML-KEM-768 holds, and is a fixed,
pinned construction (revision -11) with its own vectors. A fresh key per message with a random
96-bit nonce removes nonce-reuse risk. Spec 9.5, 15.1.

**Rejected.** ML-KEM-768 alone (suite `0x01`, now decode-only): no classical fallback if the lattice
assumption fails.

## D4. Blind attestation: the log can stamp a message it never sees

**Decision.** A sender can get a receipt for a message by sending only `mu`, the ML-DSA message
representative, plus the signature (spec 10.4.1).

**Why.**
- Many senders cannot hand message contents to a third party (contracts, health, prices). A
  receipt service that needs the contents would be unusable for them.
- ML-DSA verification uses only `mu`, so the attester can still check that the registered key
  signed it, and `mu` binds the key, the signing context and the signed bytes.
- The receipt still proves who signed which bytes and that they were logged by a time. The
  verifier, who holds the message, checks everything else.

**Limits, stated in the spec.** It is not a blind signature: the log sees `mu` and can link it to
the receipt. A guessable message has a guessable `mu`, so blind senders must use message IDs with at
least 96 random bits. The attester cannot check freshness, recipient or content rules.


## D5. Never elide content or signatures

**Decision.** Every format carries the full content and either carries or recomputes its signature.

**Why.** A signed message is only useful as evidence if a third party can check exactly what was
signed. Dropping content ("send a hash, fetch later") or dropping signatures to save bytes breaks
that, and puts trust back on whoever stores the missing piece.

**Rejected.** A content-elision variant of VERNOT-N and signature elision were both proposed
and turned down permanently. Smaller wire size is pursued by compact encodings
(VERNOT-N codebooks, compression) instead.

## D6. Freeze the wire at 0.2.0, then only add

**Decision.** From 0.2.0 the version bytes, BQE suites, signing contexts, error codes and the
vectors that pin them are frozen (`docs/spec/formats-frozen.json`, `docs/spec/error-codes.json`),
and tests fail if they drift. A change to bytes gets a new version byte, suite or context.

**Why.** Signed messages and receipts outlive the software that made them. Redefining a byte
would make old evidence unverifiable or ambiguous. Spec 18.

## D7. Revocation is pulled, with a short cache and a public feed

**Decision.** Verifiers ask a key resolver on every verification, through a cache of at most
5 minutes. Registries publish every revocation as an entry in an append-only feed with signed
checkpoints. A revocation carries `compromised_since`, which can move earlier only a few times and
only within 7 days. Spec 12.4.

**Why.** Push revocation needs every verifier to be reachable and subscribed; pull works for
offline and archive verifiers too. The feed lets an archive verifier catch up and detect a
registry that hides a revocation. Limiting how far `compromised_since` moves stops a signer from
disowning its whole history long after the fact.
Keys should live at most 180 days, with up to 7 days of overlap when rotating (spec 12.3).

## D8. Receipts go in a transparency log, anchored in public

**Decision.** Receipts are leaves of a Merkle log with signed checkpoints, and checkpoints are
anchored to public timestamp services (Sigstore Rekor, RFC 3161) and optionally cosigned by
witnesses. Spec 10.4, 10.5.

**Why.** A receipt service that could quietly rewrite or fork its history would be worth little as
evidence. Public anchors and witnesses make a fork detectable by anyone, without trusting the operator.

**Known gap.** Without a witness quorum an operator could show different clients different views;
spec 17.3 lists this as open.

## D9. Open protocol, separate hosted service

**Decision.** The spec, vectors and reference code are open (Apache-2.0 kit, royalty-free patent
terms). Protocol names carry no vendor name, and nothing in the protocol needs the hosted service.
Spec 18.2.

**Why.** A signing protocol for agents is only useful if other vendors adopt it, and they will not
adopt one that ties them to a competitor's service. The hosted service sells convenience (hosted
registry, receipts, dashboards), not access to the protocol.

## D10. Venue: an individual Internet-Draft

**Decision (3 Dec 2026).** Publish as an individual Internet-Draft for the Independent Submission
stream, with the authors keeping change control, plus extension proposals to the A2A and MCP
communities. Spec 18.2.

**Why.** It gets a stable public reference quickly. Working group adoption can come later if
others implement it.

---

## How to add an entry

Number it, date it, and keep the four parts: decision, why, rejected, where in the spec.
Name the people who made the call when it matters.
