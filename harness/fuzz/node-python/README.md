# Node and Python, same input, same answer

`node-python.fuzz.ts` sends the same random and broken input to the Node SDK (`src/vernot`) and the Python
package (`kit/vernot-py`) and fails when they differ. Both must accept or both refuse, return the same content
when they accept, give the same error code of spec Section 14 when they refuse, and never throw.

```bash
pip install -e kit/vernot-py           # Python needs `cryptography` 50 or newer
npm run harness:fuzz:python            # about 17,600 inputs, 15 to 30 seconds
FUZZ_SCALE=5 FUZZ_SEED=7 npm run harness:fuzz:python
```

`FUZZ_REPORT=1` prints how many inputs each area ran and how many were accepted. `FUZZ_FULL=1` prints a failing
input whole. `PYTHON` picks the Python to run.

## How it works

Most inputs are broken first and signed afterwards, with the fuzzer's own ML-DSA-44 keys. A bad signature would
stop both verifiers at the door; a good one over a broken message takes them to the code worth comparing.

| Area | What is varied |
| --- | --- |
| JSON and JCS | Number forms, surrogates, duplicate names, deep nesting, damaged text, and the canonical bytes that come out |
| Signed JSON messages (SJ1) | Every field, the recipient, key status and dates, the signature, and the text around it |
| Signed binary messages (NQ version 2) | Header, lengths, metadata codes and tags, times |
| Wire framing | Random bytes, and cut or damaged wires of every version byte |
| Encrypted messages (BQE suite 3) | The plaintext, header, padding, length and times, sealed and signed for real |
| Delegation chains | 0 to 9 grants, scopes, limits, expiry to the millisecond, parents, revoked and expired keys, text that is not a chain |
| Approvals | Every field and the times around their limits |
| Replay window | Clocks that jump, drift and step back |
| Grant status, cached grant status, grant revocations | Stale and future answers, outages, who may revoke |
| Signed key records, revocation feed | Dates, key fields, late, repeated, reordered and damaged pages |
| Receipt header, signed acceptance | Damaged text and fields |

A last test swaps one value of each JSON input for one 100 KB long, and fails when either side takes over 20 seconds for
all of them (about 420 inputs, 4 seconds). Comparing answers alone does not notice that one side is slow.

## What it does not show

- That both are right. Two verifiers can share a mistake; the vectors, the conformance suite and the formal
  models check against the spec.
- NQ versions 3 to 6, BQE suites 2, 4 and 5, composite, ML-DSA-65 and ML-DSA-87 signatures beyond their framing.
- The signing side, the MCP, A2A and framework wrappers, and VERNOT Cloud.
- Real networks, clocks or concurrent callers.

Where the spec was silent and the two differed, the stricter answer won. Every such case is pinned in
`src/vernot/__tests__/nodePythonEdges.spec.ts` and `kit/vernot-py/tests/test_node_python_edges.py`.
