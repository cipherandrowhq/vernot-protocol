# VERNOT: Verified Notation for AI Agent Messages

```
Document:      draft-cipherandrow-vernot-02 (replaces -01)
Version:       0.1, published 2026-12-08
Status:        -01 posted to the IETF on 13 December 2026; this revision is not posted yet
Intended:      Informational, individual Internet-Draft
Date:          set on the day of posting (docs/spec/ietf/build.py)
Expires:       six months after posting
Editor:        J. Nowlan, Cipher & Row, founder@cipherandrow.com
Implementation: src/vernot/ (TypeScript) and kit/vernot-py/ (Python), Section 17
Replaces:      draft-cipherandrow-vernot-01
```

## Abstract

VERNOT (Verified Notation) is a message format and protocol for AI agents. It
defines one data model for an agent message, a text encoding (VERNOT-J), a
compact binary encoding (VERNOT-N), a post-quantum signed encoding (VERNOT-NQ)
and a post-quantum signed and encrypted encoding (VERNOT-BQE). Signatures use
ML-DSA-44 (FIPS 204). Encryption uses the X-Wing hybrid KEM (X25519 combined
with ML-KEM-768, FIPS 203) and AES-256-GCM. Verifiers refuse stale and replayed
messages. A signer is expected to check a message before signing it; the
signature alone proves who signed and that nothing changed, not which checks
ran. An optional attestation lets an independent service record
that a message passed a named rule set at a trusted time.

## Status of this memo

This is version 0.1, published 8 December 2026 for public review and revised
in drafts -01 and -02 (see "Changes from draft -01" and "Changes from draft -00"). It describes the reference implementations
named above. Section 17 lists where the implementations and this text still
differ. Nothing in this document is final until version 1.0.

The blocks below are the text this document carries as an Internet-Draft.

> This Internet-Draft is submitted in full conformance with the provisions of
> BCP 78 and BCP 79.
>
> Internet-Drafts are working documents of the Internet Engineering Task Force
> (IETF). Note that other groups may also distribute working documents as
> Internet-Drafts. The list of current Internet-Drafts is at
> https://datatracker.ietf.org/drafts/current/.
>
> Internet-Drafts are draft documents valid for a maximum of six months and may
> be updated, replaced, or obsoleted by other documents at any time. It is
> inappropriate to use Internet-Drafts as reference material or to cite them
> other than as "work in progress."

**Copyright notice** (at submission):

> Copyright (c) 2026 IETF Trust and the persons identified as the document
> authors. All rights reserved.
>
> This document is subject to BCP 78 and the IETF Trust's Legal Provisions
> Relating to IETF Documents (https://trustee.ietf.org/license-info) in effect
> on the date of publication of this document. Please review these documents
> carefully, as they describe your rights and restrictions with respect to this
> document. Code Components extracted from this document must include Revised
> BSD License text as described in Section 4.e of the Trust Legal Provisions and
> are provided without warranty as described in the Revised BSD License.

**Intellectual property**:

> Cipher & Row has a US patent pending that may cover parts of this document,
> and has filed an IPR disclosure under BCP 79
> [RFC8179] at https://datatracker.ietf.org/ipr/. Licensing terms for
> implementers: royalty-free. Cipher & Row will not assert any patent claim
> necessarily infringed by implementing this specification against any party
> that implements, uses or distributes an implementation of it. This pledge is
> irrevocable and binds Cipher & Row's successors and anyone who later owns or
> exclusively licenses the patents. It ends only for a party that brings a
> patent claim against Cipher & Row, or against any implementation of this
> specification, other than as a counterclaim. The full terms are in
> `PATENTS.md` in the reference repository.

Submitting to the IETF grants the IETF Trust the rights in BCP 78. If the
document goes to another venue (Section 18.2), these blocks are replaced by that
venue's terms.

Changes from draft -01. Wire formats and existing error codes are unchanged.
The first four items below answer a review by Laurent Lemonnier on the SCITT
list (13 December 2026); the comparison in Section 1.1 answers questions from
Paul Wouters on the DISPATCH list.

- Blind attestation (Section 10.4.1): states the exact bytes that
  `message_sha256` covers (SHA-256 of the 64-byte `mu`), what `mu` commits to,
  and that the signer key identifier is a required signed member of the
  attestation that the log and a verifier check against the key `mu` was
  computed from. A verifier reports inclusion of the attestation separately
  from verification of the original message signature.
- New Section 10.4.3: how a receipt maps to a SCITT Signed Statement [RFC9943]
  and a COSE Receipt [RFC9942]. It is a sketch for discussion; nothing
  implements it.
- Witness cosignatures (Section 10.5.1): what a witness the log relies on must
  do with two conflicting checkpoints, including across a restart, a restart
  test, and what a verifier that requires a witness does when a checkpoint
  arrives without it. Seven witnesses run by others have cosigned the reference
  log since 26 December 2026; Section 10.5.1 states what that does not show.
- Timestamp anchors (Section 15.14): the two-hour detection claim is now
  conditional on a monitor being able to retrieve both checkpoints, and says
  that a checkpoint served to one client and never anchored is not detected by
  this draft unless the client hands it to a monitor, which the reference
  implementation now supports.
- New Section 1.1: how this document relates to TLS, HTTP Message Signatures,
  OAuth, HPKE, COSE, SCITT and two other drafts on agent receipts, and why it
  keeps its own framing for now. A COSE form is not defined here. New Section
  1.2: which sections are the core and what each kind of reviewer can skip.
- IANA (Section 20): no new registries are requested, since a document on this
  stream cannot create them. The media types move to the vendor tree as
  `application/vnd.vernot+json` and `application/vnd.vernot`. The well-known URI
  and the two HTTP fields this document already used are now requested.
- Pre-hash signing (Sections 8.4, 9.7): the speed figures in -01 were wrong and
  are replaced by measured ones. Computing `mu` outside the signing module is
  recommended instead for most signers.
- Security text: why not HPKE (Section 15.2), why a BQE message cannot be signed
  again by someone else (Section 15.5), component keys of a composite key (Section
  8.5), what a batch proof reveals (Section 8.6), what the formal models leave out
  (Section 15.13) and what an observer learns (Section 16).
- Rotation and revocation (Sections 12.3, 12.4): who enforces the 7-day overlap
  and for which keys, and that each move of `compromised_since` adds a feed entry,
  which two sentences stated differently.
- Signature with SLH-DSA-SHAKE-128f [FIPS205] as an optional NQ version 7
  (Section 8.9).
- Attestations can carry a fingerprint of the stamp rules that were applied,
  in `vernot.policy_sha256` (Section 10.4).
- Delegation grants: revocation before expiry (Section 12.8.1), the `once` and
  `budget` caveats (Section 12.8.2) and optional use reports (Section 12.8.3).
- New Section 12.12: a receiver signs that it accepted or rejected the exact
  message it got.
- New Section 12.2.1: a key record can say where its secret key is held, with
  the hardware maker's proof, and an attestation can carry the result. A
  registry logs each proof it checked, as a new entry type in the feed log of
  Section 12.4; a feed client skips entry types it does not know.
- Human approvals (Section 12.10): the rule for approvals from several people.
- Suite `0x06` is reserved for the CNSA 2.0 algorithms (Section 5.6). It is not defined here.
- New Section 18.4: a stability label for every format, for version 1.0.
- Section 19: `vernot-v1.json` adds the vectors this document listed as missing
  before 1.0: the suite `0x03` key schedule, signed messages that each break one
  rule, the JSON envelope, `signature_required`, `bad_digest`, `unavailable` and
  `wrong_signer`. No rule changed.
- Corrections to the text, with no change to any format: what the digest and the
  signatures each cover (Section 6.2, which read as if a signature left out
  confidence and metadata); the algorithm of each signed format (Section 12.1);
  the five SJ1 algorithms and their sizes (Section 6.6); `NB` and `NS` as
  attestation formats (Section 10.4); the log's origin line (Section 10.4);
  signatures above category 2 (Section 15.1); SLH-DSA in the rule against
  classic-only signatures (Section 15.8); the full list of signature contexts
  (Section 20.1); the names in Section 20.5; NQ version 7 in the envelope, key
  record and verification steps (Sections 6.3, 12.2, 13); the replay inputs of
  every signed format (Section 11.1); and every place that signs JSON (Section 6.2).

Changes from draft -00:

- Blind stamping rules (Sections 4, 10.4, 10.4.1, 16). A message that will be
  stamped blind MUST carry a message `id` with at least 96 CSPRNG bits (the
  SDKs use 128); counter, derived and 7-byte compact ids (Section 7.2) MUST NOT
  be stamped blind, and a client SHOULD refuse with `blind_low_entropy_id`.
  Receivers still accept compact ids, so old receipts still verify. Also
  stated: a blind stamp is not a blind signature (the log sees `mu`); `mu` is
  guessable when the message is, so a guessable message can be confirmed by
  anyone holding the request; a sender SHOULD keep the wire (and, for
  redactable trails, the values and salts) as long as the receipt; the stamp
  service still learns key ids, stamp times, volume and the paying account for
  blind requests (Section 16).
- Log rules (Section 10.4): a log MAY return the original receipt for a
  byte-identical request from the same account, unbilled; a re-signed message
  is a new request because ML-DSA signing is hedged. Hash functions are fixed
  per version byte and by the attestation's `"v": 1`; there is no algorithm
  field, and a move to another hash is a new wire and attestation version.
- Section 4: a signer's canonicalizer, not only a receiver, refuses an integer
  of magnitude above 2^53 - 1 (the TypeScript implementation now matches the
  Python one; this was already the rule for receivers).
- Test vectors (Section 19): `vernot-blind-negative.json` adds negative cases
  for blind requests, salted value digests and receipt key rotation.
- Section 17: reference implementations 0.3.0. Wire formats and error codes
  are unchanged from 0.2.0 and stay frozen (Section 18). Implementation
  changes that are not protocol: both SDKs refuse compact ids for blind
  stamping, the TypeScript JCS refuses oversized integers (`not_ijson`), the
  trail verifier names `bad_salt`, `digest_mismatch` and `not_ijson`, and the
  gateway has an opt-in wire log.

Changes from working draft 2:

- Added with reference implementation 0.2.0: delegation grants (12.8), model
  provenance in `vernot.model` (12.9), human approvals (12.10), blind
  attestation (10.4.1), the HTTP receipt header (10.4.2), witness cosignatures
  for the receipt log (10.5.1), frozen wire formats and error codes (14, 18),
  and the metadata names already used by the reference operator's agent
  controls (18.3).
- Optional batch signing (`0x14`, Section 8.6) and stream signing (`0x15`,
  Section 8.7). Single message signing stays the default.
- Fourteen points a reader building from this document alone had to guess are
  now stated, with vectors in `vernot-gaps.json`: X-Wing combiner order
  (15.1), error precedence (7.1, 9.5), NQ minimum length (8.1), metadata key
  codes (5.3), padding (9.5), base64url only (6.3), composite formats (12.2),
  pinned keys (8.2), clock step back (11.2), `require_signed` and
  `check_digest` (13), archive mode (11.4), JCS and I-JSON numbers (4, 6.1).
- Public timestamp anchors of the receipt log and revocation feed
  checkpoints, posted to Sigstore Rekor (Sections 10.5, 15.14).
- X-Wing pinned to draft-connolly-cfrg-xwing-kem-11, with its test vectors
  (Sections 15.1, 19).
- Negative vectors for the MUST-reject rules of Sections 4, 5, 7, 8, 9, 11
  and 12, plus boundary, freshness, replay and key-status vectors
  (Section 19). Gaps are listed there.
- Contradictions fixed: Section 3 table, decoded `signature` for signed
  encodings, `digest_v2` status, VERNOT-J first byte, BQE framing codes, suite
  `0x02` dispatch, Section 11.1 inputs, padding note in 15.3.
- Decoders reject non-canonical forms (Sections 5.3, 5.4, 7.2).
- New error codes `bad_digest` and `signature_required` (Section 14).
- Reply signer check for MCP and A2A replies, with new codes `wrong_signer`
  and `unavailable` (fail closed when the replay store is down) (Sections 6.4,
  6.5, 11.2, 14).
- `T` serialisation rules (Section 9.2) and the header check step for suite
  `0x02` (Section 9.3).
- Formal analysis status and the plan for proofs v2 (Section 15.13).
- Optional pre-hashed signatures for large messages: NQ version 3 and BQE
  suite `0x04` (Sections 8.4, 9.7), with a `formats` opt-in per key.
- Hybrid signatures: NQ version 4, SJ1 with a composite key and BQE suite
  `0x05` (Sections 8.5, 6.6, 9.8). Signed A2A streaming replies (Section 6.5).
- A2A messages and artifacts (new Section 6.5): bound fields, the placeholder
  part for BQE, and the `https://vernot.dev/ext/sign/v1` extension.
- Revocation distribution defined (Section 12.4): signed record, feed entry
  and checkpoint. Carried BQE keys must equal the resolved key (Section 15.4);
  Ed25519 keys elsewhere must not be small order.
- Attestation log defined (Section 10.4): RFC 9162 hashing, leaf, signed
  checkpoint, base rule set `vernot-core@1`, attester status at `attested_at`.
- Standards boilerplate, IPR note (US patent pending, royalty-free with
  defensive termination), editor and contact; Authors' Addresses.
- Round 3 spec review: MCP and A2A plain JSON must be I-JSON (6.4, 6.5);
  receipt time bounded by the log's merge delay (10.4); replay pairs kept for
  the largest window (11.2); signature requirement keyed on the channel, and
  the check order as numbered steps (13); codebook growth and
  `codebook_version` (5.3, 5.4, 12.2); flags check in suite `0x03` (9.5);
  verifier settings for the vectors (19); IANA requests and media types (20).

Changes from working draft 1: closed most implementation gaps found by the round-1 audit
(Section 17); exact framing, decode and error rules; lossy transforms listed;
verification order fixed; legacy suite refused by default; live and archive
verification modes; attestation (Section 10.4); versioning (Section 18); IANA
considerations (Section 20); security considerations extended.

---

## Table of contents

1. Introduction
2. Conventions and terminology
3. Protocol overview
4. Message data model
5. Registries (type, ID prefix, key and value codebooks, version bytes)
6. VERNOT-J: text encoding, canonical form, digests, the JSON envelope, MCP tool calls and resource reads, A2A and signed VERNOT-J (SJ1)
7. VERNOT-N: binary encoding
8. VERNOT-NQ: signed binary encoding, including the hybrid version 4, the optional ML-DSA-65/87 versions 5 and 6 and the SLH-DSA version 7
9. VERNOT-BQE: signed and encrypted encoding
10. Validation before signing
11. Freshness and replay protection
12. Keys: identifiers, registry, rotation, revocation, discovery, owner domains, delegation grants (with grant revocation and use limits), model provenance, human approvals and signed acceptance
13. Verification procedure
14. Error codes
15. Security considerations
16. Privacy considerations
17. Implementation status
18. Versioning and extensibility
19. Test vectors
20. IANA considerations
21. References
Appendix A. Worked example: NQ version 2
Authors' Addresses

---

## 1. Introduction

AI agents now negotiate, buy, book and report on behalf of people and
companies. Their messages usually travel over HTTPS with an API key, and are
trusted because of where they came from. Once a message is stored, forwarded or
handed to another agent, nothing proves who wrote it, whether it was changed, or
whether anyone checked it before it was sent.

VERNOT fixes the message, not the channel:

- Every message has one data model, whatever encoding carries it.
- A signed message carries a post-quantum signature that stays verifiable after
  large quantum computers exist.
- An encrypted message is safe if either X25519 or ML-KEM-768 [FIPS203] holds.
- A signer validates a message before signing it (Section 10).
- A verifier refuses stale and replayed messages (Section 11).

VERNOT does not replace transport security, agent-to-agent session protocols
(such as A2A [A2A] or MCP [MCP]) or identity systems. It is designed to be
carried inside them: a VERNOT-NQ or VERNOT-BQE message can travel as an opaque
part of an A2A message or an MCP tool call or result.

### 1.1. Relation to TLS, OAuth, HPKE, COSE and SCITT (informative)

- **TLS** protects a message between two endpoints. Once the message is stored,
  forwarded or given to another agent, that protection is gone. A signature here
  stays with the message, so somebody who never saw the connection can check it
  later. Parts this document does not sign still need TLS.
- **HTTP Message Signatures** [RFC9421] sign parts of one HTTP message. They fit
  a request that is checked when it arrives. An agent message may move over
  MCP, A2A, a queue or a file, and be checked later by somebody who never had
  the HTTP message, so the signature here covers the message itself.
- **OAuth tokens** say whether a caller may act. A signed message says what was
  said and by which key. They are used together: the token authorizes the
  request, and the signed message is the record of it. Delegation grants
  (Section 12.8) narrow what an agent key may do. They do not replace an
  authorization server.
- **HPKE** [RFC9180] encrypts to a public key, and work is under way to add
  post-quantum KEMs to it [HPKE-PQ], among them one that is identical to X-Wing.
  VERNOT-BQE uses the same KEM with its own key schedule. Section 15.2 says what
  differs and why.
- **COSE and JOSE** are toolkits. They define how to sign or encrypt a payload
  and leave the algorithm, the payload, the recipient, the replay rule and the
  key lookup to each profile. Two parties that have never spoken need those
  choices made in advance, and this document makes them: one data model, one
  default algorithm, a signed recipient, a signing context per format, replay
  rules and error codes, with test vectors. A COSE profile [RFC9052] could make
  the same choices, with ML-DSA from [JOSE-MLDSA].

  This document keeps its own framing for now. One message has a JSON form and
  a binary form with a fixed mapping between them (Sections 6 and 7), which a
  COSE profile would also have to define, and signed records in this framing
  already exist. As in COSE and JOSE, a signature covers only the form that was
  signed: converting a message to another form needs a new signature. The cost
  of this choice is real: COSE has had far more outside review than this
  framing has.

  A COSE form is not defined here. [JOSE-MLDSA] requires an empty ML-DSA context,
  so such a form would separate formats through the COSE `Sig_structure` and
  protected header instead of the contexts used here. It could be added later
  under a new format name without changing any format in Section 18.4. Whether
  one is needed is open, and review is welcome.
- **SCITT** [RFC9943] defines transparency for signed statements. Section 10.4.3 sketches
  how a receipt maps to it.
- **Other drafts on agent receipts.** [NOA-RECEIPT] profiles SCITT for records of
  what an agent did, and [ACTA-RECEIPT] defines signed records of access
  decisions, signed with Ed25519. Both record an action or a decision. This
  document signs the message that asks for it or answers it, for a named
  recipient, and a receipt here covers that message. They could be used
  together: such a record can name a VERNOT message by the SHA-256 of its wire.

### 1.2. How to read this document (informative)

Most of this document is optional. The core is the set of formats labelled
Stable in Section 18.4: the message (Section 4), VERNOT-J and VERNOT-N (Sections
6 and 7), one signed form (NQ version 2, Section 8.3), one encrypted form (BQE
suite `0x03`, Section 9.5), replay protection (Section 11), keys (Section 12)
and the verification steps (Section 13). An implementation of the core needs
none of the formats labelled Experimental.

| Reader | Sections |
| --- | --- |
| Implementer of the core | 4 to 7, 8.1 to 8.3, 9.1 to 9.6, 11, 12.1 to 12.7, 13, 14, 19 |
| Cryptographic reviewer | 8, 9, 12.2, 15.1 to 15.8, 15.13 |
| Transparency log reviewer | 10.4, 10.5, 12.4, 15.14, 16 |
| Agent protocol reviewer | 6.3 to 6.5, 12.5, 12.8, 12.10 |

The commerce, contracting and documents codes of Section 5 are optional
codebooks. A general purpose agent can ignore them.

## 2. Conventions and terminology

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT",
"SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and
"OPTIONAL" in this document are to be interpreted as described in
BCP 14 [RFC2119] [RFC8174] when, and only when, they appear in all
capitals, as shown here.

**Byte order.** All multi-byte integers are unsigned and big-endian (network
byte order) unless stated otherwise. `uint16` is 2 bytes, `uint32` is 4 bytes,
`uint64` is 8 bytes. `float64` is an IEEE 754 binary64 value, big-endian.

**Notation.** `||` is byte concatenation. `X[a..b]` is bytes `a` to `b`
inclusive of `X`, counting from 0. `len(X)` is the length of `X` in bytes.
`UTF8(s)` is the UTF-8 encoding of string `s` with no byte order mark.
`SHA256(x)` is SHA-256 [FIPS180-4]. `hex(x)` is lowercase hexadecimal.

**Terms.**

- *Agent:* software that sends or receives VERNOT messages for a principal.
- *Signer:* the agent that creates and signs a message.
- *Verifier:* the agent that checks a received message.
- *Key ID:* `SHA256(signer public key)`, 32 bytes (Section 12.1).
- *Suite:* the set of algorithms used by a VERNOT-BQE message (Section 9).
- *Integrity digest:* the unkeyed SHA-256 value in VERNOT-J and VERNOT-N. It
  detects accidental change only. It is not a signature.

## 3. Protocol overview

| Encoding | Byte | Signature | Encryption | Use |
| --- | --- | --- | --- | --- |
| VERNOT-J | none | none (digest) | none | Model input and output, logs |
| VERNOT-N | `0x0E` | none (digest) | none | Inside one trusted system |
| NQ version 2 | `0x11` | ML-DSA-44, to one recipient | none | Signed messages |
| BQE suite `0x03` | `0x08` | ML-DSA-44, to one recipient | X-Wing, AES-256-GCM, padded | Signed and encrypted messages |
| NQ version 3 | `0x12` | HashML-DSA-44, to one recipient | none | Optional, large messages (Section 8.4) |
| NQ version 4 | `0x13` | Composite ML-DSA-44 + Ed25519, to one recipient | none | Optional, hybrid (Section 8.5) |
| NQ versions 5, 6 | `0x16`, `0x17` | ML-DSA-65, ML-DSA-87, to one recipient | none | Optional, higher security levels (Section 8.8) |
| NQ version 7 | `0x18` | SLH-DSA-SHAKE-128f, to one recipient | none | Optional, hash-based backup (Section 8.9) |
| Signed VERNOT-J (`SJ1`) | `{` (JSON) | The algorithm of the signer's key, to one recipient | none | Signed messages people and models read (Section 6.6) |
| BQE suite `0x04` | `0x08` | HashML-DSA-44, to one recipient | X-Wing, AES-256-GCM, padded | Optional, large messages (Section 9.7) |
| BQE suite `0x05` | `0x08` | Composite ML-DSA-44 + Ed25519, to one recipient | X-Wing, AES-256-GCM, padded | Optional, hybrid (Section 9.8) |
| Batch (`NB`) | `0x14` | ML-DSA-44 or composite, one per batch | none | Optional, logs at high volume (Section 8.6) |
| Stream (`NS`) | `0x15` | ML-DSA-44 or composite, at checkpoints | none | Optional, telemetry and teleoperation (Section 8.7) |
| NQ version 1 | `0x0F` | ML-DSA-44 | none | Legacy, by policy only |
| BQE suite `0x02` | `0x08` | ML-DSA-44 | X-Wing, AES-256-GCM | Legacy, by policy only |
| BQE suite `0x01` | `0x08` | ML-DSA-44 | ML-KEM-768, AES-256-GCM | Legacy, archive mode only (Section 9.4) |

VERNOT-J and VERNOT-N carry an unkeyed SHA-256 digest, which detects accidental
change only. Every signed encoding except BQE suite `0x01` has replay protection:
Section 11.1 lists the signed identifier and time each one uses.

Default. A sender signs with VERNOT-NQ version 2 (or version 4 with a
composite key) unless the recipient asks for readable JSON, when it uses SJ1.
Both carry the same message and give the receiver VERNOT-J. A sender that
encrypts uses BQE suite `0x03`, or `0x05` with a composite key.

Hybrid. X-Wing is already a hybrid KEM (ML-KEM-768 with X25519), so every
current BQE suite is hybrid for confidentiality. NQ version 4, SJ1 with a
composite key, and BQE suite `0x05` are also hybrid for authenticity: their
signatures hold while either ML-DSA-44 or Ed25519 is unbroken.

A message is created in VERNOT-J, validated (Section 10), then encoded.

Encodings are not all lossless. A message that is encoded and decoded again
equals the original except for the differences below. A sender that needs an
exact round trip makes them itself before it signs:

- `attachments` are carried only by VERNOT-J.
- `confidence` is rounded to 4 decimal places (Section 7.1).
- VERNOT-NQ and VERNOT-BQE carry no digest, so the decoder returns `signature`
  as the empty string (Section 4).

Metadata arrays are not among them: an encoder refuses a message that has one
(Section 7.4), so nothing is dropped silently.

Verification never re-encodes a message: a verifier checks the received bytes.

No other encoding is defined by this document. An implementation MUST NOT use
any other encoding between parties that rely on this specification.

## 4. Message data model

A VERNOT message is an object with these fields:

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `id` | string | Yes | Non-empty, at most 65,535 bytes as UTF-8. Unique per signer for the life of the signer's key (Section 11). Recommended form: `<prefix>_<32 lowercase hex digits>` (128 random bits), for example `resp_3f9a0c12be44d1e07a5b9c2f6e813d40`. Signers SHOULD draw at least 96 random bits per ID or use a counter that never repeats for that key. The 7-byte compact form of Section 7.2 (`<prefix>_<12 hex digits>`) carries only 48 bits and is for low-volume use: after one million random IDs under one key the chance that two are equal is about 1 in 560, and a repeat inside the replay window is refused as `replay`. Receivers MUST still accept it. A message that will be stamped blind MUST use an ID with at least 96 CSPRNG bits (Section 10.4.1). |
| `type` | string | Yes | A name from the type registry (Section 5.1). |
| `content` | string | Yes | Non-empty after removing leading and trailing white space: the Unicode White_Space characters U+0009 to U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F and U+3000. U+FEFF and U+200B are not white space. At most 65,535 bytes as UTF-8. |
| `confidence` | number or null | Yes | `null`, or a finite number from 0.0 to 1.0 inclusive. Carried to 4 decimal places (Section 7.1). |
| `metadata` | object | Yes | Unique string keys. Values: null, boolean, finite number, string, or object (Section 7.4), nested at most 64 deep. No arrays. May be empty `{}`. |
| `timestamp` | string | Yes | Creation time, exactly `YYYY-MM-DDTHH:MM:SS.sssZ` (24 characters, upper-case `T` and `Z`), a real UTC instant from 1970-01-01 to 9999-12-31, no leap second (`:60`). |
| `signature` | string | Yes | In VERNOT-J and VERNOT-N: the integrity digest, 64 lowercase hex characters (Section 6.2). In a message decoded from VERNOT-NQ or VERNOT-BQE: the empty string, since those encodings carry a real signature instead. Signers ignore this field. The name is kept for compatibility; it is not a cryptographic signature. |
| `attachments` | array | No | VERNOT-J only. Each item: `ref_id` (integer), `mime_type`, `filename`, `size_bytes` (integer), `sha256` (64 hex), `storage_uri`, `uploaded_at` (RFC 3339). Not carried by binary encodings and not signed: see Section 15.12 for how to authenticate an attachment. |

All strings MUST be well-formed Unicode (no unpaired surrogates) and are
compared by code point, without normalisation. JSON texts MUST be I-JSON
[RFC7493]: no duplicate member names, and numbers within binary64 range. A
receiver of JSON text MUST also reject a number whose value is an integer of
magnitude above 2^53 - 1 (so `1E30` is refused), and a number literal whose
decimal value differs from the shortest round-trip decimal of the binary64 it
parses to (so `2.10` is accepted and `100.4999999999999999999` is refused).
A signer's canonicalizer MUST refuse the same integers rather than round them.
A receiver MUST also reject JSON text nested more than 256 levels deep. Where
this document limits a string to a number of characters, it counts UTF-16 code
units, so a character above U+FFFF counts as two.
`test-vectors/vernot-gaps.json` (`ijson_numbers`) has both cases.

A signer MUST refuse to sign, and a receiver MUST reject, a message that is
missing a required field or breaks a rule in this table, with error
`invalid_message` (Section 14).

**Decoded output.** A decoder returns the fields of this table. `confidence` is
`null` or the carried integer divided by 10000; `timestamp` is in the form
above; `metadata` holds the decoded values with numbers as binary64. Two
decoded messages are equal when every field of this table is equal, comparing
strings by code point, numbers by binary64 value and objects member by member
regardless of order. Test vectors (Section 19) use this equality. A vector's
`message` is the source VERNOT-J message, whose `signature` holds its digest; a
message decoded from VERNOT-NQ or VERNOT-BQE MUST have `signature` equal to
the empty string, and is compared with the vector on every other field.

## 5. Registries

### 5.1 Message types

The type registry is open: codes are added by later documents, never
redefined. General agent types come first; domain types are optional
codebooks that an implementation may support in full or not at all.

**General agent types** (every implementation MUST support these):

| Code | Name | Use |
| --- | --- | --- |
| `0x30` | `agent_message` | Free-form message from one agent to another |
| `0x31` | `agent_output` | An agent's answer or work product |
| `0x32` | `tool_call` | A request to run a tool (for example an MCP `tools/call`) |
| `0x33` | `tool_result` | The result of a tool call |
| `0x34` | `task_request` | Asks another agent to do a task (for example an A2A task) |
| `0x35` | `task_update` | Progress or status on a task |
| `0x36` | `task_result` | Final result of a task |
| `0x37` | `handoff` | Passes a conversation or task to another agent |
| `0x38` | `approval_request` | Asks a person or agent to approve an action |
| `0x39` | `approval_granted` | Approves an action |
| `0x3A` | `approval_denied` | Refuses an action |
| `0x07` | `fallback_response` | Sent instead of a message that failed validation (Section 10) |
| `0x08` | `error` | An application error between agents |
| `0x09` | `reasoning` | An agent's stated reasoning |

**Commerce codebook:** `0x01` `deal_proposal`, `0x02` `deal_counter`,
`0x03` `deal_accept`, `0x04` `deal_reject`, `0x05` `support_query`,
`0x06` `support_response`.

**Contracting codebook:** `0x10` `contract_solicitation`, `0x11`
`contract_response`, `0x12` `contract_award`, `0x13` `contract_modification`,
`0x14` `classified_request`, `0x15` `classified_response`. The type is sent in
the clear (Section 15.3), so a `classified_*` type reveals that a message is
classified.

**Documents codebook:** `0x20` `document_extraction`, `0x21`
`document_verification`.

Assignment policy: `0x01`-`0x7F` are assigned by a later version of this
document (Section 20.1). `0x80`–`0xEF` are reserved. `0xF0`–`0xFE`
are for private use between parties that agree on their meaning and MUST NOT
be assumed to interoperate. `0x00` and `0xFF` are never assigned. Names match
`[a-z][a-z0-9_]{0,31}`.

An encoder MUST refuse a type it does not support. A decoder MUST reject an
unsupported type code with `unknown_type`.

### 5.2 ID prefixes (VERNOT-N compact IDs)

| Code | Prefix |
| --- | --- |
| `0x01` | `req` |
| `0x02` | `resp` |
| `0x03` | `deal` |
| `0x04` | `fb` |
| `0x05` | `evt` |
| `0x06` | `sol` |
| `0x07` | `mod` |
| `0x08` | `awd` |

Code `0x00` marks a raw ID (Section 7.2). Other codes are reserved; a decoder
MUST reject them with `invalid_message`.

### 5.3 Metadata key codebook

Interoperable messages use the core codebook only. Codes are 7-bit (`0x01`–`0x7F`).
A key that exactly matches a codebook version 1 entry MUST be written as its
code, and a decoder MUST reject a literal key that matches a version 1 entry
with `invalid_message`, so each message has one encoding. Code `0x00` is
reserved. A decoder MUST reject key byte `0x80` (code `0x00`) and any code not
in this table with `unknown_metadata_key`.

| Code | Key | Code | Key |
| --- | --- | --- | --- |
| `0x01` | `deal_id` | `0x0A` | `liability_cap` |
| `0x02` | `lane` | `0x0B` | `equipment_type` |
| `0x03` | `reasoning` | `0x1A` | `terms` |
| `0x04` | `terms_proposed` | `0x1B` | `final_terms` |
| `0x05` | `rate_per_mile` | `0x1C` | `classification` |
| `0x06` | `payment_terms` | `0x1D` | `handling_caveats` |
| `0x07` | `detention_rate` | `0x1E` | `originator_id` |
| `0x08` | `fuel_surcharge` | `0x1F` | `expiry` |
| `0x09` | `tonu_fee` | | |

Codes `0x0C`–`0x19`, `0x20`–`0x7F` are reserved in the core codebook. Codes
`0x20`–`0x5F` are used by industry codebooks in the reference code
(government, insurance, construction). They are not interoperable in this
version: an encoder for a party that relies on this specification MUST write
those keys as literal keys (Section 7.4), and a decoder that does not know a
code MUST reject the message with `unknown_metadata_key`.

### 5.4 Metadata value codebook

| Code | Value | Code | Value | Code | Value |
| --- | --- | --- | --- | --- | --- |
| `0x01` | `negotiable` | `0x11` | `CPFF` | `0x23` | `WOSB` |
| `0x02` | `NET-7` | `0x12` | `CPIF` | `0x24` | `small_business` |
| `0x03` | `NET-14` | `0x13` | `CPAF` | `0x25` | `full_open` |
| `0x04` | `NET-21` | `0x14` | `IDIQ` | `0x30` | `NOFORN` |
| `0x05` | `NET-30` | `0x15` | `BPA` | `0x31` | `RELTO` |
| `0x06` | `NET-48` | `0x16` | `T&M` | `0x32` | `FVEY` |
| `0x07` | `NET-60` | `0x17` | `LH` | `0x33` | `ORCON` |
| `0x08` | `NET-90` | `0x18` | `FPI` | `0x34` | `PROPIN` |
| `0x09` | `dry_van` | `0x20` | `8a` | `0x35` | `REL_NATO` |
| `0x0A` | `dry_van_53ft` | `0x21` | `HUBZone` | `0x40` | `auto_liability` |
| `0x0B` | `reefer` | `0x22` | `SDVOSB` | `0x41` | `cargo` |
| `0x0C` | `flatbed` | | | `0x42` | `general_liability` |
| `0x10` | `FFP` | | | `0x43` | `workers_comp` |
| | | | | `0x44` | `umbrella` |
| | | | | `0x45` | `errors_omissions` |

A string value that exactly matches a codebook version 1 entry MUST be written
as its code, and a decoder MUST reject a literal string value that matches a
version 1 entry with `invalid_message`. A decoder MUST reject an unknown value
code with `unknown_metadata_value`.

Codebook version. The tables in Sections 5.1 to 5.4 are codebook version 1. A
later version only adds entries (Section 18). The one-encoding rule above
applies to version 1 entries only: a decoder MUST accept a literal key or value
that matches an entry added by a later version, and an encoder MAY write a
later entry as its code only to a peer whose key record (Section 12.2) lists a
`codebook_version` that defines it. A message carries no codebook version, so
every encoding of a message that uses only version 1 codes and literals stays
valid for every decoder.

### 5.5 Version bytes

| Byte | Encoding |
| --- | --- |
| `0x08` | VERNOT-BQE |
| `0x0E` | VERNOT-N |
| `0x0F` | VERNOT-NQ version 1 (supported, Section 8.1) |
| `0x11` | VERNOT-NQ version 2 (current, Section 8.3) |
| `0x12` | VERNOT-NQ version 3 (optional pre-hash, Section 8.4) |
| `0x13` | VERNOT-NQ version 4 (optional hybrid, Section 8.5) |
| `0x14` | VERNOT-NB, batch signed (optional, Section 8.6) |
| `0x15` | VERNOT-NS, stream signed (optional, Section 8.7) |
| `0x16` | VERNOT-NQ version 5, ML-DSA-65 (optional, Section 8.8) |
| `0x17` | VERNOT-NQ version 6, ML-DSA-87 (optional, Section 8.8) |
| `0x18` | VERNOT-NQ version 7, SLH-DSA-SHAKE-128f (optional, Section 8.9) |
| `0x19`, `0x1A`, `0x1B` | Reserved for NQ versions 8 to 10, other SLH-DSA sets (Section 8.9). Not defined: a verifier refuses them as `unknown_version` |
| `0x02`, `0x03`, `0x0A`, `0x10` | Used by encodings outside this document |

A binary VERNOT message starts with its version byte. A VERNOT-J message is a
JSON object whose first byte MUST be `{` (`0x7B`), with no leading white space
or byte order mark, so that it cannot be confused with a version byte (`0x0A`,
line feed, is one). A receiver that gets VERNOT-J inside a JSON or HTTP body
where white space is normal MUST strip it before dispatch (Section 13).

### 5.6 VERNOT-BQE suites

| Suite | KEM | Signature context | Header replay fields | Status |
| --- | --- | --- | --- | --- |
| `0x01` | ML-KEM-768 | none | No | Legacy. Decode only. MUST NOT be produced by new implementations |
| `0x02` | X-Wing (X25519 + ML-KEM-768) | `vernot-bqe-v2` | Yes | Supported by policy only (Section 15.8) |
| `0x03` | X-Wing (X25519 + ML-KEM-768), HKDF-SHA256, key commitment | `vernot-bqe-v3` | Yes, plus recipient key ID | Current (Section 9.5) |
| `0x04` | As `0x03`, signed with HashML-DSA-44 (SHA-256) | `vernot-bqe-v4` | Yes, plus recipient key ID | Optional (Section 9.7) |
| `0x05` | As `0x03`, signed with composite ML-DSA-44 + Ed25519 | `vernot-bqe-v5` | Yes, plus recipient key ID | Optional (Section 9.8) |
| `0x06` | Reserved for ML-KEM-1024 with HKDF-SHA384, signed with ML-DSA-87 (the CNSA 2.0 algorithms) | None assigned | | Reserved. Not defined and not built: a decoder refuses it as `unknown_suite` |

Other suite values are reserved. A decoder MUST reject them with `unknown_suite`.

## 6. VERNOT-J: text encoding

### 6.1 Format

A VERNOT-J message is an I-JSON [RFC7493] JSON [RFC8259] text holding one object with the
fields of Section 4, encoded as UTF-8 without a byte order mark. Receivers MUST
ignore unknown top-level members. Senders MUST NOT produce unknown members
except as defined by a later version of this document (Section 18).

Canonical form. The canonical VERNOT-J text of a message is its JCS [RFC8785]
serialisation: members sorted by UTF-16 code units at every level, no white
space, numbers and strings in the JCS form. Numbers are written by the
ECMAScript Number-to-String algorithm [RFC8785] Section 3.2.2.3: `-0` as `0`,
`2.10` as `2.1`, `1e21` as `1e+21`, `0.000001` as `0.000001` and `1e-7` as
`1e-7` (`vernot-gaps.json`, `jcs_numbers` and `jcs_objects`). So one message
has exactly one canonical text. A sender SHOULD emit the canonical form, and MUST use it
wherever VERNOT-J text is hashed, stored for audit, compared byte for byte or
signed (Section 6.6). A receiver MUST accept any member order and white space,
since member order is not significant to the message. A receiver that needs
canonical bytes MUST parse the text as I-JSON (Section 4), refusing duplicate
member names, and re-serialise it with JCS; it MUST NOT compare raw texts.

### 6.2 Integrity digest

Version 1 (the `signature` member of VERNOT-J and the trailing 32 bytes of
VERNOT-N version 1):

```
digest_v1 = hex( SHA256( UTF8( id || "|" || type || "|" ||
                                content || "|" || timestamp ) ) )
```

The `|` separators are literal U+007C characters. Because `id` and `content`
may contain `|`, two different messages can share a `digest_v1` (id
`a|deal_accept|b` with content `c`, and id `a` with content `b|deal_accept|c`).
Version 1 is frozen for compatibility and MUST NOT be used for anything new.

Version 2 (defined now for VERNOT-N version 2, Section 18; no encoding in this
draft uses it yet):

```
lp(x)     = uint32_be( len(UTF8(x)) ) || UTF8(x)
digest_v2 = hex( SHA256( UTF8("vernot-digest-v2") || 0x00 ||
                         lp(id) || lp(type) ||
                         lp(content) || lp(timestamp) ) )
```

Each field is length-prefixed, so two different messages cannot share an
input. The fields are the Section 4 values as UTF-8, with no normalisation.

Checking the digest is a verifier setting (`check_digest`; the reference
verifier leaves it off). It applies only to VERNOT-J and VERNOT-N. A verifier
that relies on either for integrity MUST turn it on.

Both digest versions cover `id`, `type`, `content` and `timestamp` only. A
digest does **not** cover `confidence`, `metadata` or `attachments`, and anyone
can recompute it. A digest is a checksum, not proof of origin.

A signature covers more. The signed forms, VERNOT-NQ, VERNOT-BQE and SJ1
(Section 6.6), carry no digest. Their signature covers every message field they
carry: `id`, `type`, `content`, `confidence`, `metadata` and `timestamp`. None
of them carries `attachments`, so no signature covers that member. A file is
authenticated through its SHA-256 in the signed `metadata` (Section 15.12). In
the binary forms the signed `confidence` is the value rounded to 4
decimal places (Section 7.1).

Hashes of signed messages are never taken over re-serialised JSON. A message
hash (in an attestation, a registry entry or a log) is `SHA256` of the exact
wire bytes as received (Section 6.3). Wherever this document hashes or signs
JSON, the input is the JCS form of the exact members it names. That is the case
for an SJ1 envelope without `sig` (Section 6.6), attestations, batch statements,
log leaves and anchors (Sections 10.4 and 10.5), registration claims, registry
records and feed entries (Sections 12.2 and 12.4), and grants, revocations, use
reports and approvals (Sections 12.8 and 12.10).

### 6.3 Carrying signed messages in JSON

Agent protocols such as A2A and MCP carry JSON. A VERNOT-NQ or VERNOT-BQE
message travels inside JSON as this envelope:

```json
{
  "vernot": 1,
  "format": "NQ2",
  "key_id": "<64 lowercase hex: the signer's key_id>",
  "wire": "<base64url of the wire bytes, no padding>"
}
```

`format` is `"NQ7"` (version byte `0x18`), `"NQ6"` (`0x17`), `"NQ5"` (`0x16`), `"NQ4"` (`0x13`), `"NQ3"` (`0x12`), `"NQ2"` (`0x11`), `"NQ"` (`0x0F`) or `"BQE"`
(`0x08`), and MUST match the first byte of `wire` (`invalid_message`). Batch and
stream wires (Sections 8.6, 8.7) have no `format` value and do not travel in
this envelope. An
envelope whose `format` is `"SJ1"` carries no `wire`: it is signed VERNOT-J
(Section 6.6). `wire` uses base64url without padding
[RFC4648]. A receiver MUST reject `+`, `/`, `=` or any other character outside
the base64url alphabet, and a length of 1 mod 4, with `invalid_message`; it
does not also accept standard base64. `key_id` is a lookup hint only: the verifier MUST check it equals
the `key_id` inside `wire` and MUST then resolve it through its own key
resolver (Section 12). Receivers MUST ignore unknown members. The envelope is
not signed; only `wire` is. An attestation (Section 10.4) MAY travel beside it
as a member named `attestation`.

### 6.4 MCP tool calls, tool lists and resource reads

A signed MCP [MCP] `tools/call` carries the envelope of Section 6.3 in
`params._meta["vernot/envelope"]`. The signed message is:

| Field | Value |
| --- | --- |
| `type` | `tool_call` |
| `content` | `JCS({"name": params.name, "arguments": params.arguments})` [RFC8785], with an absent `arguments` taken as `{}`, and with a `"_meta"` member when the call has signed `_meta` members (below) |
| `id` | Fresh per call. It is the replay identifier (Section 11) |
| `metadata` | Optional; `attachments` as in Section 15.12 |

The sender SHOULD use VERNOT-NQ version 2 (version 4 with a composite key)
addressed to the server's signing `key_id`, SJ1 (Section 6.6) when the parties
want the signed call readable, or VERNOT-BQE suite `0x03` when the arguments
are private. SJ1 follows the NQ rules of this section. With
VERNOT-BQE the sender MUST send `params.arguments` as `{}` and MUST leave
the signed `vernot.` members (below) out of the plain `params._meta`, since
the real arguments and those members travel encrypted.

Plain JSON. JCS hides differences that the tool's own JSON parser may still
see: duplicate member names, unpaired surrogates and integers too large for
binary64. So a receiver MUST reject with `binding_mismatch` plain `params`,
`result` or A2A `parts` that are not I-JSON [RFC7493], including any duplicate
member name and any integer whose magnitude exceeds 2^53 - 1, before it
computes a JCS form. It MUST then act on the value it parsed to build that JCS
form, never on a second parse of the plain bytes.

A server that receives a signed call:

1. Decodes the envelope and verifies `wire` (Section 13), in live mode.
2. Checks `type` is `tool_call` and that `content` is the JCS form of an object
   with exactly a string `name`, an object `arguments` and, optionally, a
   `_meta` object that is not empty and whose member names all start with
   `vernot.` (`invalid_message`).
3. Checks the signed `name` equals `params.name`. For NQ, checks the JCS form
   built from the plain params (`name`, `arguments`, and `_meta` holding the
   plain signed members when there are any) equals `content` byte for byte.
   For BQE, checks `params.arguments` is `{}` and that `params._meta` holds no
   `vernot.` member at all, even one equal to the signed one. On any
   difference: `binding_mismatch`.
4. Runs the tool with the signed `arguments` and the signed `_meta` members,
   never with the plain ones.

Signed `_meta`. The members of `params._meta` whose names start with
`vernot.` (for example a one-time capability in `vernot.cap` and its session
in `vernot.session`) are signed with the call: the sender adds them to the
signed body as `"_meta": {<those members>}`, and leaves `_meta` out of the body
when the call has none, so such a call signs exactly
`JCS({"name": ..., "arguments": ...})`. The envelope `vernot/envelope` never
matches, since its name has no dot. Changing, dropping, adding or moving a
`vernot.` member to another call is `binding_mismatch`. Other `_meta` members
(such as `progressToken`) are not signed and may change in transit. A receiver
that passes on an unsigned call (because it does not require signatures) MUST
remove its `vernot.` members first, so that every `vernot.` member that reaches
the tool was signed. A `params._meta` that is present and is not a JSON
object (a string, an array) is refused with `invalid_message`; a sender MUST
NOT send one, and MUST NOT sign a `vernot.` member whose value is not I-JSON.

Older receivers. A receiver of an earlier draft of this section signs and
checks `name` and `arguments` only. It refuses an NQ (or SJ1) call with signed
`_meta` (`binding_mismatch`), since `content` no longer matches the plain
params. It accepts a BQE call with signed `_meta`: it checks only the
decrypted `name` and `arguments`, ignores the signed `_meta`, and never sees
the `vernot.` members, which travel only encrypted. A feature that relies on
signed `vernot.` members, such as a capability in `vernot.cap`, therefore
needs receivers of this draft (reference implementation 0.2.0 or later); a
sender MUST NOT assume an older BQE receiver enforced it. Members of a
`resources/read` or `tools/list` request's `_meta` are not signed in this
draft.

A signed result carries the envelope in `result._meta` under the same name.
Its message has `type` `tool_result`, `metadata.in_reply_to` set to the call's
`id`, and `content` = `JCS({"content": result.content, "isError": <boolean,
false when absent>, "structuredContent": ...})` with `structuredContent`
present only when the result has it. The client checks `in_reply_to` equals
the `id` it sent, and for NQ that `content` matches the plain result. Members
of a result's `_meta` other than the envelope are not signed.

Reply signer. The client MUST check the reply was signed by the party it sent
the request to: the key the request was addressed to, or a key of the same
`agent_id` and owner (Section 12), which covers a rotation. Otherwise the
client rejects it with `wrong_signer`. A valid signature only shows that some
registered key signed, so without this check any party that sees the call `id`
could answer it with its own key.

With VERNOT-BQE the real result travels encrypted. The plain result MUST be
exactly `content: [{"type": "text", "text": "vernot: encrypted result"}]`
with no `structuredContent`. The client MUST use the decrypted result and MUST
refuse a plain result that is not exactly this placeholder
(`binding_mismatch`).

Large bodies. `content` is at most 65,535 bytes (Section 4). When the JCS body
of a call or result is longer, the signer puts its digest in `content`
instead: `JCS({"sha256": hex(SHA256(body)), "size": <bytes>, "vernot_digest":
"sha256-jcs"})`. The receiver computes the JCS body from the plain params or
result, checks its size is over 65,535 bytes, and compares the digest
(`binding_mismatch`). The plain body is then what is signed, so the server runs
the value it parsed and hashed, as above. Digest form is for VERNOT-NQ only: a VERNOT-BQE
call cannot be larger than 65,535 bytes, and larger private data travels as an
attachment bound by hash (Section 15.12) and encrypted by other means.

Resource reads. A signed MCP `resources/read` uses the same envelope in
`params._meta`. The request's message has `type` `tool_call`, signed metadata
`mcp_method` = `"resources/read"`, a fresh `id`, and `content` =
`JCS({"uri": params.uri})`. The server verifies it in live mode, checks
`mcp_method`, that `content` is the JCS form of an object with exactly a string
`uri`, and that this `uri` equals `params.uri` (`binding_mismatch` otherwise),
and reads only that URI. The result carries the envelope in `result._meta`. Its
message has `type` `tool_result`, signed metadata `in_reply_to` (the request's
`id`) and `mcp_method` = `"resources/read"`, and `content` =
`JCS({"uri": <the URI requested>, "contents": result.contents})`, or the digest
form above when longer than 65,535 bytes. The client checks the reply signer as
above (`wrong_signer`), `in_reply_to`, `mcp_method`, and that `content` matches
the URI it asked for and the plain `contents`. Because `mcp_method` is signed
and the bodies differ, a signed read cannot pass as a tool call or the reverse.
Reads are NQ or SJ1 only in this draft; a reader MUST refuse VERNOT-BQE here
(`invalid_message`). A server that requires signatures MAY still answer an
unsigned read of the key document `vernot://keys/public` (Section 12.5), since
trust in that document never comes from the channel.

Tool lists. Tool names, descriptions and schemas steer what a model calls, so a
`tools/list` result is signed the same way. The request's message has `type`
`tool_call`, signed metadata `mcp_method` = `"tools/list"`, a fresh `id`, and
`content` = `JCS({})`, or `JCS({"cursor": params.cursor})` when the request has
a cursor. The server checks `mcp_method` and that `content` equals that form for
the plain `params` (`binding_mismatch` otherwise). Its result's message has
`type` `tool_result`, signed metadata `in_reply_to` and `mcp_method` =
`"tools/list"`, and `content` = `JCS({"tools": result.tools})`, with
`"nextCursor"` added when the result has one, or the digest form when longer
than 65,535 bytes. The client checks the signer (`wrong_signer`),
`in_reply_to`, `mcp_method` and that `content` matches the plain list, and
passes on only the signed members. A server MAY answer an unsigned `tools/list`
with an unsigned list, so plain clients can still discover tools; a client that
requires signatures refuses an unsigned list (`signature_required`). A tool
call and its result carry no `mcp_method`; a verifier MUST refuse one that does
(`binding_mismatch`), so a signed read or list never passes as a call. Other
MCP methods (prompts, sampling, notifications) and JSON-RPC errors are not
signed in this draft.

Names. The `_meta` member `vernot/envelope`, the resource `vernot://keys/public`
and the A2A extensions `https://vernot.dev/ext/keys/v1` (keys on an Agent Card)
and `https://vernot.dev/ext/sign/v1` (signed messages) are protocol names, not
vendor names. This document cannot reserve names in the MCP or A2A namespaces; it
uses these names and will propose them to those projects (Section 18.2). Older
forms of the two extension names are listed in Section 20.5.

### 6.5 A2A messages and artifacts

A signed A2A [A2A] 1.0 Message carries the envelope of Section 6.3 in its
`metadata` under `vernot/envelope` and lists `https://vernot.dev/ext/sign/v1` in its
`extensions`. The signed message is:

| Field | Value |
| --- | --- |
| `type` | One of `agent_message`, `agent_output`, `task_request`, `task_update`, `task_result`, `handoff`, `approval_request`, `approval_granted`, `approval_denied`, `error`. Default `task_request` for `ROLE_USER`, `agent_message` for `ROLE_AGENT` |
| `id` | The A2A `messageId`. It is the replay identifier (Section 11) |
| `content` | `JCS(parts)`, or the digest form of Section 6.4 when longer than 65,535 bytes |
| `metadata.a2a_role` | The A2A `role` |
| `metadata.a2a_context_id`, `a2a_task_id`, `a2a_reference_task_ids` | The A2A `contextId`, `taskId` and `referenceTaskIds` (the last as the JCS string of the array), each present only when the message has it, and `referenceTaskIds` only when non-empty |
| `metadata.in_reply_to` | For a reply, the `messageId` it answers |

The receiver verifies `wire` (Section 13) in live mode, then checks that `id`
equals `messageId` and that each bound field above equals the plain one, absent
on both sides or equal on both. On any difference it rejects with
`binding_mismatch`. Without this, a signed set of parts could be replayed into
another task or conversation. For a reply (`in_reply_to` present), the client
MUST also check the signer as in Section 6.4 (`wrong_signer`). The plain
`parts` MUST be I-JSON as in Section 6.4. The receiver acts on the signed parts, or in digest form on the value it
parsed and hashed, never on a second parse of the plain parts.

With VERNOT-BQE the real parts travel encrypted. Since A2A needs at least one
part, the plain `parts` MUST be exactly one placeholder data part,
`[{"data": {"vernot": "encrypted"}, "mediaType": "application/json"}]`,
and the receiver MUST check its JCS form matches (`binding_mismatch`).

A signed Artifact uses the same envelope in `artifact.metadata`, with `type`
`agent_output`, `content` = `JCS(parts)`, and signed metadata `a2a_artifact_id`
and `a2a_task_id`, bound and checked as above.

Streaming. In a streamed reply (`message/stream`, `SendStreamingMessage`) the
agent signs every Message and Artifact it sends, whether it stands alone, is a
Task's status message or artifact, or is carried by a status-update or
artifact-update event. Each one also carries signed metadata:

| Field | Value |
| --- | --- |
| `metadata.a2a_stream_seq` | Its position among the signed items of this response, counted from 0 as a decimal string, in the order the agent sends them |
| `metadata.a2a_append`, `a2a_last_chunk` | For an artifact-update event, the event's `append` and `lastChunk` as `"true"` or `"false"`, each present only when the event has it |
| `metadata.a2a_stream_end` | `"true"` on the last signed item of the response, absent on every other item |

The client keeps a counter per response, starting at 0, and binds each item
with the counter's value and the plain event's flags as above; a dropped,
repeated or reordered item, or a changed flag, fails with `binding_mismatch`
(or `replay`, since each item is a signed message with its own `id`). On the
first failure the client MUST stop reading the stream, MUST NOT pass that item
or any later one to the application, and reports the failure as a JSON-RPC
error. Items of a non-streamed reply carry no `a2a_stream_seq`, and an item
that has one is refused there, so a streamed item cannot be spliced into a
plain reply or the reverse.

End of stream. The agent marks its last signed item with `a2a_stream_end`. Since
it cannot know an item is the last until the stream closes, the agent holds
back each event that carries a signed item until the next such event arrives
or the stream closes, and only then signs and sends it; events with no signed
item that come in meanwhile are sent after it, in order. The client reads the
end mark from the signed metadata only (it has no plain counterpart) and:

- refuses a signed item after the end mark with `binding_mismatch` (or
  `replay`, if that item was already seen);
- when the stream closes without a signed end mark, reports `truncated` if
  any signed item was seen, or `signature_required` if none was and
  signatures are required, as a JSON-RPC error after the last event passed on.

A stream cut short before its last signed item is therefore detected.

What streaming does not protect. The task `state`, the `final` flag of a
status update, a Task's `history`, and events that carry no Message or
Artifact are not signed. A path attacker can change a state or end a stream
early: a client MUST NOT treat an unsigned state change as an instruction.
Unsigned events after the end mark (such as the final status update) can be
dropped without detection; a client MUST NOT need them to act on the signed
reply.

What the A2A binding does not sign. Only `message/send` and
`message/stream` requests (and their 1.0 names) carry a signed message. Task
reads (`tasks/get`, `tasks/resubscribe`) are sent unsigned and only the signed
messages and artifacts in their replies are checked. Other methods, including
`tasks/cancel` and the push notification configuration methods, travel
unsigned, as do a send request's
`configuration` (including `pushNotificationConfig`) and any body outside
JSON-RPC. A path attacker can change or send these: an agent MUST NOT treat
them as signed, and SHOULD use TLS and its own authentication for cancel and
push notification set up.

When signatures are required, a client MUST refuse a reply or streamed event
whose result is none of the known shapes (a Message, a Task, a status update or
an artifact update), with `signature_required`, rather than pass it on
unchecked. A result is exactly one shape. An A2A 1.0 result is an object with
exactly one member, `message`, `task`, `statusUpdate` or `artifactUpdate`,
whose value is an object. An A2A 0.3 result has no 1.0 member, and its `kind`,
if present, is `message`, `task`, `status-update` or `artifact-update`. A result
that mixes the two, has a second 1.0 member, or has members next to a 1.0
member is of no known shape. Otherwise a decoy member could be checked while
the client reads an unchecked payload beside it. Because a Task's `history` is
not signed, a client that requires signatures MUST remove it before passing
the Task on.

Extension data key. A2A 1.0 suggests keying extension data by the extension
URI. This draft keeps `vernot/envelope` for both MCP and A2A so one reader
handles both; a later draft may also accept `https://vernot.dev/ext/sign/v1` as the key.

### 6.6 Signed VERNOT-J (SJ1)

SJ1 keeps a signed message readable: the message is plain JSON and the
signature travels beside it. It is an alternative to VERNOT-NQ for parties that
want to read, log or debug signed traffic without a decoder. It is the same
envelope as Section 6.3 with `format` `"SJ1"`:

```json
{
  "vernot": 1,
  "format": "SJ1",
  "alg": "ML-DSA-44",
  "key_id": "<64 lowercase hex: the signer's key_id>",
  "to": "<64 lowercase hex: the recipient's signing key_id; 64 zeros = any>",
  "message": {
    "confidence": 0.95,
    "content": "Load 4471 accepted at $2.15/mi",
    "id": "resp_3f9a0c12be44",
    "metadata": { "lane": "CHI-DAL" },
    "timestamp": "2026-12-04T06:00:00.000Z",
    "type": "agent_message"
  },
  "sig": "<base64url, no padding>"
}
```

`message` has exactly the members `id`, `type`, `content`, `confidence`,
`metadata` and `timestamp` of Section 4: no `signature` (digest) and no
`attachments` (Section 15.12). `alg` is `"ML-DSA-44"`, `"MLDSA44-Ed25519"`,
`"ML-DSA-65"`, `"ML-DSA-87"` (Section 8.8) or `"SLH-DSA-SHAKE-128f"` (Section 8.9), and MUST equal the signer
record's `algorithm` (`key_mismatch`).

```
S   = UTF8( JCS({ "alg", "format", "key_id", "message", "to", "vernot" }) )
sig = ML-DSA-44.Sign(sk, S, ctx = UTF8("vernot-sj-v1"))         (alg ML-DSA-44, 2,420 bytes)
sig = Composite-ML-DSA.Sign(sk, S, ctx = UTF8("vernot-sj-v1"))  (alg MLDSA44-Ed25519, 2,484 bytes)
sig = ML-DSA-65.Sign(sk, S, ctx = UTF8("vernot-sj-v1"))         (alg ML-DSA-65, 3,309 bytes)
sig = ML-DSA-87.Sign(sk, S, ctx = UTF8("vernot-sj-v1"))         (alg ML-DSA-87, 4,627 bytes)
sig = SLH-DSA-SHAKE-128f.Sign(sk, S, ctx = UTF8("vernot-sj-v1")) (alg SLH-DSA-SHAKE-128f, 17,088 bytes)
```

`S` is the JCS [RFC8785] form of the six members above, whatever order or white
space they arrived in. Members other than `sig` and those six are not signed
and are ignored. Composite-ML-DSA is id-MLDSA44-Ed25519-SHA512 of [RFC10073]
(Section 8.5).

To verify, a receiver:

1. Parses the text as I-JSON (Section 4), refusing duplicate member names
   (`invalid_message`), and acts only on the value it parsed.
2. Checks `vernot` is 1, `format` is `"SJ1"`, `alg` is one of the five names above,
   `key_id` and `to` are 64 lowercase hex characters, `message` has exactly the
   six members, and `sig` is base64url of the size for `alg`: 2,420 bytes
   (ML-DSA-44), 2,484 bytes (composite), 3,309 bytes (ML-DSA-65), 4,627 bytes
   (ML-DSA-87) or 17,088 bytes (SLH-DSA-SHAKE-128f) (`invalid_message`).
3. Resolves `key_id` (`key_unknown`) and checks the record's `algorithm`
   equals `alg` and `SHA256(public_key) == key_id` (`key_mismatch`). A record
   whose `formats` is present and does not list `SJ1` gives
   `format_not_allowed`. Checks key status (`key_revoked`, `key_expired`).
4. Recomputes `S` and verifies `sig` with the context above (`bad_signature`).
5. Checks `to` as in Section 8.3 (`recipient_mismatch`).
6. Checks `message` against Section 4 (`invalid_message`).
7. In live mode, applies Section 11 with sender `key_id`, identifier
   `message.id` and time `message.timestamp`, in the same seen-set namespace as
   VERNOT-NQ (Section 11.1).

A signer MUST NOT reuse an `id` with one key across NQ and SJ1. The context
`vernot-sj-v1` differs from every NQ and BQE context, so one key may sign both
SJ1 and NQ without a signature from one verifying as the other.

## 7. VERNOT-N: binary encoding

### 7.1 Layout

```
offset  size      field
0       1         version = 0x0E
1       1         type code (Section 5.1)
2       2         confidence, uint16
4       7 or 3+L  id (Section 7.2)
+0      8         timestamp, uint64 ms since 1970-01-01T00:00:00Z
+8      2         content length C, uint16
+10     C         content, UTF-8
+10+C   M         metadata (Section 7.4)
end-32  32        integrity digest, raw bytes (Section 6.2)
```

**Confidence.** `null` is written as `0xFFFF`. A number `c` is written as
`floor(c * 10000 + 0.5)` computed in binary64 arithmetic, which is what
`Math.round` does for non-negative numbers. A decoder reads `0xFFFF` as `null`
and any value from 0 to 10000 as `value / 10000`. A decoder MUST reject values
from 10001 to 65534 with `invalid_message`.

**Timestamp.** The encoder writes the Section 4 timestamp as whole
milliseconds since 1970-01-01T00:00:00Z. The decoder MUST reject values above
253402300799999 (9999-12-31T23:59:59.999Z) with `invalid_message`, and writes
the value back in the Section 4 form.

**Framing.** The body is every byte before the last 32. A decoder MUST read
every field inside the body, MUST reject a length that runs past it with
`truncated`, and MUST reject bytes left over after the metadata with
`invalid_message`. All strings MUST be valid UTF-8; a decoder MUST reject
invalid UTF-8 with `invalid_message` rather than replace it.

**Content.** An encoder MUST refuse content longer than 65,535 bytes.

**Which error wins.** A wire shorter than 36 bytes (4 header bytes and the
digest) is `truncated`. Otherwise a decoder reads the fields in wire order and
returns the first fault: version, type (`unknown_type`), confidence, ID,
timestamp, content, then each metadata key before its value, then leftover
bytes. The Section 4 checks (for example empty content) come after the whole
body has been read. `vernot-gaps.json` (`n_decode_precedence`) has the cases.

### 7.2 Message ID

*Compact form* (7 bytes), used when the ID matches
`^(req|resp|deal|fb|evt|sol|mod|awd)_[0-9a-f]{12}$`:

```
prefix code (1 byte, Section 5.2) || 6 bytes from the 12 hex digits
```

*Raw form* (3 + L bytes), used for every other ID:

```
0x00 || uint16 L || UTF8(id)  (L bytes)
```

An encoder MUST use the raw form for any ID that does not match the compact
pattern exactly, so every ID decodes back to the same string, and MUST use the
compact form for any ID that does. A decoder MUST reject a raw ID that matches
the compact pattern with `invalid_message`. An encoder MUST refuse an ID longer
than 65,535 bytes.

### 7.3 Integrity digest

The last 32 bytes are the digest of Section 6.2 as raw bytes. The decoder
returns it as 64 lowercase hex characters in `signature`. A verifier that needs
integrity MUST recompute the digest from the decoded fields and compare it in
constant time, and reports a difference as `bad_digest`. A matching digest says
the bytes are intact, not who wrote them.

### 7.4 Metadata

```
metadata = uint16 count || count * entry
entry    = key || value
```

**Key.**

| First byte | Meaning | Following bytes |
| --- | --- | --- |
| `0x80 | code` | Codebook key (Section 5.3) | none |
| `0x00` | Literal key | `uint16 L` then L bytes of UTF-8 |

Other first bytes (`0x01`–`0x7F`) are reserved and MUST cause `invalid_message`.

**Value.** A one-byte tag, then the value bytes:

| Tag | Type | Following bytes |
| --- | --- | --- |
| `0x00` | null | none |
| `0x01` | number | 8 bytes, float64 |
| `0x02` | codebook string | 1 byte code (Section 5.4) |
| `0x03` | string | `uint16 L` then L bytes of UTF-8 |
| `0x05` | object | a nested `metadata` structure (count, entries) |
| `0x06` | boolean | 1 byte: `0x00` false, `0x01` true |

Tag `0x04` and tags `0x07`–`0xFF` are reserved. A decoder MUST reject a
reserved tag with `invalid_message`, an unknown key code with
`unknown_metadata_key`, and an unknown value code with
`unknown_metadata_value`. A boolean byte other than `0x00` or `0x01` is
`invalid_message`.

Arrays have no tag in this version. A conforming encoder MUST refuse metadata
that contains an array (`invalid_message`). Version 1.0 is expected to assign
tag `0x04` to arrays.

Numbers are float64. Encoders MUST NOT narrow them. Decimal values that have no
exact binary64 form (for example 2.10) are carried as the nearest binary64
value, as JSON parsers already do. Numbers MUST be finite.

The top-level metadata object has depth 0 and each nested object adds 1. Depth
MUST NOT exceed 64; a decoder MUST reject deeper structures with
`invalid_message` without unbounded recursion. Each key MUST be unique within
its object; a decoder MUST reject duplicates with `invalid_message`. An object
holds at most 65,535 entries, and an encoder MUST refuse more.

**Entry order.** Entries are written in the order their members appear in
the VERNOT-J text, at every level. An encoder whose JSON parser or object type
reorders members (ECMAScript, for example, lists integer-like keys such as
`"2"` first) MUST recover the text order or refuse the message. Two encoders
given the same J text produce the same N bytes. Because
verification never re-encodes (Section 3), order affects only byte-exact test
vectors, not verification. An encoder that starts from an in-memory object
rather than J text SHOULD first put it in the canonical form of Section 6.1, so
one message gives one body whatever order the application built it in; the
reference SDK does this.

## 8. VERNOT-NQ: signed binary encoding

### 8.1 Layout

```
P       = VERNOT-N encoding of the message without its last 32 bytes,
          with P[0] set to 0x0F
key_id  = SHA256(signer ML-DSA-44 public key)       32 bytes
sig     = ML-DSA-44.Sign(sk, P)                     2420 bytes

wire    = P || key_id || sig
```

There is no length field: the signature is always the last 2,420 bytes and the
key ID the 32 bytes before it. `P` MUST decode as a complete VERNOT-N body
(Section 7.1 framing) with nothing left over. A decoder MUST reject a wire too
short to hold the 4-byte VERNOT-N header (version, type, confidence), the
`to` field where the version has one, a key ID and a signature with
`truncated`. That is the minimum length of Section 13 step 4.1. A longer wire
whose `P` is too short for its fields is found when `P` is decoded, after the
signature check (Section 13 step 4.8), so it usually fails as
`bad_signature`.

ML-DSA-44 is used in its pure mode with an empty context string [FIPS204]. A
signing key used for VERNOT-NQ version 1 MUST NOT sign anything else with an
empty context. Version 1 has no recipient and is kept for compatibility: new
signers MUST produce version 2 (Section 8.3), and a verifier accepts version 1
only if its policy allows it, otherwise `legacy_version`. The reference signer
uses hedged (randomised) signing, so two signatures over the same message
differ. Both verify.

### 8.2 Verifying

1. Check `wire[0] == 0x0F` and the minimum length.
2. Split `P`, `key_id`, `sig` as above.
3. Resolve the signer's public key `pk` by `key_id` (Section 12) and check its
   status (Section 12.4). If the verifier was given `pk` directly, it MUST check
   `SHA256(pk) == key_id` (`key_mismatch`). A key given directly is a pinned
   key (Section 12.5, source 2): its status is what the pin records, and a pin
   with no `revoked_at` or `expires_at` is active. Key status applies in both
   cases and in both modes. A verifier that resolves keys returns
   `key_unknown` for a `key_id` the registry does not hold, and `unavailable`
   when it cannot reach the registry (Section 12.6).
4. Check `ML-DSA-44.Verify(pk, P, sig)` (`bad_signature`).
5. Decode `P` as VERNOT-N (after setting byte 0 back to `0x0E`, with no
   trailing digest).
6. Apply Section 11 using `key_id`, the decoded `id` and the decoded
   `timestamp`.

The message is accepted only if every step passes. On any failure the verifier
MUST NOT return or act on any decoded field. Nothing is decoded from `P` before
step 4 passes.

### 8.3 Version 2 (current)

```
P       = VERNOT-N encoding of the message without its last 32 bytes,
          with P[0] set to 0x11
to      = recipient key_id (Section 12.1), 32 bytes;
          all zero = any recipient
key_id  = SHA256(signer ML-DSA-44 public key)             32 bytes
sig     = ML-DSA-44.Sign(sk, P || to || key_id,
                          ctx = UTF8("vernot-nq-v2"))

wire    = P || to || key_id || sig
```

`to` is the `key_id` of the recipient agent's signing key. The signature covers
`to` and `key_id`, so neither can be changed or moved to another message.

Verifying is Section 8.2 with these changes: check `wire[0] == 0x11`; split
`P`, `to`, `key_id`, `sig` (the last 2,420, 32 and 32 bytes); verify over
`P || to || key_id` with the context above; then, before decoding, check that
`to` is one of the verifier's own key IDs, or is all zero and the verifier's
policy accepts messages for any recipient (off by default). Otherwise
`recipient_mismatch`. The decoded message MUST pass Section 4
(`invalid_message`).

### 8.4 Version 3: pre-hashed signature (optional)

Signing cost in pure ML-DSA grows with message size, because the whole message
is hashed with SHAKE256 [FIPS202] inside the signature. Version 3 hashes the
message with SHA-256 first and signs the hash with HashML-DSA-44 [FIPS204]
(Section 5.4, pre-hash function SHA-256, OID 2.16.840.1.101.3.4.2.1). It is an
option for a signer that can only take a short input, or whose SHA-256 runs in
hardware while its SHAKE256 does not. Version 2 stays the default.

It is not faster everywhere. In the reference code, which does both hashes in
JavaScript, one server core signs 1 MB in about 29 ms with version 2 and 97 ms
with version 3.

Most signers do not need it. FIPS 204 lets the message representative `mu`
be computed outside the module that holds the key, and the result is an
ordinary version 2 signature that every version 2 verifier accepts. That also
keeps a large message out of the signing module. A signer that can use an
external `mu` SHOULD use version 2. [JOSE-MLDSA] leaves out HashML-DSA for
reasons that apply here too: it needs a second verification routine.

```
P       = VERNOT-N encoding of the message without its last 32 bytes,
          with P[0] set to 0x12
to, key_id as in Section 8.3
sig     = HashML-DSA-44.Sign(sk, P || to || key_id,
                              ctx = UTF8("vernot-nq-v3"),
                              PH = SHA-256)

wire    = P || to || key_id || sig        (sig is 2,420 bytes)
```

Verifying is Section 8.3 with `0x12`, context `vernot-nq-v3` and
HashML-DSA-44.Verify with SHA-256. Everything else, including recipient,
freshness and replay, is unchanged.

Downgrade. Three things keep a signature in one mode. The version byte is
inside the signed bytes. FIPS 204 prefixes the signed string with `0x00` for
pure ML-DSA and `0x01` for HashML-DSA, so a signature made in one mode never
verifies in the other. The contexts differ. A verifier MUST verify with the
mode its version byte names and MUST NOT try the other mode on failure.

Use. A sender MUST NOT send version 3 unless the recipient accepts it: the
recipient's signing-key record (Section 12.2) lists `NQ3` in `formats`. A
signer MAY use one ML-DSA-44 key for both modes, but its own record MUST list
`NQ3` (or `BQE4`) in `formats` before it signs in pre-hash mode, and a verifier
MUST reject a version 3 or suite `0x04` message whose signer record does not
list that format, with `format_not_allowed`. So a key whose owner never opted in
cannot be held to a pre-hash signature. Senders SHOULD use version 3 only when
`P` is over 16 KB and measurement on their own platform shows a gain.

### 8.5 Version 4: hybrid signature (optional)

Version 4 signs with a composite of ML-DSA-44 and Ed25519 [RFC8032],
id-MLDSA44-Ed25519-SHA512 of [RFC10073]. The signature is valid only when both
components verify, so it holds while either ML-DSA-44 or Ed25519 is unbroken.
It is for parties that want a classical signature alongside the post-quantum
one, for example during a migration or under a policy that requires both.

```
P       = VERNOT-N encoding of the message without its last 32 bytes,
          with P[0] set to 0x13
to      = recipient key_id, 32 bytes, as in Section 8.3
key_id  = SHA256(signer composite public key)             32 bytes
sig     = Composite-ML-DSA.Sign(sk, P || to || key_id,
                                ctx = UTF8("vernot-nq-v4"))   2,484 bytes

wire    = P || to || key_id || sig
```

Composite-ML-DSA, from [RFC10073] Section 3:

```
M'   = Prefix || Label || len(ctx) || ctx || SHA512(M)
Prefix = UTF8("CompositeAlgorithmSignatures2025")
Label  = UTF8("COMPSIG-MLDSA44-Ed25519-SHA512")
sig  = ML-DSA-44.Sign(mldsaSK, M', ctx = Label) || Ed25519.Sign(edSK, M')
```

`len(ctx)` is one byte. The composite public key is the ML-DSA-44 public key
followed by the Ed25519 public key (1,344 bytes). The composite secret key is
the 32-byte ML-DSA-44 seed followed by the 32-byte Ed25519 private key.
Verification runs both component checks and fails if either fails. An
implementation MUST reproduce the id-MLDSA44-Ed25519-SHA512 vectors of
[RFC10073] Appendix E (`test-vectors/rfc10073-mldsa44-ed25519.json`).

Verifying is Section 8.3 with `0x13`, the 2,484-byte signature and context
`vernot-nq-v4`. The signer's record MUST have `algorithm` `MLDSA44-Ed25519`
(`key_mismatch`). Recipient, freshness and replay are unchanged.

Downgrade. A composite key is not an ML-DSA-44 key: its `key_id` hashes a
1,344-byte key, and its record names `MLDSA44-Ed25519`, so a verifier never
checks a version 2 or 3 message against it, nor a version 4 message against a
pure key. A version 4 wire relabelled as version 2 also reads its `key_id` from
the wrong offset. The version byte and the context are signed. A version 4 signature
with its Ed25519 half removed is the wrong length and is refused. A verifier
MUST NOT accept the ML-DSA-44 component alone.

Component keys. Both component keys MUST be generated for the composite key and
used nowhere else, as [RFC10073] Section 9.3 requires. A verifier cannot see
reuse from a composite key alone. A registry that holds single keys as well can
compare the two halves of a new composite key with them, and SHOULD refuse a
match.

### 8.6 Batch signing (optional)

For logs and records at high volume. A signer signs the Merkle root of up to
65,536 messages once, and each message travels with an inclusion proof. Single
message signing (Section 8.3) stays the default; batch signing is opt-in for
signer and verifier.

```
P_i     = VERNOT-N encoding of message i without its last 32 bytes,
          with P_i[0] set to 0x14; B_i = P_i without its first byte
leaf_i  = SHA256(0x00 || to_i || P_i)
root    = Merkle tree hash of leaf_0 .. leaf_{n-1} [RFC9162] Section 2.1
BH      = 0x14 || alg || key_id || batch_id || uint32(n) || uint64(signed_at) || root
sig     = Sign(sk, BH, ctx = UTF8("vernot-nb-v1"))

wire_i  = 0x14 || alg || uint8(k) || uint32(i) || uint32(n) || uint64(signed_at)
          || batch_id || key_id || to_i || path_i || sig || B_i
```

`alg` is `0x01` for ML-DSA-44 (2,420-byte `sig`) or `0x02` for the composite
of Section 8.5 (2,484 bytes); the key record's `algorithm` MUST match
(`key_mismatch`). `batch_id` is 16 random bytes. `signed_at` is milliseconds
since 1970. `path_i` is the RFC 9162 inclusion proof of leaf `i`: `k` hashes
of 32 bytes. `leaf_i` uses the leaf hash prefix `0x00` of [RFC9162] over
`to_i || P_i`, and inner nodes use `0x01`. `to_i` is as in Section 8.3, so each
message keeps its own recipient. A batch MAY mix recipients.

The first 99 bytes are fixed; `alg` and `k` give the sizes of the path and
signature that follow, and `B_i` is the rest. `P_i` is `0x14 || B_i`.

Verifying, stopping at the first failure:

1. Framing, in wire order: under 99 bytes (`truncated`); `alg` not `0x01` or
   `0x02`, `n` = 0 or above 65,536, `i >= n`, or `k` not the proof length
   RFC 9162 gives for `i` and `n` (`invalid_message`); too short for the path,
   the signature and a 3-byte body (`truncated`).
2. Signer key, format and status as Section 13 steps 4.2 to 4.4. The record's
   `formats` MUST list `NB` (`format_not_allowed`).
3. Recompute `root` from `leaf_i`, `i`, `n` and `path_i` [RFC9162] Section
   2.1.3.2, rebuild `BH`, and verify `sig` (`bad_signature`).
4. Recipient (`recipient_mismatch`), decode `P_i` and check Section 4, then
   Section 11 with `key_id` and the message's own `id` and `timestamp`.
   `signed_at` is not a freshness input.

A verifier MAY cache `(key_id, batch_id, root) -> verified` for the life of
the key's current status, and skip step 3's signature check for later
messages of the same batch. It MUST still recompute the root for each one.

Use. Batch signing is for records, logs and telemetry kept for audit. A signer
MUST NOT batch a message of type `tool_call`, `approval_granted`,
`approval_denied`, `deal_accept` or `contract_award`, and a verifier MUST
reject one with `format_not_allowed`: an action keeps its own signature. A
verifier accepts `0x14` only if its policy allows batches (`allow_batch`,
default off), otherwise `format_not_allowed`. A receipt log (Section 10.4)
attests each message of a batch as its own leaf.

Prior art. This is the standard pattern for signing many items with one
signature: the tree and proofs of Certificate Transparency [RFC9162], also
used by Sigstore Rekor, COSE Receipts for SCITT (tree size, leaf index and
path, one signature over the root) and Merkle Tree Certificates for TLS, which
batch for the same reason we do: post-quantum signatures are large. VERNOT
keeps RFC 9162 hashing byte for byte so existing proof code can be reused, and
adds only the signed header `BH`.

Privacy. A proof reveals the hash of a neighbouring leaf, the batch size and
that the messages share a signer. Whoever holds a leaf hash can test a guess of
that whole message, its `id` and `timestamp` included. An `id` with 96 or more
random bits makes such a guess useless; a counter or a compact ID (Section 7.2)
does not. A signer whose batch mixes recipients SHOULD therefore give every
message an `id` with at least 96 CSPRNG bits.

### 8.7 Stream signing (optional)

For telemetry and teleoperation: many small messages from one signer to one
recipient over an ordered channel. The signer signs the stream once at the
start and then at checkpoints. Each frame is hash-chained to the one before.

```
c_0  = SHA256(UTF8("vernot-ns-v1") || 0x00 || alg || key_id || to
              || stream_id || uint64(started_at))
c_j  = SHA256(c_{j-1} || uint32(j) || SHA256(P_j))        j = 1, 2, ...

frame      = 0x15 || 0x02 || stream_id || uint32(j) || uint32(len(P_j)) || P_j
checkpoint = 0x15 || 0x03 || flags || alg || key_id || to || stream_id
             || uint64(started_at) || uint32(j) || c_j || sig
sig        = Sign(sk, checkpoint without sig, ctx = UTF8("vernot-ns-v1"))
```

`P_j` is a VERNOT-N body with `P_j[0]` = `0x15`. `alg`, `to` and the
signature sizes are as in Section 8.6. `stream_id` is 16 random bytes. Flags
bit 0 marks the end of the stream; bits 1 to 7 MUST be 0. The checkpoint with
`j` = 0 opens the stream and MUST come first.

Rules for the receiver:

1. Open. Verify the opening checkpoint as Section 13 steps 4.2 to 4.5 with
   format `NS` (`format_not_allowed` unless the record's `formats` lists it and
   the verifier's policy allows streams, `allow_stream`, default off), check
   `to` (`recipient_mismatch`), and apply Section 11 with `key_id`,
   `stream_id` and `started_at`.
2. Order. Frames carry `j` = 1, 2, 3 and so on with no gap. A frame with a
   different `stream_id`, a repeated, missing or out-of-order `j`, or a
   checkpoint whose `j` is not the last frame's ends the stream with
   `invalid_message`.
3. Pending. A frame is pending until a checkpoint covers it. The receiver MUST
   NOT act on a pending frame or pass it on as verified. A checkpoint covers
   every frame up to its `j` when its signature verifies and its `c_j` equals
   the chain the receiver computed (`bad_signature` otherwise, which ends the
   stream).
4. Limits. A signer MUST send a checkpoint at least every 256 frames and every
   1 second while frames are pending. A receiver MUST end the stream with
   `truncated` if more than 256 frames are pending, or a frame has been
   pending for more than 2 seconds.
5. End. A stream that closes without a verified checkpoint with flags bit 0
   ends with `truncated`; its pending frames are dropped. Frames after the end
   checkpoint are `invalid_message`.
6. Each frame's `P_j` MUST decode and pass Section 4, with a `timestamp` no
   earlier than `started_at` minus `K` and no later than the checkpoint's
   receive time plus `K` (`invalid_message`). Frames are not entered in the
   seen-set one by one: `stream_id` was, and the chain fixes their order.
7. Key status. At every later checkpoint, before handing out the frames it
   covers, the receiver MUST resolve the signer's key again and apply Section
   13 step 4 (`unavailable`, `key_unknown`, `key_mismatch` if the record no
   longer holds the key the stream opened with, `key_revoked`,
   `key_expired`). A revoked or expired key therefore ends an open stream
   within one checkpoint interval plus the resolver's cache time. A receiver
   MUST end a stream with `stale` once its receive time is more than 24 hours
   after `started_at`; a longer feed opens a new stream.

Use. Streams are for telemetry and teleoperation, where a checkpoint every
second or so is an acceptable delay. A signer MUST NOT send a message of the
types listed in Section 8.6 in a stream (`format_not_allowed`). A teleoperation
receiver that must act within one checkpoint interval SHOULD use Section 8.3
for the control messages and a stream for the telemetry. A receipt log attests
each covered frame as its own leaf.

Prior art. Hash chaining with periodic signatures is the signature
amortization of Gennaro and Rohatgi [GR97].
TESLA [RFC4082] instead authenticates each packet with a MAC whose key is
disclosed later; it needs loosely synchronised clocks and has the same kind
of delay. C2PA live video signs each segment, either with its own signature
or with a session key certified once, and checks a sequence number for
continuity. VERNOT uses the chain and checkpoints because they need no clock
agreement beyond Section 11 and no second key to certify and revoke. Like C2PA it numbers frames and treats a gap as
an error.

Security. The chain alone authenticates nothing: anyone who sees `c_{j-1}`
can compute `c_j` for a frame of their choosing. Authenticity comes only from
the checkpoint signature, which is why pending frames MUST NOT be acted on.
Dropping the end checkpoint is detected as `truncated`. A path attacker can
delay a stream but not reorder, insert, change or remove a covered frame.

### 8.8 Versions 5 and 6: higher ML-DSA levels (optional)

ML-DSA-44 (NIST security category 2) is the default and stays so. A party
whose policy asks for a higher category MAY use an ML-DSA-65 (category 3) or
ML-DSA-87 (category 5) key [FIPS204]. The layout is Section 8.3 with:

| Version | Byte | Algorithm | Context | Public key | Signature |
|---|---|---|---|---|---|
| 5 | `0x16` | ML-DSA-65 | `vernot-nq-v5` | 1,952 bytes | 3,309 bytes |
| 6 | `0x17` | ML-DSA-87 | `vernot-nq-v6` | 2,592 bytes | 4,627 bytes |

```
P       = VERNOT-N encoding of the message without its last 32 bytes,
          with P[0] set to 0x16 or 0x17
key_id  = SHA256(signer public key)                       32 bytes
sig     = ML-DSA-65.Sign or ML-DSA-87.Sign(sk, P || to || key_id,
                                ctx = UTF8("vernot-nq-v5" or "vernot-nq-v6"))
wire    = P || to || key_id || sig
```

The secret key is the 32-byte seed of [FIPS204]. Verifying is Section 8.3
with the version's byte, signature size and context. The signer's record MUST
have `algorithm` `ML-DSA-65` for version 5 and `ML-DSA-87` for version 6
(`key_mismatch`). Each key signs only its own version and SJ1 (Section 6.6):
a registry gives it the formats `["NQ5", "SJ1"]` or `["NQ6", "SJ1"]`, and a
verifier MUST refuse any other format under it (`format_not_allowed`). The
version byte and context are signed and the key sizes differ, so a wire
relabelled between versions 2, 5 and 6 fails.

This draft defines no BQE suite, batch (8.6) or stream (8.7) signing for these
keys; an implementation refuses to make them. Registration (Section 12.2)
signs the claim with the key's own algorithm and the `vernot-register-v1`
context. On a 4-core server, pure JavaScript (noble) signs in about 3.8, 6.8
and 8.1 ms and verifies in about 1.2, 1.7 and 2.8 ms for ML-DSA-44, -65 and
-87 respectively; native code is faster.

### 8.9 Version 7: SLH-DSA, a hash-based backup (optional)

ML-DSA, at every level, rests on lattice problems. If those were ever broken,
every ML-DSA key would fall together. SLH-DSA [FIPS205] is a signature whose
security rests only on hash functions, so it is a second, unrelated assumption.
A party that wants that backup MAY use an SLH-DSA-SHAKE-128f key. It is not a
stronger level: it is NIST category 1, below ML-DSA-44's category 2. Its value
is that it would still stand if the lattice assumption did not. The layout is
Section 8.3 with:

| Version | Byte | Algorithm | Context | Public key | Signature |
|---|---|---|---|---|---|
| 7 | `0x18` | SLH-DSA-SHAKE-128f | `vernot-nq-v7` | 32 bytes | 17,088 bytes |

```
P       = VERNOT-N encoding of the message without its last 32 bytes, with P[0] = 0x18
key_id  = SHA256(signer public key)                       32 bytes
sig     = SLH-DSA-SHAKE-128f.Sign(sk, P || to || key_id, ctx = UTF8("vernot-nq-v7"))
wire    = P || to || key_id || sig
```

The signature is the pure (not pre-hash) SLH-DSA signature of FIPS 205 with the
context string above. A signer MAY use hedged (randomized) signing; a verifier
cannot tell and does not need to. The secret key is a 48-byte seed (`SK.seed ||
SK.prf || PK.seed`) from which the key pair is derived. The signer's record
MUST have `algorithm` `"SLH-DSA-SHAKE-128f"` for version 7 (`key_mismatch`).
As in Section 8.8, the key signs only its own version and SJ1 (a registry gives
it `["NQ7", "SJ1"]`), a verifier MUST refuse any other format under it
(`format_not_allowed`), and no BQE suite, batch (8.6) or stream (8.7) signing is
defined for it.

The cost is size and signing time. A signature is 17,088 bytes, seven times an
ML-DSA-44 signature. On a 4-core server, pure JavaScript (noble) signs in about
0.45 s and verifies in about 27 ms, against 3.8 ms and 1.2 ms for ML-DSA-44. A
slower, smaller parameter set (SLH-DSA-SHAKE-128s, 7,856 bytes, several
seconds to sign) is not defined here. The hosted registry does not register
SLH-DSA keys in this draft; a verifier with the key pinned (Section 12.1) can
verify NQ7 and SJ1.

### 8.9.1 Reserved codes for other SLH-DSA sets

The version bytes below are reserved so that a later draft can define the
other FIPS 205 SHAKE sets without taking a byte that something else has
used. Nothing is defined for them: no layout, no key record `algorithm`
value and no signing context in force. Their contexts are listed as planned
in `formats-frozen.json`. A sender MUST NOT produce them and a verifier
refuses them as `unknown_version` until a draft defines them.

| Version | Byte | Set | Planned context | Public key | Signature | Why it may be wanted |
|---|---|---|---|---|---|---|
| 8 | `0x19` | SLH-DSA-SHAKE-128s | `vernot-nq-v8` | 32 bytes | 7,856 bytes | Smaller signatures, where a signature may take seconds. About 9 s in the JavaScript reference code. |
| 9 | `0x1A` | SLH-DSA-SHAKE-192f | `vernot-nq-v9` | 48 bytes | 35,664 bytes | Category 3, to match ML-DSA-65 policies. |
| 10 | `0x1B` | SLH-DSA-SHAKE-256f | `vernot-nq-v10` | 64 bytes | 49,856 bytes | Category 5, to match ML-DSA-87 and CNSA 2.0 style policies. |

Only SLH-DSA-SHAKE-128f (Section 8.9) is built. The others are defined when a
party's policy asks for them.

## 9. VERNOT-BQE: signed and encrypted encoding

### 9.1 Suite 0x02 layout (supported)

```
offset  size   field
0       1      version = 0x08
1       1      type code (Section 5.1), in the clear for routing
2       2      confidence, uint16 (as Section 7.1), in the clear
4       1      suite = 0x02
5       1      flags: bit 0 = sender public key appended;
                      bits 1-7 MUST be 0
6       32     key_id = SHA256(sender ML-DSA-44 public key)
38      16     message nonce, 16 random bytes
54      8      sent_at, uint64 ms since 1970-01-01T00:00:00Z
62      1120   X-Wing ciphertext
1182    12     AES-GCM nonce, 12 random bytes
1194    4      E, uint32, AES-GCM ciphertext length without tag
1198    E      AES-GCM ciphertext
1198+E  16     AES-GCM tag
1214+E  2      S, uint16, signature length (2420)
1216+E  S      ML-DSA-44 signature
1216+E+S 1312  sender ML-DSA-44 public key (if flags bit 0 is set)
```

Let `A = wire[0..1181]` (the 62-byte header followed by the X-Wing
ciphertext).

The total length MUST be exactly `1216 + E + 2420`, plus 1312 if flags bit 0 is
set, and `S` MUST be 2420. Anything else is `invalid_message` (or `truncated` if
the wire is shorter than its declared lengths). `E` MUST NOT exceed 1,048,576.
Framing runs in the order of Section 9.5 step 2.

The carried public key (when present) is outside the signature. It is a hint
only and MUST NOT be used without a registry check (Section 15.4).

The header carries no recipient key ID. A recipient that holds more than one
X-Wing secret key (for example during rotation) tries each active key in turn;
a failed decapsulation is not an error until all have failed. Suite `0x03`
(Section 9.5) adds a recipient key ID.

### 9.2 Sending (suite 0x02)

1. Check the message against Section 4, then build the plaintext
   `T = UTF8(JSON({"id","content","metadata","timestamp"}))`. `T` is an I-JSON
   object with exactly those four members, written in that order with no white
   space, strings and numbers serialised as in RFC 8785 Section 3.2.2, and
   nested `metadata` members in their source order. This is what ECMAScript
   `JSON.stringify` produces. Receivers MUST accept any member order and any
   valid JSON white space, since `T` is never re-serialised.
2. Pick a fresh 16-byte message nonce and set `sent_at` to the current time.
3. `(ct, ss) = X-Wing.Encaps(recipient X-Wing public key)` [XWING].
4. `k = SHA256(ss || UTF8("vernot-bqe-v2-aes-key"))`.
5. Pick a fresh 12-byte AES-GCM nonce `n`.
   `(C, tag) = AES-256-GCM.Encrypt(key = k, iv = n, aad = A, plaintext = T)`
   with a 128-bit tag [SP800-38D].
6. `U = A || n || uint32(len(C)) || C || tag`.
7. `sig = ML-DSA-44.Sign(sk, U, ctx = UTF8("vernot-bqe-v2"))` [FIPS204].
8. `wire = U || uint16(len(sig)) || sig || pk` (or without `pk` if flags bit 0
   is 0).

A sender MUST use a fresh X-Wing encapsulation, a fresh message nonce and a
fresh AES-GCM nonce for every message. It MUST NOT reuse `k`.

Step 4 is frozen for suite `0x02`. Section 15.2 explains why it is sound and
Section 9.5 gives the key schedule for suite `0x03`.

### 9.3 Receiving (suite 0x02)

1. Check `wire[0] == 0x08`, `wire[4] == 0x02` and that flag bits 1-7 are 0
   (`invalid_message`).
2. Check the framing of Section 9.1: a wire shorter than the fixed header,
   or than its declared lengths, is `truncated`; a wire longer than its
   declared lengths, or with `S` other than 2420, is `invalid_message`.
3. Resolve the sender's public key `pk` by `key_id` (Section 12) and check its
   status. If `pk` came from the caller, check `SHA256(pk) == key_id`
   (`key_mismatch`). A public key carried in the message MUST NOT be trusted on
   its own, and MUST equal the resolved key (`key_mismatch`, Section 15.4).
4. Check `ML-DSA-44.Verify(pk, U, sig, ctx = "vernot-bqe-v2")` (`bad_signature`).
5. Check the cleartext type code (`unknown_type`) and confidence
   (`invalid_message`, as Section 7.1).
6. Check freshness and replay (Section 11) with `key_id`, `hex(message nonce)`
   and `sent_at` (`stale`, `future` or `replay`).
7. `ss = X-Wing.Decaps(recipient secret key, ct)`, derive `k` as in 9.2 step 4,
   and decrypt with `aad = A` (`decrypt_failed`).
8. Parse `T`. It MUST be an I-JSON object with exactly the members `id`,
   `content`, `metadata` and `timestamp`, and the rebuilt message (with the
   cleartext `type` and `confidence`) MUST pass Section 4 (`invalid_message`).

A receiver MUST NOT act on a message, or return any of its decrypted fields,
unless steps 1 to 8 all pass. Decapsulation happens only after the signature
and replay checks, so unauthenticated input never reaches the KEM.

Step 6 records the message nonce before decryption. A message whose signature
is valid but which fails to decrypt has still used its nonce; the sender must
send a new message, not retransmit the same bytes.

### 9.4 Suite 0x01 (legacy)

Suite `0x01` is the earlier layout:

```
version 0x08 | type | confidence (2) | suite 0x01 | flags
| key_id (32) | ML-KEM-768 ciphertext (1088) | AES-GCM nonce (12)
| uint32 E | ciphertext (E) | tag (16) | uint16 S | signature (S)
| public key (1312, if flagged)
```

Differences from suite `0x02`: the KEM is ML-KEM-768 alone; the key is
`SHA256(ss || UTF8("vernot-bqe-aes-key"))`; AES-GCM has no AAD; the signature
has no context string; there is no message nonce or `sent_at` in the header.

Suite `0x01` has no AAD, so an attacker can strip its signature, put their own
`key_id` in the header and re-sign it. The recipient then decrypts the original
sender's plaintext and attributes it to the attacker.

Implementations MUST NOT produce suite `0x01`. A receiver MUST reject it with
`legacy_suite` by default. A receiver MAY decode it only in archive mode
(Section 11.4) for messages it stored itself, and then MUST check
`SHA256(pk) == key_id` and the signature before decapsulating.

The suite byte is covered by the signature in both suites, and suite `0x02`
signatures use a context string that suite `0x01` does not, so an attacker
cannot turn a suite `0x02` message into a valid suite `0x01` message.

### 9.5 Suite 0x03 (current)

Suite `0x03` keeps the X-Wing KEM and ML-DSA-44 and adds four things: the
recipient's key ID in the signed header, an HKDF key schedule bound to both
parties, a signed key commitment so the recipient can prove the plaintext to a
third party (Section 15.5), and padding.

```
offset  size   field
0       1      version = 0x08
1       1      type code, in the clear
2       2      confidence, uint16, in the clear
4       1      suite = 0x03
5       1      flags: bit 0 = sender public key appended;
                      bits 1-7 MUST be 0
6       32     sender key_id = SHA256(sender ML-DSA-44 public key)
38      32     recipient key_id = SHA256(recipient X-Wing public key)
70      16     message nonce, 16 random bytes
86      8      sent_at, uint64 milliseconds
94      32     kc, key commitment
126     1120   X-Wing ciphertext
1246    12     AES-GCM nonce
1258    4      E, uint32, AES-GCM ciphertext length without tag
1262    E      AES-GCM ciphertext
1262+E  16     AES-GCM tag
1278+E  2      S = 2420
1280+E  2420   ML-DSA-44 signature
3700+E  1312   sender public key (if flags bit 0)
```

`A = wire[0..1245]`. `E` is a multiple of 256, at least 256 and at most
1,048,576. The total length is exact, as in suite `0x02`.

Sending:

1. Check the message against Section 4 and build `T` as in Section 9.2.
2. `(ct, ss) = X-Wing.Encaps(recipient X-Wing public key)`.
3. `k = HKDF-SHA256(salt = empty, IKM = ss, info, L = 32)` [RFC5869] with
   `info = UTF8("vernot-bqe-v3") || 0x03 || sender key_id || recipient key_id || message nonce`.
4. `kc = SHA256(UTF8("vernot-bqe-v3-commit") || 0x00 || k)`.
5. `Pt = uint32(len(T)) || T || zero bytes`, padded to the next multiple of 256.
6. `(C, tag) = AES-256-GCM.Encrypt(k, n, aad = A, Pt)` with a fresh 12-byte `n`.
7. `U = A || n || uint32(len(C)) || C || tag`;
   `sig = ML-DSA-44.Sign(sk, U, ctx = UTF8("vernot-bqe-v3"))`.
8. `wire = U || uint16(2420) || sig || pk` (or without `pk`).

Receiving, stopping at the first failure:

1. Check `wire[0] == 0x08`, the suite byte, and that flag bits 1-7 are 0
   (`invalid_message`).
2. Check framing in this order, stopping at the first failure: wire under 6
   bytes (`truncated`); flag bits 1-7 (`invalid_message`); wire shorter than
   the fixed part up to and including `S` with `E` = 0, 1,280 bytes
   (`truncated`); `E` not a multiple of 256 or outside the bounds above
   (`invalid_message`); wire too short to hold `S` (`truncated`); `S` other
   than 2420 (`invalid_message`); wire shorter than its declared lengths
   (`truncated`); wire longer (`invalid_message`). `vernot-gaps.json`
   (`bqe_framing_precedence`) has the cases.
3. Resolve the sender key and check `key_id`, a carried key (as in Section 9.3
   step 3) and its status (Section 12).
4. Verify `sig` over `U` with context `vernot-bqe-v3` (`bad_signature`).
5. Check the type code (`unknown_type`) and confidence (`invalid_message`).
6. Check that the recipient key ID is one of the receiver's own X-Wing keys
   (`recipient_mismatch`). Nothing is recorded in the replay store yet.
7. Apply Section 11 with the message nonce and `sent_at`.
8. Decapsulate, derive `k`, check `kc` (`decrypt_failed`), decrypt, check the
   length prefix and that every padding byte is zero (`decrypt_failed`). A
   receiver does not check that the padding is minimal: any `E` within the
   bounds whose padding is all zero is accepted.
9. Parse `T` and check it as in Section 9.3 step 8 (`invalid_message`).
10. Check the inner timestamp against `sent_at`, below (`invalid_message`).

Inner timestamp. In suites `0x02` and `0x03` the encrypted `timestamp` is when
the message was written and `sent_at` is when it was sent. Freshness and replay
use `sent_at` only. A receiver MUST reject a message unless
`sent_at - 24 hours <= timestamp <= sent_at + 30 seconds` (`invalid_message`),
so an application that reads `timestamp` cannot be shown a time the signed
header contradicts. A sender with a message written more than 24 hours earlier
MUST write it again with a current `timestamp`.

### 9.6 What the BQE signature covers

In suites `0x02` and `0x03` the signature covers `U`, every byte before the
signature length. `A` is also the AES-GCM additional data, so the header
fields are bound twice. Nothing in the clear is outside the signature except
the signature length `S` (fixed at 2420) and the carried public key, which is
bound through `key_id` (Section 15.4).

| Field | In the clear | Suite `0x02` | Suite `0x03` |
| --- | --- | --- | --- |
| version byte `0x08` | yes | signed, AAD | signed, AAD |
| type code | yes | signed, AAD | signed, AAD |
| confidence | yes | signed, AAD | signed, AAD |
| suite byte | yes | signed, AAD | signed, AAD |
| flags | yes | signed, AAD | signed, AAD |
| sender `key_id` | yes | signed, AAD | signed, AAD |
| recipient key ID | yes | not present | signed, AAD |
| message nonce, `sent_at` | yes | signed, AAD | signed, AAD |
| key commitment `kc` | yes | not present | signed, AAD |
| X-Wing ciphertext | yes | signed, AAD | signed, AAD |
| AES-GCM nonce | yes | signed | signed |
| `E`, the ciphertext size (padded in `0x03`) | yes | signed | signed |
| ciphertext and tag | yes, opaque | signed | signed |
| `T`, its length prefix and padding | no, encrypted | `T` only | inside the ciphertext |

So an observer learns the type, confidence, the key IDs, the send time and the
size (rounded up to 256 bytes in suite `0x03`), and can change none of them
without the signature failing.

A third party that checks a BQE signature without decrypting (an attestation
service, Section 10.4, or a disclosure check, Section 15.5) MUST apply the rule
of Section 15.4: a carried sender key, when present, MUST equal the resolved
key (`key_mismatch`).

### 9.7 Suite 0x04: pre-hashed signature (optional)

Suite `0x04` is suite `0x03` with these changes only, for the same reason as
NQ version 3 and with the same limits (Section 8.4).

- `wire[4] = 0x04`.
- `info = UTF8("vernot-bqe-v4") || 0x04 || sender key_id || recipient key_id || message nonce`.
- `kc = SHA256(UTF8("vernot-bqe-v4-commit") || 0x00 || k)`.
- `sig = HashML-DSA-44.Sign(sk, U, ctx = UTF8("vernot-bqe-v4"), PH = SHA-256)`.

Layout, padding, receiving steps, freshness, the inner timestamp rule and
Section 9.6 coverage are as in suite `0x03`, with the `formats` check of
Section 13 step 4.3 after step 3, and step 4 verifying in HashML-DSA-44 mode. The suite byte is signed, so a path attacker cannot turn
`0x04` into `0x03` or back, and the downgrade and use rules of Section 8.4
apply, with `BQE4` in the signer's `formats` and `4` in the recipient X-Wing
key's `suites`. Suite `0x03` stays the default.

### 9.8 Suite 0x05: hybrid signature (optional)

Suite `0x05` is suite `0x03` signed with the composite ML-DSA-44 + Ed25519
signature of Section 8.5, so an encrypted message is hybrid for both
confidentiality (X-Wing) and authenticity. Changes from suite `0x03`:

- `wire[4] = 0x05`.
- Sender `key_id` = SHA256(sender composite public key).
- `info = UTF8("vernot-bqe-v5") || 0x05 || sender key_id || recipient key_id || message nonce`.
- `kc = SHA256(UTF8("vernot-bqe-v5-commit") || 0x00 || k)`.
- `sig = Composite-ML-DSA.Sign(sk, U, ctx = UTF8("vernot-bqe-v5"))`, 2,484 bytes.
- `S = 2484`, so the signature is at `1280+E` and an appended public key, if
  flags bit 0 is set, is the 1,344-byte composite key at `3764+E`.

Layout, padding, receiving steps, freshness, the inner timestamp rule, Section
9.6 coverage and the third-party disclosure check are as in suite `0x03`, with
the composite verification of Section 8.5 at step 4. The signer's record MUST
have `algorithm` `MLDSA44-Ed25519` (`key_mismatch`) and list `BQE5` in
`formats` (`format_not_allowed`). A composite key MUST NOT sign suites `0x02` to
`0x04`, and an ML-DSA-44 key MUST NOT sign suite `0x05`. A sender with a
composite key uses suite `0x05` only when the recipient X-Wing key lists `5` in
its `suites`; otherwise it does not encrypt to that recipient with that key.
The suite byte and context are signed, so a path attacker cannot relabel
`0x05` as `0x03`; a relabelled wire also has the wrong signature length.

## 10. Validation before signing

A signature proves who signed a message and that it has not changed. VERNOT
also expects a signer to check what it signs. This section is signer policy:
a verifier cannot observe it from the message alone (Section 10.3). The
optional attestation of Section 10.4 makes it observable.

A conforming signer MUST check a message against Section 4 before signing it,
and SHOULD run a validation profile as well.

### 10.1 Validation profile

A validation profile is a named, versioned list of checks. Each check returns
pass or fail. The base profile `vernot-base-1` names these checks:

| Check | Fails when |
| --- | --- |
| `schema` | The message breaks any rule in Section 4. |
| `confidence_floor` | `confidence` is below the signer's configured floor for this message type. |
| `danger_terms` | `content` contains a term from the signer's configured danger list (for example "guaranteed", "risk-free"). |
| `reasoning_leak` | `content` contains model reasoning markers or system prompt text. |
| `prompt_injection` | `content` contains known instruction-override patterns. |
| `fabricated_reference` | `content` cites a URL or source the signer cannot resolve. |
| `numeric_consistency` | A number in `content` contradicts the same field in `metadata`. |

Only `schema` is fully defined by this document. The term lists, patterns and
thresholds of the other checks are signer policy. A signer SHOULD publish the
name and version of the profile it uses in its registry entry (Section 12.2).

### 10.2 On failure

When a message fails, the signer MUST NOT sign it. It MAY instead send a
`fallback_response` message that says a human will follow up, without the
failed content.

### 10.3 What a verifier learns

Without an attestation, a verifier learns only that a signer whose key is in
good standing chose to sign the message. Whether any check ran is the signer's
own claim.

### 10.4 Attestation and receipt log (draft)

An attestation service verifies a signed message, runs a named rule set, and
signs a statement with its own ML-DSA key:

```
attestation = {
  "v": 1,
  "attester_key_id": hex(SHA256(attester ML-DSA-44 public key)),
  "message_sha256": hex(SHA256(wire)),
  "message_format": "NQ" | "NQ2" | "NQ3" | "NQ4" | "NQ5" | "NQ6" |
                    "BQE" | "NB" | "NS",
  "signer_key_id": hex(key_id),
  "recipient_key_id": hex(...) or null,
  "rule_set": "<name>@<version>",
  "results": { "<check>": "pass" | "fail", ... },
  "attested_at": "<Section 4 timestamp, attestation service clock>",
  "log_id": "<hex SHA256 of the log's public key>",
  "log_index": <integer>
}
signature = ML-DSA-44.Sign(attester_sk, UTF8(JCS(attestation)),
                           ctx = UTF8("vernot-attest-v1"))
carried as { "attestation": attestation,
             "signature": base64url(signature) }
```

All members are required except `ext`. `ext` is optional; when present it is
a non-empty object of at most 32 members and at most 4,096 bytes as JCS, each
name matching `[a-z][a-z0-9_.]{0,63}` and each value a string, finite number,
boolean or null, and it is signed with the rest of the
statement. Its members are defined by later versions or registered rule sets
(Section 18.3); a verifier MUST ignore members it does not know and MUST reject
any other member not listed above.

An attester that enforces an account's stamp rules (a signer allowlist, a recipient
allowlist, allowed formats, a size limit, allowed hours) MAY sign these members (Section
12.2.1 defines three more, for key custody):

| Member | Value |
| --- | --- |
| `vernot.policy_sha256` | Lower-case hex SHA-256 of the UTF-8 JCS form of `{"v":1,"rules":R}`, where R holds the set rules, omits unset ones and lists every array sorted. |
| `vernot.policy_v` | The number 1, the version of that form. |

They say which rules the attester states it applied to this stamp. A reader who holds
the rules MAY check the hash and re-run the rules that need only the wire and
`attested_at` (a clock rule is judged at `attested_at`, allowing the attester clock skew);
a rate rule cannot be re-run from a receipt. The hash covers the rules, not what the
stamped message means. A receipt without the members says nothing about rules. A log
that asked its attester for these members MUST refuse an attestation that carries
others, or none. `recipient_key_id` is the NQ version 2 or 3 `to` or
the BQE suite `0x03` or `0x04` recipient key ID, and null for formats without
one. A log that attests signed formats MUST accept NQ version 3 and suite
`0x04` from a key whose record lists them (Section 8.4), and check them with
the same `formats` rule as any verifier. The
attester key is an ordinary registry record (Section 12.2) with `algorithm`
`ML-DSA-44`; a verifier resolves `attester_key_id` through the same resolver
and status checks as any signing key. A verifier checks, in order: the
attester key status at `attested_at` (not at the time of checking, so a later
revocation does not undo an earlier attestation, Section 11.4), the signature,
that `message_sha256` is the hash of the wire it holds, that the format, signer
and recipient match that wire, and the log inclusion proof for `log_index`
under a signed checkpoint from a log it trusts. `attested_at` MUST NOT be later
than that checkpoint's time, and the earliest checkpoint that includes the leaf
MUST NOT be more than the log's maximum merge delay (MMD) after `attested_at`;
otherwise the verifier rejects the receipt with `bad_timestamp`. The MMD is at most 24 hours. Since
one operator may hold both the attester and the log keys, archive and key-status
decisions (Sections 11.4, 12.4) MUST use the time of the earliest checkpoint
that includes the leaf as the trusted time, not `attested_at`. An attester key
MUST NOT also sign messages.

Batched form. An attester MAY sign many attestations with one signature.
It takes up to 4,096 attestations with consecutive `log_index` values, all
for the same log, builds an [RFC9162] Merkle tree over them in log order
(leaf `UTF8(JCS(attestation))`, hashed as below), and signs one statement:

```
statement = {
  "v": 1,
  "type": "vernot-attest-batch",
  "attester_key_id": <as in each attestation>,
  "log_id": <as in each attestation>,
  "first_index": <log_index of the first attestation>,
  "size": <number of attestations>,
  "root": base64url(Merkle root)
}
signature = ML-DSA-44.Sign(attester_sk, UTF8(JCS(statement)),
                           ctx = UTF8("vernot-attest-batch-v1"))
carried as { "attestation": attestation,
             "batch": { "first_index", "size", "root",
                        "path": [base64url(hash), ...],
                        "signature": base64url(signature) } }
```

A signed attestation carries exactly one of `signature` and `batch`. A
verifier of the batched form checks that `0 <= log_index - first_index <
size <= 4096`, that `path` is the [RFC9162] inclusion proof of the
attestation at position `log_index - first_index` under `root`, and that
`signature` verifies over the statement rebuilt from the attestation's own
`attester_key_id` and `log_id` and the carried `first_index`, `size` and
`root`. Every other check is the same as for the single form. All
attestations in a batch carry the same `attested_at`. The log checks every
item of a batch as it checks a single attestation, and refuses the whole
batch if the batch signature does not verify.

Receipts after revocation. Once the attester key or the log key is revoked, a
verifier MUST NOT rely on the log's own signed time. Let the cutoff be the
earliest `compromised_since` or `revoked_at` of the two keys. It accepts a
receipt only with one of:

1. an inclusion proof under a checkpoint it pinned earlier (or got from a
   monitor) dated before the cutoff; or
2. a public timestamp anchor (Section 10.5), valid under the verifier's own TSA
   pins, whose earliest accepted TSA `genTime` is before the cutoff, over a
   checkpoint verified under the log's key that holds the receipt's leaf
   (directly, or through a consistency proof from the receipt's tree), and
   that meets the dating rules of Section 10.5.

The anchor's time comes from at least two independent TSAs, not from the
operator's keys, so it shows the leaf existed before the keys could be
misused. A verifier MUST NOT accept the log's checkpoint time, `attested_at`,
or an anchor dated at or after the cutoff for this. It refuses any checkpoint
dated at or after the log key's revocation. Operators SHOULD set
`compromised_since` conservatively: an anchor is only as good as that time. A receipt attested at or after the signer
key's `compromised_since` (Section 12.4) proves nothing about that message.

Custody. The attester and the log MUST hold separate keys, and SHOULD run as
separate services so that neither key can be used through the other (the
reference runs them as separate workers). The log MUST NOT trust the
attester's checks: before it appends a leaf it resolves the signer key
itself, re-verifies the wire signature, applies the rule set below, and
refuses an `attested_at` more than 60 seconds from its own clock. A receipt
verifier MUST check the signer key too (resolved through its own resolver,
judged at the trusted time); the reference `verifyReceipt` returns
`signer_unchecked` unless it is given a resolver or the caller explicitly
opts out, and then reports that the signer key was not checked. The signer
key's `algorithm` MUST fit `message_format` as in Section 13 step 4.2: NQ4
and BQE suite `0x05` need `MLDSA44-Ed25519`, NQ5 `ML-DSA-65`, NQ6
`ML-DSA-87`, and the other formats `ML-DSA-44` (`signer_key_unknown`
otherwise). So a batch or stream signed with a composite key, and NQ version 7,
cannot be attested in this draft. The attester and log keys stay ML-DSA-44.

Base rule set. `vernot-core@1` has two checks: `signature` (the wire verifies,
Section 13, without decryption) and `key_status` (the signer key is active at
`attested_at`). A log MUST refuse, not log, a message that fails either; other
rule sets MAY log a `fail` result.

Log. The log is a Merkle tree with the hashing of [RFC9162] (leaf hash
`SHA256(0x00 || leaf)`, node hash `SHA256(0x01 || left || right)`). Each leaf is
`UTF8(JCS({"attestation": attestation, "signature": signature}))`, or
`UTF8(JCS({"attestation": attestation, "batch": batch}))` for the batched
form. Inclusion
and consistency proofs are those of [RFC9162].

Checkpoint. The log signs checkpoints in the C2SP checkpoint and signed-note
layout [C2SP]: the origin line, the tree size in decimal, the base64 root hash,
then an extension line `vernot-time <Section 4 timestamp>`, each ending in a
newline. The origin is one token with no white space. The signature is ML-DSA-44 over that text with context
`UTF8("vernot-checkpoint-v1")`. In the signature line, the key hash is the first
4 bytes of `log_id`. The origin names one log and
MUST NOT change during its life; the reference log uses `vernot.dev/receipts`.

Retention. A log operator MUST keep every leaf, checkpoint and proof it has
served for at least 7 years from `attested_at`. Leaves hold hashes, key IDs,
results and times, never message text.

Repeated requests. A log MAY return the original receipt for byte-identical
requests from the same account, unbilled. A re-signed message is a new
request: ML-DSA signing is hedged, so the same content signed again gives
different bytes and a new receipt.

Hash algorithms. The hash functions are fixed per version byte (NQ version 2
or 3, the `0xB1` request) and by the attestation's `"v": 1`; there is no
algorithm field, and `message_sha256` is SHA-256 by name. Moving to SHA-384 or
another hash means a new wire version and a new attestation version, as
Certificate Transparency does, never a field that a verifier must trust.

`JCS` is the JSON Canonicalization Scheme [RFC8785]. The service appends each
attestation to an append-only transparency log with signed checkpoints, so a
receipt cannot be backdated by more than the MMD. A third party can then check that a
message passed a named rule set at a time not chosen by the signer. The
service stores the message hash, key ID, results and time, not the message
text.

#### 10.4.1 Blind attestation (draft)

A sender can have a message attested without sending it. Blind attestation
applies to NQ version 2 and NQ version 3 only. The sender computes the ML-DSA
message representative `mu` of FIPS 204 for the wire's signed part and sends:

```
signed  = wire without its last 2,420 bytes (the signature)
NQ v2:  M' = 0x00 || len(ctx) || ctx || signed,       ctx = "vernot-nq-v2"
NQ v3:  M' = 0x01 || len(ctx) || ctx || OID(SHA-256) || SHA256(signed),
                                                       ctx = "vernot-nq-v3"
mu      = SHAKE256(SHAKE256(pk, 64) || M', 64)
request = 0xB1 || version (0x11 | 0x12) || key_id (32) || mu (64)
          || signature (2420)                          = 2,518 bytes
```

`pk` is the signer's public key and `key_id` is `SHA256(pk)`, as in the wire.
The leading `0xB1` is not a wire version, so a log tells a blind request from a
wire by its first byte. Because ML-DSA verification uses only `mu`, the
attester verifies the signature over `mu` with the registered key.

The attestation has the same members as in Section 10.4, with these values:

- `message_sha256` is `hex(SHA256(mu))`, not the hash of the wire.
- `message_format` is `NQ2` or `NQ3`, from the request's version byte.
- `recipient_key_id` is null.
- `rule_set` is `vernot-blind@1`, with the two checks of `vernot-core@1`:
  `signature` (the key signed `mu`) and `key_status`.

The log MUST refuse a blind request whose signature fails, whose key is
unknown, not active, or not allowed the format (Section 12.2 `formats`;
NQ version 3 must be listed). It MUST NOT apply content rules.

What the attester checks. The named key signed `mu`, that key was registered
and active at `attested_at`, and the format is allowed for it. `mu` is a
collision-resistant digest of the key and the signed bytes, so the receipt
binds exactly one message.

What it does not check. The attester sees no type, content, timestamp,
message ID or recipient, so it cannot check freshness or replay (Section 11),
the recipient binding, or any content rule. It also cannot tell an NQ wire's
signing context from another context the same key signs. The receipt proves
who signed which bytes and that they were logged no later than the log's
time; the verifier, who holds the wire, checks everything else.

This is not a blind signature: the log sees `mu` and can link it to the
receipt it issued.

What the digest covers. `message_sha256` is SHA-256 of the 64 raw bytes of
`mu`, with no prefix and no encoding, written as 64 lower-case hex characters.
`mu` is SHAKE256 of the 64-byte hash of the signer's public key followed by
`M'`, as above. So the digest commits to the signer's public key, the context
string (`vernot-nq-v2` or `vernot-nq-v3`), and the signed part of the wire: all
of it for NQ version 2, and its SHA-256 for NQ version 3. It does not cover
the 2,420 signature bytes, so two different signatures over one message give
the same digest.

Key identifier. `signer_key_id` is a required member of every attestation,
signed by the attester. In a blind attestation it is the request's `key_id`,
and the log MUST check that it is `SHA256` of the registered public key it used
to check the signature over `mu` before it signs. Since `mu` already binds the
public key, a verifier that recomputes `mu` from the wire and the resolved key
gets `signer_key_id` and `message_sha256` from the same inputs, and checks that
both match (Section 10.4).

Two results. A blind receipt supports two separate statements, and a relying
party SHOULD report them separately. Inclusion: the attester signed this
statement, the key was active at `attested_at`, and the leaf is under a
checkpoint of a log it trusts. Message validity: the original message signature
verifies, which needs the wire (or the blind request) and the signer's key.
Without the wire a verifier can report inclusion only.

Unguessable `mu`. `mu` is guessable when the message is: anyone holding a
blind request, the log included, can confirm a guessed message by recomputing
`mu` from the signer's public key. A signer that stamps blind MUST use a
message ID with at least 96 bits drawn from a CSPRNG (the SDKs use 128).
Counter IDs, derived IDs and the 7-byte compact form (Section 7.2) MUST NOT be
stamped blind. The requirement is CSPRNG entropy, not byte length: a long ID
built from a counter or a clock does not meet it. Clients SHOULD refuse to
build a blind request for a compact ID with `blind_low_entropy_id`.

Keeping the wire. A blind receipt proves nothing without the wire it was made
for. A sender SHOULD keep the wire (and, for redactable trails, the values and
salts) as long as it keeps the receipt.

Verifying. A verifier holding the wire resolves the signer key (a resolver is
required, since `mu` binds the public key), recomputes the request from the
wire, and checks that `hex(SHA256(mu))` equals `message_sha256`, that the
format and signer match, and then the attester signature, log inclusion and
checkpoint as in Section 10.4. A verifier holding only the request checks the
same against the request. A blind request never satisfies a receipt whose
`rule_set` is not `vernot-blind@1`, and a full receipt is never accepted for a
blind request.

Account policy. A hosted log MAY let an account choose `blind_only`, `any`
or `full_only`. A log that offers the choice SHOULD default to `blind_only`, so
an account sends no message content until its owner opts in, and clients SHOULD
send blind requests unless told otherwise. Under `blind_only` the log refuses a full wire
with `blind_required`; under `full_only` it refuses a blind request with
`full_required`. Either refusal happens before anything is logged or counted.
Test vectors are in `test-vectors/vernot-blind.json`; negative cases for blind
requests, salted value digests and receipt key rotation are in
`test-vectors/vernot-blind-negative.json`.

#### 10.4.2 Receipt header for HTTP (draft)

An HTTP request or response that carries one or more VERNOT wires MAY point to
their receipts with the `Vernot-Receipt` header, an [RFC9651] List of Strings,
one item per wire:

```
Vernot-Receipt: "<hex SHA-256 of the wire>";log="<log_id>";index=<log_index>
```

- The String is the lowercase hex SHA-256 of the wire bytes, so a receiver can
  match the item to a wire it holds. For a blind stamp it is still the hash of
  the wire, not of `mu`.
- `log` (String) is the attestation's `log_id`, lowercase hex.
- `index` (Integer, 0 or more) is the attestation's `log_index`.
- `blind` (Boolean) is present and true when the stamp was a blind request
  (10.4.1); the attestation then holds `hex(SHA256(mu))`.

A sender MUST NOT send more than 16 items or a value longer than 4,096 bytes,
and MUST NOT send an item before it holds the receipt. A sender whose stamping
is still in flight MAY send `Vernot-Stamp: pending` instead (and
`Vernot-Stamp: stamped` beside `Vernot-Receipt`). A receiver MUST refuse a
malformed value as a whole and MUST ignore parameters it does not know.

The header is not signed and is a pointer, not evidence. A receiver that wants
the receipt fetches it by `index` from the log named by `log` (a hosted log
serves it to the signer's and the recipient's key owners, Section 12.2), and
then verifies it under Section 10.4 against the wire it holds. A missing,
stripped or wrong header changes nothing a verifier decides; it only saves a
lookup. Intermediaries MAY drop it.

#### 10.4.3 Relationship to SCITT (draft, informative)

In the SCITT architecture [RFC9943], Issuers sign Statements, a Transparency
Service registers them, and Receipts prove registration. A VERNOT attestation (10.4) has
the same shape and could be carried as a SCITT Signed Statement. This section
is a sketch for discussion. No reference implementation produces or accepts
SCITT messages, and nothing in this draft depends on it.

| SCITT | VERNOT |
|---|---|
| Issuer | the attester, `attester_key_id` |
| Statement payload | the attestation, `UTF8(JCS(attestation))` |
| Subject | `message_sha256` (blind: SHA-256 of `mu`) |
| Transparency Service | the receipt log, `log_id` |
| Receipt | the inclusion proof for `log_index` under a signed checkpoint |

Known differences:

- A SCITT Signed Statement is a COSE_Sign1 whose protected header carries an
  issuer (`iss`) and a subject (`sub`). VERNOT signs the JCS form of the
  attestation with ML-DSA-44 and `ctx = "vernot-attest-v1"`. A SCITT form needs
  its own signature, because the signed bytes differ and [JOSE-MLDSA] requires
  an empty context.
- A COSE Receipt [RFC9942] signs a Merkle tree root. A VERNOT checkpoint is a
  C2SP signed note that signs the origin, the tree size, the root and a time.
  The tree hash is the same in both: the `RFC9162_SHA256` structure of [RFC9942]
  is the [RFC9162] tree that Section 10.4 uses. The leaves would differ: a SCITT
  service logs the Signed Statement itself.
- In blind mode the Subject is a digest of `mu`, so only a party holding the
  message can link it to the Statement, which does not carry the message.
- A SCITT Receipt would show inclusion of the Statement only, as in "Two
  results" in Section 10.4.1.

Whether to define a COSE form is open.

#### 10.4.4 Attesting one message of a batch or stream (draft)

A receipt covers one message. A batch message (NB, Section 8.6) is already a
single wire: its header, inclusion path, batch signature and body stand alone, so
it is attested as any wire. A stream frame (NS, Section 8.7) is not: it has no
signature of its own, only the hash chain that a later checkpoint signs. To attest
one frame, the sender builds a stream stamp wire:

```
[0x15][0x04]
[checkpoint record]            128 bytes + signature (ML-DSA-44: 2,420), as in 8.7
[u32 j]                        index of the frame, 1 <= j <= J
[32 bytes c(j-1)]              chain value before the frame
[u32 len][P]                   the frame body, first byte 0x15
[32 bytes sha256(P_i)]         for each later frame i = j+1 .. J
```

J is the checkpoint's frame count. J - j MUST NOT exceed 256 (the pending limit
of 8.7). A frame is covered by the first checkpoint at or after it.

An attester checks, in order: the key (ML-DSA-44 only) lists `NS` in `formats`
(`format_not_allowed`); `sha256(public key)` equals the checkpoint's key ID
(`key_mismatch`); the checkpoint signature verifies under context
`vernot-ns-v1` (`bad_signature`); the chain computed from c(j-1),
`c_j = SHA-256(c_{j-1} || u32(j) || SHA-256(P))`, then forward through the later
hashes with `c_i = SHA-256(c_{i-1} || u32(i) || h_i)`, equals the chain value in
the checkpoint (`bad_signature`); `P` decodes as a VERNOT-N body and its type is
not an action type (`format_not_allowed`); and its timestamp is not earlier than
`started_at` minus 30 seconds (`invalid_message`). Any change to the frame, its
index, the frames after it, or the checkpoint fails the chain or the signature.

The attestation's `message_format` is `NS` (or `NB` for a batch message), its
`message_sha256` is the SHA-256 of the whole wire, `signer_key_id` is the
checkpoint's (or batch's) key ID and `recipient_key_id` its `to`. Like any
attestation it records history, not permission to act: it does not run the replay
checks of Section 11 or the stream state of 8.7. A key signs NB or NS only if its
`formats` lists it (Section 12).

Test vectors: `test-vectors/vernot-stream-stamp.json`.

### 10.5 Public timestamp anchors (draft)

Every hour the service builds an anchor statement:

```
statement = {
  "type": "vernot-anchor-v1",
  "checkpoints": [ <signed checkpoint note of each log> ]
}
digest = SHA256(JCS(statement))
```

`checkpoints` holds the current signed checkpoint of the receipt log (10.4)
and of the revocation feed (12.4), at most 8 in all. The service stamps
`digest` with at least two RFC 3161 [RFC3161] time stamping authorities (TSAs)
and with OpenTimestamps calendars [OTS]. Each request carries a SHA-256
`messageImprint`, an 8 byte nonce and `certReq` true.

A verifier accepts a TSA token only if all hold:

1. The `messageImprint` equals `digest` and the nonce equals the one recorded.
2. The signer certificate carries the timeStamping extended key usage
   (1.3.6.1.5.5.7.3.8) and is valid at `genTime`.
3. The SHA-256 of the signer's SubjectPublicKeyInfo, or of the issuing CA's
   SubjectPublicKeyInfo in the token that signed it, matches a pin.

An anchor is valid with two accepted tokens under distinct pins. A verifier
MUST NOT throw on a malformed anchor; it reports it invalid. It MUST bound
input sizes (reference: 64 KiB per token, 16 KiB per OpenTimestamps proof,
4 tokens per anchor). The initial pins, read from the live services on
4 December 2026, are the SPKI SHA-256 of:

| TSA | Pinned key | SHA-256 of SPKI |
|---|---|---|
| FreeTSA | root CA | `52c54ba340885605314daa1857c8763b94087d05c636092938d4e2d1818e99b5` |
| DigiCert | Trusted G4 TimeStamping RSA4096 SHA256 2025 CA1 | `6806f8c7f9c356a294a28796c4db6425d132ca877bf4fded0c2bb00e38807c28` |
| Sectigo (spare) | Public Time Stamping CA R41 | `c42aa59c36d8b8f98a47939a22330ac964101cab91a2566c32d06a8214ce4465` |

An operator adds a TSA's new CA pin before that TSA rotates to it.

Anchor records are public at `GET /api/vernot/anchors`, newest first, with
`limit` from 1 to 48 (default 24) and `before=<id>` for paging. Consistency
proofs for the revocation feed are public at
`GET /api/vernot/revocations/consistency?from=<size>&to=<size>`.

Dating a receipt. Without an anchor, `attested_at` and the checkpoint time
both rest on keys the log operator holds: an operator holding both keys can
date a new receipt in the past (10.4 bounds the gap between them, not their
distance from real time). A verifier that needs the time to hold against the
operator MUST require an anchor. It accepts the receipt only if: the anchor is
valid as above; one of its checkpoints, verified under the log's key, holds
the receipt's leaf (an RFC 9162 inclusion proof under that checkpoint); the
anchor's earliest accepted TSA `genTime` is not before `attested_at`; and that
`genTime` is at most the MMD plus 2 hours after `attested_at`. The `genTime`
is then the receipt's outside time. The reference `verifyReceipt` does this
with `anchor` and `requireAnchor`, and refuses with `unanchored`,
`anchor_<reason>`, `anchor_no_checkpoint`, `anchor_bad_inclusion`,
`anchor_before_attestation` or `anchor_too_late`.

A client SHOULD check its feed checkpoint against an anchor no more than
2 hours old. The anchored checkpoint MUST be a prefix of the client's own,
shown by a consistency proof [RFC9162]. Two signed checkpoints for one log in
one statement that disagree, or a failed consistency proof, are evidence of a
fork: two checkpoints signed by the log key, one of them dated by outside
TSAs. A client reports it and treats the log as untrusted.

Public log. The service also signs `JCS(statement)` with a dedicated ECDSA
P-256 anchor key, used for nothing else, and posts it to the Sigstore Rekor
log [REKOR] at `https://rekor.sigstore.dev` as a `hashedrekord` v0.0.1 entry
whose hash is `digest`. The anchor record carries the entry: `uuid`, `body`,
`integratedTime`, `logID`, `logIndex` and `signedEntryTimestamp`. The anchor
key's SubjectPublicKeyInfo is pinned here and in the SDK (ECDSA P-256 SPKI,
base64, one string wrapped here for width):

```
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEzMfTycboen8APInBFwXX6/TNsD3OdcUd
+CfWBHgu5Fqo9A+IgedEX1zRbc/Is/OyMvnrDRFHmZHFshyIX/M9hA==
```

The Rekor log key is pinned as (ECDSA P-256 SPKI, base64, one
string wrapped here for width):

```
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbm
LSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==
```

A client that pins the anchor key MUST:

1. Verify `signedEntryTimestamp` under the Rekor key. It is an ECDSA
   signature over `JCS({body, integratedTime, logID, logIndex})`.
2. Check that the last 64 hex characters of `uuid` equal
   `SHA256(0x00 || base64decode(body))` (an optional 16 hex character tree ID may precede
   them).
3. Check that `body` names the anchor key and `digest`, and that its signature
   verifies over `JCS(statement)`.
4. List every Rekor entry for the anchor key. A partial listing is a failure.
5. Fail if any entry under the key does not verify, or if Rekor holds an
   anchor the operator does not publish.
6. Order the published anchors of each log by `integratedTime`, then
   `logIndex`. Sizes MUST NOT
   go down, equal sizes MUST have equal roots, and each step up MUST have a
   valid consistency proof.

#### 10.5.1 Witness cosignatures (draft)

Anchors date a checkpoint to the hour but cannot catch two forks made within
the same hour. A receipt log MAY send each checkpoint to outside witnesses
under C2SP tlog-witness (`add-checkpoint`, with a consistency proof from the
witness's last size) [C2SP] and append the cosignatures it gets back, as
extra note signature lines, to the checkpoint it anchors.

C2SP defines no note key type for a log's own ML-DSA signature (its type 0x06 is
for witness cosignatures), so the log sends witnesses a note
holding only origin, size and root, signed by a separate Ed25519 key that
the operator publishes as a C2SP verifier key. That key lets witnesses track
the log; a verifier still requires the log's ML-DSA signature (Section 10.4).

A verifier that requires witnesses counts a cosignature from a configured
witness only if all hold:

1. The line names the witness and carries its C2SP key ID; the base64 is
   canonical.
2. It is type 0x04 (Ed25519, over `cosignature/v1`, `time`, and the body with
   or without extension lines) or 0x06 (ML-DSA-44 over the `subtree/v1`
   message with start 0 and end equal to the checkpoint size), and verifies.
3. Its timestamp is not 0 and is at most 5 minutes in the future.

Cosignatures are extra evidence only (Section 15.8). They never stand in for
the log's ML-DSA signature: a checkpoint without a valid ML-DSA log line is
invalid whatever cosignatures it carries, and an Ed25519 (0x04) cosignature
adds no post-quantum assurance.

At most one cosignature counts per witness, and two configured witnesses
MUST NOT share a key. A log keeps at most one line per witness, reads at most
64 KiB and 16 lines of a witness reply, and never lets a witness failure stop
an anchor. A plain C2SP verifier sees only the 0x06 lines as valid on the
full note, since 0x04 lines sign the body without `vernot-time`.

Witness behaviour. A cosignature only helps if the witness refuses a second
view. A witness that a log or a verifier relies on MUST, once it has cosigned a
checkpoint for an origin at a tree size, refuse to cosign any other checkpoint
for the same origin, key history, tree construction and size with a different
root, and MUST keep the two conflicting signed checkpoints as evidence. It MUST
keep this state across a restart and a restore from backup; a witness that
loses its state is a new witness with a new key. A checkpoint smaller than the
witness's last size is refused as well (C2SP tlog-witness requires a
consistency proof from the last size).

Restart test. Configure one independent witness and have it cosign a
checkpoint. Restart it. Present a second checkpoint for the same origin and
size with a different root, signed by the log's Ed25519 witness key. The
witness passes if it refuses to cosign and holds both checkpoints afterwards.
Repeat after restoring the witness from its last backup. The reference
witness passes this in its own tests; it has not been run against a witness
that somebody else operates (Section 17.3).

Deployment. Since 26 December 2026 seven witnesses run by other parties cosign
the reference receipt log's hourly checkpoint; two of them began on 24 December.
All seven come from a staging list, and one is its operator's test witness,
whose state may be rolled back. Six sign with Ed25519 and one with ML-DSA-44.
So they are early evidence of outside checking. They are not a quorum to rely
on, and only the ML-DSA-44 cosignature adds post-quantum assurance.

A verifier that requires a witness. If a verifier is configured to require a
cosignature from a named witness and the checkpoint it receives has none that
meets the rules above, the verifier MUST treat the checkpoint as failing its
policy. It MUST NOT fall back to the log's signature alone, and it SHOULD keep
the checkpoint it was shown, with the time and where it came from, so it can be
given to a monitor. A verifier that does not require a witness gets no
protection from one.

## 11. Freshness and replay protection

A verifier that accepts VERNOT-NQ or VERNOT-BQE messages from other parties
MUST apply this section.

### 11.1 Inputs

| Encoding | Sender | Message identifier | Time |
| --- | --- | --- | --- |
| VERNOT-NQ versions 1 to 7, and SJ1 | `key_id` | decoded `id` (SJ1: `message.id`) | decoded `timestamp` (SJ1: `message.timestamp`) |
| Batch message (`NB`, Section 8.6) | `key_id` | decoded `id` | decoded `timestamp` |
| Stream (`NS`, Section 8.7), once at its opening checkpoint | `key_id` | `hex(stream_id)` | `started_at` |
| VERNOT-BQE suites `0x02` to `0x05` | `key_id` | `hex(message nonce)` | `sent_at` |

All come from signed bytes, so they cannot be changed without breaking the
signature. The seen-set has separate namespaces for NQ, SJ1 and batch
identifiers (`nq`), BQE nonces (`bqe`) and stream identifiers (`ns`). Suite `0x01` is decoded only in archive mode
(Section 9.4), which keeps no seen-set (Section 11.4).

### 11.2 Rules

With `now` the verifier's clock, `W` the window and `K` the allowed clock skew:

1. If the time is not a valid number: reject with `bad_timestamp`.
2. If `time < now - W`: reject with `stale`.
3. If `time > now + K`: reject with `future`.
4. If the pair (sender, message identifier) was already accepted and has not
   yet expired from the store: reject with `replay`.
5. Otherwise record the pair and accept. Keep it at least until
   `now > time + Wmax`, where `Wmax` is the largest `W` used by any channel
   that shares the store, including any value in force since the pair was
   recorded; it MAY be dropped after that.

Defaults: `W` = 5 minutes, `K` = 30 seconds. A verifier MAY use a larger `W`
for slow channels, up to 24 hours. Step 5 is the only retention boundary. A
verifier with `W` above 5 minutes MUST keep the seen-set in storage that
survives a restart. A verifier that raises `W` MUST treat as `stale` any
message with `time` earlier than the moment of the change minus the old `W`,
since pairs older than that may already have been dropped. Clock stepped back.
Let `L` be the latest of every `now` at which the verifier has checked a
message and every `time` it has accepted. Before step 2, if `now < L - K`, the
verifier MUST reject with `stale`; it then sets `L` to `now` if `now` is later.

Restart. A verifier that keeps the seen-set only in memory forgets it when it
restarts, and could accept a message a second time inside `W`. Such a verifier
SHOULD treat as `stale` any message with `time` earlier than its own start. That
does not cover a sender whose clock runs ahead, since its message can have a
`time` after the restart. Before accepting a message with `time > now`, the
verifier SHOULD record the sender and a time later than `time` in storage that
survives, and after a restart treat as `stale` any message from that sender with
an earlier `time`. Both rules assume a clock that does not step back across the
restart.

Queued messages. A message that waits in a queue longer than `W` is stale, and
a verifier MUST NOT switch to archive mode to accept it for action. Either the
verifier raises `W` (up to 24 hours) with a durable seen-set, or the sender
signs the message again when it is delivered.

Steps 4 and 5 MUST be atomic. A key-value store without an atomic
insert-if-absent operation (for example an eventually consistent cache) does not
meet this rule. A verifier that runs on more than one machine MUST
share the seen-set (for example a database or a single coordinating process),
or route each sender to one machine. Otherwise the same message can be accepted
once per machine. A shared seen-set MUST keep each pair for `W` plus the
largest clock difference between the verifiers that use it (`K` by default),
because each verifier evicts by its own clock.

If the seen-set cannot be read or written, the verifier MUST reject the message
with `unavailable` and MUST NOT accept it unchecked. The sender MAY retry the
same message later; it is still subject to the window.

The check MUST run only after the signature has verified, so unsigned junk
cannot fill the seen-set.

The windows apply to *live* verification: deciding whether to act on a message
now. They trust the verifier's clock; a verifier SHOULD keep its clock
synchronised and authenticated, since moving it can make old messages fresh.
A verifier SHOULD cap the seen-set per `key_id`, because a valid signer can
otherwise fill it. When a key reaches its cap the verifier MUST reject that
key's new messages with `replay` until its pairs expire. It MUST NOT evict an
unexpired pair to make room.

### 11.3 Signer duties

A signer MUST NOT reuse an `id` with the same key for VERNOT-NQ. A signer MUST
draw the VERNOT-BQE message nonce from a cryptographically secure random number
generator. A verifier SHOULD keep NQ identifiers and BQE nonces in separate
seen-set namespaces.

### 11.4 Archive verification

Archive verification answers "was this message valid when it was received or
attested", for audits and disputes, possibly years later. It does not apply the
windows of Section 11.2. It checks the signature, and takes the time from an
attestation and its log inclusion proof (Section 10.4) or from the verifier's
own receipt record, never from the signer's `timestamp` or `sent_at` alone.
It accepts the message only if that trusted time is before
`min(compromised_since, revoked_at)` of the signer key (Section 12.4) and
before its `expires_at`; without a trusted time it judges the key status at
verification time, and a key revoked or expired by then gives `key_revoked` or
`key_expired` with the result marked not provable. Archive mode runs every
step of Section 13 except step 4.9 (freshness and replay). An archive result MUST be labelled historical, not current, and MUST NOT
authorize an action: it shows who signed a message, not that the message may
be acted on now. Because archive mode keeps no seen-set, the same message can
pass it any number of times. The reference verifier returns `actionable: true`
only for a verified live result checked against an expected sender.

Expected sender. A registered key proves which key signed, not that the key
belongs to a party the receiver acts for: any registrant can sign a valid
message to any recipient. Before acting, a receiver SHOULD name the sender
`key_id` (or `key_id`s) it expects for this message. A verifier given an
expected sender MUST refuse a message signed by any other key with
`sender_mismatch`, after framing (Section 13 step 4.1) and before key
resolution, so the refused message touches no key lookup and no seen-set. A
verified result is actionable only when an expected sender was given and
matched, and the result is live.

## 12. Keys

### 12.1 Key identifiers

`key_id = SHA256(public key bytes)`, 32 bytes, written as 64 lowercase hex
characters in text. The public key bytes are the raw public key: 1,312 bytes for
ML-DSA-44, 1,344 for the composite (Section 8.5), 1,952 for ML-DSA-65 and 2,592
for ML-DSA-87 (Section 8.8), 32 for SLH-DSA-SHAKE-128f (Section 8.9), and 1,216
for an X-Wing encryption key.

An agent SHOULD use separate keys for signing and for encryption, and MUST NOT
use one key for both.

The `key_id` carries no algorithm tag. The algorithm comes from the encoding
(NQ versions 1 to 3 and BQE suites `0x02` to `0x04` are signed with ML-DSA-44;
NQ version 4 and suite `0x05` with the composite of Section 8.5; NQ versions 5,
6 and 7 with ML-DSA-65, ML-DSA-87 and SLH-DSA-SHAKE-128f; an SJ1 envelope names
its `alg`, Section 6.6; BQE recipients are X-Wing) and from the
registry record's `algorithm`, which a verifier MUST check matches. A future
algorithm gets a new version byte or suite, not a tagged `key_id`. Since
`key_id` hashes the raw key, two algorithms cannot share one unless SHA-256
collides.

### 12.2 Registry

A registry maps `key_id` to a record:

| Field | Meaning |
| --- | --- |
| `key_id` | As above |
| `public_key` | Raw public key bytes |
| `algorithm` | `ML-DSA-44`, `MLDSA44-Ed25519` (composite, Section 8.5), `ML-DSA-65`, `ML-DSA-87` (Section 8.8) or `SLH-DSA-SHAKE-128f` (Section 8.9) for signing keys, or `X-Wing` for encryption keys |
| `suites` | X-Wing keys only: the BQE suites the holder accepts, for example `[3]`, `[3, 4]` or `[3, 5]` |
| `codebook_version` | The highest codebook version (Section 5.4) the holder decodes. Absent means 1 |
| `vernot_custody` | Optional, signing keys: where the key is held (Section 12.2.1) |
| `formats` | Signing keys only: the signed formats this key signs and its holder accepts, from `NQ`, `NQ2`, `NQ3`, `NQ4`, `NQ5`, `NQ6`, `NQ7`, `NB`, `NS`, `BQE2`, `BQE3`, `BQE4`, `BQE5`, `SJ1`. `NB` and `NS` are signed by an ML-DSA-44 or a composite key and must be listed. For ML-DSA-44 keys, absent means every pure ML-DSA format (`NQ`, `NQ2`, `BQE2`, `BQE3`, `SJ1`); pre-hash formats must be listed (Section 8.4). A composite key signs only `NQ4`, `SJ1`, `BQE5` and, when listed, `NB` and `NS`; absent means the first three. An ML-DSA-65 key signs only `NQ5` and `SJ1`, an ML-DSA-87 key only `NQ6` and `SJ1` (Section 8.8), an SLH-DSA-SHAKE-128f key only `NQ7` and `SJ1` (Section 8.9). A composite key presented with any other format, or an ML-DSA-44 key with `NQ4` or `BQE5`, is `key_mismatch` (Section 13 step 4.2), not `format_not_allowed` |
| `agent_id` | The agent the key belongs to |
| `owner` | The registry account responsible for the agent. It is an account identifier, not a checked organisation name (Section 12.7) |
| `validation_profile` | Profile name and version (Section 10), signing keys only |
| `registered_at` | RFC 3339 [RFC3339] |
| `expires_at` | RFC 3339 |
| `revoked_at` | RFC 3339, or null |

Status is derived when read: `revoked` if `revoked_at` is set, otherwise
`expired` if `expires_at` has passed, otherwise `active`. A cached record MUST
have its status recomputed on every read.

A registry MUST authenticate the owner before it adds, rotates or revokes a key.
Revoking an already revoked key changes nothing and is not an error.

`agent_id` is 1 to 128 ASCII characters: a letter or digit, then letters,
digits, `.`, `_`, `:`, `@` or `-`. An
`agent_id` has one owner; the registry MUST enforce this atomically with the
insert.

Proof of possession. A registry MUST NOT bind a public key to an owner and
`agent_id` unless the request proves the registrant controls the key. The
request carries a signature over the claim:

```
claim     = { "owner": ..., "agent_id": ..., "key_id": <hex>,
              "algorithm": "ML-DSA-44" | "MLDSA44-Ed25519" | "ML-DSA-65"
                         | "ML-DSA-87" | "X-Wing",
              "issued_at": <timestamp>,
              "signer_key_id": <hex> }          (X-Wing keys only)
signature = ML-DSA-44.Sign(sk, UTF8(JCS(claim)),
                           ctx = UTF8("vernot-register-v1"))
```

For a composite key (`MLDSA44-Ed25519`) the signature is
`Composite-ML-DSA.Sign(sk, UTF8(JCS(claim)), ctx = UTF8("vernot-register-v1"))`
of [RFC10073] (Section 8.5), 2,484 bytes, so both component keys are proven.
For an `ML-DSA-65` or `ML-DSA-87` key it is that algorithm's signature with the
same context (Section 8.8). These keys cannot vouch for an X-Wing key in this
draft.

For an ML-DSA-44 or composite key, `sk` is the key being registered and `signer_key_id` is
absent. For an X-Wing key, `sk` is the signing key named by `signer_key_id`, an
ML-DSA-44 or composite key, which MUST be registered, active, and have the same
`agent_id` and owner; the signature is ML-DSA-44 or composite to match that
key, so an agent with only a composite key can register an X-Wing key. The
registry recomputes `key_id` from the public key and builds the claim from the
owner it authenticated, then refuses (fail closed) a bad signature or an
`issued_at` more than 5 minutes old or more than 30 seconds ahead.

X-Wing challenge. For an X-Wing key the signature proves only the owner's
approval, not possession of the X-Wing secret key. Without more, anyone could
register a published X-Wing key under their own agent and receive messages
meant for its holder's agent (an unknown-key share, found by proofs v2,
Section 15.13). So the registrant MUST also answer a decapsulation challenge:

1. The authenticated owner asks for a challenge for the X-Wing public key `pk`
   and an `agent_id`. The registry computes `(ct, ss) = X-Wing.Encaps(pk)`,
   keeps `SHA256(ss)` (never `ss`) with the owner, `agent_id`, `key_id` and a
   fresh `challenge_id`, and returns `challenge_id` and `ct`. A challenge
   expires after 5 minutes and is single use.
2. The registrant decapsulates `ct` and sends with the registration:

   ```
   mac = HMAC-SHA256(SHA256(ss), UTF8("vernot-xwing-pop-v1") ||
           UTF8(JCS({"owner": ..., "agent_id": ..., "key_id": <hex>,
                     "algorithm": "X-Wing", "challenge_id": ...})))
   ```

3. The registry removes the challenge atomically (so it cannot be answered
   twice), checks that its owner, `agent_id` and `key_id` match the request,
   compares the MAC in constant time, and otherwise refuses (fail closed).

A registry MUST bound open challenges so they cannot fill its storage. The
reference registry allows 20 open challenges per owner, counted in the same
transaction that stores one, and 30 challenge requests per minute per tenant.

How a verifier finds and authenticates a registry is out of scope for this
draft. A conforming verifier MUST provide a key resolver that returns, for a
`key_id`, the record above or "unknown", from a source it trusts. A sender
MUST obtain a recipient's X-Wing key the same way and check its status.
Section 12.4 defines signed registry records.

#### 12.2.1 Key custody

`vernot_custody` in a key record says where the secret key is held. It is
informational: no verification verdict in this document depends on it, and a
verifier that does not know it, or finds a shape it does not know, ignores it.

| Member | Value |
| --- | --- |
| `class` | `resident`: the key was made in, and signs inside, the hardware. `bound`: the hardware holds another key, made for this key ID. `software`: no hardware claim |
| `kind` | `kms`, `hsm`, `secure_enclave`, `strongbox` or `tpm2`. Absent for `software` |
| `verified` | `true` only when the registry checked the hardware maker's proof. Otherwise it is the owner's own statement |
| `verified_at`, `evidence_format`, `evidence_sha256` | When it was checked, the kind of proof, and the hex SHA-256 of the stored proof as JCS. Required when `verified` is `true` |
| `hide_in_receipts` | Optional. `true` keeps the receipt members below out of receipts |

A proof MUST name the key it is for. The challenge given to the hardware is
SHA-256 of the UTF-8 bytes of `vernot-custody-v1`, a line feed (0x0A) and the
JCS form of `{"agent_id","class","owner"}`, with `key_id` added for `bound`. For
`resident` the attested public key itself MUST hash to the key ID. A registry
MUST refuse a registration whose proof fails, and MUST NOT record `verified` as
`true` on a caller's word.

A registry MAY check these proofs, named by `evidence_format`. All byte values
are base64.

`android-key`, for kind `strongbox`, `resident` or `bound`. Member `x5c`: the
attestation chain with its root. The challenge goes in
`setAttestationChallenge`. The registry checks Google's roots and revocation
list, StrongBox level, a signing key made in the chip, and a locked device
with verified boot.

`apple`, for kind `secure_enclave`, `bound` only because these keys are P-256.
Member `attestation_object`. The challenge is the App Attest `clientDataHash`.
The registry checks Apple's App Attestation root, the nonce, a production app
on an iPhone or iPad, and a key not used before.

`tpm2-certify`, for kind `tpm2`, `bound` only. Members `x5c` (the attestation
key's chain), `cert_info` (TPMS_ATTEST), `pub_area` (TPMT_PUBLIC) and
`signature` (TPMT_SIGNATURE). The challenge is the `qualifyingData` of
TPM2_Certify. The registry checks a root it trusts, a TPM attestation key
certificate from a chip and not a virtual TPM, SHA-256 or stronger, and a
signing key made in the TPM that cannot leave it.

These proofs rest on the maker's own signatures, which today are mostly RSA or
ECDSA. They add to a VERNOT key's record; no VERNOT signature depends on them.

An attester copies the record into the attestation's `ext` (Section 10.4) as
`vernot.custody_class`, `vernot.custody_kind` and `vernot.custody_verified`
(a boolean), all three or none, exactly as the registry signed them. It leaves
them out for `software` and when `hide_in_receipts` is `true`.

Public log. A registry that records `verified` as `true` MUST append one entry
to its feed log (Section 12.4), atomically with the key record, and MUST NOT
append one for an unchecked statement. The leaf is the UTF-8 JCS form of:

```
{ "v": 1, "type": "custody", "custody_sha256": "<hex>",
  "logged_at": "<timestamp>" }
```

`custody_sha256` is the lowercase hex SHA-256 of the UTF-8 bytes of
`vernot-custody-log-v1`, a line feed (0x0A) and the JCS form of `{"class",
"evidence_format","evidence_sha256","key_id","kind","verified_at"}`, with the
values of the key record. The entry MUST NOT hold the key ID or anything else
that names a key, agent, owner or device, so reading the log does not list
who uses secure hardware. Someone who already has the signed key record can
recompute the hash.

A checker that has a verified signed key record (Section 12.4), with the feed
log key and origin pinned, accepts the entry only if:

1. the record says `verified` is `true` and the hash of its members equals
   `custody_sha256`;
2. the checkpoint verifies and the entry is included at that checkpoint;
3. `logged_at` is not before `verified_at` and at most 5 minutes after it, and
   the checkpoint's `vernot-time` is not before `logged_at` and at most 5
   minutes in the future. All are Section 4 timestamps.

A registry SHOULD serve the entry, its index, its inclusion proof and a
checkpoint for a `key_id`, also at an older tree size, so the proof can be made
for a checkpoint the checker holds from an anchor or a witness. `logged_at` is
the log's own statement. Only a checkpoint that outsiders dated or cosigned
(Section 10.5) shows that the entry existed by a time the operator could not
choose. The entry shows that the registry said it checked this proof, by when,
and that a later change to the record can be seen. It does not repeat the
check: the maker's proof stays with the registry and the key's owner.

As with the rest of this section, a missing or refused entry changes no
verification verdict. A verifier MAY warn about it.

Custody shows where a key is held. It does not show that the agent behaved, that
its software is unmodified, or that nobody misused the device. A `bound` key can
still be read from memory while the agent runs.

### 12.3 Rotation

A key's lifetime SHOULD be at most 180 days. Registries enforce it by setting
`expires_at`; verifiers enforce it through the status check. To rotate, the owner registers the
new key, then the agent starts signing with it, then the owner revokes or lets
expire the old key. Both keys MAY be active for an overlap of up to 7 days.

The registry enforces the overlap. When an owner registers a key for an agent
that already has an active key of the same algorithm, or names the key it
replaces, the registry MUST bring `expires_at` of the replaced key forward to at
most 7 days from then, unless the owner states that the new key is an
additional one. A key of another algorithm is not a replacement by itself: an
agent can hold a signing key and an encryption key, or two signing algorithms
during a migration. To move to another algorithm, the owner names the key it
replaces or revokes it.

### 12.4 Revocation

Revocation takes effect at `revoked_at`. A verifier MUST reject a live message
signed with a key that is revoked or expired at verification time, with
`key_revoked` or `key_expired`. In archive mode (Section 11.4) a verifier MAY
report a message as valid if a trusted time (attestation or receipt record)
shows it was received or attested before `compromised_since` (below) and
`expires_at`. The signer's own timestamp does not count: a stolen key can
backdate it.

Compromise time. A revocation record carries `compromised_since`: the time
from which the owner no longer vouches for what the key signed. It defaults to
`revoked_at`, and MUST NOT be before the key's `registered_at` or after
`revoked_at`. `revoked_at` is the registry's own time of the first revocation
and never changes. A later revocation call MAY only move `compromised_since`
earlier, at most 3 times and only within 7 days of `revoked_at`; a registry
MUST refuse a later time or a move outside those limits. Each move is a new
feed entry. This lets an owner who finds a key was stolen some time ago
disown what it signed since then, while a signer cannot disown its whole
history long after the fact.

A verifier that caches registry records MUST NOT cache them for longer than 5
minutes, so a revocation reaches it within that time. For a signed record the
age is counted from its `issued_at`, not from when the verifier fetched it.
A verifier SHOULD NOT cache an unknown `key_id` as unknown for longer than 30
seconds, so a newly registered key is usable soon after registration.

Distribution. Revocation is pulled, not pushed. A verifier learns key status
from its resolver on every verification, through a cache of at most 5 minutes.
A registry:

- answers a lookup by `key_id` with a signed record (below);
- publishes a revocation feed: every revocation, in order, as an entry in an
  append-only log, so an offline or archive verifier can fetch everything since
  the last entry it saw and check it against a signed checkpoint. The same log
  can hold the custody entries of Section 12.2.1.

Signed record. The answer is `{ "record": R, "issued_at": T, "signature": S }`.
`R` is the record of Section 12.2 as JSON, with `public_key` in base64url
[RFC4648] and every member of Section 12.2 that the record has, including
`suites` and `formats`. `T` is a Section 4 timestamp. `S` is base64url of
`ML-DSA-44.Sign(registry_sk, UTF8(JCS({"record": R, "issued_at": T})), ctx =
UTF8("vernot-registry-v1"))`. A verifier pins the registry public key and
treats the key as unknown (fail closed) unless the signature verifies,
`SHA256(public_key)` equals both `R.key_id` and the `key_id` it asked for, and
`T` is no more than 5 minutes old and no more than 30 seconds in the future.

Feed log. The revocation feed is a log of the kind defined in Section 10.4:
[RFC9162] hashing and the same signed checkpoint (C2SP layout, context
`vernot-checkpoint-v1`, `vernot-time` line), under its own origin, distinct
from any receipt log. The leaf of a revocation is the UTF-8 JCS form of:

```
{ "v": 1, "type": "revocation", "key_id": "<hex>",
  "revoked_at": "<timestamp>", "compromised_since": "<timestamp>",
  "logged_at": "<timestamp>" }
```

The log can hold entries of other `type` values, such as `custody` (Section
12.2.1). A feed client MUST check the inclusion of every entry it reads,
whatever its type, and MUST then ignore an entry whose `type` it does not
know. Such an entry is not an encoding failure and revokes nothing.

A revocation entry without `compromised_since` (written before this member existed)
means `compromised_since` = `revoked_at`. The same key may appear more than
once; a verifier takes the earliest `revoked_at` and the earliest
`compromised_since`. A feed client checks the checkpoint signature and origin, a
consistency proof from the last size it trusted, and an inclusion proof for
each entry it reads. It MUST refuse a checkpoint more than 1 hour old, more
than 5 minutes in the future, or older than the last one it accepted. While its
feed is stale, an archive verifier treats every key as unknown.

A revocation yields exactly one feed entry, and so does each later move of
`compromised_since`. Repeating a call that changes nothing adds none. The registry
writes each change and its feed entry atomically, or appends to the log first. A log
MAY carry witness cosignatures on its checkpoints, which let clients detect a
log that shows different views to different clients. The registry and log
keys are separate from each other and from any signing or attester key.

A verifier that cannot reach its resolver MUST fail closed in live mode (it
treats the key as unknown) and MAY use its last synced feed in archive mode.
Webhooks or other push notices are optional and never replace the pull check.

#### 12.4.1 Registry snapshot (draft)

This subsection is a draft. It adds no new signed input: it bundles signed
objects defined above so an offline or air gapped verifier can carry key
status across a gap and refuse it once it is too old.

A registry snapshot is a JSON object:

```
{ "v": 1,
  "signers": [ <signed record>, ... ],
  "revocation_feed": [ <feed page>, ... ] }
```

- `signers`: signed records as a lookup answers them (Section 12.4), each
  signed by the registry key under `vernot-registry-v1`.
- `revocation_feed`: the revocation feed from `since` 0, every page in order,
  each with its checkpoint signed by the revocation log key under
  `vernot-checkpoint-v1`.

The snapshot's date is the `vernot-time` of its last feed checkpoint. A
verifier that uses a snapshot:

1. pins the registry key and the revocation log key (and origin) out of band;
   it never takes them from the snapshot;
2. is configured with a maximum age `M`, and MUST refuse the snapshot if the
   date is more than `M` before its clock or more than 5 minutes after it;
3. MUST refuse the whole snapshot, not skip the entry, if a signed record does
   not verify under the pinned registry key, a member of `signers` is not a
   signed record, or any feed page fails the feed client checks of Section
   12.4 (checkpoint signature and origin, consistency, inclusion, entry
   encoding);
4. applies every revocation in the feed to signer and attester keys (the
   earliest `revoked_at` and `compromised_since` win) and judges each key at
   the trusted time of Section 10.4, as in archive mode.

A signed record in a snapshot is judged as of its `issued_at`; its 5 minute
freshness rule does not apply, because revocations after `issued_at` reach the
verifier through the feed, and the feed is what `M` dates. A key revoked after
the snapshot's date is not known to the verifier; `M` bounds how long that
can last. Refusal is fail closed: the verifier treats every key as unknown.

The reference CLI writes one with `vernot snapshot pull --trust <trust.json>
--signer <key_id>` and checks receipts with `vernot verify receipt|dir ...
--snapshot <file> --max-age <age>` (TypeScript and Python give the same
results).

### 12.5 Discovery over MCP and A2A

Discovery tells an agent which key an agent claims. It never makes that key
trusted: a key that arrives on the same channel as the message can be the
attacker's.

An agent publishes a key document:

```json
{
  "vernot": 1,
  "agent_id": "<agent id>",
  "keys": [
    { "use": "sign", "alg": "ML-DSA-44", "key_id": "<hex>",
      "public_key": "<base64url>", "expires_at": "<RFC 3339>" },
    { "use": "encrypt", "alg": "X-Wing", "key_id": "<hex>",
      "public_key": "<base64url>", "expires_at": "<RFC 3339>",
      "suites": [3] }
  ],
  "registry": "<optional URL of the registry that holds these keys>"
}
```

- **MCP** [MCP]: the server exposes the key document as the resource
  `vernot://keys/public` with media type `application/json`.
- **A2A** [A2A]: the Agent Card lists an extension in
  `capabilities.extensions` with `uri` `https://vernot.dev/ext/keys/v1` and the key
  document as its `params`.

A receiver that reads a key document MUST check that each `key_id` equals
`SHA256(public_key)`, and MUST then treat the key as trusted only if its
resolver (Section 12.2) confirms it from one of these sources:

1. a registry the verifier trusts, with status checked (Sections 12.2–12.4);
2. a key pinned out of band, for example in the verifier's own configuration;
3. an A2A Agent Card whose JWS signature [RFC7515] verifies under a key the
   verifier already trusts for that agent's domain.

**Signed Agent Cards.** A2A 1.0 signs an Agent Card with one or more JWS
[RFC7515] signatures in its `signatures` member, over the JCS form [RFC8785] of
the card without `signatures`. An agent with an ML-DSA-44 key adds one with the
protected header `{"alg": "ML-DSA-44", "typ": "JOSE", "kid": <key_id>}`: the
JOSE algorithm name and empty ML-DSA context of [JOSE-MLDSA]. The JWS signing
input is `BASE64URL(protected) || "." || BASE64URL(JCS(card without
signatures))`. Other signatures on the card are left as they are. A verifier
parses the protected header as I-JSON (Section 6.2; a header with duplicate
members fails), resolves `kid` with its resolver (Section 12.2), requires an
active ML-DSA-44 record whose `key_id` equals `kid`, and verifies. A valid
signature by a key the verifier already trusts for that agent is source 3 in the
list above. A card that fails, or has no such signature, gives no trust. A
verifier MUST say which signer it expects (a key_id, or the record's `agent_id`
or `owner`) and MUST refuse a signature by any other known key with
`wrong_signer`, since a valid signature only shows that some known key signed.
Composite keys (Section 8.5) do not sign cards in this draft, because JOSE has
no registered name for them yet.

The empty context is what [JOSE-MLDSA] requires, so other JOSE verifiers can
check the card. It does not weaken domain separation: every other signature an
ML-DSA-44 key makes in VERNOT uses a non-empty context (Section 8.1 forbids NQ
version 1 for a key that signs cards), and a JWS signing input is printable
ASCII of the form `base64url "." base64url`, which no VERNOT binary format can
equal.

Otherwise the key is unknown (Section 12.6). Agent names of the form
`name@domain`, proven by a DNS TXT record, are planned for the registry and
are not part of this draft.

### 12.6 Unknown keys

A verifier MUST NOT treat a message signed by an unregistered key as verified
(`key_unknown`).
It MAY process it as unverified only if its own policy allows unverified input,
and MUST then say so to its caller.

If the registry cannot be reached, the verifier MUST reject the message with
`unavailable`, not `key_unknown`, and MUST NOT cache the failure as a missing
key. A never-registered key and a registry outage need different handling: the
first is final, the second is retryable. The sender MAY retry the same message
later; it is still subject to the replay window (Section 11.2).

### 12.7 Owner domains

`owner` says which registry account registered a key. It does not say which
organisation stands behind that account. A receiver that needs "this key
speaks for example.com" MUST NOT rely on `owner` or on any name the signer
supplies. It checks the domain instead.

A domain lists the keys it stands behind at
`https://<domain>/.well-known/vernot-keys.json`:

```json
{ "domain": "example.com",
  "keys": [ { "key_id": "<64 lowercase hex>", "agent_id": "planner" } ] }
```

A key's owner is verified for that domain only when all of these hold: the
file is fetched over HTTPS with status 200 and no redirect; it is at most 64 KB
and parses as above; its `domain` equals the domain asked for; it lists the
key id; and, when the entry names an `agent_id`, the message's `agent_id`
matches. Anything else, including a fetch error, means not verified. A
receiver MAY cache a good file for up to 5 minutes and SHOULD NOT cache a
failure. Removing a key from the file stops new checks from passing; it does
not revoke the key (Section 12.4).

A verifier that reports results SHOULD report `owner_verified` (true or false)
and the domain checked. When the caller named a domain and the check fails, the
message is not actionable.

### 12.8 Delegation grants (draft)

A signed message proves which key signed it. A delegation grant says which
person, or which service, let that key act, what it may do, and until when. A
grant is a small JSON object signed by the grantor's key. Grants chain: a
person grants an agent, the agent grants a sub-agent, and each link can only
narrow what the link before it allowed.

**Grant.** All times are in the timestamp form of Section 4.

```json
{
  "vernot_grant": 1,
  "id": "grt_<32 lowercase hex>",
  "issuer": "<key_id that signs this grant>",
  "subject": "<key_id it hands authority to>",
  "principal": "did:web:acme.com:users:jane",
  "scope": ["mcp:tool:transfer_funds"],
  "caveats": [{ "type": "max", "field": "/amount", "value": 1000 }],
  "not_before": "2026-12-06T10:00:00.000Z",
  "expires_at": "2026-12-06T11:00:00.000Z",
  "parent": "<SHA256 hex of the parent grant's JCS text, absent on the first grant>",
  "sig": "<base64url>"
}
```

| Field | Rules |
| --- | --- |
| `vernot_grant` | The number `1`. |
| `id` | 1 to 128 characters. |
| `issuer`, `subject` | 64 lowercase hex: key IDs (Section 12.1). |
| `principal` | Optional, at most 512 characters. Names the issuer for people reading the grant. Verifiers MUST NOT rely on it; trust comes from the issuer key. |
| `scope` | 1 to 64 action patterns (below). |
| `caveats` | 0 to 32 objects, each with a string `type` (below). |
| `not_before`, `expires_at` | `expires_at` after `not_before`, at most 7 days apart. Grants SHOULD be short, an hour or less. |
| `parent` | See chains below. |
| `sig` | The issuer's signature over the UTF-8 JCS text [RFC8785] of every other member, with context `vernot-grant-v1`: ML-DSA-44 [FIPS204] for an ML-DSA-44 key, or the composite signature of Section 8.5 for a composite key. |

No other members are allowed. A verifier MUST reject a grant that breaks a rule
of this table.

**Actions.** An action is a name such as `mcp:tool:<tool name>` (Section 6.4)
or `a2a:<message type>` (Section 6.5). A scope pattern is an action name, a
prefix ending in `:*` (`mcp:tool:*`), or `*` for any action. An action name or
scope pattern holds no white space (Section 4), no U+001C to U+001F and no
U+FEFF.

**Carrying.** The signer puts the chain, a JSON array of 1 to 8 grants from the
first grant to its own, in its message's metadata under the literal key
`vernot.delegation_chain`, as the JCS text of the array (metadata has no arrays in this
version, Section 7.4). The message signature therefore covers the chain, so
the chain cannot be moved to another message. A chain is also useless to any
key other than the last grant's `subject`.

**Checking.** A receiver that acts on a message for a grant's principal knows
the action it is about to take, the arguments that action will use (the signed
arguments of Section 6.4, or `{"parts": <signed parts>}` for Section 6.5), and
which key IDs it trusts to start a chain. It has no default: a verifier MUST
NOT accept a chain whose first issuer it was not configured to trust. After the
message verifies in live mode (Section 13), the receiver checks the whole
chain's shape and links (steps 1 and 2) before it resolves any key, then each
grant in order:

1. The chain has 1 to 8 grants and every grant is well formed.
2. The first grant has no `parent`. Each later grant's `parent` is the SHA-256
   of the JCS text of the grant before it, signature included; its `issuer` is
   that grant's `subject`; its time window lies inside that grant's; and every
   pattern in its `scope` is covered by that grant's scope. The last grant's
   `subject` is the key that signed the message.
3. Each issuer key resolves (Section 12.2) and is active at the checking time.
   A registry that cannot be reached gives `unavailable` (Section 12.6).
4. The first grant's issuer is one the receiver trusts.
5. Each `sig` verifies.
6. The checking time is at or after every `not_before` (with up to 30 seconds
   of skew) and before every `expires_at`.
7. Every grant's scope allows the action.
8. Every caveat of every grant holds.

Any failure means the message is not authorised for the action; the receiver
MUST NOT take it and reports one of the `delegation_*` codes of Section 14. A
receiver that requires delegation refuses a message without a chain with
`delegation_required`.

**Caveats.** `field` is a JSON Pointer [RFC6901] into the action's arguments.
A missing field fails the caveat.

| `type` | Members | Holds when |
| --- | --- | --- |
| `max` | `field`, `value` (number) | the field is a number at most `value` |
| `min` | `field`, `value` (number) | the field is a number at least `value` |
| `eq` | `field`, `value` (string, number, boolean or null) | the field equals `value` |
| `in` | `field`, `values` (array of the same) | the field equals one of `values` |
| `to` | `key_ids` (array of key IDs) | the message is addressed to one of them |

A caveat whose `type` the verifier does not implement, or whose members are
malformed, fails closed (`delegation_caveat_unknown`). New caveat types can be
added without a new grant version: old verifiers refuse them rather than ignore
them.

**What a grant does not prove.** It shows that the issuer key signed the
grant. It does not show that a person, rather than software holding that key,
approved it: that depends on how the issuer key is held (for example a passkey
or hardware key behind single sign-on). For a sign-off on one specific action,
use a human approval (Section 12.10). It does not stop the issuer from
granting too much. Caveats that need state kept by the receiver (a use count,
a total spend) are in Section 12.8.2.

Archive checks (Section 11.4) use the trusted time of the message as the
checking time.

#### 12.8.1 Grant revocation (draft)

A grant ends at its `expires_at`. Its issuer can also end it earlier, for
every receiver at once, without revoking or rotating any key: the issuer signs
a revocation and sends it to a registry, and receivers in any organization ask
the registry for the grant's status before they act. Revoking a key (Section
12.4) still ends every grant that key issued.

**Revocation.** A JSON object signed by the grant's `issuer`, or by another key
of the same owner (below):

```json
{
  "vernot_grant_revocation": 1,
  "issuer": "<key_id of the grant's issuer>",
  "grant_id": "<the grant's id>",
  "revoked_by": "<key_id that signed, optional>",
  "signed_at": "2027-01-15T14:05:00.000Z",
  "reason_sha256": "<SHA256 hex of a note, optional>",
  "sig": "<base64url>"
}
```

`sig` is the signature of the signing key over the UTF-8 JCS text of every
other member, with context `vernot-grant-revocation-v1`, made as for grants.
The signing key is `issuer`, or `revoked_by` when present. No other members are
allowed. A grant is named by the pair (`issuer`, `grant_id`): a revocation
signed by a key of another owner does not affect it, so one party cannot revoke
another party's grants by reusing their ids. A registry MUST accept a
revocation only if it is well formed, `issuer` resolves to a record whose
public key hashes to it, and `sig` verifies. The issuer key's status does not
matter: a revocation only takes authority away.

Same owner. `revoked_by`, when present, differs from `issuer` and names the key
that signed. The registry MUST also check that `revoked_by` resolves to a
record whose public key hashes to it, that the record is not revoked, and that
both records list the same `owner`; otherwise it refuses with
`revocation_not_same_owner` or `revocation_unknown_key`. This lets anyone on a
team stop an agent when the person who allowed it is away. Only the registry
that holds both records can make this check, so a receiver relies on the
registry's signed status, as for every revocation. The first accepted revocation of a pair is final; its
time of record is the registry's own time, not `signed_at`. A registry MAY limit how
many new pairs one issuer key records in a period, since anyone can sign
revocations of made-up ids with their own key; it MUST still answer a
revocation of a pair it already holds. The reference registry records at most
1,000 new pairs per issuer key in any 24 hours and answers 429
`revocation_limit` past that; to end every grant a key issued at once, revoke
the key (Section 12.4).

**Status.** The reference registry answers
`GET /api/vernot/grant-revocations/<issuer>/<grant_id>` with
`{ "status": S, "issued_at": T, "signature": G }`, where `S` is
`{ "issuer", "grant_id", "revoked": true | false }` plus `revoked_at` when
revoked, and `G` is base64url of `ML-DSA-44.Sign(registry_sk, UTF8(JCS({"status":
S, "issued_at": T})), ctx = UTF8("vernot-grant-status-v1"))`. A client pins the
registry key, checks that `S` names the pair it asked about, and treats an
answer that fails any check as `unavailable`. A `revoked` answer stays true
forever. An `active` answer MUST NOT be used once `T` is more than 5 minutes
old, or more than 30 seconds in the future.

**Checking.** A receiver configured with a status source checks every grant
of the chain after steps 1 to 8 of Section 12.8 pass: a revoked grant fails
with `delegation_revoked`, and a source that cannot answer gives
`unavailable` (fail closed). Without a status source a receiver relies on
`expires_at` and key revocation alone, so grants SHOULD stay short.

**`live_status` caveat.** `{ "type": "live_status" }`, with no other members,
makes a status check mandatory for the chain that carries it: a receiver with
no status source fails it as `delegation_caveat_unknown`, and a receiver with
one MUST use, for every grant of that chain, an `active` answer issued no more
than 5 seconds before the check. Issuers SHOULD use it for grants that move
money or that cannot be undone.

#### 12.8.2 Use limits: `once` and `budget` (draft)

Every caveat of Section 12.8 is judged from one message alone, so a `max` of
5,000 lets an agent send ten requests of 4,900 each within the grant's window.
Two caveats limit use across messages. Each one is judged by a receiver that
keeps a ledger: a store of the uses it has accepted under each grant.

| `type` | Members | Holds when |
| --- | --- | --- |
| `once` | none | the receiver has not yet accepted an action under this caveat |
| `budget` | `field`, `value` (number, at least 0) | the field is a number from 0 to `value`, and the sum of that field over the actions the receiver has accepted under this caveat, this one included, is at most `value` |

The ledger key of a caveat is the SHA-256 (hex) of the grant's signed text
(the UTF-8 JCS text of every member except `sig`, as signed) followed by `:`
and the caveat's index in `caveats`, so every grant of a chain that sets a
budget keeps its own count, and actions taken by a sub-agent through a child
grant count against the parent's budget. It is not the grant's hash (as in
`parent`): that covers `sig`, and one signature has more than one base64url
spelling (a decoder ignores the unused low bits of the last character), so a
key over `sig` would let the grant's subject start a fresh count by
re-spelling it. A receiver:

- judges every other step of Sections 12.8 and 12.8.1 first, then records the
  uses of the action in one atomic step: either every `once` and `budget`
  caveat of the chain holds and all of them are recorded, or the action fails
  with `delegation_exhausted` and none is recorded;
- fails a chain with `once` or `budget` as `delegation_caveat_unknown` if it
  keeps no ledger, and reports `unavailable` if its ledger cannot be reached;
- MAY forget a ledger entry once the grant's `expires_at` has passed.

Counts are per receiver, not global. A grant with a `budget` SHOULD also carry
a `to` caveat naming one receiver key (or the keys of one gateway that shares
its ledger), so the budget cannot be spent once at each of several receivers.
An archive check (Section 11.4) cannot rebuild the ledger as it was, so it
treats `once` and `budget` as holding and judges the rest.

#### 12.8.3 Use reports (draft, optional)

The issuer of a grant cannot see its `once` and `budget` counts: the receiver
keeps them (Section 12.8.2). A receiver MAY report what its ledger holds for
one grant, so the issuer can show how much of a budget is spent. A report is
the receiver's own statement, signed with a registered key; it never changes
what any receiver accepts.

```json
{ "vernot_grant_usage": 1, "issuer": "<key_id>", "grant_id": "grt_...",
  "reporter": "<key_id of the receiver key that signs>",
  "uses": [ { "caveat": 0, "kind": "budget", "used": 3100, "limit": 5000 },
            { "caveat": 2, "kind": "once", "used": 1 } ],
  "at": "2027-01-15T14:00:00.000Z", "sig": "<base64url>" }
```

`sig` is the reporter's signature over the JCS text of every other member,
with context `vernot-grant-usage-v1`. `caveat` is the index in the grant's
`caveats`; `limit` is that `budget` caveat's `value`. A registry that accepts
reports:

- checks the signature against the reporter's registered, unrevoked key;
- keeps reports only for grants a customer asked it to track, and refuses a
  report whose `uses` do not match that grant (wrong index, kind or limit, or
  `used` above the limit);
- keeps the report with the latest `at` per reporter, and shows the reporter
  beside the figures, since several receivers may each hold a count.

### 12.9 Model provenance (draft)

A signed message proves which key signed it. A model record says which model
the agent used to produce it. It is optional, and it is a claim by the signer:
the signature binds the claim to the message, so it cannot be added, removed
or changed later, but it does not prove the signer told the truth.

**Record.**

```json
{
  "vernot_model": 1,
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "version": "2026-11-01",
  "prompt_sha256": "<64 lowercase hex>",
  "system_prompt_sha256": "<64 lowercase hex>"
}
```

| Field | Rules |
| --- | --- |
| `vernot_model` | The number `1`. |
| `provider`, `model` | 1 to 256 printable ASCII characters, no space at either end. `model` is the provider's model ID. |
| `version` | Optional, same rule. A snapshot or build, when the model ID alone does not pin one. |
| `prompt_sha256` | Optional. SHA-256, 64 lowercase hex, of the prompt: of its UTF-8 bytes when it is a string, otherwise of the UTF-8 JCS text [RFC8785] of the JSON value (for example a list of chat messages). |
| `system_prompt_sha256` | Optional. The same, for the system prompt. |

No other members are allowed. A verifier MUST reject a record that breaks a
rule of this table (`provenance_invalid`). A later version of the record
changes `vernot_model`.

**Hashes only.** The record never carries a prompt. A signer MUST NOT put
prompt text in metadata for this purpose. A short or predictable prompt can be
recovered from its hash by guessing; a signer that must hide one adds a
private random line to it before hashing, and keeps that line with its own
records.

**Carrying.** The signer puts the record in its message's metadata under the
literal key `vernot.model`, as the JCS text of the object. The message
signature, and any receipt over the message (Section 10.4), therefore covers
it. A record that is not exactly the JCS text of a valid object is invalid.

**Checking.** After the message verifies (Section 13), a receiver that has a
policy on models parses the record and compares each field it cares about.
A receiver that requires a record refuses a message without one with
`provenance_required`, and one whose fields differ from what it expects with
`provenance_mismatch`. A receiver with no policy MAY ignore the key, as with
any other metadata.

A trail (agent records chained by `vernot_trail` metadata) can carry one
record per message, so a reviewer can see which model made each step and
whether it changed during a task.

### 12.10 Human approvals (draft)

A human approval is a person's signed decision on one action an agent is about
to take. It is signed with the person's own key, or with a key that holds a
grant from the person (Section 12.8) for that purpose, and it names exactly
what was approved, so it cannot be reused for another action. The message
types `approval_granted` and `approval_denied` (Section 5.1) carry it in a
trail. Like grants, it is checked offline from key records alone.

**Approval.** All times are in the timestamp form of Section 4.

```json
{
  "vernot_approval": 1,
  "id": "apv_<32 lowercase hex>",
  "approver": "<key_id that signs this approval>",
  "principal": "mailto:jane@acme.example",
  "decision": "approved",
  "action": "mcp:tool:transfer_funds",
  "agent": "<key_id of the agent that takes the action>",
  "target": "<SHA256 hex of what was approved>",
  "trail": "trail_<32 lowercase hex>",
  "reason_sha256": "<SHA256 hex of the person's note>",
  "method": "passkey",
  "signed_at": "2026-12-10T10:00:00.000Z",
  "expires_at": "2026-12-10T10:15:00.000Z",
  "chain": [ <grants, Section 12.8> ],
  "sig": "<base64url>"
}
```

| Field | Rules |
| --- | --- |
| `vernot_approval` | The number `1`. |
| `id` | 1 to 128 characters. |
| `approver`, `agent`, `target` | 64 lowercase hex. `approver` and `agent` are key IDs (Section 12.1). |
| `principal` | Optional, at most 512 characters. Names the person for people reading the approval. Verifiers MUST NOT rely on it. |
| `decision` | `approved` or `denied`. |
| `action` | An action name (Section 12.8), at most 256 characters. |
| `trail` | Optional, 1 to 128 characters: the trail the approval belongs to. |
| `reason_sha256` | Optional. SHA-256, 64 lowercase hex, of the UTF-8 text of the person's note. The note itself is never carried. |
| `method` | Optional, 1 to 64 of `[a-z0-9_-]`: how the person confirmed, for example `passkey`, `sso` or `hardware_key`. Informational. |
| `signed_at` | When the approver signed. |
| `expires_at` | Optional without `chain`, required with it. After `signed_at`, at most 7 days later. The action MUST start before it. |
| `chain` | Optional. 1 to 8 grants (Section 12.8) from the person to `approver`. |
| `sig` | The approver's signature over the UTF-8 JCS text of every other member, with context `vernot-approval-v1`, as for grants. |

No other members are allowed. A verifier MUST reject an approval that breaks a
rule of this table (`approval_invalid`).

**Target.** `target` is the SHA-256 of exactly the request that was approved.
In a trail it is the `wire_sha256` of the `tool_call` record: the hash of its
signed wire, which covers the tool name, the arguments (or their salted
digests) and the message ID. Outside a trail it is the SHA-256 of the UTF-8
JCS text of `{"action": <action>, "args": <arguments>}`. Either way the
approval carries hashes only.

**Checking.** A verifier is configured with the key IDs it trusts to approve.
It has no default. Given a checking time (now for live use, a receipt's
trusted time for archive use, Section 11.4) and the time the action runs:

1. The approval is well formed, and every field the verifier expects
   (`agent`, `action`, `target`, `decision`, `trail`) matches
   (`approval_mismatch`).
2. The `approver` key resolves, matches its key ID and is active at the
   checking time (`approval_untrusted`; an unreachable registry gives
   `unavailable`).
3. Without `chain`, the approver is a trusted key. With `chain`, the chain
   verifies by Section 12.8 for the signer `approver` and the action
   `approve:<action>`, judged at `signed_at`, its first issuer is a trusted
   key, and every issuer key is still active at the checking time
   (`approval_untrusted`). A grant to take an action (`mcp:tool:*`) does not
   let a key approve it; the scope must name `approve:`. An approval with
   `chain` MUST carry `expires_at`, no later than the earliest `expires_at`
   in its chain (`approval_untrusted`): `signed_at` is the approver's own
   claim, so this keeps a key whose grant has ended from backdating new
   approvals into the old window.
4. `sig` verifies (`approval_signature`).
5. `signed_at` is not more than 30 seconds after the checking time, and the
   action runs before `expires_at` (`approval_expired`).

**Several approvers.** A verifier may ask for approvals from `n` different
people out of a set of trusted key IDs. This is a rule of the verifier over
ordinary approvals; nothing on the wire changes. Every approval MUST be
checked as above against the same `agent`, `action` and `target`. The keys of
an approval are its trusted key (the first issuer of its `chain`, or the
approver itself), the subject of every grant in its `chain`, and its approver.
Two approvals count as two people only when they have no key in common. So two
keys that both hold a grant from one person are one person, and so is one key
that holds grants from two people. The verifier MUST count like this, so that
every verifier gets the same number: sort the approvals by how many keys they
have, fewest first, then by their list of keys (in the order above, without
repeats) as lower-case hex; go through them in that order; count an approval,
by its trusted key, when none of its keys was in an approval counted before.
An approval that fails a check is not counted. A `denied` approval from a
trusted key that passes every check fails the whole, whoever else approved,
and so does an approval whose key cannot be looked up (`unavailable`), since
it may be a denial. Whether the people are independent of each other depends
on who is in the set; the rule does not show it.

**Using an approval again.** An approval is valid for its `action`, `agent` and
`target` until `expires_at`, so the same approval can release the same action
with the same arguments more than once. A receiver that must act only once
MUST remember the `id` of each approval it used until that approval expires,
and refuse it the second time. An approval with no `expires_at` never runs
out, so its `id` MUST be kept for as long as the action could be asked again.

A trusted `denied` approval is a valid result; a receiver that is about to
act MUST require `decision` to be `approved`.

**In a trail.** The agent records the approval right after the call it
answers, as a message of type `approval_granted` or `approval_denied` whose
metadata has `in_reply_to` set to the call's message ID and whose content is
the JCS text of:

```json
{ "approval_sha256": "<SHA256 hex of the approval's JCS text, sig included>",
  "approval_id": "<id>", "approver": "<key_id>", "decision": "approved" }
```

The approval object travels beside the signed record (in the trail file's
`approval` member), so the agent's signature commits to it by hash and the
person's signature to the call by hash. A trail verifier checks, for each
approval record, that the kept approval matches the signed hash and decision,
that its `target` is the `wire_sha256` of the call named by `in_reply_to`,
that the call has no result yet, that `agent` is the trail's signer and
`trail` (if present) is the trail's ID, and, when configured with approvers,
the steps above with the action's time taken as `signed_at`. An approval
signed more than 30 seconds after the agent's record of it is refused. Then:

- A tool result after a `denied` approval for its call is a problem, whether
  or not the denial was checked against approvers.
- For tools the verifier requires approval for, a result is a problem unless a
  verified `approved` approval came before it and the result was signed
  before the approval's `expires_at`. When the call's tool name is not readable
  (its content is a digest), the verifier treats the tool as one that needs
  approval.
- The latest decision for a call before its result is the one that counts.

**What an approval does not prove.** It shows that the approver key signed a
decision about one request. Whether a person, rather than software holding
the key, made that decision depends on how the key is held; `method` records
what the signer says, and is not checked. Keep approver keys behind a user
gesture (a passkey or hardware key), and keep agents from holding them.

### 12.11 Provider normalization (draft)

Agents call model providers and tools whose payloads differ in shape. A signer
MAY reduce one payload to a small canonical record and commit to both the
record and the exact bytes it came from. Like a model record (Section 12.9) it
is a claim by the signer: the signature binds it to the message, but it does not
prove the provider sent those bytes.

**Record.** Members other than `vernot_norm`, `schema`, `provider` and
`operation` are omitted when the payload has no such value.

```json
{
  "vernot_norm": 1,
  "schema": "otel-genai",
  "provider": "anthropic",
  "operation": "chat",
  "response_id": "msg_1",
  "model": "claude-opus-5-5",
  "finish_reasons": ["tool_use"],
  "input_tokens": 12,
  "output_tokens": 5,
  "tool_calls": [{ "id": "tu1", "name": "quote", "arguments_sha256": "<64 lowercase hex>" }],
  "trace_id": "<32 lowercase hex>",
  "is_error": false
}
```

| Field | Rules |
| --- | --- |
| `vernot_norm` | The number `1`. |
| `schema` | `otel-genai`. |
| `provider` | `openai`, `anthropic`, `google` or `mcp`. |
| `operation` | `chat`, or `execute_tool` for an MCP `tools/call`. |
| `response_id`, `model` | Non-empty strings from the payload (`id` or `responseId`; `model` or `modelVersion`). |
| `finish_reasons` | Strings, one per choice or candidate, as the provider wrote them. OpenAI Responses uses `status`. |
| `input_tokens`, `output_tokens` | Non-negative integers. |
| `tool_calls` | In payload order. `arguments_sha256` is the SHA-256 of the UTF-8 JCS text of the arguments, parsed first when they are a JSON string; a string that is not JSON is hashed as its UTF-8 bytes. Arguments are never carried. |
| `trace_id` | Optional. A W3C trace ID the caller supplies; providers do not send one. Not all zero. |
| `is_error` | MCP results only. |

Field names follow the OpenTelemetry GenAI attributes (`gen_ai.operation.name`,
`gen_ai.provider.name`, `gen_ai.response.model`, `gen_ai.response.finish_reasons`,
`gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`). Those attributes are
all marked Development upstream, so the record is versioned by `vernot_norm` and
does not claim to be an OTel span. Provider values are VERNOT's own, not OTel's
`gen_ai.provider.name` values.

**No content.** The record never carries message text, prompts, tool arguments
or tool results. Arguments appear only as hashes, with the same guessing caveat
as Section 12.9.

**Commitment.** The signer puts this object in its message's metadata under the
literal key `vernot.norm`, as its JCS text:

```json
{ "vernot_norm_commit": 1, "raw_sha256": "<64 hex>", "norm_sha256": "<64 hex>", "record": { ... } }
```

`raw_sha256` is the SHA-256 of the provider payload bytes exactly as received
(not re-serialized). `norm_sha256` is the SHA-256 of the UTF-8 JCS text of
`record`. No other members are allowed. A value that is not exactly this object
in JCS form, or whose `norm_sha256` does not match its `record`, is invalid.

**Checking.** After the message verifies (Section 13), a reader parses the value.
A reader that holds the raw payload runs the same normalization and requires both
hashes to match; the record is then proven to derive from those bytes. Without the
raw payload the reader learns only what the signer claimed. Failures are reported
by the SDK as `norm_invalid`, `norm_mismatch` and `norm_required`; these are not
wire error codes (Section 14) and verification of the message itself is
unaffected.

Test vectors: `test-vectors/vernot-norm.json`.

### 12.12 Signed acceptance (draft)

A signed message proves who asked. A signed acceptance proves who answered,
and to exactly what: the receiver signs an ordinary message of its own that
binds the message it accepted or rejected. When both are stamped (Section
10.4, blind or not), each party holds a record that neither can change of who
asked, under which grant, and who accepted, and the log never sees either
text.

The reply carries, in signed metadata under the literal key `vernot.accepts`,
the JCS text of:

```json
{
  "v": 1,
  "wire_sha256": "<SHA256 hex of the accepted message's wire>",
  "signer": "<key_id that signed the accepted message>",
  "message_id": "<the accepted message's id>",
  "decision": "accepted",
  "receipt": "<stamp receipt id of the accepted message, optional>"
}
```

| Member | Rules |
| --- | --- |
| `v` | The number `1`. |
| `wire_sha256` | 64 lowercase hex. SHA-256 of the binary wire (Sections 7 to 9), or of the UTF-8 JCS text of an SJ1 envelope (Section 6.6), exactly as received. |
| `signer` | 64 lowercase hex. |
| `message_id` | 1 to 128 characters. Informational: `wire_sha256` is what binds. |
| `decision` | `accepted` or `rejected`. |
| `receipt` | Optional, 1 to 128 characters. Links the two stamp records. |

No other members are allowed, and the value MUST be exactly the JCS text of
the object. The reply SHOULD also carry `in_reply_to` set to the accepted
message's id, and MAY use any message type (for example `deal_accept` or
`deal_reject` from the commerce codebook, Section 5.1).

**Checking.** A party that holds both messages verifies each one (Section 13),
then parses the value (`acceptance_invalid` if it breaks a rule above) and
checks that `wire_sha256` is the hash of the accepted message's wire and that
`signer`, and `decision` if it expects one, are what it expects
(`acceptance_mismatch`). Anyone who has seen a message can sign an acceptance
of it, so the value alone does not say who accepted: a party that relies on an
acceptance as coming from a given receiver MUST also check that the reply was
signed by that receiver's key (normally the key the accepted message was
addressed to), and fails it as `acceptance_mismatch` otherwise.

An acceptance shows that the reply's key signed it. Like a grant, it does not
show that a person read the message; for a person's sign-off use a human
approval (Section 12.10).

## 13. Verification procedure

A verifier that receives bytes `w` MUST take these steps in this order,
stopping at the first failure and returning its code:

1. Policy. If the verifier requires a signed encoding (the setting
   `require_signed`; the reference verifier defaults it to on) for the endpoint,
   channel or transport-authenticated peer that `w` arrived on, and `w[0]` is
   not `0x18`, `0x17`, `0x16`, `0x13`, `0x12`, `0x11`, `0x0F` or `0x08`, and is not an SJ1 envelope
   (Section 6.6): `signature_required`. Batch and stream wires (`0x14`, `0x15`)
   are left out because a receiver that accepts them hands them to the steps of
   Sections 8.6 and 8.7 instead of these. The requirement
   MUST NOT depend on any field of an unsigned message, such as its type or
   claimed sender, since an attacker who strips a signature chooses those. A
   verifier SHOULD require a signed encoding for every message from another
   party.
2. If `w[0]` is `{`: if the JSON object has a member `vernot`, it is the
   envelope of Section 6.3; if its `format` is `"SJ1"` verify it by Section
   6.6, otherwise decode it and run these steps on its `wire`.
   Otherwise parse it as VERNOT-J and check Section 4. Result: *unverified*,
   or `bad_digest` if `check_digest` is on (Section 6.2) and the digest
   differs. NQ, SJ1 and BQE carry no digest, so the setting never applies to
   them.
3. Otherwise switch on `w[0]`:
   - `0x0E`: VERNOT-N (Section 7). Result: *unverified*, or `bad_digest` as
     in step 2.
   - `0x11`: VERNOT-NQ version 2, Section 8.3.
   - `0x12`: VERNOT-NQ version 3, Section 8.4, if implemented; otherwise
     `unknown_version`.
   - `0x13`: VERNOT-NQ version 4, Section 8.5, if implemented; otherwise
     `unknown_version`.
   - `0x16`, `0x17`: VERNOT-NQ versions 5 and 6, Section 8.8, if
     implemented; otherwise `unknown_version`.
   - `0x18`: VERNOT-NQ version 7, Section 8.9, if implemented; otherwise
     `unknown_version`.
   - `0x14`: batch, Section 8.6; `0x15`: stream, Section 8.7; each if
     implemented and allowed by policy, otherwise `format_not_allowed` (or
     `unknown_version` if not implemented).
   - `0x0F`: VERNOT-NQ version 1, Section 8.2, if policy allows it; otherwise
     `legacy_version`.
   - `0x08`: VERNOT-BQE. If `w` is shorter than 5 bytes, `truncated`. Switch
     on `w[4]`: `0x03` Section 9.5; `0x04` Section 9.7 and `0x05`
     Section 9.8 if implemented, otherwise `unknown_suite`; `0x02` Section 9.3 if policy allows it,
     otherwise `legacy_suite`; `0x01` `legacy_suite` unless in archive mode;
     other values `unknown_suite`. These checks come before any key lookup.
   - anything else: `unknown_version`.
4. For a signed encoding, in this order (the steps of Sections 8.2, 8.3, 9.3
   and 9.5 follow it):
   1. Framing: the BQE flags, then the minimum length of Section 8.1 (NQ) or
      the full framing of Sections 9.1 and 9.5 (BQE) (`truncated`,
      `invalid_message`). Nothing is decoded from `P` yet.
   2. Signer key: resolve `key_id` (`key_unknown`); if `pk` was given
      directly, or a public key is carried, it MUST hash to `key_id` and equal
      the resolved key (`key_mismatch`).
   3. Format: a format the key's record does not allow (`format_not_allowed`):
      NQ version 3 or suite `0x04` not listed (Section 8.4), or NQ version 4,
      suite `0x05` or SJ1 not in the record's `formats` (Section 12.2). A signing
      key record whose `algorithm` does not fit the format is `key_mismatch` at
      step 2. An `X-Wing` record is not a signing key at all, so a `key_id` that
      resolves to one is `key_unknown`.
   4. Key status (`key_revoked`, `key_expired`), at the verifier's clock in
      live mode and at the trusted time in archive mode (Section 11.4).
   5. Signature (`bad_signature`).
   6. BQE only: the cleartext type code (`unknown_type`) and confidence
      (`invalid_message`).
   7. Recipient: the `to` of NQ versions 2 to 7, the SJ1 `to` member, BQE suite
      `0x03`, `0x04` or `0x05` recipient key ID (`recipient_mismatch`).
   8. NQ only: decode `P` (for SJ1, the `message` member) and check Section 4 (`invalid_message`,
      `unknown_type`, `unknown_metadata_key`, `unknown_metadata_value`).
   9. Freshness and replay, Section 11 (`bad_timestamp`, `stale`, `future`,
      `replay`). Live mode only.
   10. BQE only: decapsulate, check `kc`, decrypt and check padding
       (`decrypt_failed`); parse `T` and check Section 4 and the inner
       timestamp (`invalid_message`).
5. Return exactly one result: `verified`, `unverified`, or the error code of
   the first step that failed.

A verifier MUST NOT return decoded content together with a failure result.
Step 1 lets a verifier refuse a message whose signature was stripped and which
is presented as plain VERNOT-J or VERNOT-N.

## 14. Error codes

| Code | Meaning |
| --- | --- |
| `unknown_version` | First byte is not a known version |
| `unknown_suite` | BQE suite byte not in Section 5.6 |
| `legacy_suite` | Suite `0x01`, or suite `0x02` without a policy that allows it |
| `truncated` | A length runs past the end of the buffer, or a signed A2A stream closed before its end mark (Section 6.5) |
| `invalid_message` | Breaks a rule of Section 4, a decode or framing rule of Sections 6 to 9 (other than a length that runs past the end), or the BQE inner-timestamp rule |
| `unknown_type` | Type code not in Section 5.1 |
| `unknown_metadata_key` | Key code not in Section 5.3 |
| `unknown_metadata_value` | Value code not in Section 5.4 |
| `legacy_version` | NQ version 1 refused by policy |
| `sender_mismatch` | Signed by a key other than the sender the verifier expected (Section 11.4) |
| `recipient_mismatch` | Addressed to another recipient (the `to` of NQ versions 2 to 7, SJ1, batches and streams, or the BQE suite `0x03`, `0x04` or `0x05` recipient key ID) |
| `key_mismatch` | `SHA256(pk) != key_id`, or the key record's `algorithm` does not fit the format (Sections 6.6, 8.5) |
| `key_unknown` | `key_id` not in the registry |
| `key_revoked` | Key revoked |
| `key_expired` | Key expired |
| `bad_signature` | Signature does not verify |
| `bad_timestamp` | Signed time not a valid number, or a receipt whose checkpoint is more than the MMD after `attested_at` (Section 10.4) |
| `bad_trusted_time` | An archive check was given a trusted time that is not a valid time, or that is ahead of the verifier's clock by more than 30 seconds (Section 11.4) |
| `stale` | Older than the window, or received while the verifier's clock is behind its replay store (Section 11.2), or a stream more than 24 hours old (Section 8.7) |
| `future` | Ahead of the clock by more than the skew |
| `replay` | Already accepted |
| `decrypt_failed` | KEM or AES-GCM failure |
| `binding_mismatch` | A signed MCP or A2A message does not match the plain request it travels with (Section 6.4) |
| `bad_digest` | VERNOT-J or VERNOT-N integrity digest does not match (Sections 6.2, 7.3) |
| `format_not_allowed` | A format the key's record does not allow: pre-hash (NQ version 3, BQE suite `0x04`) not listed (Section 8.4), or NQ version 4, BQE suite `0x05` or SJ1 outside `formats` (Section 12.2) |
| `signature_required` | Unsigned encoding where the verifier's policy requires a signed one (Section 13) |
| `wrong_signer` | A signed MCP, A2A or x402 reply verifies but was not signed by the party the request went to, nor by a key of its `agent_id` and owner (Section 6.4) |
| `unavailable` | The replay store (Section 11.2) or the key registry (Section 12.6) cannot be reached; the verifier fails closed and the sender may retry |
| `delegation_required` | The receiver requires a delegation chain and the message has none (Section 12.8) |
| `delegation_invalid` | The chain is malformed, its links do not join, a link widens its parent, or the last grant is not for the signer (Section 12.8) |
| `delegation_untrusted` | A grant's issuer key is unknown or not active, or the first issuer is not one the receiver trusts (Section 12.8) |
| `delegation_signature` | A grant's signature does not verify (Section 12.8) |
| `delegation_expired` | The checking time is outside a grant's window (Section 12.8) |
| `delegation_scope` | A grant's scope does not allow the action (Section 12.8) |
| `delegation_caveat` | A caveat does not hold for the action (Section 12.8) |
| `delegation_caveat_unknown` | A caveat type the verifier does not implement, or a malformed caveat (Section 12.8) |
| `delegation_revoked` | The issuer revoked a grant of the chain (Section 12.8.1) |
| `delegation_exhausted` | A `once` caveat was already used, or a `budget` caveat would be passed (Section 12.8.2) |
| `provenance_required` | The receiver requires a model record and the message has none (Section 12.9) |
| `provenance_invalid` | The `vernot.model` value is not a valid record in JCS form (Section 12.9) |
| `provenance_mismatch` | The model record differs from what the receiver expects (Section 12.9) |
| `approval_invalid` | An approval breaks a rule of Section 12.10 |
| `approval_untrusted` | The approver key is unknown, not active or not trusted, or its grant chain does not allow `approve:<action>` (Section 12.10) |
| `approval_signature` | An approval's signature does not verify (Section 12.10) |
| `approval_expired` | An approval was signed in the future, or the action runs at or after its `expires_at` (Section 12.10) |
| `approval_mismatch` | An approval names another agent, action, target, decision or trail than the verifier expects (Section 12.10) |
| `acceptance_invalid` | A `vernot.accepts` value breaks a rule of Section 12.12, or the reply has none |
| `acceptance_mismatch` | An acceptance binds another message, signer or decision than the verifier expects (Section 12.12) |

Errors are local results; this version defines no wire form for them. The
`error` message type carries an application error between agents and its body
is application-defined.

### 14.1 Caller binding results

Two helpers check, after a message verifies, that its signer is the caller an
outside credential names. They return a result of their own, not a code from the
table above; `not_verified` carries the verifier's code alongside it.

| Result | WAG caller check | SPIFFE caller check |
| --- | --- | --- |
| `not_verified` | The message did not verify in live mode | The message did not verify |
| `bad_claims` | The WAG token claims are missing or malformed | |
| `untrusted_issuer` | The token issuer is not one the receiver trusts | |
| `token_expired` | The token has expired | |
| `bad_spiffe_id` | | The caller ID is not a valid SPIFFE ID |
| `untrusted_domain` | | The SPIFFE trust domain is not one the receiver trusts |
| `no_binding` | No key is bound to the token subject | No key is bound to the SPIFFE ID |
| `signer_not_agent` | The signer is not a key bound to the token subject | |
| `signer_not_caller` | | The signer is not a key bound to the SPIFFE ID |
| `token_not_bound` | The message does not carry the hash of this access token | |

### 14.2 Receipt verdicts

A receipt check (Section 10.4) returns one of these, or a code from the table
in Section 14 when the attested wire itself fails to decode.

| Verdict | Meaning |
| --- | --- |
| `invalid_message` | The receipt is malformed, carries both or neither of `signature` and `batch`, or `attested_at` is not a time |
| `rule_set_mismatch` | The attestation names another rule set than the verifier asked for |
| `unavailable` | A key registry could not be reached; fail closed and retry |
| `key_unknown` | The attester key is unknown or not ML-DSA-44 |
| `key_mismatch` | The attester key does not hash to `attester_key_id` |
| `key_revoked` | The attester key was revoked at `attested_at` |
| `key_expired` | The attester key had expired at `attested_at` |
| `bad_signature` | The attestation, or the batch root it sits under, does not verify |
| `message_mismatch` | The wire held is not the one attested, or a blind receipt is checked against a blind request instead of the full wire |
| `signer_unchecked` | No signer key resolver was given, so the message signature was not checked |
| `signer_key_unknown` | The message signer's key is unknown |
| `signer_key_revoked` | The message signer's key was revoked at the checkpoint time |
| `signer_key_expired` | The message signer's key had expired at the checkpoint time |
| `signer_format_not_allowed` | The signer's key record does not allow the message format |
| `signer_bad_signature` | The message signature does not verify |
| `log_unknown` | The receipt names a log the verifier does not trust |
| `bad_checkpoint` | The checkpoint is malformed or not signed by the log |
| `bad_inclusion` | The inclusion proof does not hold, or the checkpoint predates `attested_at` |
| `bad_timestamp` | The checkpoint is more than the MMD after `attested_at` |
| `log_revoked` | The log key was revoked at or before the checkpoint time |
| `unanchored_after_revocation` | After an attester or log key revocation, neither a pinned checkpoint nor a TSA anchor from before it holds the entry |
| `unanchored` | An outside anchor was required and none was given |
| `anchor_no_checkpoint` | The anchor names no checkpoint the receipt can use |
| `anchor_bad_inclusion` | The entry is not in the anchored checkpoint |
| `anchor_before_attestation` | The anchor is older than `attested_at` |
| `anchor_too_late` | The anchor is later than the MMD plus one anchoring period after `attested_at` |
| `anchor_bad_statement` | The anchor statement is malformed |
| `anchor_bad_tsa_list` | The anchor's time stamp list is malformed or too long |
| `anchor_wrong_digest` | The anchor's digest does not match its statement |
| `anchor_too_few_tsa` | Fewer time stamp authorities verify than required |
| `anchor_bad_ots` | The OpenTimestamps proof does not verify |
| `anchor_not_in_rekor` | A Rekor entry was required and the anchor has none |
| `anchor_invalid` | The anchor failed for another reason |

All three tables are frozen from version 0.2.0: a code is never renamed, removed or
given a new meaning. A later version may add codes.

Tools built on the protocol (proof packages, audit packs, file timestamps) have
their own codes, listed in `docs/vernot/TOOL-ERROR-CODES.md`.

## 15. Security considerations

### 15.1 Algorithms

ML-DSA-44 is NIST security category 2. The optional pre-hash formats (NQ
version 3, suite `0x04`) also rely on SHA-256 collision resistance, which is
the bar NIST category 2 is defined by. A collision would let one signature
cover two messages, so the pre-hash formats are never the default. X-Wing combines X25519 and ML-KEM-768
(category 3) so that confidentiality holds if either component holds
[XWING]. AES-256-GCM with a fresh key per message and a random 96-bit nonce
does not risk nonce reuse under one key. ML-DSA-44 is paired with a category 3 KEM because
signatures must resist forgery only until a message is accepted or attested,
while ciphertexts must stay confidential for years. Deployments needing
category 3 or 5 signatures can sign with NQ version 5 or 6 (Section 8.8);
encrypted messages at those levels need a future suite (Section 18).

Hybrid signatures. NQ version 4 and SJ1 with `alg` `MLDSA44-Ed25519` use the
composite of [RFC10073]: a forger must break both ML-DSA-44 and Ed25519. The
composite hashes the message with SHA-512 before both components sign, so it
also relies on SHA-512 collision resistance. The reference implementation uses
`@noble/curves` (2.5.2) for Ed25519, with strict (RFC 8032, not ZIP 215)
verification, and passes the [RFC10073] vectors.

X-Wing in this document is the KEM of [XWING], revision -11: 32-byte seed
secret keys expanded with SHAKE256, 1,216-byte public keys, 1,120-byte
ciphertexts, a 32-byte shared secret, and the combiner
`ss = SHA3-256(ss_M || ss_X || ct_X || pk_X || XWingLabel)`, with the label
`XWingLabel` = `5c2e2f2f5e5c` (ASCII `\.//^\`) last, `ss_M` the ML-KEM-768
shared secret, and `ss_X`, `ct_X`, `pk_X` the X25519 shared secret,
ciphertext and public key. Revisions -09 and -10 are byte-identical to -11. An
implementation MUST reproduce the three vectors of [XWING] Appendix C
(`test-vectors/xwing-kem-11.json`): keys from the seed, derandomised
encapsulation from `eseed`, and decapsulation. If a later revision or RFC
changes any byte, this document keeps -11 for suites `0x02` to `0x05`, and a
new suite adopts the change.

The reference implementation uses the `@noble/post-quantum` library (0.8.1) for
ML-DSA, ML-KEM and X-Wing, and Web Crypto for SHA-256 and AES-GCM. It passes
the [XWING] vectors. That library states it has no side-channel protection; see
Section 15.10.

### 15.2 Key derivation

Suites `0x01` and `0x02` derive the AES key as `SHA256(ss || label)`. For
suite `0x02` this is sound: `ss` is already the uniform 32-byte output of the
X-Wing SHA3-256 combiner, which binds the ML-KEM and X25519 secrets, the X25519
ciphertext and the recipient's X25519 public key. Hashing it with a fixed
label is a key-separation step, not an extractor, and `k` is never reused
because every message has a fresh encapsulation. What it lacks is binding to
the sender and recipient key IDs; that binding comes from the signature over
`A` and, in suite `0x03`, also from the HKDF `info` (Section 9.5). Suite `0x02`
stays as specified so existing messages keep verifying.

Why not HPKE. HPKE [RFC9180] in base mode with the X-Wing KEM [HPKE-PQ] would
give the same confidentiality, from a construction with more outside review.
Suite `0x03` differs in four ways. With a post-quantum KEM, HPKE
authenticates a sender only through a secret both sides already share, so an
ML-DSA signature is needed with either. The signature
here covers the header and the ciphertext, so a receiver checks who sent a
message before it uses its decryption key. `kc` commits to the message key, so
a recipient can prove one message to a third party (Section 15.5), which HPKE
with AES-GCM does not offer. And the post-quantum KEMs for HPKE are not yet
published as an RFC. The cost is a key schedule of our own. It is one HKDF call
over the KEM output with both key IDs and the nonce in `info`, and review of it
is welcome. A suite built on HPKE could be added later under a new suite byte.

### 15.3 What is and is not protected

In VERNOT-BQE, `type` and `confidence` are in the clear so routers can act
without decrypting. They are covered by the signature and by the AES-GCM AAD,
so they cannot be changed, but they can be read. Message size and timing are
also visible; suite `0x03` pads the ciphertext to a multiple of 256 bytes, which
hides small size differences only. Deployments for which the type itself is
sensitive should use a general type such as `agent_message`; a later suite may
move type and confidence inside the ciphertext.

VERNOT-J and VERNOT-N give no authenticity. Their digest is unkeyed and anyone
can recompute it after changing a message.

VERNOT-NQ gives no confidentiality.

### 15.4 Carried public keys

A VERNOT-BQE message may carry the sender's public key. A verifier MUST look the
key up by `key_id` in a trusted registry, or use a key it already trusts, and
MUST NOT accept the carried key as proof of identity. A message signed by an
attacker's key verifies against the attacker's carried key. When a message
carries a key (flags bit 0), the carried key MUST equal the resolved key byte
for byte, or the verifier rejects with `key_mismatch`. This applies to suites
`0x02` to `0x05` and to the disclosure check of Section 9.5. A suite
`0x01` wire MUST NOT have bytes after its signature.

Other signature schemes. Where a deployment also accepts Ed25519 keys outside
this protocol (for example a legacy API), a registry MUST refuse to register,
and a verifier MUST refuse to use, an Ed25519 public key that is not a canonical
encoding of a point in the prime-order subgroup. A small-order key lets one
signature verify for any message.

### 15.5 Signature binding

The suite `0x02` and `0x03` signatures cover every byte before them: suite,
flags, key IDs, message nonce, `sent_at`, KEM ciphertext, AES-GCM nonce,
ciphertext and tag, and in suite `0x03` the recipient key ID and `kc`.

Signing a ciphertext invites one attack: someone removes the signature, puts
their own key ID and signature in its place and passes the content off as theirs.
Suite `0x01` allows this (Section 9.4). Later suites do not. The sender key ID is
in the AES-GCM additional data, and from suite `0x03` also in the key schedule,
so a message with another sender key ID does not decrypt.

In suite `0x02` the signature covers only ciphertext, and AES-GCM is not
key-committing, so a recipient cannot prove to a third party what the
plaintext said. Suite `0x03` fixes this. `kc` commits to the message key `k`
and is signed, so a recipient proves the content by disclosing the wire and
`k`: the third party verifies the signature, checks `SHA256("vernot-bqe-v3-commit"
|| 0x00 || k) == kc`, and decrypts. The disclosed `k` MUST be 32 bytes.
Disclosure proves what the sender committed to, not that the recipient could
decrypt the message. Disclosing `k` reveals that one message only. No hash of the plaintext is sent, so a short or guessable message cannot
be confirmed by anyone who lacks `k`.

### 15.6 Replay across recipients

VERNOT-NQ versions 2 to 7, SJ1, batches, streams and BQE suites `0x03` to `0x05`
sign the recipient, and a verifier
MUST refuse a message addressed to someone else (`recipient_mismatch`). A
VERNOT-NQ version 1 message is not bound to a recipient and is valid at any
verifier, which is why version 1 is accepted only by policy.

### 15.7 Forward secrecy

VERNOT-BQE uses a static recipient key. Anyone who later obtains that key can
decrypt every message ever sent to it. Recipients SHOULD rotate X-Wing keys at
least as often as signing keys and destroy old secret keys once their messages
are processed.

### 15.8 Downgrade and stripping

A receiver that decodes suite `0x01` gives up the protections of suite `0x02`
(Section 9.4).

Suite `0x02` lacks the recipient binding and key commitment of suite `0x03`.
The suite byte is signed, so a path attacker cannot relabel a `0x03` message
as `0x02`; the risk is a sender choosing `0x02` on bad information. So:

- A sender MUST use suite `0x03` if the recipient's key record, from its
  trusted resolver (Section 12.2), lists `3`; otherwise `0x04` if it lists
  `4`; and `0x02` only if it lists `2` and neither `3` nor `4`. A record with
  no `suites` member means `[3]`. Signed records (Section 12.4) carry `suites`. A key document from the same channel as the
  message is not enough (Section 12.5), and a sender MUST NOT fall back to
  `0x02` because a `0x03` message failed.
- A receiver MUST reject suite `0x02` with `legacy_suite` unless its policy
  allows it, and SHOULD allow it only for named peers during a migration.

A path attacker can also strip an NQ signature and resend the message as
VERNOT-N, or strip an SJ1 envelope and resend its `message` as VERNOT-J;
Section 13 step 1 lets receivers refuse both.

A path attacker cannot turn a composite signature into a pure one: the composite
key and the pure key have different `key_id`s and record algorithms (Section
8.5). A verifier that requires hybrid signatures from a peer MUST refuse that
peer's pure-key messages by policy, the same way it requires a signed encoding
(Section 13 step 1); nothing on the wire forces a signer to use its composite
key. The same holds for BQE: a suite `0x05` message cannot be turned into suite
`0x03`, since the suite byte, context, key and signature length all differ.

No classic-only signature. Every signature a verifier relies on in this document,
on messages, receipts, checkpoints and key records, includes ML-DSA, or is
SLH-DSA (Section 8.9). There is no Ed25519-only key algorithm and no format a classic-only key may sign. A verifier MUST refuse
a key record whose `algorithm` is not listed in Section 12.2, and MUST NOT accept
a composite signature unless both components verify (Section 8.5), so dropping or
corrupting the ML-DSA half of a hybrid signature never leaves a valid classic
signature behind. Outside timestamps, transparency log anchors and witness
cosignatures that use classic algorithms (for example RFC 3161, Rekor or
Ed25519) are extra evidence only, as are the log's own ECDSA anchor signature
and Ed25519 witness note (Section 10.5); a verifier MUST NOT use them in place
of an ML-DSA signature.

### 15.9 Denial of service

ML-DSA verification and KEM decapsulation cost more than parsing. Verifiers
check framing first, decapsulate only after verifying, and SHOULD rate limit by
`key_id` and by source. A valid signer can fill a replay seen-set; verifiers
SHOULD cap it per `key_id` (Section 11.2).

### 15.10 Side channels

Implementations SHOULD use constant-time code for secret-dependent operations,
and MUST compare digests and tags in constant time. The reference JavaScript
library is not constant-time. Production recipients SHOULD decapsulate with a
constant-time implementation; Section 9.3 already limits decapsulation to
messages whose signature verified.

### 15.11 Validation is policy

Section 10 makes a signer responsible for checking what it signs. It does not
make content true. A verifier SHOULD treat a signature as accountability for the
signer, not as proof that the content is correct.

Validation checks run on untrusted content. A check that uses a language model
is itself exposed to prompt injection and MUST NOT be able to change what gets
signed. A check that fetches URLs (`fabricated_reference`) reveals content to
third parties (Section 16).

### 15.12 Attachments

No signature covers attachment bytes, and no encoding carries them; they travel
beside the message (for example as A2A file parts or MCP resources). An
attachment is authenticated only through a reference in signed metadata:

```json
"metadata": {
  "attachments": {
    "<name>": { "sha256": "<64 lowercase hex>", "size": <bytes>,
                "media_type": "<type/subtype>" }
  }
}
```

A receiver MUST hash each attachment it uses and compare the hash and size
with the signed entry, and MUST treat any attachment without a matching entry
as unauthenticated. The `attachments` member of VERNOT-J (Section 4) is
descriptive only and is not signed.

### 15.13 Formal analysis

Symbolic (Dolev-Yao) models are in `docs/spec/proofs/`, and
`docs/spec/proofs/README.md` is their status of record: it lists every lemma,
the observed result, the tool versions and how to rerun them. Proofs v2 (six
Tamarin 1.12.0 theories) cover NQ versions 1 to 3 and BQE suites `0x02` to
`0x04` against a registry with proof of possession, rotation, revocation and
key compromise; header fields in the events; the [XWING] combiner shape;
confidentiality with either X-Wing half revealed; disclosure (Section 15.5);
the sender suite rule and downgrade to suite `0x02`; and replay with a shared
seen-set and one clock per verifier (Section 11.2). Each property has a
mutant that removes the mechanism it depends on.

Proofs v2 found one gap: without the X-Wing challenge of Section 12.2, an
attacker could register an honest agent's published X-Wing key under its own
agent (unknown-key share). With the challenge, `recipient_agent_bqe` verifies;
the `NO_XWING_CHALLENGE` mutant keeps the trace. The disclosure lemma that a
disclosed key is the recipient's is false for an attacker signer, as Section
15.5 states, and true for an honest one.

Not modelled: NQ versions 4 to 7, SJ1 and suite `0x05` (Sections 6.6, 8.5, 8.8,
8.9, 9.8), batch and stream signing (Sections 8.6, 8.7), the receipt log, blind
attestation, registry caching, the revocation feed, grants and approvals. The
model takes AES-GCM to be key-committing, so it does not show what `kc` adds. A symbolic proof
assumes ideal primitives and says nothing about implementation bugs, side
channels or parsing.

### 15.14 Timestamp anchors

Anchoring (Section 10.5) proves that a checkpoint existed by a time, so the
operator cannot later rewrite history before it or backdate a fork, and it
makes a fork that is found provable to a third party. TSAs do not publish what
they stamp, so TSA tokens alone do not detect a split view. The Rekor entries
do: every anchor ever signed with the anchor key is listed in a public
append-only log, so a client that pins the anchor key can detect a split view that is
anchored. The 2 hour figure is the anchor interval, not a detection bound: it
holds only if a monitor retrieves and compares the anchored checkpoints within
that interval. One signed checkpoint, or one sibling hash on a path, shows
nothing; the conflict appears only when two signed views are compared.
Residual risks:

- A view the operator serves to one client and never anchors does not appear in
  Rekor, so no monitor finds it by listing Rekor. It is found only if the client
  gives the checkpoint it received to a monitor that also holds the other view.
  This draft defines no format for that hand-off (Section 17.3). A client that
  requires a recent anchor (Section 10.5) at least refuses a checkpoint the
  operator has not anchored.

- The Rekor search index is a service, not part of Rekor's signed log. A
  monitor can scan the log itself instead.
- Rekor inclusion proofs are not checked, so a split view by Rekor itself
  would go unseen; it needs Sigstore to collude with the operator.
- Receipt log checkpoints MAY carry outside witness cosignatures (Section
  10.5.1); the revocation feed does not yet.

The pins trust the named TSAs to keep their keys and clocks; requiring two
distinct pins limits the damage of one TSA failing.

## 16. Privacy considerations

The sender's `key_id`, the recipient's key ID (from suite `0x03` and in every
form with a `to`), type, confidence, size and timing are visible to anyone on the
path, even for VERNOT-BQE. So an observer without transport encryption learns
who writes to whom. Parties SHOULD carry messages over TLS. `key_id` is stable for the life of a key, so it can link
messages from the same agent. Registries SHOULD let owners control what
`agent_id` and `owner` reveal publicly. Seen-sets for replay protection hold only
key IDs, identifiers and times, and SHOULD be deleted after the window.
Attestation logs (Section 10.4) hold message hashes, not text. The stamp
service learns each agent key id's stamp times and volume, and the account
behind each request, also for blind requests (Section 10.4.1). A validation
check that fetches a cited URL tells that site the message mentioned it.

## 17. Implementation status

This section follows [RFC7942] and will be removed before publication.

### 17.1. TypeScript reference implementation

- Organization: Cipher & Row.
- Description: `src/vernot/` in the VERNOT open repository. VERNOT-J and
  canonical VERNOT-J, SJ1, VERNOT-N, NQ versions 1 to 7, batch and stream signing, BQE suites `0x02` to
  `0x05`, the JSON envelope, the replay store, `receiveVernot` (Section 13),
  the MCP and A2A bindings including signed A2A streaming (Sections 6.4 and
  6.5), attestation and the receipt log with blind attestation and the receipt
  header (Section 10.4), public timestamp anchors and witness cosignatures
  (Section 10.5), delegation grants, model provenance and human approvals
  (Sections 12.8 to 12.10), and key custody (Section 12.2.1). Published as npm `@vernotprotocol/sdk` 0.7.6.
- Maturity: pre-1.0; wire formats and error codes frozen from 0.2.0 (Section
  18). Internal review only; no independent audit yet. Seven witnesses run by
  others cosign the receipt log (Section 10.5.1).
- Coverage: passes every vector in Section 19, the [XWING] vectors and the
  [RFC10073] Appendix E vectors.
- Licensing: Apache-2.0, with the royalty-free patent pledge in `PATENTS.md`.
- Contact: the editor.

### 17.2. Python implementation

- Organization: Cipher & Row.
- Description: `kit/vernot-py/` in the same repository. VERNOT-J, canonical
  VERNOT-J, N, NQ versions 2 to 7 (7 with the `slh` extra), batch and stream
  signing, SJ1, the JSON envelope, the replay store, the MCP and A2A bindings
  (including streaming), BQE suites `0x03` and `0x05`, receipt, anchor and
  witness checks, blind attestation, delegation grants, model provenance and
  human approvals. Published as PyPI `vernot` 0.7.6.
- Maturity: pre-1.0, as 17.1.
- Coverage: passes the core vectors and the [RFC10073] vectors, and verifies,
  and is verified by, the TypeScript implementation. Not built: BQE suites
  `0x02` and `0x04`, NQ version 1.
- Licensing: Apache-2.0, as 17.1.
- Contact: the editor.

### 17.3. Known open items

- The revocation feed has no witness cosigning. The receipt log has seven outside
  witnesses, all from a staging list and six of them Ed25519 (Section 10.5.1). Until
  there is a quorum of witnesses that clients can rely on, a log operator could
  show different clients different views (Section 10.4).
- The reference witness keeps its state and refuses a conflict across a
  restart in its own tests (Section 10.5.1). The witnesses run by others have
  not been put through that test. The offline verifier can require named witnesses and fails
  closed without them.
- The reference implementation has a monitor that takes a checkpoint from any
  client over HTTP and publishes conflicts. The request format is not defined
  here, so another implementation has nothing to conform to (Section 15.14).
- No independent audit has been done. The 1.0 freeze does not wait for one; a
  finding that changes the protocol would lead to version 1.1.
- Key custody proofs (Section 12.2.1) were tested with the makers' own sample
  proofs and constructed ones, not with a device under the editor's control.
  Only the TypeScript implementation checks them. Both check the log entries.
- The SCITT mapping (Section 10.4.3) is a sketch; nothing implements it.
- The reference registry does not register SLH-DSA keys, and does not list `NB` or
  `NS` for a composite key. Both work today only with a pinned key (Section 12.5).

## 18. Versioning and extensibility

The version byte selects the encoding; the BQE suite byte selects algorithms.
A change that alters bytes on the wire gets a new version byte or suite;
existing ones are never redefined. The document history lists what each draft
added. Planned:

- **N version 2:** an array tag; `digest_v2` (Section 6.2).
- **Stronger composites:** ML-DSA-65 + Ed25519 for parties that require
  category 3 signatures.

From version 0.2.0 the wire formats and error codes are frozen. The version
bytes, BQE suites, signing contexts and the vector files that pin their bytes
are listed in `docs/spec/formats-frozen.json`, and the codes of Section 14 in
`docs/spec/error-codes.json`; the reference implementation's tests fail if
either drifts. A later version only adds.

Codebooks grow only by adding codes. An encoder MUST NOT write a new code to a
peer whose key record does not list a `codebook_version` that defines it
(Section 5.4), and otherwise writes the literal form. New VERNOT-J members are defined only by a
later version of this document.

### 18.1 Why this draft describes legacy forms

NQ version 1 and BQE suites `0x01` and `0x02` were produced by the reference
implementation before this draft and exist in stored records and audit trails.
They are described so those records can still be checked, not so new systems
use them: suite `0x01` is decode-only and refused by default, NQ version 1 and
suite `0x02` are accepted only by policy, and no encoder defaults to them.
Version 1.0 will move all three to an archive-only appendix (Section 18.4).

### 18.2 Governance

Cipher & Row maintains this draft and also runs a hosted service built on it.
To keep the protocol open to everyone:

- The text, test vectors and reference code are open. Anyone may implement
  them without a fee, on the patent terms in the intellectual property note,
  and conformance is self-declared (Section 19).
- Protocol names (`vernot/envelope`, `vernot://`, `https://vernot.dev/ext/`) carry no
  vendor name, and no hosted product is needed to use the protocol.
- Changes are proposed and discussed in public on the specification
  repository, with a dated change log, before they enter a draft.
- Venue (decided 3 Dec 2026): an individual Internet-Draft, with the
  authors keeping change control (no working group adoption), intended for
  the Independent Submission stream, and a proposal to the Linux Foundation
  A2A and MCP communities as an extension.
- Patents: Cipher & Row has a US patent pending that may cover this document.
  It has filed an IPR disclosure under BCP 79. Licensing terms for implementers are
  royalty-free and irrevocable, binding on future owners of the patents, and
  ending only for a party that sues over patents (see the
  intellectual property note at the start of this document).

### 18.3 Reserved extension points

These points are reserved so that later versions can add features without a
new wire format. A name or code that this document defines elsewhere (for
example a metadata key in Section 12) keeps that meaning. Until a later version
defines the rest, senders MUST NOT use them and receivers treat them as
described.

| Point | Reserved | A receiver today |
| --- | --- | --- |
| Metadata keys (Section 7.4) | Every literal key that starts with `vernot.` | Preserves and verifies it like any key, and MAY ignore its meaning |
| Message type codes (Section 5.1) | `0x40`–`0x4F`, for protocol messages | Rejects with `unknown_type` |
| Attestation `ext` members (Section 10.4) | Every name that starts with `vernot.`, except `vernot.policy_sha256` and `vernot.policy_v` (defined in 10.4) and the three `vernot.custody_` names (defined in 12.2.1) | Ignores it |
| Key record fields (Section 12.2) | Every field that starts with `vernot_`, except `vernot_custody` (defined in 12.2.1) | Ignores it |

The reference operator's agent controls (a closed product built on this
protocol, not part of it) already sign messages that carry these metadata keys:
`vernot.effect`, `vernot.payload_sha256`, `vernot.approval`,
`vernot.approval_via`, `vernot.decision`, `vernot.reason`, `vernot.flight`,
`vernot.revoke`, `vernot.root_intent`, `vernot.event`, `vernot.tool_key`,
`vernot.adapter`, `vernot.agent_report`, `vernot.plan_draft` and `vernot.agent`. This
document does not define their values. Other senders MUST NOT use these names;
a receiver handles them like any reserved key above. A later version that
defines one of them keeps the meaning it has today.

Parties MUST NOT give their own meaning to a reserved name. Private
extensions use another prefix, for example a reverse domain name
(`com.example.flag`).

### 18.4 Stability labels

Decided on 24 December 2026 for version 1.0. The labels become a promise when
1.0 is published, planned for January 2027.

| Label | Formats | Promise from 1.0 |
| --- | --- | --- |
| Stable | Message model and registries (Sections 4, 5), VERNOT-J and its digest (Sections 6.1, 6.2), the JSON envelope and the MCP and A2A bindings (Sections 6.3 to 6.5), VERNOT-N (byte `0x0E`), NQ version 2 (byte `0x11`), VERNOT-BQE (byte `0x08`) with suite `0x03`, validation before signing (Sections 10.1 to 10.3), freshness and replay (Section 11), keys (Sections 12.1 to 12.7, except 12.2.1 and 12.4.1), verification and error codes (Sections 13, 14) | Never withdrawn or redefined. The text changes only to fix errors |
| Experimental | SJ1 (Section 6.6), NQ version 3 (byte `0x12`), version 4 (byte `0x13`), version 5 (byte `0x16`), version 6 (byte `0x17`) and version 7 (byte `0x18`), batch signing (byte `0x14`, Section 8.6) and stream signing (byte `0x15`, Section 8.7), BQE suite `0x04` and suite `0x05`, attestation and the receipt log (Section 10.4), anchors and witnesses (Section 10.5), key custody (Section 12.2.1), the registry snapshot (Section 12.4.1), grants, provenance, approvals, provider formats and signed acceptance (Sections 12.8 to 12.12) | Optional. Never redefined, but a later version may withdraw one. Conformance does not require any |
| Archive | NQ version 1 (byte `0x0F`), BQE suite `0x01` and suite `0x02` | Not produced from 1.0. Read by policy, for stored records (Section 18.1) |

An implementation that does not carry messages over MCP or A2A need not
implement that binding. An Experimental feature becomes Stable after two
independent implementations interoperate on it and it is covered by the formal
models (Section 15.13) or an outside review.

Until 1.0 the rules elsewhere in this document stand, including the `0x02`
fallback of Section 15.8. Version 1.0 removes that
fallback, and makes the NQ
version 1 and suite `0x02` vectors of Section 19 apply only to implementations
that read Archive formats.

The labels by version byte, suite and signing context are in
`docs/spec/formats-frozen.json`.

## 19. Test vectors

Test vectors live in `test-vectors/` in the reference repository:

- `vernot-core.json`: VERNOT-J digests, VERNOT-N wire bytes, VERNOT-NQ version 1
  and 2 messages, and VERNOT-BQE suite `0x02` and `0x03` messages made from
  fixed seeds, with the keys needed to verify and decrypt them, plus tampered
  copies that MUST fail with the listed error. NQ version 2 vectors are
  addressed to the key ID `recipient_signing_key_id_hex`. Its `verifier`
  member gives the settings (below); the signer key is given directly, so a
  changed `key_id` gives `key_mismatch`.
- `vernot-v1.json` (generator `generate-v1-vectors.mjs`, deterministic, built
  from this text and not from the reference code). `bqe3_key_schedule` is one
  suite `0x03` message with every value of Section 9.5: the derandomised
  encapsulation seed, `ct`, `ss`, `k`, `kc`, `A`, `T`, `Pt`, `C`, the tag and
  `SHA256(U)`. `bqe3` are signed suite `0x03` messages from a sender that
  breaks one rule at a time (padding, length, commitment, tag, the members of
  `T`, its timestamp). `envelope` covers Section 6.3; `policy` covers
  `signature_required`, `bad_digest` and `unavailable` (Section 13);
  `reply_signer` covers `wrong_signer` (Section 6.4): `signer` is the record of
  the key that signed a reply, `expected` what the client knows of the server.
  Its `verifier` gives the settings, changed by each `policy` vector's own
  (`registry` or `replay_store` set to `unreachable` means it cannot be
  reached). Each vector starts with an empty seen-set.
- `vernot-negative.json`: negative and boundary vectors, each tagged with its
  section. `n_decode_reject` are VERNOT-N bytes a decoder MUST
  reject with the listed code; `n_decode_accept` are boundaries it MUST accept.
  Both test the decoder only: their last 32 bytes are zero, not a digest, and
  no digest check is applied. `confidence_encoding` pins Section 7.1 rounding;
  `verify` runs a conforming verifier (Section 13) with the settings in
  `verifier_defaults`, changed by each vector's `verifier`, through one or
  more `deliveries`, each a `clock` time and an `expect`ed result. A vector
  with `shares_state_with_previous` keeps the previous vector's seen-set;
  every other vector starts empty. It covers version and suite dispatch,
  framing, key status, signature, recipient, decoded body, inner timestamp,
  the freshness window edges and replay.
- `xwing-kem-11.json`: the [XWING] Appendix C vectors (Section 15.1).
- `vernot-custody.json` (generator `generate-custody-vectors.ts`): the
  challenge of Section 12.2.1 for given owners, agents and keys, with the text
  that is hashed, well-formed and malformed `vernot_custody` records, and the
  `ext` members each gives. `custody/` holds real proofs from Android, Apple
  and a TPM, for a registry that checks them.
- `vernot-custody-log.json` (generator `generate-custody-log-vectors.mts`): the
  log entries of Section 12.2.1: hashes, single proofs that verify and ones that
  are tampered, missing, backdated or replayed for another key, and feeds that
  mix custody entries with revocations, each with the result.
- `vernot-proof-package.json`: packages of receipts, messages and keys for a
  third party, with the verdict for each. The package is a tool of the
  reference implementations and not part of this protocol.
- `vernot-audit-pack.json`: audit packs and a folder of scheduled exports, with
  the verdict for each. Also a tool, not part of this protocol.
- `vernot-file-anchor.json` (generator `generate-file-anchor-vectors.mts`):
  records that date a file with [RFC3161] tokens and an OpenTimestamps proof,
  with the verdict for each. Also a tool, not part of this protocol.
- `rfc10073-mldsa44-ed25519.json`: the id-MLDSA44-Ed25519-SHA512 key pair and
  signatures of [RFC10073] Appendix E (Section 8.5), with and without context.
- `vernot-sj-nq4.json`: canonical VERNOT-J texts (Section 6.1), SJ1 envelopes
  for both algorithms (Section 6.6) and NQ version 4 wires (Section 8.5), with
  tampered copies and their expected results. Its `verifier` member gives the
  clock, window, recipient and trusted keys; each vector starts with an empty
  seen-set.
- `vernot-bqe5-stream.json`: BQE suite `0x05` (Section 9.8) wires from fixed
  seeds with the record each is judged against (`algorithm`, `formats`) and the
  expected result, a disclosure key for the first (Section 9.6), and signed
  A2A streams (Section 6.5): for an ML-DSA-44 agent (binary) and a composite
  agent (`format: "json"`), an intact recorded stream and tampered copies
  (dropped, reordered, repeated, cut short, flag flipped, text changed,
  unknown result inserted). `expect` lists what the client passes on: `ok`
  per event, or `error:<code>` for the JSON-RPC error that ends the stream.
  Its `note` gives the clock and the other settings.
- `vernot-gaps.json` (generator `generate-gap-vectors.mjs`, deterministic):
  the points a reader building from this document alone had to guess. JCS
  number and object forms (Section 6.1), I-JSON number limits (Section 4),
  deterministic HashML-DSA-44 signatures with `M'` written out (Section 8.4),
  N decode and BQE framing error precedence (Sections 7.1, 9.5), and the
  envelope `wire` alphabet (Section 6.3).
- `vernot-batch-stream.json` (generator `generate-batch-stream-vectors.mjs`,
  deterministic signatures): a batch of five messages with each inclusion
  proof (Section 8.6) and tampered copies, and a signed stream (Section 8.7)
  with dropped, swapped, repeated, changed and cut short copies. `delivered`
  lists the frames a receiver passes on and `result` the stream's end state.
- Other files there (`vernot-b.json`) cover encodings outside this document
  and are not part of conformance.
- `vernot-mcp-meta.json` (generator `generate-mcp-meta-vectors.ts`): signed
  `vernot.` `_meta` members on an MCP `tools/call` (Section 6.4). `calls` are
  full plain params from one ML-DSA-44 key (NQ version 2): verify the envelope
  with the `verifier` settings, then bind; `expect` is `ok` or the binding
  error (changed, swapped, dropped and added `vernot.cap`, a changed
  `vernot.session`, and a changed unsigned member, which still passes).
  `bqe_calls` are BQE suite `0x03` calls to `recipient_xwing`: open and verify,
  then bind as BQE; the plain params carry no arguments and no `vernot.`
  member, an `ok` binding returns `expect_arguments` and `expect_meta`, and a
  `vernot.` member in plain (equal or changed) or plain arguments left in is
  `binding_mismatch`. `bindings` test the binding step alone from a given
  `signed_content`.
- `vernot-blind.json` and `vernot-blind-negative.json` (generators
  `generate-blind-vectors.ts`, `generate-blind-negative-vectors.ts`): blind
  stamp requests (Section 10.4.1). The negative file has ten request cases
  (flipped `mu`, signature or `key_id`, another signer's key, an NQ version 1
  wire, a wrong tag, a truncated request, a receipt for a different `mu`, a
  changed kept wire), nine salted value digest cases (re-serialization,
  flipped salt, changed value, upper-case or short salt, an integer above
  2^53 - 1) and receipt key rotation. The fixed wire's message id is a test id;
  a real blind-stamped id needs 96 CSPRNG bits.
- `composite-small-order.json`: a composite signature whose Ed25519 key has small
  order, which MUST be refused (Section 8.5).
- `vernot-stream-stamp.json`: attesting one frame of a stream (Section 10.4.4).
- `vernot-provenance.json` and `vernot-norm.json`: model provenance (Section
  12.9) and provider normalization (Section 12.11), with invalid values.
- `vernot-prehash.json`: the optional pre-hash formats (Sections 8.4, 9.7,
  12.2). A HashML-DSA-44/SHA-256 known answer with `M'` written out, then NQ
  version 3 and suite `0x04` messages that MUST verify for a key whose
  `formats` lists them, and MUST fail with `format_not_allowed` when it does
  not, or `bad_signature` when relabelled between pure and pre-hash.

Verifier settings (`verifier` in the core file, `verifier_defaults` in the
negative file; the pre-hash file states them in its `note`):

- `key_mode`: `direct` (the signer public key is passed in, Section 8.2) or
  `registry` (resolved by `key_id`, Section 12; `signer_status` sets the
  record's status, and `unknown` means no record);
- `own_key_ids`: the verifier's own signing key IDs, for NQ `to`;
- `own_xwing_key_ids`: its own X-Wing key IDs, for the BQE recipient key ID
  (the X-Wing secret key is `recipient_secret_key_b64`);
- `accept_broadcast`, `allow_legacy_nq`, `allow_bqe_suite2`: the policies of
  Sections 8.3, 8.1 and 15.8;
- `window_ms`, `skew_ms`: `W` and `K` (Section 11.2); `mode`: `live` or
  `archive` (Section 11.4).

Wires are base64 (`wire_b64`, RFC 4648 Section 4, padded) or hex
(`wire_hex`, lowercase). A tampered copy names the byte it changes
(`byte_offset`, or `from_end` counted from the end) and either XORs it with
`xor` or sets it to `set`. To run the core BQE vectors, a verifier sets its
clock to each vector's `sent_at` (the NQ vectors use the message `timestamp`). Signing keys are generated with
ML-DSA-44 `KeyGen_internal(seed)` from FIPS 204 using the 32-byte seed given;
the X-Wing secret key is the 32-byte seed form of [XWING].

`src/vernot/__tests__/coreVectors.spec.ts` checks the reference code against
the vectors. `negativeVectors.spec.ts`, `xwingPinned.spec.ts`,
`prehash.spec.ts`, `bqe5StreamVectors.spec.ts`, `mcpMetaVectors.spec.ts` and `v1Vectors.spec.ts` check the other files. A second implementation is conformant to this draft when it produces the
same VERNOT-J digests and VERNOT-N bytes, accepts every valid NQ and BQE
vector, returns the listed result for every vector in `vernot-negative.json` and for
the `bqe3` and `envelope` vectors in `vernot-v1.json`,
and passes the X-Wing vectors. An implementation that offers the pre-hash
formats also returns the listed result for every vector in
`vernot-prehash.json`; one that offers suite `0x05` or signed A2A streaming,
for the matching part of `vernot-bqe5-stream.json`. Decoded messages are compared with the equality
of Section 4.

Conformance is self-declared and free: an implementation that passes the
vectors may say it implements draft-cipherandrow-vernot (any revision). This document defines no
certification, badge, mark or paid tier. Hosted services such as attestation
(Section 10.4) are products built on the protocol, not part of it.

No vector gives `bad_timestamp`: a binary encoding cannot carry one, and
VERNOT-J is unsigned. The registry record of Section 12.2 has no vector file of
its own yet.

All key material in the vectors is generated from published seeds and is for
testing only.

## 20. IANA considerations

### 20.1 VERNOT code points

This document asks IANA for no new registry. A document on the Independent
Submission stream cannot create one of this kind [RFC8726]. The code points
below are assigned by this document and its later versions, and the editor keeps
the current list in the reference repository, in `docs/spec/formats-frozen.json`
and `docs/spec/error-codes.json`. Anyone can ask for a new value there in
public. If this work moves to the IETF stream, the tables can become IANA
registries.

| Code points | Defined in | Rule for new values |
| --- | --- | --- |
| Message types | Section 5.1 | `0x01`-`0x7F` a later version of this document; `0x80`-`0xEF` reserved; `0xF0`-`0xFE` private use; `0x00`, `0xFF` never assigned |
| ID prefixes | Section 5.2 | A later version; `0x00` raw ID |
| Metadata keys and values | Sections 5.3, 5.4 | A later version; each entry names its codebook version |
| Version bytes | Section 5.5 | A later version, with test vectors |
| BQE suites and flags | Sections 5.6, 9.1, 9.5 | A later version, with test vectors |
| Signature contexts | below | A later version; a context is never reused for a different signed or hashed input |
| Error codes | Section 14 | A later version |
| Validation profiles | `vernot-base-1` (Section 10.1), `vernot-core@1` (Section 10.4), `vernot-blind@1` (Section 10.4.1) | Anyone, under a name of their own; names that start with `vernot-` are reserved |

A new value never redefines an existing one.

The contexts are `vernot-anchor-v1`, `vernot-approval-v1`, `vernot-attest-batch-v1`, `vernot-attest-v1`, `vernot-bqe-v2`, `vernot-bqe-v3`, `vernot-bqe-v4`, `vernot-bqe-v5`, `vernot-checkpoint-v1`, `vernot-custody-log-v1`, `vernot-custody-v1`, `vernot-grant-revocation-v1`, `vernot-grant-status-v1`, `vernot-grant-usage-v1`, `vernot-grant-v1`, `vernot-nb-v1`, `vernot-nq-v2`, `vernot-nq-v3`, `vernot-nq-v4`, `vernot-nq-v5`, `vernot-nq-v6`, `vernot-nq-v7`, `vernot-ns-v1`, `vernot-register-v1`, `vernot-registry-v1`, `vernot-sj-v1`
and `vernot-xwing-pop-v1`.

### 20.2 Media types

IANA is asked to register two media types in the vendor tree, which is open to
any producer [RFC6838]. The standards tree would need IESG approval for a
document on this stream.

- `application/vnd.vernot+json`: a VERNOT-J message (Section 6.1) or the JSON
  envelope of Section 6.3. Required and optional parameters: none. Encoding:
  UTF-8 JSON. Security considerations: Section 15 of this document; a VERNOT-J
  message is not authenticated. Interoperability: see Section 5.5 on the first
  byte. Fragment identifiers: as for `application/json`.
- `application/vnd.vernot`: a binary VERNOT message (Sections 7 to 9), identified
  by its first byte (Section 5.5). Required and optional parameters: none.
  Encoding: binary. Security considerations: Section 15. Interoperability and
  fragment identifiers: none.

Both: published specification, this document; applications, AI agent
messaging; intended usage, common; restrictions on usage, none; contact, author
and change controller, the document editor.

### 20.3 Well-known URI

IANA is asked to register this entry in the "Well-Known URIs" registry
[RFC8615]:

- URI suffix: `vernot-keys.json`
- Change controller: the document editor
- Specification document: this document, Section 12.7
- Status: provisional
- Related information: none

### 20.4 HTTP fields

IANA is asked to register these entries in the "Hypertext Transfer Protocol
(HTTP) Field Name Registry" [RFC9110]:

| Field name | Status | Reference |
| --- | --- | --- |
| `Vernot-Receipt` | provisional | Section 10.4.2 |
| `Vernot-Stamp` | provisional | Section 10.4.2 |

### 20.5 Names not registered

The A2A extension names `https://vernot.dev/ext/keys/v1` and
`https://vernot.dev/ext/sign/v1` (Sections 6.5, 12.5) are `https` URIs in a
domain the editor controls, so they need no registration. Implementations
compare them as exact strings and MUST NOT fetch them to process a message.

Drafts up to 02 used `urn:vernot:ext:keys:v1` and `urn:vernot:ext:sign:v1` for
the same two extensions. `vernot` is not a registered URN namespace. A receiver
MUST accept the older names as equal to the new ones. A sender SHOULD list both
forms in an `A2A-Extensions` header and publish its key document under both
names on an Agent Card, so that older receivers find them.

The MCP resource `vernot://keys/public` (Sections 6.4, 12.5) keeps its own
scheme. MCP says that a server should use an `https` resource URI only when the
client can load the resource from the web itself, and each server here returns
its own key document. `vernot` is not a registered URI scheme; a provisional
registration [RFC7595] is possible before version 1.0.
The MCP `_meta` key `vernot/envelope` is not registered here either, and may
move to a reverse DNS prefix.

## 21. References

### 21.1 Normative

- [FIPS180-4] NIST, Secure Hash Standard (SHS), FIPS 180-4, 2015.
- [FIPS203] NIST, Module-Lattice-Based Key-Encapsulation Mechanism Standard, FIPS 203, 2024.
- [FIPS204] NIST, Module-Lattice-Based Digital Signature Standard, FIPS 204, 2024.
- [FIPS205] NIST, Stateless Hash-Based Digital Signature Standard, FIPS 205, 2024.
- [SP800-38D] NIST, Recommendation for Block Cipher Modes of Operation: Galois/Counter Mode (GCM) and GMAC, SP 800-38D, 2007.
- [RFC2119] Bradner, S., Key words for use in RFCs to Indicate Requirement Levels, BCP 14, RFC 2119.
- [RFC8174] Leiba, B., Ambiguity of Uppercase vs Lowercase in RFC 2119 Key Words, BCP 14, RFC 8174.
- [RFC8259] Bray, T., The JavaScript Object Notation (JSON) Data Interchange Format, RFC 8259.
- [RFC3339] Klyne, G. and C. Newman, Date and Time on the Internet: Timestamps, RFC 3339.
- [RFC5869] Krawczyk, H. and P. Eronen, HMAC-based Extract-and-Expand Key Derivation Function (HKDF), RFC 5869.
- [RFC7493] Bray, T., The I-JSON Message Format, RFC 7493.
- [RFC4648] Josefsson, S., The Base16, Base32, and Base64 Data Encodings, RFC 4648.
- [RFC8785] Rundgren, A., Jordan, B. and S. Erdtman, JSON Canonicalization Scheme (JCS), RFC 8785.
- [RFC6901] Bryan, P., Zyp, K. and M. Nottingham, JavaScript Object Notation (JSON) Pointer, RFC 6901.
- [RFC8032] Josefsson, S. and I. Liusvaara, Edwards-Curve Digital Signature Algorithm (EdDSA), RFC 8032.
- [RFC10073] Ounsworth, M., Gray, J., Pala, M., Klaussner, J. and S. Fluhrer, Composite Module-Lattice-Based Digital Signature Algorithm (ML-DSA) for Use in X.509 Public Key Infrastructure, RFC 10073, November 2026.
- [FIPS202] NIST, SHA-3 Standard, FIPS 202, 2015.
- [RFC3161] Adams, C., Cain, P., Pinkas, D. and R. Zuccherato, Internet X.509 Public Key Infrastructure Time-Stamp Protocol (TSP), RFC 3161.
- [RFC9162] Laurie, B., Messeri, E. and R. Stradling, Certificate Transparency Version 2.0, RFC 9162.
- [RFC9651] Nottingham, M. and P-H. Kamp, Structured Field Values for HTTP, RFC 9651.
- [XWING] Connolly, D., Schwabe, P. and B. E. Westerbaan, X-Wing: general-purpose hybrid post-quantum KEM, Internet-Draft draft-connolly-cfrg-xwing-kem-11, 23 September 2026. Work in progress. Byte-identical to -09 and -10 (Section 15.1).
- [A2A] Agent2Agent (A2A) Protocol Specification, version 1.0.
- [C2SP] C2SP, tlog-checkpoint, signed-note, tlog-cosignature and tlog-witness specifications.
- [MCP] Model Context Protocol Specification, revision 2026-07-28.
- [RFC7515] Jones, M., Bradley, J. and N. Sakimura, JSON Web Signature (JWS), RFC 7515.
- [JOSE-MLDSA] Prorock, M. and O. Steele, ML-DSA for JSON Object Signing and Encryption (JOSE) and CBOR Object Signing and Encryption (COSE), RFC 9964, May 2026.

### 21.2 Informative

- [OTS] OpenTimestamps, https://opentimestamps.org.
- [REKOR] Sigstore, Rekor transparency log, https://docs.sigstore.dev/logging/overview/.
- [RFC4082] Perrig, A., Song, D., Canetti, R., Tygar, J. D. and B. Briscoe, Timed Efficient Stream Loss-Tolerant Authentication (TESLA): Multicast Source Authentication Transform Introduction, RFC 4082.
- [GR97] Gennaro, R. and P. Rohatgi, How to Sign Digital Streams, Advances in Cryptology, CRYPTO 1997, LNCS 1294.
- [HPKE-PQ] Barnes, R. and D. Connolly, Post-Quantum and Post-Quantum/Traditional Hybrid Algorithms for HPKE, Internet-Draft draft-ietf-hpke-pq-05, July 2026. Work in progress.
- [NOA-RECEIPT] Toraman, T., A SCITT Profile for AI-Agent Action Receipts, Internet-Draft draft-noa-scitt-ai-agent-receipt-01, August 2026. Work in progress.
- [ACTA-RECEIPT] Farley, T., Signed Decision Receipts for Machine-to-Machine Access Control, Internet-Draft draft-farley-acta-signed-receipts-04, November 2026. Work in progress.
- [RFC6838] Freed, N., Klensin, J. and T. Hansen, Media Type Specifications and Registration Procedures, BCP 13, RFC 6838.
- [RFC7595] Thaler, D., Ed., Hansen, T. and T. Hardie, Guidelines and Registration Procedures for URI Schemes, BCP 35, RFC 7595.
- [RFC8615] Nottingham, M., Well-Known Uniform Resource Identifiers (URIs), RFC 8615.
- [RFC8726] Farrel, A., How Requests for IANA Action Will Be Handled on the Independent Stream, RFC 8726.
- [RFC9110] Fielding, R., Ed., Nottingham, M., Ed. and J. Reschke, Ed., HTTP Semantics, STD 97, RFC 9110.
- [RFC9180] Barnes, R., Bhargavan, K., Lipp, B. and C. Wood, Hybrid Public Key Encryption, RFC 9180.
- [RFC9421] Backman, A., Ed., Richer, J., Ed. and M. Sporny, HTTP Message Signatures, RFC 9421.
- [RFC9052] Schaad, J., CBOR Object Signing and Encryption (COSE): Structures and Process, STD 96, RFC 9052.
- [RFC9942] COSE (CBOR Object Signing and Encryption) Receipts, RFC 9942, June 2026.
- [RFC9943] An Architecture for Trustworthy and Transparent Digital Supply Chains, RFC 9943, June 2026.
- [RFC7942] Sheffer, Y. and A. Farrel, Improving Awareness of Running Code: The Implementation Status Section, RFC 7942.
- [BCP78] Bradner, S., Ed. and J. Contreras, Ed., Rights Contributors Provide to the IETF Trust, BCP 78, RFC 5378.
- [RFC8179] Bradner, S. and J. Contreras, Intellectual Property Rights in IETF Technology, BCP 79, RFC 8179.

## Appendix A. Worked example: NQ version 2

This is vector `nq2[3]` from `test-vectors/vernot-core.json`, copied here so a
reader can check one message by hand.

Keys (Section 19): the signer's ML-DSA-44 key is `KeyGen_internal` of the ASCII
seed `"vernot test signer key 1"` zero-padded to 32 bytes.

```
signer key_id
  01f048573309f032e728a19114b2e985e33f7533207465f2cc86905f85234e75
recipient key_id
  502150895dd73951266a9d7673225c697867bc2b6c3feeb3535fc7bcf2fd29c2
verifier clock    2026-12-03T12:00:03.000Z
```

Message (VERNOT-J):

```json
{
  "id": "msg_8f14e45fceea167a5a36dedd4bea2543",
  "type": "tool_call",
  "content": "Call search_invoices with quarter=Q3 and status=unpaid.",
  "confidence": null,
  "timestamp": "2026-12-03T12:00:03.000Z",
  "metadata": {
    "tool": "search_invoices",
    "attachments": {
      "q3.csv": {
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "size": 1024,
        "media_type": "text/csv"
      }
    }
  },
  "signature": "ca7c439233b305be2c50eaf840fbfb2824928ba90f4e3f0aae0ef5a12002c0e6"
}
```

Wire, 2764 bytes: `P` (Section 8.3) is bytes 0 to 279, `to` is bytes 280 to 311, `key_id` is bytes
312 to 343, and the ML-DSA-44 signature (context
`vernot-nq-v2`, over `P || to || key_id`) is the last 2,420 bytes.

```
1132ffff0000246d73675f386631346534356663656561313637613561333664
6564643462656132353433000001a23bc6a1b8003743616c6c20736561726368
5f696e766f69636573207769746820717561727465723d513320616e64207374
617475733d756e706169642e0002000004746f6f6c03000f7365617263685f69
6e766f6963657300000b6174746163686d656e747305000100000671332e6373
7605000300000673686132353603004061616161616161616161616161616161
6161616161616161616161616161616161616161616161616161616161616161
6161616161616161616161616161616100000473697a65014090000000000000
00000a6d656469615f74797065030008746578742f637376502150895dd73951
266a9d7673225c697867bc2b6c3feeb3535fc7bcf2fd29c201f048573309f032
e728a19114b2e985e33f7533207465f2cc86905f85234e75d5fc815e9a042457
6d9d71beada688d26e45e76c1749207af14f13a8273b9bdf4cd73dcccd367fdf
2f84db5ac84e1faf530fbcfd1c832cac16e4e7c5bdfb08e3a421a6c0b48eae1b
fc0bb17a8825fd8d15a173c48996c766c36e0765e6adad5406bad1aa168d17cb
19911b25eb6019e5fb4be29dc9a4e308ee8cd7abc5980964f0562efe2e00fbe9
ee7f6cdf67b17703c57348246eac163892083c8ad1f4b658db9dad3f11e3994c
ed626bf4276da77a6b49204fd3a073050245519114ea7d85e310471b7059dd76
29528cdde2a61f9be464f35690ea4830ed73956d4fbdef971085e648b1558451
d77b87979f5043a6340348e937e90ec1771ab3fb054550b6db7e2332a4e075ba
aff25c3986b02706e651408679628803824a41ce5df85ecd6f49a1c23f928d6c
92173fcc92b697ed2d502a954e7f7167216fbdd4c7fa5fb81be8b0bba8a4186f
af0792590724b75657cf2daadc73f7ebd240860ae33ab9d0518a0b6790fdaf14
7d679e8a96d04ecced7446ed6e3183e52a4531c9dba0a62cd84c8d70e4c334f1
981e7ca5aeafebef3bd3b832941ee80d02ff575646c19f11dd211b6cf01411db
8e1e9ffe52cb419da81797ce28b63e3e6227d3e460388a8bbc5223d9e9a36e11
b40f71fabd074c85be04a791bdf3d1c4cdae63d33501da20872307989e1cf11d
eca4ec2492a37702c17ea648652de271dd1dbab175810620d3aed2e1f0cd49c4
8d04aba4054d17537ee9f86ea4ac45ee8c1994d4b1024150f53a67595c5f92c7
29f4b800f97d4ed7976a884b1587995a9c8d1c480b6b1bd593f15224d72cc85e
e5422e84e2e659e2f2348dfded32b3e857468ee2cd4866d92cd95a65357ba167
4e003be39d2536d620deb346f19675ee6355deef6f0ef7d26b9bca16eb0ccccd
9e8a9e24f1f57b636422b06572ee65a4334c354b9208e65ef4fdb1601459d2d3
a613a4a066563b760924936a658e16d082301f44887b71c010127fa5a37adeed
590ed8b45f9ab3f4ce8be4c7b55c056822375b194f50b19c9f0fc4e13b9ad8ad
e4bc962e1cd5f26e6844100169beaa4dd7734230be5f59f67de963f569ee7891
88bd1baf316c9d8f153e936a3f0b25384599e2a51d651b8b3580186278ef3c04
3c3104173f2ef627fae26f98461811f27aeb4eb534bbb405437c686d091eb59b
8a5941942af8714562cdf72b2b0e14a63764aaf7193ee1be24c3d60f55f79463
1fc906c01573de698a9e9cee530a36de941d211514007d1008c50ccbbae60a7c
62ee51857c75e407c782c4b0efa1269d9b404351dae9d423c3872b26d7ec632c
325e7b19d84d2f5809173970599aa3a4077e65908011cd796d2c6a5f6305bde9
3fecab14f680ac33667a6bef8b34ea2ac747768ec7ba2a468204611420811d87
d42070f66e623926729869113ce65bdde1a67d3ae3b54eb041e12e2c01810a22
752e2577e1911af024b4cd56a9334faa054c4d6cce5e3bd220da690695f95ce4
24119e05701c4eb2d3ff94585e79c86cf51c4eb5eb01295d4b5b5c94ebf47930
95f4e42fee3079fab172fc48a965c8039262c1ccaeb20da876bedccad2577ad2
aa59a31f22643e7727e871d837f381ac700f1c9f83c38ecefb9ae7c6c32d58ab
c9a1e7774c90dd6c88ade0fc963fc878bc7b80c53ba35ee7c8b49d912dbffb39
768d8ba51f7f6e9fa004ae3e8b720444fa4d30b7da923e7b435ca32240e151fb
c0b2e0ec7f33928f80914ccc768010d603586f4352b2fe733caa593123bbb492
9bd9dda6a8624db1972c4578178402fc44d0b9759e1b8c2cb9249d28e387af15
1daa07e2c60b985348b8e989f0cc2b96e731e6acd9a22fea20f232ad531113ff
e8736f39108673444ca420f8d24e502be50a6b4f1edafa726aeaf2e0cfacbc67
0db3c09a2aa88c8b6c4693958eee3237bbf4b374dfcb2d4ecf25e9ea38db83df
b7f986fe1860bc34cc979ec7e7f706905f9196b47e5c2d9d73b83f3aee56ac7f
7c1c2f24f0a6095bdf9ab4985bf9ed835e568d4db8efc2b63fe7becbc7663a57
a87ce5e24ca8fa47650e5565da4c255d4f57fdf673f1eeba149c53c25ff6dcdc
8a4c66355a611101c90382f6884e336260a6e200c9b19eb45a91eab3800572f6
b7e07f026049fc993693481badeca1c268fa81b01bb68fae5b0999df6e4f1c65
852f49368fac9183696fe3d2167f9dce6b78dabbeee40c08333bd9005737fd24
140a12d9998ef689cb654af3a1ee0d54a41fa5d5ac83f356a610ec88e1361f20
96b01bcf2eaa1aeaef0c601747389ff84a7693675bdb7e52ccdd06aeb0e2bc88
02bdec32feb70ee01e0eabd5c4ae762cc861b56ed7f06aa3453a2b66e8c52f6d
ba0530e81c2150c415194ed4e97fd31a27cd58f5c99400cce90c020f70720db5
5c483999725f8e7c190316bff7773f52210cb5a2385284ad0db800353ef81d31
dab8fbf793543e8c80f8f98b0c1371fb95ba3c32a8717de34744bdb168337e51
e375ccbb5472e54b9cbcbcf4cb0e62d7fb307fb1535412588e4874eedb997cb8
aa3ef90dd44075b167cccb3738c2d694a3bffa8d886527597893c54e8e6a76fd
066df95466ec608086f9545549c86bb2253b888c228df2b87ecc72c2b5935c54
939b991e26c8f24cb0fae04a2c05d90931d1652a4050733e69938960efd7cb24
4d742c667d94ae2699bd556b4a496ceeda49deccd9cfa354ee67c4c02d4efa5e
597ce950d4b8eac6b632b4c4164df28d86a2b7a06958d0ff03f44973b3f11eec
aad57e90487c938973eadf32a5ca65ecafeb36d526331daa4116bf12b5fc139b
e13f1383d8b279c9aa5c178abb1264bd19d2594b6b548f7ded486ea21b6ac2fc
2adaac82465d729d22bc55248a624adb6e1d20d36b4360bdeba612026778c596
16b07a198e47dbe3b1eb8aa84ee9d961b040a70907f6ab8932625e71d40239b5
a90b67cf3f6338796d8e03379ab26e49344a5809f96e2244fc6c6efed5216f9e
04b4b490c1c44301206aa8e49a16fca4c84a3a4de9948415aaf5fb10c67f0983
0f84c903e24772e7976e699783ff7bcd493b8fcc629d3d3bd3b52a2708492f7e
58ada0c2be3debbe7db43b29809c1140e1aeb4ce51180e374bc2bfbf71c097e2
1242ca3440432cacad4f42f74f965c046d79866fcb5a44c9b16558a351b6176b
3bfb4ddc2c669383ec2f19d4ed5bfb7c104aceb6bf162ba9918c37ec0770f780
cccd5b40891c561cff4b32896f89be5932ea79787c4d286b98efae5acc2f4cd6
4c89e9ab39206e9951cf8281fd1699fb21a2873a45e9582342545a63909195d0
d3d5dadbe4ebf5f9121a868994a4afb7cacde122272f3b494d4f51545f6b6d71
7297b1c7dd0813313e4b4d7a838ba2abe0e4f8f9000000000000000000000000
0000000000000000101b2d3c
```

Expected result: a verifier whose resolver returns the signer key as active,
whose own key IDs include the recipient key_id above, and whose clock is set
to the message timestamp returns *verified* with the message above, its
`signature` field empty (Section 4). ML-DSA-44
signing is hedged, so signing the same message again gives different bytes:
check an implementation by verifying this wire, not by reproducing it. Changing any
byte gives `bad_signature`; a verifier with a different own key ID gives
`recipient_mismatch`; a second delivery inside the window gives `replay`.

## Authors' Addresses

```
John Nowlan (editor)
Cipher & Row
Email: founder@cipherandrow.com
```
