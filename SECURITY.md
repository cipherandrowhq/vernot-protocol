# Security

VERNOT is cryptographic software, so we take reports seriously and want to
hear about anything that looks wrong, even if you are not sure.

## Reporting a problem

Use GitHub's private vulnerability reporting (the "Report a vulnerability" button under
this repository's Security tab), or email security@cipherandrow.com, with:

- what you found and where (file and line, spec section, or test vector),
- how to reproduce it, and
- what an attacker could do with it.

Please do not open a public issue or pull request for a security problem
until we have shipped a fix.

We aim to reply within 3 working days and to publish a fix within 90 days. We
will credit you in the fix unless you ask us not to.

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

Only the latest commit on `main` gets fixes while VERNOT is pre-1.0. See
"Status" in `README.md` for what has and has not been reviewed.
