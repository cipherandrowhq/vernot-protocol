# Security

VERNOT is cryptographic software, so we take reports seriously and want to
hear about anything that looks wrong, even if you are not sure. The threat model and the
scope we would give an outside auditor are in [docs/vernot/security](docs/vernot/security/README.md).

## Reporting a problem

Use GitHub's private vulnerability reporting (the "Report a vulnerability" button under
this repository's Security tab), or email security@cipherandrow.com, with:

- what you found and where (file and line, spec section, or test vector),
- how to reproduce it, and
- what an attacker could do with it.

Please do not open a public issue or pull request for a security problem
until we have shipped a fix.

If you are testing, please use your own keys and your own local setup. Do not
test against other people's agents or against VERNOT Cloud accounts that are not
yours. Research done in good faith under this policy is welcome and we will not
take legal action over it.

We aim to reply within 3 working days and to publish a fix within 90 days. We
will credit you in the fix and in [the hall of fame](docs/vernot/security/HALL-OF-FAME.md)
unless you ask us not to. There is no cash bounty at present.

## What counts

- A message that verifies when it should not: a forged, altered, replayed,
  stale or misaddressed message, or a signature from a revoked key.
- A way to read an encrypted (BQE) message without the recipient's key.
- A parsing difference between this code, the Python kit and the spec that
  lets two verifiers disagree about the same bytes.
- A gap between the spec and its proofs in `docs/spec/proofs/`.
- Secret key material leaking through logs, errors or timing.

Bugs in the spec itself count too.

## What VERNOT does not protect against

These are limits of the design, not bugs:

- A stolen key. Keep keys in a secret store and revoke on any doubt.
- A restart of a receiver that keeps its records only in memory. A message can
  pass again inside the freshness window (5 minutes by default, 24 hours at
  most), and `once` and `budget` limits start over. Use stores that survive.
- A false message. A signature proves who signed, not that the content is true.
- Attachments that are not listed. Only files whose SHA-256 is in the signed
  `metadata.attachments` are covered.
- Side channels. `@noble/post-quantum` makes no constant-time guarantee in
  JavaScript.
- A bad key source. A key found over MCP or A2A is a hint; confirm it from a
  registry, a pinned key or a signed Agent Card you already trust.
- Group delivery. Each signed or encrypted message names one recipient.
- Deniability. Signed messages can be shown to third parties.
- Metadata privacy. Some fields stay in clear, such as the MCP tool name and,
  in BQE, the type, both key ids, the padded size and the send time.

Receivers must look keys up by key id from a trusted source, never from the
message, and must refuse when the replay store or the registry cannot be
reached. The detail is in spec Section 15, and the threat model in full at
https://vernot.dev/security.html

## What we support

While VERNOT is pre-1.0, fixes land on `main` first and ship as a patch release of the latest
published minor version only (for example 0.2.0 to 0.2.1) on npm (`@vernotprotocol/sdk`,
`@vernotprotocol/mcp`) and PyPI (`vernot`). Older versions do not get backports, so upgrade to the
latest patch. A security fix is listed in `CHANGELOG.md` and in a GitHub security advisory. See
"Status" in `README.md` for what has and has not been reviewed.

Releases staged by this repo's publish workflow carry npm provenance: a Sigstore signed statement
that the package was built in GitHub Actions from a tagged commit here. Check it with
`npm audit signatures`, or on the package page on npmjs.com.
