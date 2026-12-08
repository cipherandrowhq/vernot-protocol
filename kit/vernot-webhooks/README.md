# Verify VERNOT signed webhooks

Each delivery carries `webhook-id`, `webhook-timestamp` and `webhook-signature`.
A `vn1,` token is an ML-DSA-44 (FIPS 204) signature, quantum safe and checkable with
the sender's public key alone. Your endpoint id comes from your own configuration.

| Language | File | Library |
| --- | --- | --- |
| Node 18+ | `verify.mjs` | `@noble/post-quantum`, `@noble/hashes` |
| Python 3.9+ | `verify.py` | `dilithium-py` (or any FIPS 204 library) |
| Go 1.25+ | `go/verify.go` | `github.com/cloudflare/circl` |

All three are checked against `vectors.json` (regenerate with
`npx tsx scripts/webhook-vectors.ts`):

```
node verify.test.mjs          # needs the two npm packages
python verify.py
cd go && go test ./...
```

After a signature verifies, dedupe on (endpoint id, `webhook-id`) and answer a repeat
you already handled with 2xx. The full rules are on
[vernot.dev/signed-webhooks.html](https://vernot.dev/signed-webhooks.html); the sender and
reference verifier are in `src/vernot/webhooks/`.
