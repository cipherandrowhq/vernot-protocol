# What we would ask an independent auditor to review

This is the scope we send to funders and audit firms. VERNOT has had internal review, AI-assisted red
team rounds and formal models, and **no independent audit**. We want one, and we want the report public.

## Ask

A time-boxed review (target 10 to 15 auditor-days) of the code that decides whether a VERNOT message is
genuine, with a report we may publish in full and link from the spec and the site.

## In scope, in priority order

1. **Signing and verifying, TypeScript reference** (`src/vernot/`): `encoderNQ.ts`, `verifier.ts`,
   `core.ts`, `encoderBQE.ts` (X-Wing and AES-256-GCM, suite `0x03`), `composite.ts`, `signedJ.ts`,
   `ijson.ts`, `encoderN.ts`, `replayGuard.ts`, and the JSON canonicalisation and strict parsing.
2. **The same paths in Python** (`kit/vernot-py/`). The main question is whether the two
   implementations accept exactly the same inputs.
3. **Receipts checked offline**: attestation, blind attestation, Merkle proofs, checkpoints,
   witness cosignatures.
4. **Spec against code** for Sections 6 to 9, 11, 12.1 to 12.4 and 13 of `docs/spec/VERNOT-SPEC.md`.

## Questions we want answered

- Can a message verify that the key holder did not sign: forgery, context confusion between signing
  contexts, downgrade between NQ versions or BQE suites?
- Can two implementations disagree about whether one message is valid?
- Are canonical JSON and the binary decoders strict enough (duplicate keys, number forms, lengths,
  trailing bytes)?
- Is BQE confidentiality and key commitment sound as built (HKDF inputs, nonce use, recipient binding)?
- Do replay and freshness rules hold with skewed clocks and restarts?
- Are `@noble/post-quantum` and `@noble/curves` used correctly? Their own internals are out of scope.

## Out of scope

- VERNOT Cloud, the hosted service (a separate web application test).
- Side channels inside `@noble/post-quantum`.
- The formal models, except as reading material.

## What we hand over

- This repository at a tagged commit, the spec, test vectors, the conformance suite and the NIST ACVP,
  Wycheproof and X-Wing harnesses.
- The threat model ([THREAT-MODEL.md](THREAT-MODEL.md)), the state diagrams
  ([STATE-MACHINES.md](STATE-MACHINES.md)) and the open items of spec Section 17.3.
- Earlier internal findings after the auditor's first pass, so the pass is not primed.
- A named contact and 48-hour answers.

## What we ask back

Findings with severity, a proof of concept where possible, a retest of fixes, and permission to publish
the final report.

## Contact

security@cipherandrow.com
