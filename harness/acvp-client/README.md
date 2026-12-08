# ACVP client (NIST demo server)

Runs NIST's own ML-DSA-44 and ML-KEM-768 vector sets against the library
VERNOT ships, on NIST's free demo server. Same answers as the offline check
(`harness/kat/acvp-offline.kat.ts`), but NIST grades them.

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
The field name is from the ACVP spec and has not been tried live yet.

No production (FIPS) validation is involved: the demo server is free and
results are informal. A formal CMVP certificate needs an accredited lab.

## Run

```
npx tsx harness/acvp-client/client.ts --dry-run          # checks setup, no network
ACVP_CERT=acvp.pem ACVP_KEY=acvp.key ACVP_TOTP_SEED=... \
  npx tsx harness/acvp-client/client.ts
```

Registration is in `registration.json` (ML-DSA-44 keyGen/sigGen/sigVer, pure
and internal, with and without external mu; ML-KEM-768 keyGen/encapDecap with
key checks). Output lands in `out/<session>/` (gitignored).
