// Gateway doctor: each failure names the values it saw and the exact fix; secrets never show.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/gatewayDoctor.node-test.ts
import TERMS from "../portal/cloud-terms.json";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGateway, type GatewayRoute } from "../gateway/gateway";
import {
  DOCS, DOCTOR_CHECK_IDS, GATEWAY_VERSION, formatDoctor, maskSecret, runDoctor, shareDoctorReport,
  type DoctorDeps, type DoctorReport, type ProbeResult,
} from "../gateway/doctor";
import { doctorMain, parseDoctorArgs, withDoctor } from "../../../kit/vernot-gateway/src/doctor";
import { createIdentity, publicRecord, type VernotIdentity } from "../sdk";
import { b64url } from "../mcpEnvelope";
import { blindDigestHex, parseBlindRequest } from "../receipts/blind";

const NOW = Date.parse("2026-12-17T10:00:00.000Z");
const TOKEN = "tok_0123456789abcdef0123456789abcdef_LOCAL";
const API_KEY = "vn_test_abcdefghijklmnopqrstuvwxyz_9Z7Q";
const STAMP = "https://api.vernot.test/v1/stamp";
const PEER_URL = "https://peer.example/in/quote";

type FileSpec = { text: string; mode?: number; mtimeMs?: number };
const enoent = (p: string) => Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: "ENOENT" });

interface World {
  me: VernotIdentity; peer: VernotIdentity;
  files: Map<string, FileSpec>; dirs: Map<string, string[]>;
  env: Record<string, string | undefined>;
  routes: GatewayRoute[];
  stampAnswer: (body: Uint8Array) => Response | Promise<Response>;
  stampCalls: number; shared: { url: string; auth: string | null; body: string }[];
  peerKey?: string; peerDown?: boolean;
  probe: (u: URL) => ProbeResult;
  gateway?: DoctorDeps["gateway"]; upstreamHits: number;
  deps(): DoctorDeps;
  cfg(over?: Record<string, unknown>): void;
}

const stamped = (body: Uint8Array, logIndex = 7) =>
  Response.json({ stamped: true, receipt: { attestation: { message_sha256: blindDigestHex(parseBlindRequest(body).mu), log_index: logIndex } } });

async function world(): Promise<World> {
  const me = await createIdentity(), peer = await createIdentity();
  const keyFile = { alg: "ML-DSA-44", key_id: me.keyId, public_key: b64url(me.publicKey), secret_key: b64url(me.secretKey) };
  const w: World = {
    me, peer, files: new Map(), dirs: new Map(), upstreamHits: 0,
    env: {
      VERNOT_GATEWAY_CONFIG: "/etc/vernot/gateway.json", VERNOT_GATEWAY_KEY_FILE: "/keys/gateway.key", VERNOT_GATEWAY_TOKEN: TOKEN,
      VERNOT_GATEWAY_STAMP_URL: STAMP, VERNOT_GATEWAY_STAMP_KEY: API_KEY, VERNOT_GATEWAY_RECEIPT_DIR: "/receipts", PORT: "8787",
    },
    routes: [
      { name: "quote", kind: "json", direction: "out", url: PEER_URL, peer: peer.keyId },
      { name: "quote", kind: "json", direction: "in", url: "http://svc.internal/quote", allow: [peer.keyId] },
      { name: "tools", kind: "mcp", direction: "in", url: "http://svc.internal/mcp" },
    ],
    stampAnswer: (b) => stamped(b), stampCalls: 0, shared: [],
    probe: () => ({ ok: true, ms: 12, address: "203.0.113.5" }),
    cfg(over = {}) {
      w.files.set("/etc/vernot/gateway.json", { text: JSON.stringify({ format: "binary", name: "edge-a", peers: [{ key_id: peer.keyId, public_key: b64url(peer.publicKey), owner: "b.example" }], routes: w.routes, ...over }), mode: 0o644 });
    },
    deps() {
      return {
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          const u = String(input instanceof Request ? input.url : input);
          if (u === STAMP) { w.stampCalls++; return w.stampAnswer(new Uint8Array(init!.body as Uint8Array)); }
          if (u === "https://api.vernot.test/v1/gateway/doctor") { w.shared.push({ url: u, auth: new Headers(init?.headers).get("authorization"), body: String(init?.body) }); return Response.json({ stored: true }, { status: 201 }); }
          if (u === "https://peer.example/.well-known/vernot-gateway") {
            if (w.peerDown) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED", message: "connect ECONNREFUSED" } });
            return Response.json({ key_id: w.peerKey ?? peer.keyId, algorithm: "ML-DSA-44" });
          }
          throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND", message: `getaddrinfo ENOTFOUND ${new URL(u).hostname}` } });
        }) as typeof fetch,
        gateway: w.gateway,
        readFile: (p) => { const f = w.files.get(p); if (!f) throw enoent(p); return f.text; },
        stat: (p) => { const f = w.files.get(p); if (!f) throw enoent(p); return { mode: 0o100000 | (f.mode ?? 0o600), mtimeMs: f.mtimeMs ?? NOW }; },
        readdir: (p) => { const d = w.dirs.get(p); if (!d) throw enoent(p); return d; },
        probe: async (u) => w.probe(u),
        now: () => NOW,
      };
    },
  };
  w.files.set("/keys/gateway.key", { text: JSON.stringify(keyFile), mode: 0o600 });
  w.cfg();
  // The real gateway handler, answering doctor's requests in process.
  const handler = createGateway({
    identity: me, peers: [publicRecord(peer)], routes: [...w.routes], localToken: TOKEN,
    fetch: (async () => { w.upstreamHits++; return Response.json({ ok: true }); }) as unknown as typeof fetch,
  });
  w.gateway = (path, init) => handler(new Request(`http://localhost:8787${path}`, init));
  return w;
}

const run = (w: World, o: { stamp?: boolean; url?: string } = {}) => runDoctor({ env: w.env, ...o }, w.deps());
const byId = (r: DoctorReport, id: string) => r.checks.find((c) => c.id === id)!;

describe("gateway doctor: a good setup", () => {
  it("passes, in the fixed JSON shape, with one test stamp and nothing reaching the services", async () => {
    const w = await world();
    w.dirs.set("/receipts/queue", []);
    const r = await run(w);
    expect(Object.keys(r)).toEqual(["vernot_doctor", "at", "gateway", "ok", "counts", "checks"]);
    expect(r.vernot_doctor).toBe(1);
    expect(r.at).toBe("2026-12-17T10:00:00.000Z");
    expect(r.gateway).toEqual({ key_id: w.me.keyId, name: "edge-a", version: GATEWAY_VERSION });
    expect(r.checks.map((c) => c.id)).toEqual([...DOCTOR_CHECK_IDS]);
    for (const c of r.checks) {
      expect(Object.keys(c)).toEqual(["id", "title", "status", "detail", "fix"]);
      expect(["pass", "fail", "warn", "skip"]).toContain(c.status);
      if (c.fix?.docs) expect(c.fix.docs).toMatch(/^https:\/\//);
    }
    const counts = { pass: 0, fail: 0, warn: 0, skip: 0 };
    r.checks.forEach((c) => counts[c.status]++);
    expect(r.counts).toEqual(counts);
    expect(r.ok).toBe(true);
    expect(r.checks.filter((c) => c.status === "fail")).toEqual([]);
    for (const id of ["config", "key", "token", "running", "cloud_url", "cloud_key_and_registration", "stamp_mode", "inbound_refusals", "peers"]) expect(byId(r, id).status, id).toBe("pass");
    expect(byId(r, "replay_state").status).toBe("warn");
    expect(byId(r, "cloud_key_and_registration").detail).toMatch(/log index 7.*1 stamp from your allowance/);
    expect(byId(r, "inbound_refusals").detail).toContain("in/quote (json): unsigned 401 signature_required, forged 403 key_unknown");
    expect(byId(r, "inbound_refusals").detail).toContain("in/tools (mcp): unsigned 200 signature_required, forged 200 key_unknown");
    expect(byId(r, "inbound_refusals").detail).toContain("pilot/refuse.mjs");
    expect(w.stampCalls).toBe(1);
    expect(w.upstreamHits).toBe(0);
  });

  it("takes a route to a tool the config runs as a command, and no other local name", async () => {
    const w = await world();
    w.routes[2] = { ...w.routes[2], url: "local:files" };
    w.cfg({ localTools: { files: { command: "node", args: ["files.mjs"] } } });
    expect(byId(await run(w), "config").status).toBe("pass");
    w.cfg({ localTools: { other: { command: "node" } } });
    expect(byId(await run(w), "config")).toMatchObject({ status: "fail", detail: expect.stringContaining("in/tools") });
  });

  it("never shows the token, the API key or the secret key; masks them to the last 4", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_TOKEN = "short_but_secret_tok";
    w.stampAnswer = () => Response.json({ error: "unauthorized", message: `bad key ${API_KEY}` }, { status: 401 });
    const r = await run(w);
    const all = JSON.stringify(r) + formatDoctor(r);
    const key = JSON.parse(w.files.get("/keys/gateway.key")!.text) as { secret_key: string };
    for (const s of [API_KEY, "short_but_secret_tok", key.secret_key, key.secret_key.slice(0, 40)]) expect(all).not.toContain(s);
    expect(byId(r, "cloud_key_and_registration").detail).toContain(maskSecret(API_KEY));
    expect(maskSecret(API_KEY)).toBe("****9Z7Q");
    expect(byId(r, "token").detail).toContain("****_tok");
  });
});

describe("gateway doctor: config", () => {
  it("unset: fail with the variable to set", async () => {
    const w = await world();
    delete w.env.VERNOT_GATEWAY_CONFIG;
    const c = byId(await run(w), "config");
    expect(c.status).toBe("fail");
    expect(c.fix?.env).toEqual({ VERNOT_GATEWAY_CONFIG: "/etc/vernot/gateway.json" });
  });
  it("missing file and bad JSON name the path and the parse error", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_CONFIG = "/etc/vernot/nope.json";
    expect(byId(await run(w), "config").detail).toBe("/etc/vernot/nope.json: no such file.");
    w.files.set("/etc/vernot/bad.json", { text: '{ "routes": [ }' });
    w.env.VERNOT_GATEWAY_CONFIG = "/etc/vernot/bad.json";
    const c = byId(await run(w), "config");
    expect(c.status).toBe("fail");
    expect(c.detail).toMatch(/^\/etc\/vernot\/bad\.json is not valid JSON: .+/);
    expect(c.fix?.command).toContain("/etc/vernot/bad.json");
  });
  it("uses the gateway's own validation message", async () => {
    const w = await world();
    w.routes.push({ name: "Bad Name", kind: "json", direction: "out", url: PEER_URL, peer: w.peer.keyId });
    w.cfg();
    const c = byId(await run(w, { stamp: false }), "config");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain('gateway: bad route name "Bad Name"');
  });
  it("an out route whose peer is not in peers fails with that key_id", async () => {
    const w = await world();
    const other = "ab".repeat(32);
    w.routes[0] = { ...w.routes[0], peer: other };
    w.cfg();
    const c = byId(await run(w, { stamp: false }), "config");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain(`route out/quote sends to peer ${other}`);
  });
  it("a peer whose key_id does not match its public key fails", async () => {
    const w = await world();
    w.cfg({ peers: [{ key_id: w.peer.keyId, public_key: b64url(w.me.publicKey) }] });
    const c = byId(await run(w, { stamp: false }), "config");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain(`peers[0] key_id ${w.peer.keyId} does not match its public_key`);
  });
  it("warns on plain http to a remote peer, not to localhost or host.docker.internal", async () => {
    const w = await world();
    w.routes[0] = { ...w.routes[0], url: "http://partner.example:8788/in/quote" };
    w.cfg();
    const c = byId(await run(w, { stamp: false }), "config");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("out/quote sends to http://partner.example:8788/in/quote over plain http");
    expect(c.fix?.text).toContain("https://partner.example:8788/in/quote");
    w.routes[0] = { ...w.routes[0], url: "http://host.docker.internal:8788/in/quote" };
    w.cfg();
    expect(byId(await run(w, { stamp: false }), "config").status).toBe("pass");
  });
});

describe("gateway doctor: key and token", () => {
  it("missing key file: fail with the keygen command for that path", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_KEY_FILE = "/keys/missing.key";
    const c = byId(await run(w, { stamp: false }), "key");
    expect(c.status).toBe("fail");
    expect(c.detail).toBe("/keys/missing.key: no such file.");
    expect(c.fix?.command).toBe("node gateway.mjs keygen /keys/missing.key");
  });
  it("world readable key fails, group readable warns, both with chmod 600 <path>", async () => {
    const w = await world();
    w.files.get("/keys/gateway.key")!.mode = 0o644;
    let c = byId(await run(w, { stamp: false }), "key");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("mode 0644");
    expect(c.fix?.command).toBe("chmod 600 /keys/gateway.key");
    w.files.get("/keys/gateway.key")!.mode = 0o640;
    c = byId(await run(w, { stamp: false }), "key");
    expect(c.status).toBe("warn");
    expect(c.fix?.command).toBe("chmod 600 /keys/gateway.key");
  });
  it("takes the key file the setup command makes, and still catches a damaged one", async () => {
    const w = await world(), seed = "5a".repeat(32), id = await createIdentity({ seed: new Uint8Array(32).fill(0x5a) });
    const put = (key_id: string) => w.files.set("/keys/gateway.key", { text: JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", key_id, seed }) });
    put(id.keyId);
    const r = await run(w, { stamp: false });
    expect(byId(r, "key").status).not.toBe("fail");
    expect(JSON.stringify(r)).not.toContain(seed);
    put("00".repeat(32));
    expect(byId(await run(w, { stamp: false }), "key").detail).toContain("is damaged");
  });
  it("a damaged key file fails", async () => {
    const w = await world();
    const k = JSON.parse(w.files.get("/keys/gateway.key")!.text);
    w.files.set("/keys/gateway.key", { text: JSON.stringify({ ...k, key_id: "00".repeat(32) }) });
    expect(byId(await run(w, { stamp: false }), "key").detail).toContain("is damaged");
  });
  it("warns when the gateway lists its own key as a peer", async () => {
    const w = await world();
    w.cfg({ peers: [{ key_id: w.peer.keyId, public_key: b64url(w.peer.publicKey) }, { key_id: w.me.keyId, public_key: b64url(w.me.publicKey) }] });
    const c = byId(await run(w, { stamp: false }), "key");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("own key_id");
  });
  it("token unset fails with openssl rand -hex 32; a short one warns", async () => {
    const w = await world();
    delete w.env.VERNOT_GATEWAY_TOKEN;
    let c = byId(await run(w, { stamp: false }), "token");
    expect(c.status).toBe("fail");
    expect(c.fix?.command).toBe("openssl rand -hex 32");
    expect(Object.keys(c.fix?.env ?? {})).toEqual(["VERNOT_GATEWAY_TOKEN"]);
    w.env.VERNOT_GATEWAY_TOKEN = "abcdefghijklmnop";
    w.gateway = undefined;
    w.probe = () => ({ ok: true, ms: 1 });
    c = byId(await run(w, { stamp: false, url: "http://gw.invalid:8787" }), "token");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("16 characters");
  });
  it("fails when the running gateway refuses the token", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_TOKEN = "another_token_0123456789abcdef0123456789";
    const c = byId(await run(w, { stamp: false }), "token");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("refuses it (401 unauthorized)");
  });
});

describe("gateway doctor: running", () => {
  it("nothing listening: fail, says connection refused and where", async () => {
    const w = await world();
    w.gateway = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:8787" } }); };
    const r = await run(w, { stamp: false });
    const c = byId(r, "running");
    expect(c.status).toBe("fail");
    expect(c.detail).toBe("Nothing answers at http://localhost:8787: connection refused by localhost:8787 (ECONNREFUSED): nothing listens on that port.");
    expect(c.fix?.command).toBe("docker ps --filter ancestor=vernot-gateway");
    expect(byId(r, "inbound_refusals").status).toBe("skip");
  });
  it("a gateway with another key fails with both key ids", async () => {
    const w = await world();
    const other = await createIdentity();
    const h = createGateway({ identity: other, peers: [], routes: [], localToken: TOKEN });
    w.gateway = (p, i) => h(new Request(`http://x${p}`, i));
    const c = byId(await run(w, { stamp: false }), "running");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain(`signs as ${other.keyId}`);
    expect(c.detail).toContain(`/keys/gateway.key holds ${w.me.keyId}`);
  });
  it("warns when the running gateway has another number of routes than the file", async () => {
    const w = await world();
    w.routes.push({ name: "extra", kind: "json", direction: "in", url: "http://svc.internal/x" });
    w.cfg();
    const c = byId(await run(w, { stamp: false }), "running");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("runs with 3 routes, but /etc/vernot/gateway.json has 4");
  });
});

describe("gateway doctor: VERNOT Cloud", () => {
  it("stamping off: skip, with the two settings to turn it on", async () => {
    const w = await world();
    delete w.env.VERNOT_GATEWAY_STAMP_URL;
    const r = await run(w);
    expect(byId(r, "cloud_url").status).toBe("skip");
    expect(Object.keys(byId(r, "cloud_url").fix!.env!)).toEqual(["VERNOT_GATEWAY_STAMP_URL", "VERNOT_GATEWAY_STAMP_KEY"]);
    expect(byId(r, "cloud_key_and_registration").status).toBe("skip");
    expect(w.stampCalls).toBe(0);
  });
  it("http to a remote host fails as the gateway would refuse to start", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_STAMP_URL = "http://api.vernot.test/v1/stamp";
    const c = byId(await run(w), "cloud_url");
    expect(c.status).toBe("fail");
    expect(c.fix?.env).toEqual({ VERNOT_GATEWAY_STAMP_URL: "https://api.vernot.test/v1/stamp" });
  });
  it.each([
    ["dns", "ENOTFOUND", "DNS lookup failed for api.vernot.test:443 (ENOTFOUND)", "nslookup api.vernot.test"],
    ["refused", "ECONNREFUSED", "connection refused by api.vernot.test:443 (ECONNREFUSED)", 'curl -sS -o /dev/null -w "%{http_code}\\n" https://api.vernot.test/'],
    ["timeout", undefined, "no answer from api.vernot.test:443 in time", 'curl -sS --max-time 10 -o /dev/null -w "%{http_code}\\n" https://api.vernot.test/'],
    ["tls", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "TLS handshake with api.vernot.test:443 failed (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)", undefined],
  ] as const)("network %s: fail with the host it tried and the fix", async (kind, code, detail, command) => {
    const w = await world();
    w.probe = () => ({ ok: false, kind, code, message: "x" });
    const r = await run(w);
    const c = byId(r, "cloud_url");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain(detail);
    if (command) expect(c.fix?.command).toBe(command);
    if (kind === "tls") expect(c.fix?.env).toEqual({ NODE_EXTRA_CA_CERTS: "/path/to/proxy-ca.pem" });
    expect(byId(r, "cloud_key_and_registration").status).toBe("skip");
    expect(w.stampCalls).toBe(0);
  });
  it("--no-stamp sends nothing", async () => {
    const w = await world();
    const c = byId(await run(w, { stamp: false }), "cloud_key_and_registration");
    expect(c.status).toBe("skip");
    expect(c.detail).toContain("--no-stamp");
    expect(w.stampCalls).toBe(0);
  });
  it("a stamp URL with no API key fails", async () => {
    const w = await world();
    delete w.env.VERNOT_GATEWAY_STAMP_KEY;
    const c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.fix?.env).toEqual({ VERNOT_GATEWAY_STAMP_KEY: "<API key from the dashboard>" });
    expect(c.fix?.docs).toBe(DOCS.apiKeys);
  });
  it("401: the API key is wrong, fix on the API keys page", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ error: "unauthorized" }, { status: 401 });
    const c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.detail).toBe("VERNOT Cloud refused API key ****9Z7Q (HTTP 401 unauthorized): the key is wrong, revoked or from another environment.");
    expect(c.fix).toMatchObject({ env: { VERNOT_GATEWAY_STAMP_KEY: "<new API key>" }, docs: "https://dash.vernot.dev/account/#keys" });
  });
  it("a stamp that works from a machine whose clock is off: the check says so", async () => {
    const at = async (min: number) => {
      const w = await world(), good = w.stampAnswer;
      w.stampAnswer = async (b) => { const r = await good(b); return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", date: new Date(NOW - min * 60_000).toUTCString() } }); };
      return byId(await run(w), "cloud_key_and_registration");
    };
    expect((await at(0)).status).toBe("pass");
    expect((await at(-3)).status).toBe("warn");
    expect(await at(-60)).toMatchObject({ status: "fail", detail: expect.stringContaining("clock is about 60 min slow"), fix: { command: "date -u" } });
    expect(await at(3)).toMatchObject({ status: "fail", detail: expect.stringContaining("fast") });
  });
  it("422 key_unknown: this key is not registered, fix with the register command and the Gateways page", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ stamped: false, reject_reason: "key_unknown" }, { status: 422 });
    const c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain(`key_id ${w.me.keyId} is not registered on the account of API key ****9Z7Q (HTTP 422 key_unknown)`);
    expect(c.fix?.command).toBe("node gateway.mjs register /keys/gateway.key <owner id> gateway:edge-a");
    expect(c.fix?.docs).toBe("https://dash.vernot.dev/account/#gateways");
  });
  it("402 monthly_cap_reached and 429: say the sandbox limits", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ error: "monthly_cap_reached", message: "Monthly cap of 1000 stamps reached." }, { status: 402 });
    let c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("HTTP 402 monthly_cap_reached: Monthly cap of 1000 stamps reached.");
    const { stamps_a_month, per_minute } = TERMS.sandbox, month = stamps_a_month.toLocaleString("en-US");
    expect(c.detail).toContain(`${month} a month and ${per_minute} a minute`);
    w.stampAnswer = () => Response.json({ error: "stamp_rate_limited", message: "Over 10 stamps a minute for this account. Retry in 12 s." }, { status: 429, headers: { "retry-after": "12" } });
    c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain(`${per_minute} a minute and ${month} a month`);
    expect(c.fix?.text).toContain("12 s");
  });
  it("403 account_paused, and any other code verbatim", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ error: "account_paused", message: "Stamps are paused on this account." }, { status: 403 });
    let c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("HTTP 403 account_paused: Stamps are paused on this account.");
    w.stampAnswer = () => Response.json({ error: "idempotency_key_reused", message: "Use a new key." }, { status: 409 });
    c = byId(await run(w), "cloud_key_and_registration");
    expect(c.status).toBe("fail");
    expect(c.detail).toBe("VERNOT Cloud refused the test stamp (HTTP 409 idempotency_key_reused: Use a new key.).");
  });
  it("a receipt for another message fails", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ stamped: true, receipt: { attestation: { message_sha256: "00".repeat(32), log_index: 1 } } });
    expect(byId(await run(w), "cloud_key_and_registration").detail).toContain("receipt_mismatch");
  });
});

describe("gateway doctor: stamp mode, inbound, peers, replay, sidecar", () => {
  it("bad mode fails; memory queue warns; old queued stamps warn with count, age and last error", async () => {
    const w = await world();
    w.env.VERNOT_GATEWAY_STAMP_MODE = "always";
    expect(byId(await run(w, { stamp: false }), "stamp_mode")).toMatchObject({ status: "fail", fix: { env: { VERNOT_GATEWAY_STAMP_MODE: "best_effort" } } });
    delete w.env.VERNOT_GATEWAY_STAMP_MODE;
    delete w.env.VERNOT_GATEWAY_RECEIPT_DIR;
    expect(byId(await run(w, { stamp: false }), "stamp_mode")).toMatchObject({ status: "warn", fix: { env: { VERNOT_GATEWAY_RECEIPT_DIR: "/receipts" } } });
    w.env.VERNOT_GATEWAY_RECEIPT_DIR = "/receipts";
    const a = "a".repeat(64), b = "b".repeat(64), fresh = "c".repeat(64);
    w.dirs.set("/receipts/queue", [`${a}.json`, `${b}.json`, `${fresh}.json`, "x.tmp"]);
    w.files.set(`/receipts/queue/${a}.json`, { text: JSON.stringify({ queued_at: new Date(NOW - 42 * 60_000).toISOString(), last_error: "stamp_unreachable", attempts: 7 }) });
    w.files.set(`/receipts/queue/${b}.json`, { text: JSON.stringify({ queued_at: new Date(NOW - 20 * 60_000).toISOString(), last_error: "stamp_unreachable", attempts: 4 }) });
    w.files.set(`/receipts/queue/${fresh}.json`, { text: JSON.stringify({ queued_at: new Date(NOW - 60_000).toISOString(), last_error: "unavailable", attempts: 1 }) });
    const c = byId(await run(w, { stamp: false }), "stamp_mode");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("2 stamps in /receipts/queue waited over 15 min (oldest 42 min, 7 tries, last error stamp_unreachable)");
    expect(c.fix?.text).toContain("fix cloud_url first");
    w.dirs.set("/receipts/queue", [`${fresh}.json`]);
    expect(byId(await run(w, { stamp: false }), "stamp_mode").status).toBe("pass");
  });

  it("an in route that accepts unsigned or forged traffic fails, with the refusal test to run", async () => {
    const w = await world();
    const real = w.gateway!;
    // A plain proxy in front of the service: anything on /in/* is passed straight through.
    w.gateway = async (p, i) => (p.startsWith("/in/") ? Response.json({ ok: true }) : real(p, i));
    const c = byId(await run(w, { stamp: false }), "inbound_refusals");
    expect(c.status).toBe("fail");
    expect(c.detail).toContain("in/quote accepted an unsigned request (HTTP 200)");
    expect(c.detail).toContain("in/quote accepted a request signed by an unknown key (HTTP 200)");
    expect(c.fix?.command).toBe("node kit/vernot-gateway/pilot/refuse.mjs --listen 8790 --to http://localhost:8787 --once");
  });

  it("peers: a different key or no answer at the route's origin warns with the values", async () => {
    const w = await world();
    w.peerKey = "cd".repeat(32);
    let c = byId(await run(w, { stamp: false }), "peers");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain(`out/quote: the gateway at https://peer.example signs as ${"cd".repeat(32)}, but the route's peer is ${w.peer.keyId}`);
    w.peerDown = true;
    c = byId(await run(w, { stamp: false }), "peers");
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("connection refused by https://peer.example");
    expect(c.fix?.command).toBe("curl -sS https://peer.example/.well-known/vernot-gateway");
  });

  it("replay: memory warns, shared (in process) passes; sidecar: skip with the docs link, or a configured cloud block", async () => {
    const w = await world();
    let r = await run(w, { stamp: false });
    expect(byId(r, "replay_state").status).toBe("warn");
    expect(byId(r, "sidecar_health")).toMatchObject({ status: "skip", detail: "Open gateway: health charts need the agent controls sidecar", fix: { docs: "https://cipherandrow.com/agent-controls/get-the-sidecar.html" } });
    for (const [state, status] of [[{ sqlite: ":memory:" }, "warn"], [{ sqlite: "file::memory:" }, "warn"], [{ sqlite: "file:x?cache=shared&mode=memory" }, "warn"], [{ sqlite: "file:/x.db?vfs=memdb" }, "warn"], [{ sqlite: "file:" }, "warn"], [{ sqlite: "file:%00" }, "warn"], [{ sqlite: "file:a%zz?mode=%6demory" }, "warn"], [{ sqlite: "file:%3Amemory%3A" }, "warn"], [{ sqlite: "file:memory.db" }, "pass"], [{ sqlite: "gw.db" }, "pass"]] as const) {
      w.cfg({ state, guard: {} });
      expect(byId(await run(w, { stamp: false }), "replay_state").status).toBe(status);
    }
    w.cfg({ cloud: { url: "https://api.vernot.test", gatewayId: "gw-1" } });
    r = await run(w, { stamp: false });
    expect(byId(r, "sidecar_health")).toMatchObject({ status: "fail", fix: { env: { VERNOT_CLOUD_API_KEY: "<API key from the dashboard>" } } });
    w.env.VERNOT_CLOUD_API_KEY = "vn_live_cloudkey_0123456789_WXYZ";
    r = await runDoctor({ env: w.env, stamp: false }, { ...w.deps(), inProcess: { keyId: w.me.keyId, routes: 3, replayState: "shared", stamping: null } });
    expect(byId(r, "sidecar_health")).toMatchObject({ status: "pass" });
    expect(byId(r, "sidecar_health").detail).toContain("****WXYZ");
    expect(byId(r, "replay_state").status).toBe("pass");
  });
});

describe("gateway doctor: output, share, CLI and /v1/doctor", () => {
  it("plain output: one line per check, fix lines under non pass, summary last", async () => {
    const w = await world();
    w.stampAnswer = () => Response.json({ stamped: false, reject_reason: "key_unknown" }, { status: 422 });
    const r = await run(w);
    const text = formatDoctor(r);
    const lines = text.trimEnd().split("\n");
    expect(lines.filter((l) => /^(PASS|FAIL|WARN|SKIP)  /.test(l))).toHaveLength(DOCTOR_CHECK_IDS.length);
    const at = lines.findIndex((l) => l.startsWith("FAIL  Cloud API key and key registration: "));
    expect(lines.slice(at + 1, at + 4)).toEqual([
      expect.stringMatching(/^ {6}fix: Register this gateway's key/),
      "      run: node gateway.mjs register /keys/gateway.key <owner id> gateway:edge-a",
      "      docs: https://dash.vernot.dev/account/#gateways",
    ]);
    expect(lines.at(-1)).toMatch(/^\d+ pass, 1 fail, \d+ warn, \d+ skip: fix the FAIL lines above and run doctor again\.$/);
  });

  it("share: POSTs to <stamp base>/v1/gateway/doctor with the API key as bearer; 404 is quiet; never throws", async () => {
    const w = await world();
    const r = await run(w, { stamp: false });
    expect(await shareDoctorReport(r, w.env, w.deps().fetch)).toEqual({ sent: true });
    expect(w.shared[0].auth).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(w.shared[0].body).vernot_doctor).toBe(1);
    const notFound = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    expect(await shareDoctorReport(r, w.env, notFound)).toEqual({ sent: false, reason: "not_available" });
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await shareDoctorReport(r, w.env, down)).toEqual({ sent: false, reason: "unreachable" });
    let called = 0;
    const count = (async () => { called++; return new Response("{}"); }) as unknown as typeof fetch;
    expect(await shareDoctorReport(r, { ...w.env, VERNOT_GATEWAY_STAMP_KEY: undefined }, count)).toEqual({ sent: false, reason: "no_api_key" });
    expect(called).toBe(0);
  });

  it("CLI: --json prints the report, exit 0 with no failure and 1 with one; bad options exit 1", async () => {
    const w = await world();
    let out = "";
    expect(await doctorMain(["--json", "--no-share"], w.env, w.deps(), (s) => { out += s; })).toBe(0);
    expect(JSON.parse(out).ok).toBe(true);
    w.stampAnswer = () => Response.json({ error: "unauthorized" }, { status: 401 });
    out = "";
    expect(await doctorMain([], w.env, w.deps(), (s) => { out += s; })).toBe(1);
    expect(out).toContain("Report sent to VERNOT Cloud");
    expect(w.shared).toHaveLength(1);
    expect(out.trimEnd().split("\n").at(-1)).toMatch(/1 fail/);
    expect(parseDoctorArgs(["--url", "ftp://x"])).toEqual({ error: "--url ftp://x is not an http(s) URL" });
    expect(parseDoctorArgs(["--url=http://gw:8787", "--no-stamp"])).toEqual({ json: false, url: "http://gw:8787", stamp: false, share: true });
    expect(await doctorMain(["--bogus"], w.env, w.deps(), () => {})).toBe(1);
  });

  it("GET /v1/doctor: needs the local token, runs in process, never stamps twice at once, ?stamp=0 skips it", async () => {
    const w = await world();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    w.stampAnswer = async (b) => { await gate; return stamped(b); };
    const handler = createGateway({ identity: w.me, peers: [publicRecord(w.peer)], routes: w.routes, localToken: TOKEN, fetch: (async () => Response.json({})) as unknown as typeof fetch });
    const d = w.deps();
    const serve = withDoctor(handler, { identity: w.me, routes: w.routes.length, env: w.env, deps: { fetch: d.fetch, readFile: d.readFile, stat: d.stat, readdir: d.readdir, probe: d.probe, now: d.now } });
    const get = (q = "", auth = `Bearer ${TOKEN}`) => serve(new Request(`http://localhost:8787/v1/doctor${q}`, { headers: { authorization: auth } }));
    expect((await get("", "Bearer nope")).status).toBe(401);
    const both = [get("?share=0"), get("?share=0")];
    await new Promise((r) => setTimeout(r, 50));
    release();
    const [a, b] = await Promise.all(both.map(async (p) => (await p).json() as Promise<DoctorReport>));
    expect(w.stampCalls).toBe(1);
    expect(a).toEqual(b);
    expect(byId(a, "running").detail).toContain("Answering in this process");
    expect(byId(a, "cloud_key_and_registration").status).toBe("pass");
    const c = await (await get("?stamp=0&share=0")).json() as DoctorReport;
    expect(byId(c, "cloud_key_and_registration").status).toBe("skip");
    expect(w.stampCalls).toBe(1);
    expect((await serve(new Request("http://localhost:8787/healthz"))).status).toBe(200);
  });

  it("GET /v1/doctor also takes the operator token (the sidecar console holds only that one)", async () => {
    const w = await world();
    w.stampAnswer = async (b) => stamped(b);
    const handler = createGateway({ identity: w.me, peers: [publicRecord(w.peer)], routes: w.routes, localToken: TOKEN, fetch: (async () => Response.json({})) as unknown as typeof fetch });
    const d = w.deps();
    const OP = "operator-token-0123456789abcdef0123456789";
    const serve = withDoctor(handler, { identity: w.me, routes: w.routes.length, env: { ...w.env, VERNOT_GATEWAY_OPERATOR_TOKEN: OP }, deps: { fetch: d.fetch, readFile: d.readFile, stat: d.stat, readdir: d.readdir, probe: d.probe, now: d.now } });
    const get = (auth: string) => serve(new Request("http://localhost:8787/v1/doctor?stamp=0&share=0", { headers: { authorization: auth } }));
    expect((await get(`Bearer ${OP}`)).status).toBe(200);
    expect((await get(`Bearer ${TOKEN}`)).status).toBe(200);
    expect((await get(`Bearer ${OP}x`)).status).toBe(401);
    expect((await get("Bearer ")).status).toBe(401);
  });

  it("reports the kit's package version", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "kit/vernot-gateway/package.json"), "utf8")) as { version: string };
    expect(GATEWAY_VERSION).toBe(pkg.version);
  });
});
