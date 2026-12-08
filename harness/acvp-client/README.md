# ACVP client (NIST demo server)

Runs NIST's own vector sets against the crypto VERNOT ships, on NIST's free
demo server, and NIST grades the answers.

- **ML-DSA-44 and ML-KEM-768** (@noble/post-quantum) are answered in Node by
  `responders.ts`. Same answers as the offline check
  (`harness/kat/acvp-offline.kat.ts`).
- **SHA2-256/384/512, HMAC-SHA2-256, EdDSA Ed25519, ECDSA P-256/384/521 and
  AES-GCM** go through WebCrypto in production, so `webcrypto.ts` answers them
  inside a local workerd (Miniflare, `workerd.ts`), the runtime the worker runs
  on. Nothing is deployed and the NIST credentials stay in Node. Offline check:
  `harness/kat/acvp-webcrypto.kat.ts`. Generated keys and signatures are
  checked there with @noble/curves, because they are random.
  These registrations have not been run live yet; if the server rejects one,
  ask it which revisions it offers (`GET /acvp/v1/algorithms`).
  AES-256-GCM in workerd is also covered by Wycheproof
  (`harness/wycheproof/webcrypto.kat.ts`); NIST's sample set has only 128-bit keys.

Not covered yet: HKDF (NIST tests it as KDA HKDF), X25519 (not on ACVP),
ML-DSA-65/87.

## What to request from NIST (free)

1. Make a CSR on your machine (2048-bit RSA, SHA-256):
   `openssl req -new -newkey rsa:2048 -sha256 -nodes -keyout acvp.key -out acvp.csr -subj "/CN=Cipher and Row ACVP demo"`
   Keep `acvp.key` private. Never commit it.
2. Email `acvts-demo@nist.gov` with the subject `CSR REQUEST FOR ACCESS TO DEMO`
   (process at https://pages.nist.gov/ACVP/, "Accessing the Demo Server").
   NIST replies with how to upload the CSR and returns a TLS client
   certificate, valid for two years.
3. Ask in the same email for the **TOTP seed** for the demo account. NIST's
   pages do not say how a demo user receives it, so ask directly.

Login is two-factor: the client certificate, then an 8-digit TOTP
(HMAC-SHA256, 30 s step) sent in the `password` field of `POST /acvp/v1/login`.
This login works on the demo server (first live run, 8 Dec 2026, all 5 vector
sets passed).

No production (FIPS) validation is involved: the demo server is free and
results are informal. A formal CMVP certificate needs an accredited lab.

## Run

```
npx tsx harness/acvp-client/client.ts --dry-run          # checks setup, no network
ACVP_CERT=acvp.pem ACVP_KEY=acvp.key ACVP_TOTP_SEED=... \
  npx tsx harness/acvp-client/client.ts
```

The demo server takes ML-DSA sigGen only at revision `FIPS204-tr1` and ML-KEM
encapDecap only at `FIPS203-tr1`, and both need `keyFormats`. We register
`["expanded"]` because the responders take the expanded secret key, not the
seed. `registration.kat.ts` checks this.

Registration is in `registration.json` (ML-DSA-44 keyGen/sigGen/sigVer, pure
and internal, with and without external mu; ML-KEM-768 keyGen/encapDecap with
key checks). Output lands in `out/<session>/` (gitignored).
