# VERNOT gateway

A free, self-hosted gateway that puts VERNOT signatures on traffic from tools you cannot
change. Your services keep speaking plain JSON, MCP or A2A to the gateway. Between two
gateways, every request and answer is a signed VERNOT message (ML-DSA-44), checked
against an allow list and a replay window.

> **Want to hold, limit or stop your own agents' calls?** This is not that gateway. Use the VERNOT Cloud gateway: one
> file from the dashboard, with guided setup, limits, approvals and a Stop button. It starts with
> `node gateway.mjs setup`. Quick start: https://cipherandrow.com/agent-controls/quick-start
>
> This open gateway signs and checks messages between two parties. It has no rules, no approvals and no Stop.

```
your service ──plain──▶ gateway A ──signed VERNOT──▶ gateway B ──plain──▶ their service
             ◀─plain───           ◀──signed VERNOT──           ◀─plain───
```

## Try it in one command

Two gateways (A and B) and an echo service on one machine, keys made on start, no VERNOT Cloud:

```bash
docker compose -f kit/vernot-gateway/examples/compose.yaml up --build -d
curl -s http://127.0.0.1:8787/out/quote \
  -H "authorization: Bearer demo-token-change-me" -H "content-type: application/json" \
  -d '{"lane":"CHI-DAL","qty":2}'                                       # {"echoed":{"lane":"CHI-DAL","qty":2}}
curl -i -d '{}' http://127.0.0.1:8788/in/quote                         # 401 signature_required
docker compose -f kit/vernot-gateway/examples/compose.yaml down -v
```

See [`examples/compose.yaml`](examples/compose.yaml). It is a demo: the token is fixed and the ports listen on
127.0.0.1 only.

## Run it

```bash
# Build from the repository root
docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .

# Make a key (keep the file secret; it holds the ML-DSA-44 secret key).
# Run as your own user so the key file (mode 0600) belongs to you, not root.
mkdir -p keys
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/gateway.key

# Serve, as the same user so it can read the key
mkdir -p state
docker run -p 8787:8787 --user "$(id -u):$(id -g)" \
  -v "$PWD/keys:/keys:ro" -v "$PWD/gateway.json:/etc/vernot/gateway.json:ro" \
  -v "$PWD/state:/state" -e VERNOT_GATEWAY_AHEAD_FILE=/state/ahead \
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
runs it on every ready pull request. `npm run pilot:gateway` runs the longer pilot list (see
[PILOT.md](PILOT.md)). CI does not build the Docker image.

## Check your setup (doctor)

`doctor` checks a gateway's setup and says exactly what is wrong and how to fix it. Run it with the
same settings the gateway runs with:

```bash
node gateway.mjs doctor                      # plain text, one line per check
node gateway.mjs doctor --json               # the same report as JSON, for a coding agent
docker exec edge-a node /app/gateway.mjs doctor   # inside a running container
```

Options: `--url <address>` (where the gateway answers, default `http://localhost:$PORT` or
`http://localhost:8787`), `--no-stamp` (skip the test stamp), `--no-share` (do not send the
report to VERNOT Cloud). It reads `VERNOT_GATEWAY_CONFIG`, `VERNOT_GATEWAY_KEY_FILE`,
`VERNOT_GATEWAY_TOKEN`, `VERNOT_GATEWAY_STAMP_URL`, `VERNOT_GATEWAY_STAMP_KEY`,
`VERNOT_GATEWAY_STAMP_MODE`, `VERNOT_GATEWAY_RECEIPT_DIR`, `PORT` and the rest, like the gateway.
The exit code is 0 when no check failed and 1 otherwise.

Each line is `PASS`, `FAIL`, `WARN` or `SKIP`, the check and what it saw (paths, URLs, key ids,
HTTP codes). Under each line that is not a pass come the fix lines: `fix:` says what to do,
`run:` is a command to paste, `set:` a setting to change, `docs:` a link. The last line counts
the results.

```
PASS  Config file: /etc/vernot/gateway.json: 2 routes [out/quote (json), out/tools (mcp)], 1 peer.
FAIL  Cloud API key and key registration: This gateway's key_id 8c70877c... is not registered on the account of API key ****f00d (HTTP 422 key_unknown). Nothing was stamped.
      fix: Register this gateway's key on the same account as the API key: print the registration, then paste it on the dashboard Gateways page (copy your owner id from that page).
      run: node gateway.mjs register /keys/a.key <owner id> gateway:edge-a
      docs: https://dash.vernot.dev/account/#gateways
...
7 pass, 1 fail, 2 warn, 1 skip: fix the FAIL lines above and run doctor again.
```

| Check id | What it checks |
| --- | --- |
| `config` | The config file is set, exists and parses; the routes pass the gateway's own validation (same messages); every out route's peer is in `peers`; plain `http` out URLs to other machines (signed is not encrypted). |
| `key` | The key file exists, is readable, is not damaged, and is not readable by other users (`chmod 600`); your own key is not listed as a peer. |
| `token` | `VERNOT_GATEWAY_TOKEN` is set, at least 32 characters, and the running gateway accepts it. |
| `running` | The gateway at `--url` answers `/.well-known/vernot-gateway` with the key in the key file, and runs the routes in the config file. |
| `cloud_url` | The stamp URL is https (http only for localhost), and DNS, TCP and TLS reach it. It names the host and says which step failed. |
| `cloud_key_and_registration` | Sends one real blind test stamp signed by the gateway's key (it uses 1 receipt from your allowance; `--no-stamp` skips it). A wrong API key, a key not registered on that account, the monthly cap, the rate limit or a paused account each get their own fix. |
| `stamp_mode` | `best_effort` or `required`, blind or full, and where the retry queue is; warns when stamps waited in the queue over 15 minutes. |
| `inbound_refusals` | For each `in` route on the running gateway: an unsigned request must get 401 `signature_required` and one signed by an unknown key 403. For tamper and replay too, run `pilot/refuse.mjs` (PILOT.md). |
| `peers` | For each out route, the peer gateway's `/.well-known/vernot-gateway` answers with the key_id the route expects. |
| `replay_state` | Warns that the replay state is in memory (run one replica). |
| `sidecar_health` | Health charts need the agent controls sidecar; with a `cloud` block, that it is complete. |

`--json` prints one object:

```json
{ "vernot_doctor": 1, "at": "2026-12-17T10:00:00.000Z",
  "gateway": { "key_id": "9641ca65...", "name": "edge-a", "version": "0.2.0" },
  "ok": false, "counts": { "pass": 7, "fail": 1, "warn": 2, "skip": 1 },
  "checks": [ { "id": "cloud_key_and_registration", "title": "Cloud API key and key registration", "status": "fail",
    "detail": "...", "fix": { "text": "...", "command": "node gateway.mjs register ...", "docs": "https://dash.vernot.dev/account/#gateways" } } ] }
```

`fix` is `null` on a pass, else `text` with any of `command`, `env` (names and values to set) and
`docs`. The check ids above do not change. A coding agent can apply the fixes and run doctor again
until `ok` is true.

The running gateway serves the same report at `GET /v1/doctor` (with the local token, like
`/out`). It runs the checks from inside the gateway, so it also works with a key in AWS KMS. Two
calls at once share one run, so the test stamp never runs twice in parallel. Add `?stamp=0` to skip
the test stamp, `?share=0` to keep the report off VERNOT Cloud.

The report never holds the local token, the API key or the key file: they show as their last 4
characters at most. With a stamp API key set, doctor also sends the report to VERNOT Cloud, so it
shows on the dashboard Gateways page; `--no-share` turns that off. Doctor's probes show in the
gateway's audit log as refusals on your `in` routes.

## Before production

- Terminate TLS in front of `/in/*` (a load balancer or reverse proxy), and expose only
  `/in/*` and `/.well-known/vernot-gateway` to the internet.
- Run one replica, or see Limits below for the shared state every replica must use.
- Status: a 0.x preview, built from this repository and not yet published as a signed image.
  Pin your build by commit.

### Key in AWS KMS instead of a file

Set `VERNOT_GATEWAY_KMS_KEY_ID` (key id, ARN or alias of an `ML_DSA_44` key) with
`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN` for
temporary credentials). Set `VERNOT_GATEWAY_PUBLIC_KEY` to pin the public key. The
secret key never leaves the HSM. The IAM principal needs `kms:Sign` and `kms:GetPublicKey`
on that key only.

## One token per agent

By default every agent on your side calls `/out/*` with the same local token
(`VERNOT_GATEWAY_TOKEN`). If one agent leaks it, you have to rotate it for all of them, and the
audit log cannot say which agent made a call. Give each agent its own token instead:

```bash
node gateway.mjs agent-token procurement
```

This prints the token once (put it in that agent's secret store; it is not saved anywhere) and
a line to add to the config. The config holds only the SHA-256 of each token, so it is safe to
commit:

```json
"agents": {
  "tokens": [
    { "name": "procurement", "token_sha256": "<64 hex, from agent-token>" },
    { "name": "support", "token_sha256": "<64 hex>" }
  ]
}
```

With `agents` set, `/out/*` takes only an agent token. The shared token is refused there with
`agent_token_required`, and still works for `/v1/verify`, `/v1/receipts/*` and the operator
routes. Signed requests carry the agent's name as `vernot.agent`. To revoke one agent, delete
its line and restart. While moving agents over, `"allowSharedToken": true` lets the shared
token keep working on `/out/*` (those calls name no agent). An agent token that equals the
local or sign token stops the gateway at start.

## Stamping (VERNOT Cloud receipts)

Set these and the gateway also sends every message it signs (requests it sends and answers
it signs) to a stamp service, and keeps the receipt it gets back:

| Variable | Meaning |
| --- | --- |
| `VERNOT_GATEWAY_STAMP_URL` | The stamp endpoint, `https://<vernot cloud>/v1/stamp`. `http` only for localhost. |
| `VERNOT_GATEWAY_STAMP_KEY` | Your VERNOT Cloud API key. Your gateway's key must be registered on that account. |
| `VERNOT_GATEWAY_STAMP_MODE` | `best_effort` (default): traffic never waits; stamping runs beside it and retries on 503, 429, 5xx and network errors. A stamp that still fails is queued and retried in the background (15 s, doubling, at most 15 minutes apart) until it is stamped or refused; refusals (422, 402, 401, 403) are never retried. `required`: the gateway waits for the receipt and does not send a message it could not stamp (502 `stamp_failed`); nothing is queued. |
| `VERNOT_GATEWAY_STAMP_BLIND` | On by default: send blind requests (key_id, a 64-byte digest and the signature), so no message content leaves the gateway. `0` sends full wires, which the account must allow. A route's `"blind": true/false` overrides it. |
| `VERNOT_GATEWAY_AHEAD_FILE` | Where to note senders whose clock runs ahead (key id and time only). Default: `ahead-<port>` in `VERNOT_GATEWAY_RECEIPT_DIR` if that is set, else the config file's name plus `.ahead-<port>`. Use one file per gateway, and set this if you change the port, so the notes are not left behind. In a container, put it on a volume. |
| `VERNOT_GATEWAY_RECEIPT_DIR` | Keep receipts as files here (one per message), and the retry queue under `queue/`, so stamps queued during an outage survive a restart. Default: memory, lost on restart (the startup log says so). |
| `VERNOT_GATEWAY_STAMP_RETRY_BASE_MS` | Test knob, default `15000`. The first retry delay for queued stamps; the delay doubles up to 60 times it. The pilot checks set `100` to rehearse a 10 minute outage in 4 seconds. Leave it unset in production. |
| `VERNOT_GATEWAY_WIRE_LOG` | Off by default. A file path: append each stamped wire (base64url, with its hash, log index and time) to it as one JSON line, created owner-only. It holds message content. Embedders can pass `stamp.wireSink` instead to write wires to a bucket. While it is on, a blind stamp queued during an outage also keeps its wire in the queue entry (owner-only) until it settles. |

`GET /v1/receipts/<sha256 of the wire>` (local token) returns the stamp record: `stamped`
with the receipt, `rejected` with the service's reason, or `failed`. Answers on `/out/*`
carry `vernot-stamp: stamped` (required) or `pending` (best effort). Each stamp is also
written to stdout as one `vernot_stamp` line with its hash, status and log index, never content.
A stamp that queues during an outage logs `queued` once, then one final line when it settles.
Each stamp request also carries the route name in a `vernot-route` header (lowercase letters,
digits and `_ . : -`, up to 64 characters; other names are not sent), so the dashboard's Receipts
page can show which route made each receipt beside the gateway that signed it. The route name is
not part of the receipt and never changes it.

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
- `GET /v1/doctor` (local token) runs the self check and returns its JSON report (see Check your setup).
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
| `VERNOT_GATEWAY_MAX_ANSWER_BYTES` | `16777216` | Largest answer read from a peer or a service, after unpacking (16 MiB). It holds for a whole event stream too: raise it if your agents send longer ones. |
| `VERNOT_GATEWAY_ANSWER_TIMEOUT_MS` | `390000` | How long a whole answer may take. An event stream may take longer, as long as it is never silent for this long. |

A call goes to the address of its route and nowhere else. A redirect is followed only on that same address, or from
`http` to `https` on the same host. Any other one ends the call with `redirect_refused`, and the message names
the route whose `url` to set to the final address. Before an update, check routes whose peer or service redirects, for example to `www.`.

Bodies over 1 MiB get 413 as soon as they pass the limit. Facing the internet, put a
reverse proxy in front that also limits connections per client.

A plugin can serve POST paths that need no token, only a valid signature. Those get at most
`VERNOT_GATEWAY_OPEN_PATH_PER_MIN` requests a minute per client address (default `60`, a sliding
minute; more get 429) and bodies up to 64 KiB, checked before the body is read.

The client address is the connection's peer. Behind a reverse proxy that is the proxy, so every
client would share one budget: set `VERNOT_GATEWAY_TRUSTED_PROXIES` to the proxy addresses
(comma-separated IPs, no ranges). Only for a connection from one of them, the gateway counts by the
right-most `X-Forwarded-For` entry that is not itself a listed proxy. Unset (the default), the
header is ignored. IPv6 addresses in the same /64 count as one client. List only proxies you run: anyone else could set the header to anything.

## Audit log

One JSON line per decision on stdout: route, direction, peer key_id, message id, the
SHA-256 of the body, outcome and reason. Message content is never logged.

An internal error answers 500 `{"error":"internal","request_id":"..."}` and writes one line
to stderr with the same `request_id`, the method, the first path segment and the error's
class name (never its message, the body or headers).

## Apple Silicon (arm64) and a single file build

The image builds natively on an Apple Silicon Mac (Docker Desktop or OrbStack): `node:22-bookworm-slim`
ships linux/arm64, and nothing in the build is x86 only (the bundle is plain JS and the ML-DSA code is
pure JS). The build stage runs on the build machine's own platform, so a cross build such as
`docker buildx build --platform linux/arm64,linux/amd64 ...` only emulates the final copy. That line
needs BuildKit, which Docker Desktop and OrbStack use by default.

What we checked (17 Dec 2026, on a Linux x64 box with qemu): the arm64 runtime image ran `keygen`
(key file mode 0600, owned by the `node` user), `register`, and served `/healthz` with
`process.arch` arm64. The full arm64 `docker build` could not run there because its containers had no
network for `npm ci`. Later the same day, with network: both images built and answered `keygen` and
`/healthz` on x64, the lockfile installed cleanly for linux/arm64 (the native `@esbuild/linux-arm64`,
nothing x86 only), and one `docker buildx` build for linux/amd64 and linux/arm64 ran the build stage
once and only copied files for the second platform. On a Mac it is a native build, so try it there first. A `.dockerignore` keeps a Mac's `node_modules` and `dist/` out of
the build.

To run without Docker, build one executable with Node's single executable application feature:

```bash
npm ci
npm run build:gateway-sea          # writes kit/vernot-gateway/dist/vernot-gateway-<os>-<arch>
./kit/vernot-gateway/dist/vernot-gateway-darwin-arm64 keygen keys/gateway.key
```

It builds for the machine it runs on (macOS arm64 on your Mac); it cannot cross build. The file is a
copy of the Node that builds it. To run it on other machines, build with the official Node 22 from
nodejs.org (installer or nvm): a Homebrew Node links shared libraries other Macs may lack, and the
build warns (`--portable` makes it an error). It needs Node 22,
`postject` (fetched by npx, pinned) and, on macOS, `codesign` from the Xcode command line tools. The file
is about 120 MB because it carries Node. It is not published anywhere. `npm run pilot:gateway -- --bin
<file>` runs the pilot checks against it.

## Limits

- This build keeps the replay window in memory, in one process. A restart empties it, so the gateway
  refuses messages signed before it started (a sender retries with a fresh message). A sender whose clock runs
  ahead is noted in a small file, so its messages cannot pass again after a restart either. Keep that
  file across restarts (`VERNOT_GATEWAY_AHEAD_FILE`; the gateway warns when it cannot write it, and waits 31 seconds
  before it starts when it cannot read it; give a liveness probe more time than that). A power cut can lose the last note. Also
  stop the old gateway before you start the new one, and when you move from memory to saved state, leave it
  stopped for 5 minutes: the new state does not know the earlier messages. Run **one
  replica**: with two behind a load balancer, a message one replica accepted would pass the other.
  The start-up line says `"replay_state": "memory"` and a WARNING goes to stderr. For several
  replicas, use the agent controls build (`packaging/gateway-sidecar`) with
  `"state": { "sqlite": "<file>" }` (replicas on one host) or `{ "postgres": "<url>" }`: replay, guard
  sessions, holds, undo records and spend counters then live in that database and
  `"replay_state": "shared"`. In code, give every replica the same replay guard (spec 11.2).
- The stamp retry queue (`VERNOT_GATEWAY_RECEIPT_DIR`) is per replica. Give each replica its own
  directory; if two share one, both retry the same entries, and the Idempotency-Key keeps the
  receipt single and unbilled twice.
- MCP: request and response only. Server-to-client requests over SSE are not relayed.
- JSON route bodies must be I-JSON. Bodies over 64 KiB are signed by digest.
- Encrypted (BQE) routes, and batch or stream signing through a KMS key, are not supported yet.
