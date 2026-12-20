# VERNOT gateway pilot

Your step by step for the pilot. It covers two gateways with a JSON and an MCP route, keys
registered on the dashboard Gateways page of your sandbox account, blind stamping in
`best_effort` and `required` modes, a 10 minute stamp outage, refusal of bad traffic, and the
latency the gateways add.

There are two parts. Part 1 runs every check on your Mac in a minute or two, with no Docker and no
VERNOT Cloud (a local stand in plays the stamp service). Part 2 is the same pilot with Docker and
your sandbox account.

You need: an Apple Silicon Mac with OrbStack (or Docker Desktop), Node 22, `git`, `openssl`, and
this repository (`npm ci` at its root).

Using Colima instead (Homebrew)? Two things trip it up:

- The build stops with `failed to parse platform` or `invalid OS component`: Docker has no BuildKit.
  Run `brew install docker-buildx`, then add
  `"cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]` to `~/.docker/config.json`.
- `keys/` stays empty, or you get `permission denied`: Colima cannot write to that folder. Start
  Colima with it as a writable mount (`colima start --mount "$PWD:w"`), or keep keys and configs in
  Docker volumes (`-v vernot-keys:/keys`) and copy files in with `docker cp`.

## Part 1: the pilot checks, local only

```bash
npm ci
npm run pilot:gateway
```

This starts gateways A, B and C, an echo service, an MCP server and a local stamp service that
answers like VERNOT Cloud (same `/v1/stamp` API, same key registration with proof of possession,
real receipts). Then it runs the checks below and exits 0 only if all pass.

| Check | What it proves |
| --- | --- |
| registration | Each key registers once with a proof that you hold its secret key. A bad proof is refused. |
| best_effort blind, JSON and MCP | Calls go A to B to the service and back. Every message both gateways sign gets a receipt that checks out against the signed wire. Blind requests carry only key_id, digest and signature (2,518 bytes), never content. |
| refusals | Unsigned (401), tampered body (403), tampered wire (403 `bad_signature`), replayed (403 `replay`), and a key B does not list (gateway C) are all refused. Nothing refused reaches your service. The account refuses to stamp for a key it never registered. |
| doctor | `gateway.mjs doctor` passes on A and B against the local Cloud (test stamp, token, peers, B refuses unsigned and forged calls on its `in` routes) and sends its report to Cloud. It fails, with the right check and fix, for a wrong API key and for gateway C, whose key is not registered. `GET /v1/doctor` gives the same report from inside. |
| 10 minute outage | The stamp service goes down for 10 simulated minutes (first 503s, then dropped connections). Traffic keeps flowing. Every stamp queues. Gateway A restarts mid outage and keeps its queue on disk. Some stamp answers get lost on the way back. When the service returns, the queue drains: every message stamped, exactly one receipt each, no duplicates. |
| required | Answers carry `vernot-stamp: stamped` and a receipt pointer. During an outage A refuses to send what it cannot stamp (502 `stamp_failed`) and nothing reaches the service. Traffic resumes when the service is back. |
| latency | p50 and p95 added by the two gateways, for stamping off, `best_effort` and `required`. |

The outage runs on a fast clock: the retry delay starts at 100 ms instead of 15 s
(`VERNOT_GATEWAY_STAMP_RETRY_BASE_MS=100`), so 10 minutes take about 4 seconds. The backoff
curve is the same shape, only scaled. Leave that knob unset in production.

Options: `--calls 300` sets the calls per latency run (default 300). `--keep` leaves the gateways
running so you can poke them. `--bin <file>` runs the gateways from the single file build
(`npm run build:gateway-sea`, see the README).

### What pass looks like

Every line starts with `PASS`, then:

```
45/45 passed. Keys, configs, receipts and wire logs: /tmp/vernot-pilot-...
```

and the exit code is 0. Any `FAIL` line says what was expected and what came back, and the exit
code is 1. That folder holds the keys, the two gateway configs (`a.json`, `b.json`), the receipts
and the signed wires, so you can look at what was stamped.

### How to read the latency table

```
mode                                    direct p50  direct p95  via p50  via p95  added p50  added p95
stamping off                                  0.58        1.00    21.15    34.51      20.57      33.51
best_effort blind                             0.73        1.13    21.25    32.55      20.52      31.42
required blind (local stamp service)          0.69        1.06    52.77    70.07      52.07      69.02
```

(Our run: 300 calls each, a shared 4 CPU Linux box, ms. Yours will differ.)

- `direct` calls the service with no gateway. `via` goes A to B to the service. `added` is `via`
  minus `direct`: the price of the gateways.
- `stamping off` is the cost of signing and checking ML-DSA-44 on both legs (request and answer,
  on both gateways), plus two local HTTP hops.
- `best_effort` should match `stamping off`: stamping runs beside the traffic, never in its way.
- `required` waits for a receipt before sending, on each signed message. Here the stamp service is
  local, so this is mostly its own signing time. Against VERNOT Cloud, add your network round trip to
  Cloud for each stamp.
- Read p95, not p50, for what users feel. A busy machine moves p95 a lot; run it twice.

## Part 2: your two gateways with Docker and the sandbox account

Do this once for each gateway, `edge-a` and `edge-b`. On one Mac you can run both, on ports 8787
and 8788.

### 1. Build and make a key

```bash
docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
mkdir -p keys
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/a.key > a.keygen.txt
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/b.key > b.keygen.txt
```

The key file holds the secret key. Keep it on this machine. The `.keygen.txt` file holds the
key_id, the public key and a ready `peer` entry. On a Mac the image is native arm64.

### 2. Register each key on the dashboard Gateways page

Sign in to your sandbox account and open the Gateways page. Copy your owner id. Then:

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys:ro" \
  vernot-gateway register /keys/a.key <owner id> gateway:edge-a
```

Paste the output on the Gateways page. Do the same for `b.key` with `gateway:edge-b`. The output
holds the public key and a proof that you hold the secret key, never the secret key itself. Make
a sandbox API key on the same account for stamping.

### 3. The two configs

Each gateway lists the other as a peer. Copy the `peer` entry from `b.keygen.txt` into A's
`peers` and the one from `a.keygen.txt` into B's, and set `owner` to a name you will recognise.

`a.json` (your side: sends out):

```json
{
  "format": "binary",
  "peers": [ { "key_id": "<B key_id>", "public_key": "<B public key>", "owner": "edge-b" } ],
  "routes": [
    { "name": "quote", "kind": "json", "direction": "out", "url": "http://host.docker.internal:8788/in/quote", "peer": "<B key_id>" },
    { "name": "tools", "kind": "mcp", "direction": "out", "url": "http://host.docker.internal:8788/in/tools", "peer": "<B key_id>" }
  ]
}
```

`b.json` (their side: takes in and calls your services):

```json
{
  "format": "binary",
  "peers": [ { "key_id": "<A key_id>", "public_key": "<A public key>", "owner": "edge-a" } ],
  "routes": [
    { "name": "quote", "kind": "json", "direction": "in", "url": "http://host.docker.internal:3000/quote", "allow": ["<A key_id>"] },
    { "name": "tools", "kind": "mcp", "direction": "in", "url": "http://host.docker.internal:3001/mcp", "allow": ["<A key_id>"] }
  ]
}
```

Point the `in` URLs at your own JSON service and MCP server. `host.docker.internal` reaches your
Mac from inside OrbStack and Docker Desktop.

### 4. Run them with stamping

```bash
TOKEN_A="$(openssl rand -hex 32)"; TOKEN_B="$(openssl rand -hex 32)"
mkdir -p receipts-a receipts-b

docker run -d --name edge-a -p 8787:8787 --user "$(id -u):$(id -g)" \
  -v "$PWD/keys:/keys:ro" -v "$PWD/a.json:/etc/vernot/gateway.json:ro" -v "$PWD/receipts-a:/receipts" \
  -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json -e VERNOT_GATEWAY_KEY_FILE=/keys/a.key \
  -e VERNOT_GATEWAY_TOKEN="$TOKEN_A" \
  -e VERNOT_GATEWAY_STAMP_URL=https://<vernot cloud>/v1/stamp -e VERNOT_GATEWAY_STAMP_KEY=<sandbox API key> \
  -e VERNOT_GATEWAY_STAMP_MODE=best_effort -e VERNOT_GATEWAY_RECEIPT_DIR=/receipts \
  vernot-gateway
```

Run `edge-b` the same way with `b.key`, `b.json`, `receipts-b`, `TOKEN_B` and `-p 8788:8787`.
Blind stamping is on by default. For `required` mode, restart with
`VERNOT_GATEWAY_STAMP_MODE=required`.

Call A with your local token:

```bash
curl -s -H "authorization: Bearer $TOKEN_A" -H 'content-type: application/json' \
  -d '{"lane":"CHI-DAL","qty":2}' http://localhost:8787/out/quote -i
```

Your MCP client points at `http://localhost:8787/out/tools` with the same bearer token.

### 5. Check it

Start with doctor, in each container. It checks the config, the key, the token, the gateway, the
way to VERNOT Cloud, your API key and the key's registration (with one test stamp), the retry
queue, the refusals on `in` routes and the peers, and gives the exact fix for anything wrong:

```bash
docker exec edge-a node /app/gateway.mjs doctor
docker exec edge-b node /app/gateway.mjs doctor
```

Each `FAIL` line comes with `fix:`, `run:` (a command to paste), `set:` (a setting) or `docs:`
lines. Fix them, restart the container if you changed a setting, and run doctor again until the
last line says `0 fail`. `--json` gives the same report for a coding agent; the README lists the
check ids. With your API key set, the report also shows on the dashboard Gateways page.

Then by hand:

- Answers carry `vernot-stamp: pending` (best_effort) or `stamped` (required).
- `docker logs edge-a` shows one `vernot_stamp` line per signed message, with its hash and status.
- `GET http://localhost:8787/v1/receipts/<sha256>` (with `TOKEN_A`) returns `stamped` and the receipt.
- The first `vernot_stamp` line in `docker logs edge-a` should say `stamped` (or `pending` then
  `stamped`). Reason `stamp_unreachable` means the gateway could not reach Cloud at all: check the
  stamp URL. A `failed` or `rejected` line means Cloud answered and refused, and its reason says why
  (the API key, a gateway key not registered on the same account, or the monthly allowance).
- Refusals, by hand: run the refusal tap between A and B, point A's `quote` route at it, restart A
  and send one call:

  ```bash
  node kit/vernot-gateway/pilot/refuse.mjs --listen 8790 --to http://localhost:8788 --once
  # in a.json: "url": "http://host.docker.internal:8790/in/quote", then docker restart edge-a
  ```

  That one call gets `502 tap_held_for_check`: the tap keeps it and sends B four bad copies (no
  signature, one bit flipped, body changed, the same wire again). Each line must say `PASS`. Put the
  URL back afterwards. For a wrong key, start a third gateway with a new key that B does not list;
  the caller gets `502 peer_refused` with `reason: key_unknown`.
- Outage: in `best_effort`, block the gateway's way to Cloud for 10 minutes (for example turn off
  network for the container, or point `STAMP_URL` at a closed port and restart). Traffic keeps
  flowing; stamps queue in `receipts-a/queue/`. Restore it. The queue retries at 15 s, doubling up
  to 15 minutes apart, so the last stamps can take up to about 15 minutes after the outage to land.
  When `queue/` is empty, every message has one receipt. A queued message logs one `queued` line when
  it first queues and one final line (`stamped`, `failed` or `rejected`) when it settles; retries in
  between log nothing. In `required` mode, the same outage gives
  502 `stamp_failed` and nothing reaches your service.

## Things to know

- Signed is not encrypted. The A to B hop carries the request body in the clear, so in production
  put TLS on it (an `https://` out URL to B behind your proxy). The `http://host.docker.internal`
  URLs above are for one machine only.
- Route names are part of what is signed. The route on A and the route on B must have the same
  `name`, or B refuses with `binding_mismatch`.
- A JSON route forwards only the body unless it lists headers to carry, for example
  `"headers": ["x-payment"]` on both sides for x402. Listed headers travel inside the signed message;
  authorization, cookies and hop headers are never carried.
- When B refuses, A answers its caller `502` with `error: "peer_refused"` and B's reason
  (`key_unknown`, `replay`, `binding_mismatch`).
- A sandbox stamps up to 10 messages a minute and 1,000 a month, with a hard stop, and is open for
  60 days. This is the sandbox, not the free plan (2,500 receipts a month once VERNOT Cloud opens).
  Each call through a pair is two signed messages (request and reply), so about two receipts per call;
  past the rate, best_effort queues and required answers 502.
- The dashboard shows stamps, receipts and registered keys for this gateway. Gateway health charts
  (refusals, queue depth, per route counts) need the agent controls sidecar, which reports to Cloud.

- Run one replica of each gateway. The replay window lives in memory, and the start-up line says
  `"replay_state": "memory"` with a WARNING. For more than one replica, use the agent controls build
  with a shared `state` (SQLite or Postgres); see the README Limits.
- Expose only `/in/*` and `/.well-known/vernot-gateway` to the internet, behind TLS.
- A blind receipt proves something only together with the signed wire it was made for. Keep the
  wires as long as the receipts (`VERNOT_GATEWAY_WIRE_LOG`).
- This is a 0.x preview built from this repository, not a published image. Pin your build by commit.
