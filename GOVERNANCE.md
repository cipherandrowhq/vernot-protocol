# Governance

VERNOT is an open protocol edited by Cipher & Row. This file says how changes are made.
Spec Section 18.2 is the normative version of these commitments.

## Who decides

- The spec editor at Cipher & Row merges changes to the spec, the test vectors and the
  reference code, and keeps change control of the Internet-Draft.
- Changes are proposed and discussed in public, as issues and pull requests in this
  repository, before they enter a draft. Each draft lists its changes, with dates.
- A change to the wire format or to what a verifier must refuse needs a spec change, new or
  updated test vectors, and passing TypeScript and Python implementations in the same pull
  request.

## Neutrality

- The spec, the vectors and the reference code are open (Apache-2.0). Anyone may implement
  them with no fee, under the patent pledge in `PATENTS.md`.
- Conformance is self-declared against the test vectors. There is no certification, badge,
  mark or paid tier for it.
- Protocol names (`vernot/envelope`, `vernot://`, `urn:vernot:`) carry no vendor name, and
  no hosted product is needed to sign, send or verify.
- Cipher & Row also sells a hosted service built on the protocol. It is a separate product
  and gets no special treatment in the spec.

## Venue

The spec is an individual Internet-Draft (draft-cipherandrow-vernot), intended for the
Independent Submission stream. The MCP and A2A bindings will be proposed to those projects
as extensions. If the spec moves to another venue, that venue's process replaces this file.

## Contact

Spec questions: open an issue with the "Spec" template. Security problems: `SECURITY.md`.
