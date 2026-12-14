# VERNOT gateway

A free, self-hosted gateway that puts VERNOT signatures on traffic from tools you cannot
change. Your services keep speaking plain JSON, MCP or A2A to the gateway. Between two
gateways, every request and answer is a signed VERNOT message (ML-DSA-44), checked
against an allow list and a replay window.

```
your service ──plain──▶ gateway A ──signed VERNOT──▶ gateway B ──plain──▶ their service
             ◀─plain───           ◀──signed VERNOT──           ◀─plain───
```

## Run it

```bash
# Build from the repository root
docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .

# Make a key (keep the file secret; it holds the ML-DSA-44 secret key).
# Run as your own user so the key file (mode 0600) belongs to you, not root.
mkdir -p keys
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/gateway.key

# Serve, as the same user so it can read the key
docker run -p 8787:8787 --user "$(id -u):$(id -g)" \
  -v "$PWD/keys:/keys:ro" -v "$PWD/gateway.json:/etc/vernot/gateway.json:ro" \
  -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json \
  -e VERNOT_GATEWAY_KEY_FILE=/keys/gateway.key \
  -e VERNOT_GATEWAY_TOKEN="$(openssl rand -hex 32)" \
  vernot-gateway
```

`keygen` prints your key_id, your public key and a ready `peer` entry. The public key is long
(about 2.6 KB), so redirect the output to a file if you want to keep it. The `peer` entry has an
empty `"owner"`: fill in a name your partner will recognise, such as your domain, before you
send it. Without that, you can still add the peer, but the config reads less clearly.

### Without Docker

You need Node 20.19 or newer and this repository (`npm ci` at the root). Bundle the gateway once,
then run it with the same settings the Docker command sets:

```bash
npx esbuild kit/vernot-gateway/src/server.ts --bundle --platform=node --format=esm \
  --target=node20 --outfile=gateway.mjs --log-level=warning

node gateway.mjs keygen keys/gateway.key        # writes the key file (mode 0600), refuses to overwrite one

PORT=8787 HOST=127.0.0.1 \
VERNOT_GATEWAY_CONFIG=./gateway.json \
VERNOT_GATEWAY_KEY_FILE=keys/gateway.key \
VERNOT_GATEWAY_TOKEN="$(openssl rand -hex 32)" \
node gateway.mjs
```

`VERNOT_GATEWAY_TOKEN` is the local token your own services send to `/out/*`. The config file has
the shape of [`examples/gateway.json`](examples/gateway.json): `peers` (the gateways you accept) and
`routes` (what each name maps to).

To stamp with VERNOT Cloud, register the gateway's key on your account. Copy your owner id
from the dashboard's Gateways page, then print the registration (public key and a proof that
you hold the secret key) and paste it there:

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys:ro" \
  vernot-gateway register /keys/gateway.key <owner id> gateway:edge-1
```

The Gateways page also builds `gateway.json` and the run command for you, and looks partners
up in the Cipher & Row registry so you can add their gateway as a peer. Send the `peer`
entry to your partner; they paste it under `peers` in their config, and you paste theirs in
yours. See [`examples/gateway.json`](examples/gateway.json).

To try two gateways on one machine with no Docker, run `npm run smoke:gateway` from the
repository root (`kit/vernot-gateway/smoke.mjs`): it makes two keys, starts gateways A and B
and an echo service, and checks a signed round trip and that unsigned traffic is refused. CI
runs it on every pull request, and builds the image.

## Before production

- Terminate TLS in front of `/in/*` (a load balancer or reverse proxy), and expose only
  `/in/*` and `/.well-known/vernot-gateway` to the internet.
- Run one replica, or see Limits below for the shared replay store.
- Status: a 0.x preview, built from this repository and not yet published as a signed image.
  Pin your build by commit.

### Key in AWS KMS instead of a file

Set `VERNOT_GATEWAY_KMS_KEY_ID` (key id, ARN or alias of an `ML_DSA_44` key) with
`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN` for
temporary credentials). Set `VERNOT_GATEWAY_PUBLIC_KEY` to pin the public key. The
secret key never leaves the HSM. The IAM principal needs `kms:Sign` and `kms:GetPublicKey`
on that key only.

## Stamping (VERNOT Cloud receipts)

Set these and the gateway also sends every message it signs (requests it sends and answers
it signs) to a stamp service, and keeps the receipt it gets back:

| Variable | Meaning |
| --- | --- |
| `VERNOT_GATEWAY_STAMP_URL` | The stamp endpoint, `https://<vernot cloud>/v1/stamp`. `http` only for localhost. |
| `VERNOT_GATEWAY_STAMP_KEY` | Your VERNOT Cloud API key. Your gateway's key must be registered on that account. |
| `VERNOT_GATEWAY_STAMP_MODE` | `best_effort` (default): traffic never waits; stamping runs beside it and retries on 503, 429, 5xx and network errors. A stamp that still fails is queued and retried in the background (15 s, doubling, at most 15 minutes apart) until it is stamped or refused; refusals (422, 402, 401, 403) are never retried. `required`: the gateway waits for the receipt and does not send a message it could not stamp (502 `stamp_failed`); nothing is queued. |
| `VERNOT_GATEWAY_STAMP_BLIND` | On by default: send blind requests (key_id, a 64-byte digest and the signature), so no message content leaves the gateway. `0` sends full wires, which the account must allow. A route's `"blind": true/false` overrides it. |
| `VERNOT_GATEWAY_RECEIPT_DIR` | Keep receipts as files here (one per message), and the retry queue under `queue/`, so stamps queued during an outage survive a restart. Default: memory, lost on restart (the startup log says so). |
| `VERNOT_GATEWAY_WIRE_LOG` | Off by default. A file path: append each stamped wire (base64url, with its hash, log index and time) to it as one JSON line, created owner-only. It holds message content. Embedders can pass `stamp.wireSink` instead to write wires to a bucket. While it is on, a blind stamp queued during an outage also keeps its wire in the queue entry (owner-only) until it settles. |

`GET /v1/receipts/<sha256 of the wire>` (local token) returns the stamp record: `stamped`
with the receipt, `rejected` with the service's reason, or `failed`. Answers on `/out/*`
carry `vernot-stamp: stamped` (required) or `pending` (best effort). Each stamp is also
written to stdout as one `vernot_stamp` line with its hash, status and log index, never content.

A receipt proves that a message passed the stamp service's checks at a time the signer did
not choose. Anyone can check it with `verifyReceipt` from the SDK or the browser checker.
Stamping needs `"format": "binary"`. Streamed A2A answers are stamped once the stream ends.

**Blind stamps.** In blind mode the stamp service sees the signer's key_id, mu (the 64-byte
ML-DSA digest of the signed bytes) and the signature. It checks that the key signed that
digest and that the key was active. It never sees the content, the recipient or the message
type, so it cannot check them, and the receipt does not cover them. Anyone holding the
message can recompute the digest and match the receipt (spec 10.4.1). Blind is the default
on both sides: the gateway sends blind requests, and a VERNOT Cloud account takes hashes only
until an owner allows full stamps.

**Keep the wire.** A blind receipt proves nothing without the wire it was made for. Keep the
wire (and, for redactable trails, the values and salts) as long as you keep the receipt. The
gateway keeps receipts only (memory, newest 10,000, unless `VERNOT_GATEWAY_RECEIPT_DIR` is
set); turn on `VERNOT_GATEWAY_WIRE_LOG` or `stamp.wireSink` if nothing else in your stack keeps
the signed wires. Blind stamping also needs a random message id: the SDKs refuse to stamp a
compact (48-bit) id blind (`blind_low_entropy_id`), because a guessable message gives a
guessable digest.

## Routes

| Kind | `out` route (your side) | `in` route (their side) |
| --- | --- | --- |
| `json` | `POST /out/<name>` with any JSON body. The gateway signs it, sends it to `url` (the peer's `/in/<name>`) and returns the verified answer body and status. | Verifies, then `POST`s the plain JSON to `url` and signs the answer. |
| `mcp` | Point your MCP client at `/out/<name>` (Streamable HTTP). `tools/call`, `tools/list` and `resources/read` are signed; other methods are sent unsigned, and the receiving gateway lets only the handshake through unless its route says more. | Verifies signed `tools/call`, forwards plain JSON-RPC to your MCP server at `url`, signs the result. |
| `a2a` | Point your A2A client at `/out/<name>`. `message/send` and `message/stream` are signed. | Verifies, forwards to your agent at `url`, signs its replies. |

An `out` route needs `peer`, the partner gateway's key_id. Answers from any other key are
refused. An `in` route may list `allow` (key_ids). Without it, any key in `peers` may call.

Inbound `mcp` and `a2a` routes refuse what is not signed. The wrappers sign `tools/call`,
`resources/read`, `tools/list` (when asked signed), `message/send` and `message/stream`. Besides those,
an `mcp` route lets `initialize`, `ping`, `notifications/initialized` and `tools/list` through, and an
`a2a` route lets nothing through. Every other method (prompts, resource lists, `tasks/get`,
`tasks/cancel`, push notification settings) is answered with `method_not_allowed`. To open one, list
it on the route: `"allowUnsigned": ["tasks/get"]`. Anyone who can reach the route can then call it.

Other endpoints:

- `POST /v1/sign` `{ "message": {...}, "to": "<key_id>" }` returns a signed envelope. Operator only: it
  needs `Authorization: Bearer $VERNOT_GATEWAY_SIGN_TOKEN` (a second token, at least 16 characters, not the
  same as `VERNOT_GATEWAY_TOKEN`) and is off without it. The gateway sets the message id and time, needs a
  recipient key_id, and refuses route types (`tool_call`, `tool_result`, `task_request`, `task_result`) and
  `vernot.*` metadata keys, so it cannot stand in for a route's checks.
- `POST /v1/verify` `{ "envelope": ... }` returns the verified message and signer.
- `GET /.well-known/vernot-gateway` returns this gateway's key_id and public key.
- `GET /healthz`.

`/out/*`, `/v1/verify` and `/v1/receipts` need `Authorization: Bearer $VERNOT_GATEWAY_TOKEN`. Without a token
set, they answer 503. Only expose `/in/*` to the internet. `/out/*`, `/v1/sign` (its own token) and
`/v1/verify` are refused before their body is read when the token is wrong (the same check the
gateway makes, so a plugin that puts one of these paths behind its own token is honoured).

## Connections

| Variable | Default | Meaning |
|---|---|---|
| `VERNOT_GATEWAY_HEADERS_TIMEOUT_MS` | `10000` | Time a client has to send the request headers. |
| `VERNOT_GATEWAY_REQUEST_TIMEOUT_MS` | `30000` | Time a client has to send the whole request. It does not limit how long the answer takes. |
| `VERNOT_GATEWAY_KEEPALIVE_TIMEOUT_MS` | `5000` | Idle time before a keep-alive connection is closed. |
| `VERNOT_GATEWAY_MAX_CONNECTIONS` | `2048` | Open connections at once; more are dropped. `0` = no cap. Keep it under the process's file limit. |

Bodies over 1 MiB get 413 as soon as they pass the limit. Facing the internet, put a
reverse proxy in front that also limits connections per client.

A plugin can serve POST paths that need no token, only a valid signature. Those get at most
`VERNOT_GATEWAY_OPEN_PATH_PER_MIN` requests a minute per client address (default `60`, a sliding
minute; more get 429) and bodies up to 64 KiB, checked before the body is read.

The client address is the connection's peer. Behind a reverse proxy that is the proxy, so every
client would share one budget: set `VERNOT_GATEWAY_TRUSTED_PROXIES` to the proxy addresses
(comma-separated IPs, no ranges). Only for a connection from one of them, the gateway counts by the
right-most `X-Forwarded-For` entry that is not itself a listed proxy. Unset (the default), the
header is ignored. List only proxies you run: anyone else could set the header to anything.

## Audit log

One JSON line per decision on stdout: route, direction, peer key_id, message id, the
SHA-256 of the body, outcome and reason. Message content is never logged.

An internal error answers 500 `{"error":"internal","request_id":"..."}` and writes one line
to stderr with the same `request_id`, the method, the first path segment and the error's
class name (never its message, the body or headers).

## Limits

- One gateway replica keeps the replay window in memory. A restart empties it, so the gateway
  refuses messages signed before it started (a sender retries with a fresh message). For several
  replicas, give them one shared `ReplayGuard` store (spec 11.2).
- MCP: request and response only. Server-to-client requests over SSE are not relayed.
- JSON route bodies must be I-JSON. Bodies over 64 KiB are signed by digest.
- Encrypted (BQE) routes, and batch or stream signing through a KMS key, are not supported yet.
