# VERNOT conformance suite

Check a VERNOT implementation in any language with one command. You need Node 20 or newer. There is nothing to clone.

```bash
npx @vernotprotocol/conformance test ./my-adapter              # a program
npx @vernotprotocol/conformance test python3 adapter.py        # a program with arguments
npx @vernotprotocol/conformance test http://localhost:8080/    # a service
```

Your code answers each case, and the runner says which areas pass, which fail, and why:

```
VERNOT conformance 0.7.0: ./my-adapter
  verify                 required     20/20  pass
  merkle.inclusion       required     21/21  pass
  merkle.consistency     required     13/13  pass
  checkpoint.verify      required      6/6  pass
  receipt_header.parse   recommended   0/12  not offered
  ...

Every required area passed.
```

| Command or option | What it does |
| --- | --- |
| `test <program or URL>` | Runs the suite. Exit code 0: passed. 1: something failed. 2: the suite could not run. |
| `--json report.json` | Also writes the result as JSON |
| `--only merkle.inclusion` | Runs one area, or one case such as `verify/nq2-valid`. Not a conformance result. |
| `--timeout 120` | Seconds to wait for one answer (default 30) |
| `--header "Authorization: Bearer ..."` | Sent with every request to a URL |
| `show verify/nq2-valid` | Prints one case: the request your code gets and the right answer |
| `list` | Lists every case |

Options go before the program or the URL. The suite sends public test data only, and sends it only to the program or URL you name.

From a clone, `npm run conformance` tests the TypeScript reference, `npm run conformance:py` the Python kit (after
`pip install -e kit/vernot-py`), and `node conformance/run.mjs test <program or URL>` anything else.

## What it covers

| Area | Op | Level | What a case checks |
| --- | --- | --- | --- |
| Verify | `verify` | required | NQ version 2, SJ1 and BQE suite `0x03` in live mode: valid messages, replay, key status, recipient, freshness window, tampering, framing. Every failure names a spec Section 14 code. |
| Receipts | `merkle.inclusion`, `merkle.consistency` | required | RFC 9162 inclusion and consistency proofs, including wrong roots, short proofs and shrinking trees. |
| Receipts | `checkpoint.verify` | required | Signed checkpoints (C2SP signed note, ML-DSA-44): right key, right origin, no edits. |
| Receipts | `receipt_header.parse` | recommended | The `Vernot-Receipt` HTTP header (spec 10.4.2). |
| Trails | `trail.verify` | recommended | Signed, hash chained agent trails: dropped, swapped, edited and cut records. |
| Delegation | `delegation.verify` | recommended | Grant chains (spec 12.8): limits, audience, expiry, edits, untrusted roots; grant revocation and `live_status` (12.8.1); `once` and `budget` use limits, including parallel spend and a sub-agent spending a parent's budget (12.8.2). |
| Delegation | `acceptance.check` | recommended | Signed acceptance (spec 12.12): the reply binds exactly the accepted message, its signer and the decision. |
| Approvals | `approval_quorum.check` | recommended | Several approvers (spec 12.10): enough different people out of a named set approved one action. One person's two keys, one key with two people's grants, denials, edited, expired and mismatched approvals. |

A conformance claim for a version means every **required** area passes. Recommended areas are
reported, and an adapter may answer `unsupported` for them. The wire format vectors in
`test-vectors/` (README, "Writing your own implementation") stay the byte level reference; this
suite checks behaviour: given these bytes and these settings, what does a verifier decide.

`suite.json` lists every file with its case count and SHA-256, the protocol version the cases
were made for, and the error codes from spec Section 14 at that time. A case may only expect a
code from that list.

## Writing an adapter

An adapter is a small program around your code. It reads one JSON request per line on stdin and writes one JSON response
per line on stdout, in any order. Write nothing else to stdout (use stderr for logs), and flush after each line.

```
request:  {"id": "verify/nq2-valid", "op": "verify", "input": { ... }}
response: {"id": "verify/nq2-valid", "result": { ... }}
      or  {"id": "...", "unsupported": true}
      or  {"id": "...", "error": "text"}     (counts as a failure)
```

Start with one area and answer `unsupported` to the rest. This one does Merkle inclusion and needs only Python:

```python
import base64, hashlib, json, sys

def inclusion(i):
    b64 = base64.b64decode
    node, index, last = b64(i["leaf_hash_b64"]), i["index"], i["tree_size"] - 1
    if not 0 <= index <= last:
        return {"valid": False}
    for p in map(b64, i["proof_b64"]):   # RFC 9162, section 2.1.3.2
        if last == 0:
            return {"valid": False}
        if index & 1 or index == last:
            node = hashlib.sha256(b"\x01" + p + node).digest()
            while index & 1 == 0 and index:
                index, last = index >> 1, last >> 1
        else:
            node = hashlib.sha256(b"\x01" + node + p).digest()
        index, last = index >> 1, last >> 1
    return {"valid": last == 0 and node == b64(i["root_b64"])}

AREAS = {"merkle.inclusion": inclusion}

for line in sys.stdin:
    req = json.loads(line)
    area = AREAS.get(req["op"])
    answer = {"result": area(req["input"])} if area else {"unsupported": True}
    print(json.dumps({"id": req["id"], **answer}), flush=True)
```

```bash
npx @vernotprotocol/conformance test --only merkle.inclusion python3 adapter.py
```

A service works the same way: each request arrives as the body of its own POST, and the response is the JSON body, with
status 200. Use a URL for a test copy, not for a service that guards anything, since an adapter verifies with the keys and
the clock it is given.

Full adapters to read: `conformance/adapters/ts.mts` and `conformance/adapters/python.py` in the
[repository](https://github.com/cipherandrowhq/vernot-protocol/tree/main/conformance).

Results are compared as JSON values (key order does not matter). Binary values are standard
base64 with padding.

### `verify`

Input: `envelope` (an SJ1 envelope or a spec 6.3 binary envelope) or `wire_b64` (raw bytes);
`keys` (registry records: `key_id`, `public_key_b64`, `algorithm`, `registered_at`,
`expires_at`, `revoked_at`, optional `formats`); `verifier`:

- `now`: the verifier's clock (RFC 3339);
- `window_ms`, `skew_ms`: `W` and `K` of spec 11.2;
- `recipient_key_ids`: this verifier's own key ids (NQ `to`, SJ1 `to`, BQE recipient key id);
- `xwing_secret_key_b64`: the 32-byte X-Wing seed, for BQE;
- `deliveries`: how many times to verify the same input with one replay store (default 1).

Verify in live mode, starting each case with an empty replay store. Result: an array with one
entry per delivery, either `{"verified": true, "format": "NQ2" | "SJ1" | "BQE", "message":
{"id", "type", "content"}}` or `{"verified": false, "error": "<spec Section 14 code>"}`.

### `merkle.inclusion`, `merkle.consistency`

Inputs are the RFC 9162 arguments (`leaf_hash_b64`, `index`, `tree_size`, `proof_b64`,
`root_b64`; or `first`, `second`, `first_root_b64`, `second_root_b64`, `proof_b64`).
Result: `{"valid": true | false}`.

### `checkpoint.verify`

Input: `note` (signed note text), `log_public_key_b64`, `origin`. Result: `{"valid": false}`
or `{"valid": true, "checkpoint": {"origin", "size", "root_b64", "time"}}`.

### `receipt_header.parse`

Input: `value` (the header value). Result: `{"valid": false}` or `{"valid": true, "items":
[{"message_sha256", "log_id", "log_index", "blind"?}]}` (`blind` only when set).

### `trail.verify`

Input: `records` (the JSONL records as an array), `keys`, `require_sealed`, optional `head`.
Judge keys at your current time. Result: `{"ok", "sealed", "records"}`. Problem text is not
compared.

## Regenerating

The cases come from the TypeScript reference with fixed key seeds:

```bash
npx tsx conformance/generate.mts           # rewrite vectors/ and suite.json
npx tsx conformance/generate.mts --check   # check suite.json, the spec codes and every expectation
```

A change to verifier behaviour regenerates the suite in the same pull request, and both the
TypeScript and Python adapters must still pass. Signatures are hedged, so a rerun changes
signature bytes but never an expected result.

## Listing your implementation

Run the whole suite, and open an issue with the
["List my implementation"](https://github.com/cipherandrowhq/vernot-protocol/issues/new?template=implementation.yml) form,
pasting the summary. The result is your own statement: there is no fee and no mark to apply for.

### `delegation.verify`

Input: `keys` (as for `verify`), `trusted_roots` (key ids), `chain` (grants), `signer_key_id`, `at`
(the checking time, RFC 3339), `actions` (each `{"action", "args", "recipient"}`), and optionally
`revoked_grants` (a list of `[issuer, grant_id]` pairs: when present, the verifier has a grant
status source that knows exactly these revocations) and `ledger` (`true`: one empty ledger for the
whole case). Check the chain for each action in order. Result: an array with one entry per
action, `{"ok": true}` or `{"ok": false, "error": "<spec Section 14 code>"}`.

### `acceptance.check`

Input: `reply` (a verified message; only its `metadata` is read), `original` (the accepted
message's envelope, as received) and optionally `expect` (`signer`, `decision`). Result:
`{"ok": true, "decision": "accepted" | "rejected"}` or `{"ok": false, "error": "<code>"}`.

### `approval_quorum.check`

Input: `keys` (as for `verify`), `approvals` (what was sent as approvals; some are not), `rule`
(`n` people out of the key ids in `of`), `expect` (`agent`, `action`, `target`) and `at` (the
checking time and the time the action runs, RFC 3339). Result: `{"ok": true, "approvers": [...]}`,
the trusted key ids in ascending order, or `{"ok": false, "reason": "..."}`: `quorum_not_met` (with
`have` and `need`), `quorum_denied` (with `denied_by`), `quorum_rule_invalid` or
`quorum_target_missing`. These are results of this check, not Section 14 codes.
