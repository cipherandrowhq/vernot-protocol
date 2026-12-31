# VERNOT gateway pilot: the prompt for your coding agent

This sets up the open signing gateway between two parties. To hold, limit or stop your own agents' calls, use the
VERNOT Cloud gateway instead: https://cipherandrow.com/agent-controls/quick-start

Paste everything in the box below into Claude Code, Cursor, Codex or any coding agent, opened in an empty folder on
the Mac (or any machine with Node 22). Change the company line first if it is not yours. The agent does the whole
setup. Your only step: when it shows you a link and a code, open the link, sign in to your sandbox account, type the
code and press **Approve**.

It needs only Node, git and openssl: no Docker, no OrbStack, nothing else to install. If you would rather run the
gateways in containers, use [AGENT-PROMPT-DOCKER.md](AGENT-PROMPT-DOCKER.md) instead.

````text
Set up a VERNOT gateway pilot on this machine and prove it works. Do every step yourself. The ONLY thing I do is
approve one browser sign in: when you reach that step, show me the link and the code and wait.

Company: Industry Frequency   (slug for names: indfreq)

WHAT YOU ARE SETTING UP
Two VERNOT gateways, each a plain Node process on this machine (no Docker):
- gateway A (out), port 8787: my services call it on http://127.0.0.1:8787/out/<route> with a local token. It signs
  each call (ML-DSA-44) and sends it to gateway B.
- gateway B (in), port 8788: checks the signature, calls the service, signs the answer back.
In real use A runs at my company and B at my partner's; here both run on one machine.
Two routes: "quote" (JSON) and "tools" (MCP). A small test service stands in for the real ones.
Both gateways stamp every signed message with VERNOT Cloud (my sandbox account at https://api.vernot.dev), blind:
only a key id, a digest and a signature leave the machine, never content. First best_effort mode, then required mode.
Everything listens on 127.0.0.1 only.

RULES (never break these)
- Never print, echo, cat, log, paste or commit an API key, a token or a .key file. Pass them only as "$(cat <file>)"
  inside a command. Never run env, printenv, ps with e or eww flags, or set -x while a gateway runs.
- Every secret lives in ~/vernot-pilot/run/keys (chmod 700, files chmod 600). Nothing secret goes inside the git clone.
- Stamps are blind by default. Never set VERNOT_GATEWAY_STAMP_BLIND=0 or VERNOT_GATEWAY_WIRE_LOG.
- Use only https://api.vernot.dev for VERNOT Cloud. Do not sign up for anything, accept terms or pay.
- Do not install Docker, OrbStack, Homebrew packages or global npm packages. Node, git and openssl are enough.
- The sandbox allows 60 stamps a minute and each call costs about 2 receipts. Make only the calls listed here.
- Your shell does not keep variables between commands: start each command with cd ~/vernot-pilot/run (or the clone)
  and read values from files.
- If a command fails, read the error, fix the cause and rerun. If you cannot fix it after two tries, stop and show me
  the command and the error. Do not swap in other tools or libraries.

PART 1: LOCAL CHECKS (no Cloud)
1. Check that git, openssl and node (22 or newer) exist, and report the versions. If node is missing or older than
   22, stop and tell me to install Node 22 from https://nodejs.org.
2. mkdir -p ~/vernot-pilot && cd ~/vernot-pilot
   git clone https://github.com/cipherandrowhq/vernot-protocol   (skip if the folder exists; then git pull)
   cd vernot-protocol && npm ci && npm run pilot:gateway
   It must end with "N/N passed" and exit 0. Keep its latency table. If it fails, STOP and show me the FAIL lines.

PART 2: THE PILOT WITH MY SANDBOX
3. Build and prepare (from ~/vernot-pilot/vernot-protocol):
     mkdir -p ../run/keys ../run/receipts-a ../run/receipts-b && chmod 700 ../run/keys
     npx esbuild kit/vernot-gateway/src/server.ts --bundle --platform=node --format=esm --target=node20 --outfile=../run/gateway.mjs
   Then in ~/vernot-pilot/run make each of these only if it does not exist yet:
     openssl rand -hex 32 > keys/token-a; openssl rand -hex 32 > keys/token-b; chmod 600 keys/token-*
     openssl rand -hex 2 > suffix
     node gateway.mjs keygen keys/a.key > a.keygen.json
     node gateway.mjs keygen keys/b.key > b.keygen.json
   The .keygen.json files hold only public keys. The .key files are secret (keygen writes them chmod 600).

4. Sign in (THE ONE HUMAN STEP). Skip if keys/api-key exists and is not empty.
     nohup node gateway.mjs login --out keys/api-key > login.log 2>&1 & echo $! > login.pid
     sleep 3; cat login.log
   login.log holds only the link and the code, never the key. Show me the "Open:" link and the "Code:" exactly, and
   say: "Open this link, sign in to your sandbox, check that the page shows the same code, press Approve. I will wait." Then wait for it to
   finish (check every 10 s, up to 10 minutes):
     while kill -0 "$(cat login.pid)" 2>/dev/null; do sleep 10; done; tail -n 2 login.log; rm -f login.pid
   Success says "Signed in ... API key saved". If it says declined or expired, run step 4 again once.
   The key is a 90 day sandbox key (vn_test_) that can stamp and register gateway keys.

5. Register both gateway keys by API (names are global, so they carry the company and a random suffix):
     S=$(cat suffix)
     node gateway.mjs register --remote keys/a.key "gateway:indfreq-$S-a" keys/api-key
     node gateway.mjs register --remote keys/b.key "gateway:indfreq-$S-b" keys/api-key
   "Registered" or "Already registered" is success. If it says "Another account already holds", run
   openssl rand -hex 2 > suffix and register both again with the new names.

6. Write the test services and the two configs (in ~/vernot-pilot/run):
   services.cjs:
     const http = require("http");
     const read = (q, f) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => f(b ? JSON.parse(b) : null)); };
     http.createServer((q, s) => read(q, (b) => { s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ echoed: b })); })).listen(3000, "127.0.0.1");
     http.createServer((q, s) => read(q, (m) => {
       if (!m || m.id === undefined) { s.statusCode = 202; return s.end(); }
       const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pilot-tools", version: "1" } }
         : m.method === "tools/list" ? { tools: [{ name: "quote", inputSchema: { type: "object" } }] }
         : m.method === "tools/call" ? { content: [{ type: "text", text: "rate for " + m.params.arguments.lane + ": $2.15" }], isError: false } : {};
       s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
     })).listen(3001, "127.0.0.1");
   configs.cjs (run it with node configs.cjs):
     const fs = require("fs");
     const peer = (f, owner) => ({ ...JSON.parse(fs.readFileSync(f, "utf8")).peer, owner });
     const a = peer("a.keygen.json", "gateway-a"), b = peer("b.keygen.json", "gateway-b");
     fs.writeFileSync("a.json", JSON.stringify({ format: "binary", peers: [b], routes: [
       { name: "quote", kind: "json", direction: "out", url: "http://127.0.0.1:8788/in/quote", peer: b.key_id },
       { name: "tools", kind: "mcp", direction: "out", url: "http://127.0.0.1:8788/in/tools", peer: b.key_id } ] }, null, 2));
     fs.writeFileSync("b.json", JSON.stringify({ format: "binary", peers: [a], routes: [
       { name: "quote", kind: "json", direction: "in", url: "http://127.0.0.1:3000/quote", allow: [a.key_id] },
       { name: "tools", kind: "mcp", direction: "in", url: "http://127.0.0.1:3001/mcp", allow: [a.key_id] } ] }, null, 2));
   Start the services (kill an old copy first):
     [ -f services.pid ] && kill "$(cat services.pid)" 2>/dev/null; sleep 1
     nohup node services.cjs > services.log 2>&1 & echo $! > services.pid

7. Three small scripts (chmod +x all three), so the gateways always start the same way.
   gw.sh runs one gateway with its settings. Usage: ./gw.sh a|b [gateway command]
     #!/bin/sh
     set -eu
     cd "$(dirname "$0")"
     G="$1"; shift
     if [ "$G" = a ]; then PORT=8787; else PORT=8788; fi
     export HOST=127.0.0.1 PORT
     export VERNOT_GATEWAY_CONFIG="$PWD/$G.json" VERNOT_GATEWAY_KEY_FILE="$PWD/keys/$G.key"
     export VERNOT_GATEWAY_TOKEN="$(cat keys/token-$G)" VERNOT_GATEWAY_STAMP_KEY="$(cat keys/api-key)"
     export VERNOT_GATEWAY_STAMP_URL=https://api.vernot.dev/v1/stamp VERNOT_GATEWAY_RECEIPT_DIR="$PWD/receipts-$G"
     export VERNOT_GATEWAY_STAMP_MODE="$(cat mode 2>/dev/null || echo best_effort)"
     exec node gateway.mjs "$@"
   stop.sh stops both gateways:
     #!/bin/sh
     cd "$(dirname "$0")"
     for G in a b; do [ -f "$G.pid" ] && kill "$(cat "$G.pid")" 2>/dev/null; rm -f "$G.pid"; done
     sleep 1
   start.sh. Usage: ./start.sh best_effort|required
     #!/bin/sh
     set -eu
     cd "$(dirname "$0")"
     echo "${1:-best_effort}" > mode
     ./stop.sh
     for G in a b; do nohup ./gw.sh "$G" >> "$G.log" 2>&1 & echo $! > "$G.pid"; done
     sleep 2
     for P in 8787 8788; do curl -sf "http://127.0.0.1:$P/healthz" && echo || echo "port $P NOT answering"; done
   Run ./start.sh best_effort. Both health lines must answer. If not, show me the last 20 lines of a.log or b.log.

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
     ./gw.sh a doctor --json
     ./gw.sh b doctor --json
   For every check that failed, apply its fix exactly (fixes that change settings mean: edit gw.sh, a.json, b.json
   or the key files, then ./start.sh best_effort). Rerun doctor (each run makes one real test stamp, so wait 15 s
   between runs). Loop until both print "ok": true. A skipped check (for example the sidecar) is fine. If the same
   check fails three times in a row, stop and show me its JSON.

10. Required mode (1 call): wait 60 s (rate window), then ./start.sh required and send the quote call from step 8
    once. Expect 200 and vernot-stamp: stamped. Then ./start.sh best_effort and run ./gw.sh a doctor --json once more.

11. Latency (20 calls each way, about 40 receipts, best_effort queues them and they land over a few minutes):
     for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H 'content-type: application/json' -d '{"lane":"CHI-DAL","qty":2}' http://127.0.0.1:3000/quote; done > direct.txt
     for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' -d '{"lane":"CHI-DAL","qty":2}' http://127.0.0.1:8787/out/quote; done > via.txt
     node -e 'const p=(f)=>{const v=require("fs").readFileSync(f,"utf8").trim().split("\n").map(Number).sort((x,y)=>x-y);return v[Math.ceil(v.length*0.95)-1]*1000};const d=p("direct.txt"),v=p("via.txt");console.log(`p95 direct ${d.toFixed(1)} ms, via ${v.toFixed(1)} ms, added ${(v-d).toFixed(1)} ms`)'

12. A receipt to show me: pick one line from grep vernot_stamp a.log with "status":"stamped", take its
    message_sha256 and run:
     curl -s -H "authorization: Bearer $(cat keys/token-a)" http://127.0.0.1:8787/v1/receipts/<message_sha256>
    It must say "stamped" and hold a receipt with attestation.log_index.

13. Refusal proof (1 call, about 2 receipts). A tap holds one signed call from gateway A and sends gateway B four bad
    copies: no signature, one bit flipped, body changed, the same wire again. From ~/vernot-pilot/run:
     nohup node ../vernot-protocol/kit/vernot-gateway/pilot/refuse.mjs --host 127.0.0.1 --listen 8790 --to http://127.0.0.1:8788 --once > tap.log 2>&1 &
     cp a.json a.json.bak && sed 's#http://127.0.0.1:8788/in/quote#http://127.0.0.1:8790/in/quote#' a.json.bak > a.json && ./start.sh best_effort
     curl -s -H "authorization: Bearer $(cat keys/token-a)" -H 'content-type: application/json' -d '{"lane":"TAP","qty":1}' http://127.0.0.1:8787/out/quote
       expect 502 tap_held_for_check (the tap kept that call on purpose)
     sleep 3; cat tap.log
       expect four PASS lines and "all refused" (the tap exits by itself after that)
     cp a.json.bak a.json && ./start.sh best_effort
    A wrong key is covered by doctor on gateway B: its "Inbound routes refuse bad traffic" check sends a message
    signed by a key B does not list and expects 403 key_unknown.

14. Report to me in under 15 lines:
    - Part 1: "N/N passed" and its p95 added latency (best_effort and required rows).
    - The two gateway names you registered.
    - Doctor: ok true on both, and the fixes you applied (if any).
    - Required mode: the vernot-stamp header you got.
    - p95 added latency from step 11.
    - One receipt: message_sha256 and log_index, and where to see it: https://dash.vernot.dev/account/#receipts
      (Receipts page; open the one with that log index).
    - Refusals: the four tap lines and the doctor inbound check on gateway B.
    - Anything that failed and what you did about it.
    Leave the services and both gateways running. To stop later:
      cd ~/vernot-pilot/run && ./stop.sh && kill "$(cat services.pid)"
    They do not restart after a reboot; run ./start.sh best_effort and the services line from step 6 again.
````

## Notes for whoever maintains this prompt

- It needs these in the public repo: `login`, `register --remote` (`src/login.ts`), `doctor`
  (`src/run.ts`), and `npm run pilot:gateway` (`pilot.mjs`, `pilot/`).
- `login` uses the dashboard's command line sign in. Approving makes a key with the `keys` scope (stamp and register
  agent keys, not admin) that expires in 90 days; on a sandbox it is a `vn_test_` key. An account holds at most 5 active
  keys, so `login` keeps an existing key file unless `--force`.
- Agent names are global. `register --remote` says "Another account already holds gateway:<name>; pick another name"
  when the name is taken.
- The Node version builds `gateway.mjs` with esbuild from the root `npm ci` (esbuild is a root dev dependency),
  the same bundle the Dockerfile builds. `npm ci` inside `kit/vernot-gateway` alone does not work; always use the root.
- `HOST=127.0.0.1` in `gw.sh` matters: the gateway listens on 0.0.0.0 by default, which on a laptop opens it to the
  local network. The Docker version gets the same effect from `-p 127.0.0.1:...`.
- Keep this file and AGENT-PROMPT-DOCKER.md in step: same steps, same checks, only the run commands differ.
