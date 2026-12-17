// SPDX-License-Identifier: Apache-2.0
// Pilot checks for the self hosted gateway. Runs the real gateway bundle as separate processes
// (gateways A, B and C), with a local stand in for VERNOT Cloud (pilot/fakeCloud.ts). No Docker,
// no network, no account. Prints PASS or FAIL per check and the added latency; exits 1 on a FAIL.
//
//   node kit/vernot-gateway/pilot.mjs [--calls 300] [--keep] [--bin <gateway executable>]
//
// --bin runs a built gateway (the single file from npm run build:gateway-sea) instead of the bundle.
//
// The outage is rehearsed on a scaled clock: VERNOT_GATEWAY_STAMP_RETRY_BASE_MS=100 makes the
// retry curve 150 times faster (15 s -> 100 ms, cap 15 min -> 6 s), so 4 s stands for 10 minutes.
import { spawn, execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const CALLS = Number(args[args.indexOf("--calls") + 1]) > 0 && args.includes("--calls") ? Number(args[args.indexOf("--calls") + 1]) : 300;
const KEEP = args.includes("--keep");
const BIN = args.includes("--bin") ? args[args.indexOf("--bin") + 1] : undefined;
const SCALE = 150, RETRY_BASE_MS = 15_000 / SCALE;
const OUTAGE_SIM_MS = 10 * 60_000, OUTAGE_REAL_MS = OUTAGE_SIM_MS / SCALE;

const dir = mkdtempSync(join(tmpdir(), "vernot-pilot-"));
const esb = (entry, out) => execFileSync("npx", ["esbuild", entry, "--bundle", "--platform=node", "--format=esm", "--target=node20", `--outfile=${out}`, "--log-level=warning"], { stdio: "inherit" });
const bundle = join(dir, "gateway.mjs");
esb("kit/vernot-gateway/src/server.ts", bundle);
/** The gateway command: the bundle under node, or a built executable. */
const gw = (...a) => (BIN ? [BIN, a] : ["node", [bundle, ...a]]);
esb("kit/vernot-gateway/pilot/fakeCloud.ts", join(dir, "fakeCloud.mjs"));

// ── checks ───────────────────────────────────────────────────────────────────
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${String(detail).slice(0, 90)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 50) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(step); }
}

// ── the sandbox account, keys and registration ───────────────────────────────
const OWNER = "3f6c1e0a-8d2b-4c1e-9a77-2b5d0c9e4f11", API_KEY = "vk_sandbox_pilot_0123456789";
// The stand in for VERNOT Cloud runs in its own process, so its signing does not skew the timings.
const cloudProc = spawn("node", ["--input-type=module", "-e", `import { serveFakeCloud } from ${JSON.stringify(join(dir, "fakeCloud.mjs"))}; await serveFakeCloud(process.argv[1], process.argv[2]);`, API_KEY, OWNER]);
cloudProc.stderr.on("data", (d) => process.stderr.write(`[cloud] ${d}`));
const cloudUrl = await new Promise((resolve, reject) => {
  cloudProc.stdout.once("data", (d) => resolve(JSON.parse(String(d)).fake_cloud));
  cloudProc.once("exit", (c) => reject(new Error(`fake cloud exited ${c}`)));
});
const ctl = async (path, body = {}) => (await fetch(`${cloudUrl}/_pilot/${path}`, { method: "POST", headers: { "x-api-key": API_KEY, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const cloud = {
  url: cloudUrl, stampUrl: `${cloudUrl}/v1/stamp`,
  setOutage: (mode) => ctl("outage", { mode }), loseNextAnswers: (n) => ctl("lose", { n }),
  stats: (marker) => ctl("stats", { marker }), verify: (receipt, wire) => ctl("verify", { receipt, wire }),
  async register(registration) {
    const r = await fetch(`${cloudUrl}/v1/gateways/keys`, { method: "POST", headers: { "x-api-key": API_KEY, "content-type": "application/json" }, body: JSON.stringify(registration) });
    return { status: r.status, body: await r.json() };
  },
  close: async () => { cloudProc.removeAllListeners("exit"); cloudProc.kill("SIGTERM"); },
};
const keygen = (n) => JSON.parse(execFileSync(...gw("keygen", join(dir, `${n}.key`)), { encoding: "utf8" }));
const register = (n, agent) => JSON.parse(execFileSync(...gw("register", join(dir, `${n}.key`), OWNER, agent), { encoding: "utf8" }));
const a = keygen("a"), b = keygen("b"), c = keygen("c");
a.peer.owner = "a.pilot.example"; b.peer.owner = "b.pilot.example";

{
  const ra = await cloud.register(register("a", "gateway:pilot-a"));
  const rb = await cloud.register(register("b", "gateway:pilot-b"));
  check("register: gateway A key accepted by the account (proof of possession)", ra.status === 201 && ra.body.key_id === a.key_id, ra.body.key_id);
  check("register: gateway B key accepted by the account", rb.status === 201 && rb.body.key_id === b.key_id, rb.body.key_id);
  const forged = register("c", "gateway:pilot-c");
  forged.public_key_b64 = Buffer.from(a.public_key, "base64url").toString("base64"); // C's proof, A's key
  const rf = await cloud.register(forged);
  check("register: a proof made by another key is refused", rf.status === 400 && rf.body.error === "invalid_proof", rf.body.error);
  const again = await cloud.register(register("a", "gateway:pilot-a"));
  check("register: the same key twice is refused", again.status === 400 && again.body.error === "exists", again.body.error);
}

// ── services behind gateway B ────────────────────────────────────────────────
const hits = { echo: 0, mcp: 0 };
const readAll = (req) => new Promise((r) => { const ch = []; req.on("data", (x) => ch.push(x)); req.on("end", () => r(Buffer.concat(ch).toString("utf8"))); });
const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const echoPort = await listen(createServer(async (req, res) => {
  const body = await readAll(req); hits.echo++;
  res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ echoed: JSON.parse(body || "null") }));
}));
const mcpPort = await listen(createServer(async (req, res) => {
  const m = JSON.parse(await readAll(req)); hits.mcp++;
  if (m.id === undefined) { res.statusCode = 202; return res.end(); }
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pilot-tools", version: "1" } }
    : m.method === "tools/list" ? { tools: [{ name: "quote", inputSchema: { type: "object" } }] }
      : m.method === "tools/call" ? { content: [{ type: "text", text: `rate for ${m.params.arguments.lane}: $2.15` }], isError: false } : {};
  res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
}));

// A tap between A and B on the JSON route: records each signed request, and can hold one back.
const tap = { last: null, hold: false };
const tapPort = await listen(createServer(async (req, res) => {
  const body = await readAll(req); tap.last = body;
  if (tap.hold) { res.statusCode = 504; return res.end('{"error":"held_by_tap"}'); }
  const fwd = httpRequest({ host: "127.0.0.1", port: ports.b, path: req.url, method: req.method, headers: { "content-type": "application/json" } }, (r) => {
    res.statusCode = r.statusCode; r.pipe(res);
  });
  fwd.on("error", () => { res.statusCode = 502; res.end(); });
  fwd.end(body);
}));

// ── gateways ─────────────────────────────────────────────────────────────────
const base = 19000 + Math.floor(Math.random() * 800);
const ports = { a: base, b: base + 1, c: base + 2 };
const token = "pilot-local-token-0123456789abcdef";
const url = (n, p) => `http://127.0.0.1:${ports[n]}${p}`;
writeFileSync(join(dir, "a.json"), JSON.stringify({ format: "binary", peers: [b.peer], routes: [
  { name: "quote", kind: "json", direction: "out", url: `http://127.0.0.1:${tapPort}/in/quote`, peer: b.key_id },
  { name: "tools", kind: "mcp", direction: "out", url: url("b", "/in/tools"), peer: b.key_id },
] }));
writeFileSync(join(dir, "b.json"), JSON.stringify({ format: "binary", peers: [a.peer], routes: [
  { name: "quote", kind: "json", direction: "in", url: `http://127.0.0.1:${echoPort}/`, allow: [a.key_id] },
  { name: "tools", kind: "mcp", direction: "in", url: `http://127.0.0.1:${mcpPort}/mcp`, allow: [a.key_id] },
] }));
// C has a real key that B does not list, and that is not registered on the account.
writeFileSync(join(dir, "c.json"), JSON.stringify({ format: "binary", peers: [b.peer], routes: [
  { name: "quote", kind: "json", direction: "out", url: url("b", "/in/quote"), peer: b.key_id },
] }));

const procs = new Map(); // name -> { p, lines }
const logs = { a: [], b: [], c: [] }; // stdout JSON lines per gateway, kept across restarts
const warned = new Set();
/** The environment gateway `name` runs with (doctor reads the same). */
const envFor = (name, extra = {}) => ({
  ...process.env, PORT: String(ports[name]), HOST: "127.0.0.1", VERNOT_GATEWAY_TOKEN: token,
  VERNOT_GATEWAY_CONFIG: join(dir, `${name}.json`), VERNOT_GATEWAY_KEY_FILE: join(dir, `${name}.key`),
  VERNOT_GATEWAY_STAMP_URL: cloud.stampUrl, VERNOT_GATEWAY_STAMP_KEY: API_KEY,
  VERNOT_GATEWAY_STAMP_RETRY_BASE_MS: String(RETRY_BASE_MS),
  VERNOT_GATEWAY_RECEIPT_DIR: join(dir, `receipts-${name}`), VERNOT_GATEWAY_WIRE_LOG: join(dir, `wires-${name}.jsonl`),
  ...extra,
});
/** Runs `gateway.mjs doctor` for gateway `name` as a customer would. Async: the tap and services live in this process. */
function doctor(name, extra = {}, args = ["--json"]) {
  return new Promise((resolve) => {
    const [cmd, a] = gw("doctor", ...args, "--url", `http://127.0.0.1:${ports[name]}`);
    const p = spawn(cmd, a, { env: envFor(name, extra) });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("exit", (code) => {
      let report = null;
      try { report = args.includes("--json") ? JSON.parse(out) : null; } catch { /* checked by the caller */ }
      resolve({ code, out, err, report, failed: report ? report.checks.filter((c) => c.status === "fail").map((c) => c.id) : [] });
    });
  });
}
const doctorCheck = (r, id) => r.report?.checks.find((c) => c.id === id);
function start(name, extra = {}) {
  return new Promise((resolve, reject) => {
    const env = envFor(name, extra);
    const p = spawn(...gw(), { env });
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { logs[name].push(JSON.parse(line)); } catch { /* not ours */ }
        if (line.includes('"listening"')) resolve();
      }
    });
    p.stderr.on("data", (d) => {
      // The one replica warning is expected here (each pilot gateway is one process); kept, not echoed.
      if (/WARNING replay state is in memory/.test(String(d))) warned.add(name); else process.stderr.write(`[${name}] ${d}`);
    });
    p.once("exit", (code) => reject(new Error(`gateway ${name} exited ${code}`)));
    procs.set(name, p);
  });
}
async function stop(name) {
  const p = procs.get(name); if (!p) return;
  p.removeAllListeners("exit");
  const gone = new Promise((r) => p.once("exit", r));
  p.kill("SIGTERM");
  await Promise.race([gone, sleep(10_000)]);
  procs.delete(name);
}
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const post = (u, body, headers = auth) => fetch(u, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
const stampLines = (n) => logs[n].filter((l) => l.vernot_stamp).map((l) => l.vernot_stamp);
/** Latest status per message, from the gateway's vernot_stamp lines. */
const statusMap = (n) => { const m = new Map(); for (const s of stampLines(n)) m.set(s.message_sha256, s.status); return m; };
const wires = (n) => existsSync(join(dir, `wires-${n}.jsonl`)) ? readFileSync(join(dir, `wires-${n}.jsonl`), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const receipt = async (n, sha) => (await fetch(url(n, `/v1/receipts/${sha}`), { headers: { authorization: `Bearer ${token}` } })).json();
const pct = (xs, p) => { const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };

async function latency(label) {
  const direct = [], via = [];
  const body = JSON.stringify({ lane: "CHI-DAL", qty: 40 });
  for (let i = 0; i < 20; i++) { await post(`http://127.0.0.1:${echoPort}/`, body, { "content-type": "application/json" }); await (await post(url("a", "/out/quote"), body)).text(); }
  for (let i = 0; i < CALLS; i++) {
    let t = performance.now(); await (await post(`http://127.0.0.1:${echoPort}/`, body, { "content-type": "application/json" })).text(); direct.push(performance.now() - t);
    t = performance.now(); const r = await post(url("a", "/out/quote"), body); await r.text(); via.push(performance.now() - t);
    if (r.status !== 200) { check(`latency run (${label}): every call answered 200`, false, `call ${i}: ${r.status}`); return null; }
  }
  const row = { label, calls: CALLS, direct_p50: pct(direct, 50), direct_p95: pct(direct, 95), via_p50: pct(via, 50), via_p95: pct(via, 95) };
  row.added_p50 = row.via_p50 - row.direct_p50; row.added_p95 = row.via_p95 - row.direct_p95;
  return row;
}

let lat = [];
try {
  // ── 1. best effort, blind ──────────────────────────────────────────────────
  await Promise.all([start("a"), start("b")]);
  const startLine = logs.a.find((l) => l.vernot_gateway === "listening");
  check("start-up says replay state is in memory and warns to run one replica", startLine?.replay_state === "memory" && await until(() => warned.has("a") && warned.has("b"), 2000), startLine?.replay_state);
  check("A starts with stamping best_effort, blind, file queue", startLine?.stamping === "best_effort" && startLine.blind === true && startLine.stamp_queue === "file", JSON.stringify({ stamping: startLine?.stamping, blind: startLine?.blind, queue: startLine?.stamp_queue }));

  const r1 = await post(url("a", "/out/quote"), { lane: "CHI-DAL", qty: 40, marker: "PILOT-SECRET-CONTENT" });
  const b1 = await r1.json();
  check("JSON route: signed round trip A -> B -> service", r1.status === 200 && b1.echoed?.lane === "CHI-DAL", JSON.stringify(b1));
  check("best_effort: answer does not wait for the stamp (vernot-stamp: pending)", r1.headers.get("vernot-stamp") === "pending", r1.headers.get("vernot-stamp"));
  const sess = { ...auth, accept: "application/json, text/event-stream" };
  const init = await post(url("a", "/out/tools"), { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pilot", version: "1" } } }, sess);
  check("MCP route: initialize passes", init.status === 200 && (await init.json()).result?.serverInfo?.name === "pilot-tools", init.status);
  const list = await post(url("a", "/out/tools"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sess);
  check("MCP route: tools/list (signed)", list.status === 200 && (await list.json()).result?.tools?.[0]?.name === "quote", list.status);
  const call = await post(url("a", "/out/tools"), { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "quote", arguments: { lane: "CHI-DAL" } } }, sess);
  const cb = await call.json();
  check("MCP route: tools/call signed end to end", cb.result?.content?.[0]?.text === "rate for CHI-DAL: $2.15", cb.result?.content?.[0]?.text ?? JSON.stringify(cb).slice(0, 80));

  // A signed 3 requests (json, tools/list, tools/call); B signed 3 answers. Each stamp lands once, blind.
  const settled = await until(() => wires("a").length >= 3 && wires("b").length >= 3, 10_000);
  check("best_effort: every message A and B signed got a receipt", settled, `A ${wires("a").length}, B ${wires("b").length}`);
  let verified = 0, bad = "";
  for (const n of ["a", "b"]) for (const w of wires(n)) {
    const rec = await receipt(n, w.message_sha256);
    const v = rec.status === "stamped" ? await cloud.verify(rec.receipt, w.wire) : { ok: false, reason: rec.status };
    if (v.ok && rec.blind) verified++; else bad ||= `${n}:${v.reason ?? "not blind"}`;
  }
  check("receipts verify against the kept wires (verifyReceipt, blind)", verified === wires("a").length + wires("b").length && !bad, bad || `${verified} verified`);
  const st1 = await cloud.stats("PILOT-SECRET-CONTENT"), st1b = await cloud.stats("CHI-DAL");
  const leaked = st1.contentSeen || st1b.contentSeen, sizes = st1.bodySizes;
  check("blind: the stamp service saw only 2,518 byte digests, no content", !leaked && sizes.length === 1 && sizes[0] === 2518, `sizes ${sizes.join(",")}, content seen: ${leaked}`);
  const labels = Object.keys(st1.routes ?? {}).sort();
  check("each stamp carries its route name (vernot-route) for the dashboard", labels.join(",") === "quote,tools", JSON.stringify(st1.routes));

  // ── 2. refusals at gateway B ───────────────────────────────────────────────
  const echoBefore = hits.echo;
  const unsigned = await post(url("b", "/in/quote"), { body: { lane: "X" } }, { "content-type": "application/json" });
  check("refuse unsigned traffic", unsigned.status === 401 && /signature_required/.test(await unsigned.text()), unsigned.status);

  // Capture two signed requests that B never sees. B burns a message id once its signature checks
  // out, even when the body then fails the binding, so each tamper test gets its own message.
  const capture = async (lane) => { tap.hold = true; await (await post(url("a", "/out/quote"), { lane, qty: 1 })).text(); tap.hold = false; return tap.last; };
  const other = JSON.parse(await capture("HELD-1"));
  const fresh = await capture("HELD-2");
  const env = JSON.parse(fresh);
  const tb = await post(url("b", "/in/quote"), JSON.stringify({ ...other, body: { lane: "HELD-1", qty: 1000 } }), { "content-type": "application/json" });
  check("refuse tampered body (signed qty 1, sent qty 1000)", tb.status === 403 && /binding_mismatch/.test(await tb.text()), tb.status);
  const wire = Buffer.from(env.vernot.wire, "base64url"); wire[Math.floor(wire.length / 2)] ^= 0x01;
  const tw = await post(url("b", "/in/quote"), JSON.stringify({ ...env, vernot: { ...env.vernot, wire: wire.toString("base64url") } }), { "content-type": "application/json" });
  const twText = await tw.text();
  check("refuse tampered wire (one bit flipped)", tw.status === 403, `${tw.status} ${twText}`);
  const ok1 = await post(url("b", "/in/quote"), fresh, { "content-type": "application/json" });
  check("control: the same request untouched is accepted", ok1.status === 200, `${ok1.status} ${ok1.status === 200 ? "" : await ok1.text()}`);
  const rep = await post(url("b", "/in/quote"), fresh, { "content-type": "application/json" });
  const repText = await rep.text();
  check("refuse replayed request", rep.status === 403 && /replay/.test(repText), `${rep.status} ${repText}`);

  await start("c");
  const wc = await post(url("c", "/out/quote"), { lane: "WRONG-KEY" });
  const wcText = await wc.text();
  check("refuse traffic signed by a key B does not list (gateway C)", wc.status >= 400 && !/WRONG-KEY/.test(wcText), `${wc.status} ${wcText}`);
  check("nothing refused reached the service", hits.echo === echoBefore + 1, `service calls ${hits.echo - echoBefore} (1 expected: the control)`);
  const cRejected = await until(() => stampLines("c").some((s) => s.status === "rejected"), 5000);
  check("the account refuses to stamp for a key it never registered", cRejected && (await cloud.stats()).refused.includes("key_unknown"), stampLines("c").map((s) => `${s.status}:${s.reason}`).join(","));

  // ── doctor: the self check customers run ─────────────────────────────────────
  const dc = await doctor("c");
  const dcReg = doctorCheck(dc, "cloud_key_and_registration");
  check("doctor on C (key not registered): exit 1, cloud_key_and_registration fails with the register command", dc.code === 1 && dc.failed.join(",") === "cloud_key_and_registration" && dcReg?.fix?.command === `node gateway.mjs register ${join(dir, "c.key")} <owner id> gateway:edge-1` && /#gateways$/.test(dcReg?.fix?.docs ?? ""), `exit ${dc.code}, failed ${dc.failed.join(",")}: ${dcReg?.detail ?? dc.err}`.slice(0, 200));
  await stop("c");
  const da = await doctor("a"), db = await doctor("b");
  const want = ["config", "key", "token", "running", "cloud_url", "cloud_key_and_registration", "peers"];
  const notPass = (r, ids) => ids.filter((id) => doctorCheck(r, id)?.status !== "pass");
  check("doctor on A passes against the pilot Cloud (test stamp, token, peer B)", da.code === 0 && da.report?.ok === true && notPass(da, want).length === 0, `exit ${da.code}; not pass: ${notPass(da, want).join(",") || "none"}; ${doctorCheck(da, "cloud_key_and_registration")?.detail ?? da.err}`.slice(0, 200));
  check("doctor on B passes, and B refuses unsigned (401) and forged (403) on in/quote and in/tools", db.code === 0 && notPass(db, [...want.filter((x) => x !== "peers"), "inbound_refusals"]).length === 0 && /in\/quote \(json\): unsigned 401 signature_required, forged 403/.test(doctorCheck(db, "inbound_refusals")?.detail ?? ""), `exit ${db.code}; ${doctorCheck(db, "inbound_refusals")?.detail ?? db.err}`.slice(0, 200));
  check("doctor never prints the local token or the API key", ![da, db, dc].some((r) => r.out.includes(token) || r.out.includes(API_KEY)));
  const shared = (await cloud.stats()).doctor ?? [];
  check("doctor reports reach the Cloud (A, B and C, with C's failure)", [a.key_id, b.key_id, c.key_id].every((k) => shared.some((r) => r.key_id === k)) && shared.find((r) => r.key_id === c.key_id)?.failed.includes("cloud_key_and_registration"), JSON.stringify(shared.map((r) => [r.key_id?.slice(0, 8), r.ok])));
  const dw = await doctor("a", { VERNOT_GATEWAY_STAMP_KEY: "vk_sandbox_wrong_key_000000000" });
  const dwKey = doctorCheck(dw, "cloud_key_and_registration");
  check("doctor with a wrong API key: exit 1, the API key check fails with the setting and the API keys page", dw.code === 1 && dw.failed.join(",") === "cloud_key_and_registration" && Object.keys(dwKey?.fix?.env ?? {}).includes("VERNOT_GATEWAY_STAMP_KEY") && /#keys$/.test(dwKey?.fix?.docs ?? "") && /401/.test(dwKey?.detail ?? ""), `exit ${dw.code}, failed ${dw.failed.join(",")}: ${dwKey?.detail ?? dw.err}`.slice(0, 200));
  const dp = await doctor("a", {}, ["--no-stamp", "--no-share"]);
  const plain = dp.out.trimEnd().split("\n");
  check("doctor plain output: a line per check and a one line summary", dp.code === 0 && plain.filter((l) => /^(PASS|FAIL|WARN|SKIP)  /.test(l)).length === 11 && /^\d+ pass, 0 fail, \d+ warn, \d+ skip: /.test(plain.at(-1)), plain.at(-1));
  const vd = await fetch(url("a", "/v1/doctor?share=0"), { headers: { authorization: `Bearer ${token}` } });
  const vdr = await vd.json();
  const vdNo = await fetch(url("a", "/v1/doctor"));
  check("GET /v1/doctor on A: the same report from inside, local token required", vd.status === 200 && vdr.ok === true && vdr.gateway?.key_id === a.key_id && vdNo.status === 401, `${vd.status} ok=${vdr.ok} / no token ${vdNo.status}`);

  // The hand recipe in PILOT.md: pilot/refuse.mjs against B passes, and fails against a service that accepts anything.
  const refuseRun = async (target) => {
    const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [fileURLToPath(new URL("./pilot/refuse.mjs", import.meta.url)), "--listen", String(port), "--to", target, "--once"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      p.stdout.on("data", (d) => { out += d; if (/refusal tap on/.test(out) && !p.sent) { p.sent = true; capture("REFUSE-RECIPE").then((w) => fetch(`http://127.0.0.1:${port}/in/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: w })); } });
      p.stderr.on("data", (d) => { out += d; });
      const t = setTimeout(() => p.kill(), 20_000);
      p.on("exit", (code) => { clearTimeout(t); resolve({ code, out }); });
    });
  };
  const rr = await refuseRun(url("b", ""));
  check("refusal recipe (pilot/refuse.mjs): B refuses unsigned, forged, tampered and replayed copies", rr.code === 0 && (rr.out.match(/PASS/g) ?? []).length === 4, rr.out.trim().split("\n").slice(-5).join(" | "));
  const rx = await refuseRun(`http://127.0.0.1:${echoPort}`);
  check("refusal recipe fails loudly against a service that accepts anything", rx.code === 1 && /FAIL/.test(rx.out), rx.code);

  // ── latency, best effort ───────────────────────────────────────────────────
  const l1 = await latency("best_effort blind"); if (l1) lat.push(l1);

  // ── 3. a 10 minute stamp outage, best effort ───────────────────────────────
  // Let the stamps of earlier calls finish first: no new vernot_stamp line for half a second.
  let seen = -1;
  await until(() => { const n = logs.a.length + logs.b.length; const still = n === seen; seen = n; return still && readdirSync(join(dir, "receipts-a", "queue")).length === 0; }, 10_000, 500);
  const N = 20;
  const shaBefore = { a: new Set(statusMap("a").keys()), b: new Set(statusMap("b").keys()) };
  const t0 = Date.now(), callsBefore = (await cloud.stats()).stampCalls;
  await cloud.setOutage("503");
  let flowing = 0;
  for (let i = 0; i < N; i++) {
    if (i === N / 2) await cloud.setOutage("reset"); // half the outage: connections dropped instead of 503
    const r = await post(url("a", "/out/quote"), { lane: `OUT-${i}`, qty: i });
    if (r.status === 200 && r.headers.get("vernot-stamp") === "pending") flowing++;
    await r.text();
  }
  check(`outage: traffic keeps flowing (${N} calls answered 200 while stamping is down)`, flowing === N, `${flowing}/${N}`);
  const queuedNew = (n) => [...statusMap(n)].filter(([s]) => !shaBefore[n].has(s));
  await until(() => queuedNew("a").length >= N && queuedNew("b").length >= N, 10_000);
  check("outage: every stamp is queued on both gateways", queuedNew("a").every(([, s]) => s === "queued") && queuedNew("b").every(([, s]) => s === "queued") && queuedNew("a").length === N && queuedNew("b").length === N, `A ${queuedNew("a").length} B ${queuedNew("b").length}`);
  // Restart A in the middle of the outage: its file queue must carry the stamps over.
  await stop("a");
  const onDisk = readdirSync(join(dir, "receipts-a", "queue")).filter((f) => f.endsWith(".json")).length;
  check("outage: A restarts mid outage, queue kept on disk", onDisk === N, `${onDisk} files`);
  await start("a");
  await sleep(Math.max(0, OUTAGE_REAL_MS - (Date.now() - t0)));
  const callsDuring = (await cloud.stats()).stampCalls - callsBefore;
  await cloud.setOutage(false);
  await cloud.loseNextAnswers(3); // the first stamps after the outage are logged, but their answers are lost
  const t1 = Date.now();
  const allStamped = await until(() => queuedNew("a").every(([, s]) => s === "stamped") && queuedNew("b").every(([, s]) => s === "stamped") && queuedNew("a").length === N, 30_000);
  const settleSim = ((Date.now() - t1) * SCALE) / 60_000;
  check("outage over: the retry queue drains, every message stamped", allStamped, `A ${queuedNew("a").filter(([, s]) => s === "stamped").length}/${N}, B ${queuedNew("b").filter(([, s]) => s === "stamped").length}/${N}, settled in ${settleSim.toFixed(1)} simulated min`);
  // Each queued message logs `queued` once, then one final line when it settles (no line per retry).
  const linesPer = (n) => { const m = new Map(); for (const s of stampLines(n)) if (!shaBefore[n].has(s.message_sha256)) m.set(s.message_sha256, [...(m.get(s.message_sha256) ?? []), s.status]); return [...m.values()]; };
  const quiet = [...linesPer("a"), ...linesPer("b")];
  check("outage log: one queued line per message, then one final line", quiet.length === 2 * N && quiet.every((l) => l.join(",") === "queued,stamped"), `${quiet.reduce((t, l) => t + l.length, 0)} stamp lines for ${quiet.length} messages; ${[...new Set(quiet.map((l) => l.join(",")))].slice(0, 3).join(" | ")}`);
  const st3 = await cloud.stats();
  check("no duplicates: one log entry per message, lost answers retried by key", st3.duplicates === 0 && st3.logSize === st3.digests && st3.idempotentReplays >= 3, `log entries ${st3.logSize}, duplicates ${st3.duplicates}, idempotent replays ${st3.idempotentReplays}`);
  // Each message tries 3 times inline, then each retry run stops at its first failure: at most one
  // call per gateway per retry tick (60 ticks in 10 simulated minutes at 15 s, plus a restart).
  check("outage cost: retries back off (few calls to a down service)", callsDuring <= 3 * N * 2 + 2 * (OUTAGE_SIM_MS / 15_000 + 5), `${callsDuring} stamp calls during the outage for ${N * 2} messages`);
  check("queue on disk is empty after it drains", readdirSync(join(dir, "receipts-a", "queue")).filter((f) => f.endsWith(".json")).length === 0);

  // ── 4. required mode, blind ────────────────────────────────────────────────
  await Promise.all([stop("a"), stop("b")]);
  await Promise.all([start("a", { VERNOT_GATEWAY_STAMP_MODE: "required" }), start("b", { VERNOT_GATEWAY_STAMP_MODE: "required" })]);
  const rq = await post(url("a", "/out/quote"), { lane: "REQ", qty: 2 });
  const rqb = await rq.json();
  check("required: answer carries vernot-stamp: stamped and a receipt pointer", rq.status === 200 && rq.headers.get("vernot-stamp") === "stamped" && !!rq.headers.get("vernot-receipt"), `${rq.status} ${rq.headers.get("vernot-stamp")} ${JSON.stringify(rqb).slice(0, 40)}`);
  const l2 = await latency("required blind (local stamp service)"); if (l2) lat.push(l2);
  const echoReq = hits.echo;
  await cloud.setOutage("503");
  const rd = await post(url("a", "/out/quote"), { lane: "REQ-DOWN" });
  const rdText = await rd.text();
  check("required + outage: A refuses to send what it cannot stamp (502 stamp_failed)", rd.status === 502 && /stamp_failed/.test(rdText), `${rd.status} ${rdText}`);
  check("required + outage: nothing reached the service", hits.echo === echoReq, hits.echo - echoReq);
  await cloud.setOutage(false);
  const back = await post(url("a", "/out/quote"), { lane: "REQ-BACK" });
  check("required: traffic resumes when the service is back", back.status === 200, back.status);
  await back.text();

  // ── baseline: the same two gateways with stamping off (signing and checking only) ─────────
  await Promise.all([stop("a"), stop("b")]);
  await Promise.all([start("a", { VERNOT_GATEWAY_STAMP_URL: "" }), start("b", { VERNOT_GATEWAY_STAMP_URL: "" })]);
  const l0 = await latency("stamping off"); if (l0) lat.unshift(l0);
} catch (e) {
  check("pilot ran to the end", false, e.stack ?? e);
} finally {
  if (lat.length) {
    console.log(`\nAdded latency through two gateways (A -> B -> service) vs the service direct, ${CALLS} calls each, local machine, ms:`);
    console.log("mode".padEnd(40) + "direct p50  direct p95  via p50  via p95  added p50  added p95");
    for (const r of lat) console.log(r.label.padEnd(40) + [r.direct_p50, r.direct_p95, r.via_p50, r.via_p95, r.added_p50, r.added_p95].map((x, i) => x.toFixed(2).padStart([10, 12, 9, 9, 11, 11][i])).join(""));
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed. Keys, configs, receipts and wire logs: ${dir}`);
  if (!KEEP) { for (const n of [...procs.keys()]) await stop(n); await cloud.close(); process.exit(failed ? 1 : 0); }
  else console.log(`--keep: A :${ports.a}, B :${ports.b}, stamp service ${cloud.url}. Ctrl+C to stop.`);
}
