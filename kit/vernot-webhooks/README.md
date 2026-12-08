# Verify VERNOT signed webhooks

Each delivery carries `webhook-id`, `webhook-timestamp` and `webhook-signature`.
A `vn1,` token is an ML-DSA-44 (FIPS 204) signature, quantum safe and checkable with
the sender's public key alone. Your endpoint id comes from your own configuration.

| Language | Receiver | Sender | Library |
| --- | --- | --- | --- |
| Node 18+ | `verify.mjs` | `src/vernot/webhooks` (`signWebhook`) | `@noble/post-quantum`, `@noble/hashes` |
| Python 3.9+ | `verify.py` | `sign.py` | `dilithium-py` (or any FIPS 204 library); `cryptography` for Ed25519 |
| Go 1.25+ | `go/verify.go` | `go/sign.go` | `github.com/cloudflare/circl` |

All three are checked against `vectors.json` (regenerate with
`npx tsx scripts/webhook-vectors.ts`):

```
node verify.test.mjs          # needs the two npm packages
python verify.py
cd go && go test ./...
```

The senders sign with the vectors' seed key, check their own delivery, and can write it out
so every receiver checks every sender:

```
python sign.py /tmp/py.json
(cd go && VERNOT_EMIT=/tmp/go.json VERNOT_CROSS=/tmp/py.json go test ./...)
python verify.py /tmp/go.json
node cross.test.mjs /tmp/py.json /tmp/go.json
```

After a signature verifies, dedupe on (endpoint id, `webhook-id`) and answer a repeat
you already handled with 2xx. The full rules are in [`SPEC.md`](SPEC.md), with an overview
on [vernot.dev/signed-webhooks.html](https://vernot.dev/signed-webhooks.html); the sender and
reference verifier are in `src/vernot/webhooks/`.
