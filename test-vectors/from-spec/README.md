# Built from the spec alone

Can a careful reader build a working VERNOT from `docs/spec/VERNOT-SPEC.md`, with no access to our code?
This folder holds the test and its first result.

## How it runs

1. Copy only the spec, `INTERFACE.md` and the two primitive vector files (`xwing-kem-11.json`,
   `rfc10073-mldsa44-ed25519.json`) into an empty folder. Nothing else from the repo.
2. A fresh agent builds `impl.py` from that folder. `vernot-core.json` and `vernot-negative.json` stay
   sealed: the builder never sees them, so it cannot tune to them.
3. `python3 grade.py <folder with impl.py>` grades it against the sealed vectors. A failing vector names the
   spec section the reader got wrong.

`grade.py` was first checked against the Python SDK (`kit/vernot-py`) as a positive control: 81 of 118, and
every miss is a feature that SDK does not have (J digest, NQ version 1, BQE).

## Run of 4 December 2026

One agent (Sonnet), spec only, about 4 minutes. Its transcript shows it read nothing outside its folder.
Result: **118 of 118** sealed vectors on the first grade (`run-2026-12-04/impl.py`, 1,039 lines of Python
on the `cryptography` package).

| Group | Score |
| --- | --- |
| J digest (6.2) | 4 / 4 |
| N encode, decode (7) | 8 / 8 |
| NQ verify (8) | 4 / 4 |
| BQE verify and negatives (9) | 9 / 9 |
| N decode rejects and accepts (7) | 39 / 39 |
| Confidence encoding (7.1) | 10 / 10 |
| Verifier negatives (8 to 15) | 44 / 44 |

Not covered by the vectors and not built: BQE suite 0x01 decryption (archive only), attestation, receipt
log, registry records. HashML-DSA is self consistent only; no external vector exists for it.

## Where the reader had to guess

Every guess happened to match the vectors, but each one is a place a second implementation could
reasonably differ. Worth tightening before the spec is public.

| Section | What was unclear | What the reader did |
| --- | --- | --- |
| 15.1 | Position of the X-Wing combiner label is left to [XWING] | Tried both against the vectors; label last |
| 5.3, 7.4 | Error code for metadata key byte 0x80 and reserved codes 0x0C to 0x19, 0x20 to 0x7F | `unknown_metadata_key` |
| 7.1 | Which error wins when one wire has several faults | Fail in byte order |
| 8.1 | No stated minimum NQ length | N header plus `to`, key_id, signature |
| 9.1, 9.5 | `E` invalid and wire also short: which code | `E` first (`invalid_message`); a bad `S` on a short wire gives `truncated` |
| 9.5 | Whether padding must be minimal | Only checks zero padding and that the length fits |
| 5.5, 6.3 | Envelope `wire` is base64url; is standard base64 accepted | Accepts both |
| 12.2 | Default allowed formats for a composite key | NQ4, SJ1, BQE5 only (so NQ3, BQE4 give `format_not_allowed`) |
| 12 | Whether key status applies when the key is given directly | Applies in both modes |
| 11.2 | "Clock stepped back" rule only partly stated | `stale` if now is more than K behind the latest accepted time |
| 13 step 1 | `signature_required` needs a policy switch the spec does not name | Optional `require_signed` |
| 3 vs 13 step 2 | Section 3 says no digest for NQ and BQE; 13 says "if the verifier checks the digest" | Always checks it on J and N |
| 11.4 | Archive mode beyond skipping freshness | Still checks key status |
| 6 (JCS) | Number formatting needs RFC 8785 rules; no number vectors in the suite | Wrote a formatter, untested |

Two of these are gaps in the vectors rather than the text: there is no vector for JCS number formatting
and none for HashML-DSA. Adding both would turn two guesses into checks.

Re-run it after any spec change: a fresh reader is cheap, and a score below 118 points at the section.
