# VERNOT gateway pilot with Docker: the prompt for your coding agent

This sets up the open signing gateway between two parties. To hold, limit or stop your own agents' calls, use the
VERNOT Cloud gateway instead: https://cipherandrow.com/agent-controls/quick-start

This is the Docker version. Most people want [AGENT-PROMPT.md](AGENT-PROMPT.md), which needs only Node and runs the
same pilot with no other software. Use this one if you already run Docker (OrbStack or Docker Desktop) and want the
gateways in containers.

Paste everything in the box below into Claude Code, Cursor, Codex or any coding agent, opened in an empty folder on
the Mac. Change the company line first if it is not yours. The agent does the whole setup. Your only step: when it
shows you a link and a code, open the link, sign in to your sandbox account, check that the page shows the same code and press **Approve**.

````text
Set up a VERNOT gateway pilot on this Mac and prove it works. Do every step yourself. The ONLY thing I do is approve
one browser sign in: when you reach that step, show me the link and the code and wait.

Company: Industry Frequency   (slug for names: indfreq)

WHAT YOU ARE SETTING UP
Two VERNOT gateways in Docker (OrbStack, arm64), on one Docker network:
- edge-a (out): my services call it on http://127.0.0.1:8787/out/<route> with a local token. It signs each call
  (ML-DSA-44) and sends it to edge-b.
- edge-b (in): checks the signature, calls the service, signs the answer back.
Two routes: "quote" (JSON) and "tools" (MCP). A small test service stands in for the real ones.
Both gateways stamp every signed message with VERNOT Cloud (my sandbox account at https://api.vernot.dev), blind:
only a key id, a digest and a signature leave the Mac, never content. First best_effort mode, then required mode.

RULES (never break these)
- Never print, echo, cat, log, paste or commit an API key, a token or a .key file. Pass them only as "$(cat <file>)"
  inside a command. Never run docker inspect on the gateway containers, docker exec env, or set -x.
- Every secret lives in ~/vernot-pilot/run/keys (chmod 700, files chmod 600). Nothing secret goes inside the git clone.
- Stamps are blind by default. Never set VERNOT_GATEWAY_STAMP_BLIND=0 or VERNOT_GATEWAY_WIRE_LOG.
- Use only https://api.vernot.dev for VERNOT Cloud. Do not sign up for anything, accept terms, pay or push images.
- The sandbox allows 60 stamps a minute and each call costs about 2 receipts. Make only the calls listed here.
- Your shell does not keep variables between commands: start each command with cd ~/vernot-pilot/run (or the clone)
  and read values from files.
- If a command fails, read the error, fix the cause and rerun. If you cannot fix it after two tries, stop and show me
  the command and the error. Do not swap in other tools or libraries.

PART 1: LOCAL CHECKS (no Docker, no Cloud)
1. Check: uname -m is arm64; docker version answers (OrbStack running); git, openssl and node (22 or newer) exist.
   Report the versions. If Docker is not running, stop and tell me to start OrbStack.
   If docker context show is a colima context, stop and tell me: the steps below share Mac
   folders with -v "$PWD/...", which Colima does not mount by default (the container sees empty
   folders). Ask me to install OrbStack, or to restart Colima with my folder mounted writable
   (see PILOT.md, Colima notes).
2. mkdir -p ~/vernot-pilot && cd ~/vernot-pilot
   git clone https://github.com/cipherandrowhq/vernot-protocol   (skip if the folder exists; then git pull)
   cd vernot-protocol && npm ci && npm run pilot:gateway
   It must end with "N/N passed" and exit 0. Keep its latency table. If it fails, STOP and show me the FAIL lines.

PART 2: THE PILOT WITH DOCKER AND MY SANDBOX
3. Build and prepare (from ~/vernot-pilot/vernot-protocol):
     docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
     mkdir -p ../run/keys ../run/receipts-a ../run/receipts-b && chmod 700 ../run/keys
     docker network create vernot-pilot 2>/dev/null || true
   Then in ~/vernot-pilot/run make each of these only if it does not exist yet:
     openssl rand -hex 32 > keys/token-a; openssl rand -hex 32 > keys/token-b; chmod 600 keys/token-*
     openssl rand -hex 2 > suffix
     docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/a.key > a.keygen.json
     docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" vernot-gateway keygen /keys/b.key > b.keygen.json
   The .keygen.json files hold only public keys. The .key files are secret.

4. Sign in (THE ONE HUMAN STEP). Skip if keys/api-key exists and is not empty.
     docker rm -f vernot-login 2>/dev/null; docker run -d --name vernot-login --user "$(id -u):$(id -g)" \
       -v "$PWD/keys:/keys" vernot-gateway login --out /keys/api-key
     sleep 3; docker logs vernot-login
   Show me the "Open:" link and the "Code:" exactly, and say: "Open this link, sign in to your sandbox, type the
   code, press Approve. I will wait." Then wait for the container to exit (check every 10 s, up to 10 minutes):
     until [ "$(docker inspect -f '{{.State.Running}}' vernot-login)" = false ]; do sleep 10; done; docker logs vernot-login | tail -n 2; docker rm vernot-login
   Success says "Signed in ... API key saved". If it says declined or expired, run step 4 again once.
   The key is a 90 day sandbox key (vn_test_) that can stamp and register gateway keys.

5. Register both gateway keys by API (names are global, so they carry the company and a random suffix):
     S=$(cat suffix)
     docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys:ro" vernot-gateway register --remote /keys/a.key "gateway:indfreq-$S-a" /keys/api-key
     docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys:ro" vernot-gateway register --remote /keys/b.key "gateway:indfreq-$S-b" /keys/api-key
   "Registered" or "Already registered" is success. If it says "Another account already holds", run
   openssl rand -hex 2 > suffix and register both again with the new names.

6. Write the test services and the two configs (in ~/vernot-pilot/run):
   services.cjs:
     const http = require("http");
     const read = (q, f) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => f(b ? JSON.parse(b) : null)); };
     http.createServer((q, s) => read(q, (b) => { s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ echoed: b })); })).listen(3000);
     http.createServer((q, s) => read(q, (m) => {
       if (!m || m.id === undefined) { s.statusCode = 202; return s.end(); }
       const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pilot-tools", version: "1" } }
         : m.method === "tools/list" ? { tools: [{ name: "quote", inputSchema: { type: "object" } }] }
         : m.method === "tools/call" ? { content: [{ type: "text", text: "rate for " + m.params.arguments.lane + ": $2.15" }], isError: false } : {};
       s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
     })).listen(3001);
   configs.cjs (run it with node configs.cjs):
     const fs = require("fs");
     const peer = (f, owner) => ({ ...JSON.parse(fs.readFileSync(f, "utf8")).peer, owner });
     const a = peer("a.keygen.json", "edge-a"), b = peer("b.keygen.json", "edge-b");
     fs.writeFileSync("a.json", JSON.stringify({ format: "binary", peers: [b], routes: [
       { name: "quote", kind: "json", direction: "out", url: "http://edge-b:8787/in/quote", peer: b.key_id },
       { name: "tools", kind: "mcp", direction: "out", url: "http://edge-b:8787/in/tools", peer: b.key_id } ] }, null, 2));
     fs.writeFileSync("b.json", JSON.stringify({ format: "binary", peers: [a], routes: [
       { name: "quote", kind: "json", direction: "in", url: "http://services:3000/quote", allow: [a.key_id] },
       { name: "tools", kind: "mcp", direction: "in", url: "http://services:3001/mcp", allow: [a.key_id] } ] }, null, 2));
   Start the services:
     docker rm -f services 2>/dev/null; docker run -d --name services --network vernot-pilot -p 127.0.0.1:3000:3000 \
       -v "$PWD/services.cjs:/s.cjs:ro" node:22-bookworm-slim node /s.cjs

7. start.sh (chmod +x), so both gateways always start the same way. Usage: ./start.sh best_effort|required
     #!/bin/sh
     set -eu
     cd "$(dirname "$0")"
     MODE="${1:-best_effort}"
     for G in a b; do
       if [ "$G" = a ]; then PORT=8787; else PORT=8788; fi
       docker rm -f "edge-$G" >/dev/null 2>&1 || true
       docker run -d --name "edge-$G" --network vernot-pilot -p "127.0.0.1:$PORT:8787" --user "$(id -u):$(id -g)" \
         -v "$PWD/keys/$G.key:/keys/gateway.key:ro" -v "$PWD/$G.json:/etc/vernot/gateway.json:ro" -v "$PWD/receipts-$G:/receipts" \
         -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json -e VERNOT_GATEWAY_KEY_FILE=/keys/gateway.key \
         -e VERNOT_GATEWAY_TOKEN="$(cat keys/token-$G)" \
         -e VERNOT_GATEWAY_STAMP_URL=https://api.vernot.dev/v1/stamp -e VERNOT_GATEWAY_STAMP_KEY="$(cat keys/api-key)" \
         -e VERNOT_GATEWAY_STAMP_MODE="$MODE" -e VERNOT_GATEWAY_RECEIPT_DIR=/receipts \
         vernot-gateway >/dev/null
     done
     sleep 2; docker ps --filter name=edge- --format '{{.Names}} {{.Status}}'
   Run ./start.sh best_effort

8. Test calls (3 calls, about 6 receipts):
     curl -si -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' \
       -d '{"lane":"CHI-DAL","qty":2}' http://127.0.0.1:8787/out/quote
       expect 200, {"echoed":{"lane":"CHI-DAL","qty":2}} and header vernot-stamp: pending
     curl -s -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
       -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"quote","arguments":{"lane":"CHI-DAL"}}}' http://127.0.0.1:8787/out/tools
       expect a result with "rate for CHI-DAL: $2.15"
     curl -si -d '{}' http://127.0.0.1:8788/in/quote
       expect 401 (unsigned traffic is refused)

9. Self check. Run on each gateway:
     docker exec edge-a node /app/gateway.mjs doctor --json
     docker exec edge-b node /app/gateway.mjs doctor --json
   For every check that failed, apply its fix exactly (fixes that change settings mean: edit start.sh, a.json, b.json
   or the key files, then ./start.sh best_effort). Rerun doctor (each run makes one real test stamp, so wait 15 s
   between runs). Loop until both print "ok": true. A skipped check
   (for example the sidecar) is fine. If the same check fails three times in a row, stop and show me its JSON.

10. Required mode (1 call): wait 60 s (rate window), then ./start.sh required and send the quote call from step 8
    once. Expect 200 and vernot-stamp: stamped. Then ./start.sh best_effort and run doctor on edge-a once more.

11. Latency (20 calls each way, about 40 receipts, best_effort queues them and they land over a few minutes):
     for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H 'content-type: application/json' -d '{"lane":"CHI-DAL","qty":2}' http://127.0.0.1:3000/quote; done > direct.txt
     for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' -d '{"lane":"CHI-DAL","qty":2}' http://127.0.0.1:8787/out/quote; done > via.txt
     node -e 'const p=(f)=>{const v=require("fs").readFileSync(f,"utf8").trim().split("\n").map(Number).sort((x,y)=>x-y);return v[Math.ceil(v.length*0.95)-1]*1000};const d=p("direct.txt"),v=p("via.txt");console.log(`p95 direct ${d.toFixed(1)} ms, via ${v.toFixed(1)} ms, added ${(v-d).toFixed(1)} ms`)'

12. A receipt to show me: pick one line from docker logs edge-a | grep vernot_stamp with "status":"stamped", take its
    message_sha256 and run:
     curl -s -H "authorization: Bearer $(cat keys/token-a)" http://127.0.0.1:8787/v1/receipts/<message_sha256>
    It must say "stamped" and hold a receipt with attestation.log_index.

13. Refusal proof (1 call, about 2 receipts). A tap holds one signed call from edge-a and sends edge-b four bad
    copies: no signature, one bit flipped, body changed, the same wire again. From ~/vernot-pilot/run:
     docker rm -f tap 2>/dev/null; docker run -d --name tap --network vernot-pilot \
       -v "$HOME/vernot-pilot/vernot-protocol/kit/vernot-gateway/pilot/refuse.mjs:/r.mjs:ro" \
       node:22-bookworm-slim node /r.mjs --listen 8790 --to http://edge-b:8787 --once
     cp a.json a.json.bak && sed 's#http://edge-b:8787/in/quote#http://tap:8790/in/quote#' a.json.bak > a.json && ./start.sh best_effort
     curl -s -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' -d '{"lane":"TAP","qty":1}' http://127.0.0.1:8787/out/quote
       expect 502 tap_held_for_check (the tap kept that call on purpose)
     sleep 3; docker logs tap
       expect four PASS lines and "all refused"
     cp a.json.bak a.json && ./start.sh best_effort && docker rm -f tap
    A wrong key is covered by doctor on edge-b: its "Inbound routes refuse bad traffic" check sends a message
    signed by a key edge-b does not list and expects 403 key_unknown.

14. Report to me in under 15 lines:
    - Part 1: "N/N passed" and its p95 added latency (best_effort and required rows).
    - The two gateway names you registered.
    - Doctor: ok true on both, and the fixes you applied (if any).
    - Required mode: the vernot-stamp header you got.
    - p95 added latency from step 11.
    - One receipt: message_sha256 and log_index, and where to see it: https://dash.vernot.dev/account/#receipts
      (Receipts page; open the one with that log index).
    - Refusals: the four tap lines and the doctor inbound check on edge-b.
    - Anything that failed and what you did about it.
    Leave services, edge-a and edge-b running. To stop later: docker rm -f edge-a edge-b services.
````

## Notes for whoever maintains this prompt

- It needs these in the image and the public repo: `login`, `register --remote` (`src/login.ts`), `doctor`
  (`src/run.ts`), and `npm run pilot:gateway` (`pilot.mjs`, `pilot/`).
- `login` uses the dashboard's command line sign in. Approving makes a key with the `keys` scope (stamp and register
  agent keys, not admin) that expires in 90 days; on a sandbox it is a `vn_test_` key. An account holds at most 5 active
  keys, so `login` keeps an existing key file unless `--force`.
- Agent names are global. `register --remote` says "Another account already holds gateway:<name>; pick another name"
  when the name is taken.
