# Security review pack

What an outside reviewer, a funder or a buyer's security team needs in one place. Everything here
is checkable against this repository.

| File | What it is |
| --- | --- |
| [THREAT-MODEL.md](THREAT-MODEL.md) | What VERNOT protects, from whom, and where each claim is checked |
| [STATE-MACHINES.md](STATE-MACHINES.md) | State diagrams for replay protection, delegation grants and key rotation |
| [AUDIT-REQUEST.md](AUDIT-REQUEST.md) | The scope we would give an independent auditor |
| [OPENSSF-BADGE.md](OPENSSF-BADGE.md) | Our answers to the OpenSSF Best Practices (passing) questionnaire, with evidence and gaps |
| [HALL-OF-FAME.md](HALL-OF-FAME.md) | People who reported a security problem |
| [`../../../SECURITY.md`](../../../SECURITY.md) | How to report a problem, and what is in and out of scope |

## Status, stated plainly

- There has been **no independent audit** of the protocol or the code. Internal reviews, an AI-assisted
  red team and formal models exist; none of them is a third-party audit and none should be quoted as one.
- In TypeScript the post-quantum primitives come from `@noble/post-quantum`, which has not had an independent
  audit. In Python they come from `pyca/cryptography`, plus `slh-dsa` for the optional SLH-DSA extra.
  Nothing here is a FIPS 140-3 validated module.
- The code passes NIST ACVP test vectors (demo server) for ML-DSA-44 and ML-KEM-768. That was an informal
  run on NIST's demo server, not a CAVP or FIPS validation or certificate.

## Reproduce the evidence

```bash
npm ci
npm run typecheck && npm test         # unit tests
npm run harness                       # NIST ACVP, Wycheproof, X-Wing vectors, conformance
npm run harness:fuzz                  # property fuzzing (FUZZ_RUNS, FUZZ_SEED)
npm run harness:fuzz:python           # same broken input to the Node and Python code (pip install -e kit/vernot-py)
npm run conformance && npm run conformance:py
npx @vernotprotocol/conformance test <program or URL>   # the same suite, for an implementation of your own
npm run proofs:tamarin                # formal models (needs Tamarin and Maude)
npm audit signatures                  # npm provenance of every installed package
```

CI runs the first group on every pull request. CodeQL runs on every pull request and weekly, and the
OpenSSF Scorecard runs weekly on `main`.
