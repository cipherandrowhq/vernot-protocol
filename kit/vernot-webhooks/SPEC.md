# VERNOT signed webhooks, API calls, responses and streams

Status: 0.x. Names, headers and details may still change before 1.0. The reference
sender and verifier are in `src/vernot/webhooks/` (exported from `@vernotprotocol/sdk`);
receivers for Node, Python and Go are in this folder and agree on `vectors.json`.
Overview and examples: https://vernot.dev/signed-webhooks.html

## 1. Two profiles

| Profile | Use | Headers | Algorithms |
| --- | --- | --- | --- |
| Webhook | Event deliveries (payments, status changes) | `webhook-id`, `webhook-timestamp`, `webhook-signature` (Standard Webhooks 1.0.0 layout) | `vn1` ML-DSA-44, optional `v2a` Ed25519 and `v1` HMAC |
| API | Any HTTP request between services or agents | `content-digest` (RFC 9530), `signature-input`, `signature` (RFC 9421) | `ml-dsa-44` (C2SP httpsig-pq v1.0.1), optional `ed25519` |

## 2. Webhook profile

### What is signed

```
D = SHA-256( endpoint_id "." msg_id "." timestamp "." body )
```

This is the same digest Standard Webhooks `v2a` signs. `endpoint_id` and `msg_id`
must match `[A-Za-z0-9_:-]{1,256}` (no ".", so the joined string has one reading).
`timestamp` is whole seconds since the epoch. `body` is the raw bytes sent.

### Tokens in `webhook-signature` (space separated)

| Token | Value | Who checks it |
| --- | --- | --- |
| `vn1,<base64>` | ML-DSA-44 (FIPS 204, pure) over D, context `vernot-webhook-v1` | VERNOT receivers. Required. |
| `v2a,<base64>` | Ed25519 over D | Standard Webhooks asymmetric receivers; the classical half of hybrid |
| `v1,<base64>` | HMAC-SHA256(secret, `msg_id.timestamp.body`) | Existing HMAC receivers during migration |

One header can carry all three, so a sender can move every receiver to quantum-safe
signing without breaking any of them. Receivers ignore token versions they do not know.

### Receiver rules

1. All three headers present and well formed, else refuse.
2. `|now - timestamp| <= 300 s` (configurable), else `stale` or `future`.
3. Recompute D with the receiver's own configured `endpoint_id`, never one taken from the request.
4. Policy `pq` (default): at least one `vn1` verifies under a trusted ML-DSA-44 key valid at
   `timestamp`. Policy `hybrid`: also at least one `v2a` under a trusted Ed25519 key.
   An HMAC or Ed25519 token alone is never enough.
5. Replay: record `(endpoint_id, msg_id)` in a seen-set for at least the tolerance window
   (the shared VERNOT `ReplayGuard`, namespace `webhook`). A repeat is refused as `replay`;
   receivers should answer a repeat they already handled with 2xx, since senders retry with
   the same `msg_id` and a new timestamp.

## 3. API profile (RFC 9421)

- Label `vn`: `alg="ml-dsa-44"`, pure ML-DSA-44, empty context, signature base as RFC 9421 section 2.5.
- Label `vnc` (hybrid): `alg="ed25519"` over the same components, `created` and `nonce`.
- Covered components, minimum: `"@method" "@target-uri" "content-digest"`. Callers may add headers.
- Parameters: `created`, `expires` (default created + 300), `nonce` (128 random bits), `keyid` (hex SHA-256 of the public key), `alg`, `tag="vernot-api"`.
- Verifier: Content-Digest must match the body; required components covered; tag matches;
  `created` within 300 s and not more than 30 s ahead; not expired; key known and valid at
  `created`; signature verifies; with a replay guard, `(keyid, nonce)` is used once.
  Hybrid requires both labels and that they cover the same components, `created` and `nonce`.
- Responses (RFC 9421 section 2.4, `signHttpResponse` / `verifyHttpResponse`): covered
  components `"@status" "content-digest" "@method";req "@target-uri";req`, plus
  `"signature";req;key="vn"` when the request was signed, with `tag="vernot-api-response"`.
  The request's vn signature is in the response's signature base, so a response verifies only
  against the one request it answers: not another request to the same URL, not the same
  request re-signed. The verifier requires that binding whenever the request it sent was
  signed. The distinct tag stops a request signature passing as a response signature and the
  other way round. Response nonces use replay namespace `httpsig-response`.

## 3a. Signed streams (`stream.ts`)

For bodies sent in chunks (chunked HTTP, SSE, long exports), where Content-Digest cannot be
computed up front and signing every chunk costs a 2,420-byte signature per chunk.

- Stream id `sid`: 16 to 64 of `[A-Za-z0-9_-]` (default 128 random bits), sent before the
  first chunk (for example in a `vernot-stream` header or the first SSE event).
- Binding: bytes naming what the stream belongs to. Webhook: `webhook <endpoint_id>.<msg_id>.<timestamp>`.
  API response: `request-signature ` + the request's vn signature bytes (unsigned request:
  `request <METHOD> <target-uri>`), so the stream answers that request only.
- Chain (big endian): `h_0 = SHA-256("vernot-stream-v1" 0x00 || u16(len sid) || sid || u32(len binding) || binding)`,
  `h_i = SHA-256(h_(i-1) || u64(i) || u32(len d_i) || d_i)`, chunks of at most 16 MiB.
- Mark at chunk i: `M = "vernot-stream-v1" || kind || u64(i) || h_i`, kind `0x01` checkpoint,
  `0x02` final. Tokens `vn1` = ML-DSA-44(M, ctx `vernot-stream-v1`), optional `v2a` = Ed25519(M).
  Text form: `<i> <checkpoint|final> <tokens>` (an SSE event or an HTTP trailer).
- Receiver: chunks must arrive with seq = previous + 1; each mark must be for the latest chunk
  and verify (hybrid: both tokens); data is released only up to the last verified mark; at most
  4,096 chunks (configurable) may run ahead of it; anything after the final mark is refused;
  a transport that ends without a verified final mark is `truncated`. Any failure is final.
- What it catches: a changed chunk (chain), a dropped or repeated chunk (seq), reordering
  (seq and chain), splicing chunks from another stream (sid and binding in h_0), cutting the
  stream short (no final), and a checkpoint passed off as the final mark (kind is signed).

## 4. Keys, discovery and rotation

- Key id = hex SHA-256 of the raw public key (same as the VERNOT registry). Receivers
  check that each published `kid` matches its key, so a key set cannot point a kid at another key.
- Key set document, served by the sender over HTTPS (suggested path
  `/.well-known/vernot-webhook-keys.json`) or resolved from the VERNOT key registry:

```json
{ "keys": [ { "kid": "<64 hex>", "alg": "ml-dsa-44", "public_key": "<base64>",
              "not_before": "2026-12-01T00:00:00Z", "not_after": "2027-06-01T00:00:00Z",
              "status": "active" } ] }
```

- `status`: `active`, `retiring` (still valid, a successor is live) or `revoked` (dropped).
- A key verifies only signatures whose signed time falls inside `[not_before, not_after)`.
- Rotation: publish the new key, sign with both keys for an overlap (at most 7 days, the
  registry limit), then mark the old key `retiring` and later remove it. Compromise: mark
  `revoked`, which stops it at once.
- Receivers cache the key set for at most 5 minutes.

## 5. Receipts (optional, hosted)

- The sender wraps D in an ordinary VERNOT NQ2 message (recipient = broadcast), signed with
  the same ML-DSA-44 key. Content is fixed text:
  `vernot-webhook-v1 <endpoint_id> <msg_id> <timestamp> <hex D>`; timestamp = the delivery time.
- That wire goes to the stamp service (`POST /api/vernot/stamp`). The attester checks it and
  the receipt log appends the attestation (Merkle tree, signed checkpoints, kept 7 years).
- Only D leaves the sender. The body, customer data and endpoint secrets never reach the stamp service.
- Anyone holding the delivery can rebuild D and the receipt message, check the receipt
  (`verifyReceipt`) and prove: this exact event was sent by this key to this endpoint, and
  existed unchanged at the attested time. This is non-repudiation that HMAC cannot give,
  because with HMAC the receiver holds the same secret and could have forged the message.

## 6. Not done yet

- Composite hybrid (`MLDSA44-Ed25519`) as one token instead of two.
- Hosted sending (queue, retries, delivery log). The library signs; it does not deliver.
- Stream senders and receivers outside TypeScript (Python and Go sign and verify single deliveries).
- A dedicated VERNOT type code for webhook receipts (receipts use `agent_output`
  with `receipt_kind` metadata now).
