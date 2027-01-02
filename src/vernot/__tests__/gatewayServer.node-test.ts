// The kit's Node server around the gateway handler: limits, auth before body, errors, headers.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/gatewayServer.node-test.ts
import { afterEach, describe, expect, it } from "vitest";
import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { answerLimits, createGatewayServer, fileStampQueue, serverLimits, startupLine, trustedProxies } from "../../../kit/vernot-gateway/src/run";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway, type GatewayPlugin } from "../gateway/gateway";
import { createIdentity, publicRecord } from "../sdk";

const TOKEN = "test-token-0123456789";
let server: Server | undefined;
const open: Socket[] = [];
afterEach(async () => {
  open.splice(0).forEach((s) => s.destroy());
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  server = undefined;
});

const ok = async () => new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });

async function start(handler: (r: Request) => Promise<Response>, opts: Parameters<typeof createGatewayServer>[1] = {}) {
  server = createGatewayServer(handler, { localToken: TOKEN, ...opts });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return (server.address() as AddressInfo).port;
}

/** Writes `head` (and optional body) raw; resolves with what came back and when the socket closed. */
function rawSocket(port: number, data: string) {
  const s = connect(port, "127.0.0.1");
  open.push(s);
  const t0 = Date.now();
  let text = "";
  s.on("data", (d) => { text += d.toString("latin1"); });
  s.on("error", () => {});
  const closed = new Promise<{ ms: number; text: string }>((r) => s.on("close", () => r({ ms: Date.now() - t0, text })));
  s.write(data);
  return { s, closed, text: () => text };
}

describe("kit gateway server", () => {
  it("refuses /out without a good bearer before reading the body", async () => {
    let called = 0;
    const port = await start(async () => { called++; return ok(); });
    const c = rawSocket(port, "POST /out/crm HTTP/1.1\r\nhost: x\r\ncontent-length: 1000000\r\n\r\n{");
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 2000))]);
    expect(r).not.toBeNull();
    expect(r!.text).toMatch(/^HTTP\/1\.1 401/);
    expect(r!.text).toContain('{"error":"unauthorized"}');
    expect(called).toBe(0);
  });

  it("applies the early check to an absolute-form request target too", async () => {
    let called = 0;
    const port = await start(async () => { called++; return ok(); });
    const c = rawSocket(port, "POST http://x/out/crm?a=1 HTTP/1.1\r\nhost: x\r\ncontent-length: 1000000\r\n\r\n{");
    const r = await c.closed;
    expect(r.text).toMatch(/^HTTP\/1\.1 401/);
    expect(called).toBe(0);
  });

  it("answers 503 for /v1/verify when no token is set, without reading the body", async () => {
    const port = await start(ok, { localToken: undefined });
    const c = rawSocket(port, "POST /v1/verify HTTP/1.1\r\nhost: x\r\ncontent-length: 1000\r\n\r\n{");
    const r = await c.closed;
    expect(r.text).toMatch(/^HTTP\/1\.1 503/);
    expect(r.text).toContain("local_token_not_set");
  });

  // 0.2.0: /v1/sign takes its own sign token, never the local one.
  it("answers 503 sign_disabled for /v1/sign without a sign token", async () => {
    let called = 0;
    const port = await start(async () => { called++; return ok(); });
    const c = rawSocket(port, "POST /v1/sign HTTP/1.1\r\nhost: x\r\ncontent-length: 1000\r\n\r\n{");
    const r = await c.closed;
    expect(r.text).toMatch(/^HTTP\/1\.1 503/);
    expect(r.text).toContain("sign_disabled");
    expect(called).toBe(0);
  });

  it("refuses the local token on /v1/sign before reading the body", async () => {
    let called = 0;
    const port2 = await start(async () => { called++; return ok(); }, { signToken: "s".repeat(32) });
    const c2 = rawSocket(port2, `POST /v1/sign HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${TOKEN}\r\ncontent-length: 1000\r\n\r\n{`);
    const r2 = await c2.closed;
    expect(r2.text).toMatch(/^HTTP\/1\.1 401/);
    expect(called).toBe(0);
  });

  it("still reads bodies on unauthenticated routes (/in) and plugin paths", async () => {
    const seen: string[] = [];
    const port = await start(async (req) => { seen.push(new URL(req.url).pathname + ":" + (await req.text())); return ok(); });
    for (const p of ["/in/x", "/v1/guard/approvals", "/v1/control/revoke"]) {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: "POST", body: "{}" });
      expect(r.status).toBe(200);
    }
    expect(seen).toEqual(["/in/x:{}", "/v1/guard/approvals:{}", "/v1/control/revoke:{}"]);
  });

  it("closes a connection whose body never finishes after requestTimeout", async () => {
    const port = await start(ok, { limits: { requestTimeoutMs: 400, headersTimeoutMs: 300, checkIntervalMs: 100 } });
    const c = rawSocket(port, `POST /out/crm HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${TOKEN}\r\ncontent-length: 1000\r\n\r\n{`);
    const t = setInterval(() => !c.s.destroyed && c.s.write(" "), 100);
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 3000))]);
    clearInterval(t);
    expect(r).not.toBeNull();
    expect(r!.ms).toBeLessThan(2000);
  });

  it("closes a connection whose headers never finish after headersTimeout", async () => {
    const port = await start(ok, { limits: { requestTimeoutMs: 400, headersTimeoutMs: 300, checkIntervalMs: 100 } });
    const c = rawSocket(port, "POST /in/x HTTP/1.1\r\nhost: x\r\n");
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 3000))]);
    expect(r).not.toBeNull();
  });

  it("keeps a response that is slow to come (a held call) open past requestTimeout", async () => {
    const port = await start(async (req) => { await req.text(); await new Promise((r) => setTimeout(r, 1200)); return ok(); },
      { limits: { requestTimeoutMs: 300, headersTimeoutMs: 200, checkIntervalMs: 50 } });
    const r = await fetch(`http://127.0.0.1:${port}/out/crm`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{}" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("answers 413 for a declared length over the cap without reading it", async () => {
    let called = 0;
    const port = await start(async () => { called++; return ok(); }, { maxBodyBytes: 100 });
    const c = rawSocket(port, `POST /out/crm HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${TOKEN}\r\ncontent-length: 101\r\n\r\n{`);
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 2000))]);
    expect(r?.text).toMatch(/^HTTP\/1\.1 413/);
    expect(called).toBe(0);
  });

  it("answers 413 (not a reset) for a chunked body that grows past the cap", async () => {
    const port = await start(ok, { maxBodyBytes: 100 });
    const chunk = "a".repeat(80);
    const c = rawSocket(port, `POST /in/x HTTP/1.1\r\nhost: x\r\ntransfer-encoding: chunked\r\n\r\n50\r\n${chunk}\r\n50\r\n${chunk}\r\n`);
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 2000))]);
    expect(r?.text).toMatch(/^HTTP\/1\.1 413/);
    expect(r?.text).toContain("body_too_large");
  });

  it("caps concurrent connections", async () => {
    const port = await start(ok, { limits: { maxConnections: 2 } });
    const a = rawSocket(port, "POST /in/x HTTP/1.1\r\nhost: x\r\n");
    const b = rawSocket(port, "POST /in/x HTTP/1.1\r\nhost: x\r\n");
    await new Promise((r) => setTimeout(r, 100));
    const c = rawSocket(port, "GET /healthz HTTP/1.1\r\nhost: x\r\n\r\n");
    const r = await Promise.race([c.closed, new Promise<null>((x) => setTimeout(() => x(null), 2000))]);
    expect(r).not.toBeNull();
    expect(r!.text).toBe("");
    expect(a.s.destroyed || b.s.destroyed).toBe(false);
  });

  it("logs a 500 as one line with a request id, never the body, path text or token, and returns the id", async () => {
    const lines: string[] = [];
    const port = await start(async (req) => { await req.text(); throw new SyntaxError("Unexpected token s in secret-body"); }, { log: (l) => lines.push(l) });
    const r = await fetch(`http://127.0.0.1:${port}/out/crm?q=secret-query`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "secret-body" });
    expect(r.status).toBe(500);
    const b = await r.json() as { error: string; request_id: string };
    expect(b.error).toBe("internal");
    expect(b.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(lines.length).toBe(1);
    const line = JSON.parse(lines[0]) as { vernot_gateway_error: Record<string, unknown> };
    expect(line.vernot_gateway_error).toEqual({ request_id: b.request_id, method: "POST", area: "out", error: "SyntaxError" });
    expect(lines[0]).not.toMatch(/secret|test-token/);
  });

  it("adds no-store and nosniff to JSON, keeps a header the handler set, and answers HEAD like GET", async () => {
    const port = await start(async (req) => new URL(req.url).pathname === "/page"
      ? new Response("<p>", { headers: { "content-type": "text/html", "cache-control": "private, max-age=5" } })
      : (req.method === "GET" ? ok() : new Response("no", { status: 405 })));
    const g = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(g.headers.get("cache-control")).toBe("no-store");
    expect(g.headers.get("x-content-type-options")).toBe("nosniff");
    const h = await fetch(`http://127.0.0.1:${port}/healthz`, { method: "HEAD" });
    expect(h.status).toBe(200);
    expect(await h.text()).toBe("");
    const p = await fetch(`http://127.0.0.1:${port}/page`);
    expect(p.headers.get("cache-control")).toBe("private, max-age=5");
    expect(p.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("reads limits from env with defaults", () => {
    expect(serverLimits({})).toEqual({ headersTimeoutMs: 10_000, requestTimeoutMs: 30_000, keepAliveTimeoutMs: 5_000, maxConnections: 2048, checkIntervalMs: 1_000 });
    expect(serverLimits({ VERNOT_GATEWAY_REQUEST_TIMEOUT_MS: "60000", VERNOT_GATEWAY_HEADERS_TIMEOUT_MS: "5000", VERNOT_GATEWAY_KEEPALIVE_TIMEOUT_MS: "1000", VERNOT_GATEWAY_MAX_CONNECTIONS: "0" }))
      .toEqual({ headersTimeoutMs: 5000, requestTimeoutMs: 60000, keepAliveTimeoutMs: 1000, maxConnections: 0, checkIntervalMs: 1_000 });
    expect(() => serverLimits({ VERNOT_GATEWAY_MAX_CONNECTIONS: "lots" })).toThrow(/VERNOT_GATEWAY_MAX_CONNECTIONS/);
    expect(() => serverLimits({ VERNOT_GATEWAY_REQUEST_TIMEOUT_MS: "100", VERNOT_GATEWAY_HEADERS_TIMEOUT_MS: "200" })).toThrow(/HEADERS_TIMEOUT/);
  });

  /** A gateway server with one A2A or JSON route to `peer`, a plain HTTP server. */
  async function outTo(peer: Server, kind: "json" | "a2a", body: unknown) {
    const id = await createIdentity(), other = await createIdentity();
    await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
    const gw = createGatewayServer(createGateway({ identity: id, peers: [publicRecord(other)], localToken: TOKEN, maxAnswerBytes: 65_536,
      routes: [{ name: "x", kind, direction: "out", url: `http://127.0.0.1:${(peer.address() as AddressInfo).port}/`, peer: other.keyId }] }), { localToken: TOKEN });
    await new Promise<void>((r) => gw.listen(0, "127.0.0.1", r));
    try {
      const res = await fetch(`http://127.0.0.1:${(gw.address() as AddressInfo).port}/out/x`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, text: await res.text() };
    } finally { for (const s of [gw, peer]) { s.closeAllConnections(); s.close(); } }
  }

  it("holds an endless event stream to the limit, and says the call may have run", async () => {
    let sent = 0;
    const peer = createServer((_q, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const more = () => { while (!res.destroyed && sent < 50e6) { sent += 8000; if (!res.write(": ping\n\n".repeat(1000))) { res.once("drain", more); return; } } res.end(); };
      more();
    });
    const r = await outTo(peer, "a2a", { jsonrpc: "2.0", id: 1, method: "message/stream", params: { message: { messageId: "m", role: "user", kind: "message", parts: [{ kind: "text", text: "hi" }] } } });
    expect(r.status).toBe(200);
    expect(r.text).toContain('"may_have_run":true');
    expect(r.text.length).toBeLessThan(70_000);
    expect(sent).toBeLessThan(40e6);
  });

  it("takes an answer whose status line is not plain ASCII", async () => {
    const peer = createServer((q) => { q.resume().on("end", () => q.socket.end(Buffer.from("HTTP/1.1 200 R\u00e9ussi\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}", "latin1"))); });
    expect((await outTo(peer, "json", {})).text).not.toContain("peer_unreachable");
  });

  it("reads the limits on answers from env and refuses bad values", () => {
    expect(answerLimits({})).toEqual({});
    expect(answerLimits({ VERNOT_GATEWAY_MAX_ANSWER_BYTES: "1000", VERNOT_GATEWAY_ANSWER_TIMEOUT_MS: "5000" })).toEqual({ maxAnswerBytes: 1000, answerTimeoutMs: 5000 });
    for (const bad of ["0", "-1", "1.5", "lots", "9999999999"]) expect(() => answerLimits({ VERNOT_GATEWAY_ANSWER_TIMEOUT_MS: bad })).toThrow(/VERNOT_GATEWAY_ANSWER_TIMEOUT_MS/);
  });

  it("logs the stamp settings in force after plugins configure the gateway", async () => {
    const id = await createIdentity();
    // Blind is the default since 0.2.0, so the plugin here turns it off.
    const turnsBlindOff: GatewayPlugin = { name: "b", configure: (c) => ({ ...c, stamp: c.stamp && { ...c.stamp, blind: false } }) };
    const stamp = { url: "http://127.0.0.1:1/stamp", apiKey: "k", mode: "best_effort" as const };
    const dflt = createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, stamp });
    expect(JSON.parse(startupLine(dflt, { host: "h", port: 1, keyId: id.keyId, routes: 0, localToken: true, plugins: [] }))).toMatchObject({ stamping: "best_effort", blind: true });
    const h = createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, stamp, plugins: [turnsBlindOff] });
    const line = JSON.parse(startupLine(h, { host: "h", port: 1, keyId: id.keyId, routes: 0, localToken: true, plugins: ["b"] })) as { vernot_gateway: string; blind: boolean; stamping: string };
    expect(line).toMatchObject({ vernot_gateway: "listening", stamping: "best_effort", blind: false });
    const off = createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN });
    expect(JSON.parse(startupLine(off, { host: "h", port: 1, keyId: id.keyId, routes: 0, localToken: true, plugins: [] }))).toMatchObject({ stamping: "off", blind: false });
  });

  it("says in the startup log whether queued stamps survive a restart (handoff 2, B)", async () => {
    const id = await createIdentity();
    const stamp = { url: "http://127.0.0.1:1/stamp", apiKey: "k", mode: "best_effort" as const };
    const mem = JSON.parse(startupLine(createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, stamp }), { host: "h", port: 1, keyId: id.keyId, routes: 0, plugins: [] }));
    expect(mem).toMatchObject({ stamp_queue: "memory" });
    expect(mem.stamp_queue_note).toMatch(/lost on restart/);
    const dir = mkdtempSync(join(tmpdir(), "vernot-q-"));
    const file = JSON.parse(startupLine(createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, stamp: { ...stamp, queue: fileStampQueue(dir) } }), { host: "h", port: 1, keyId: id.keyId, routes: 0, plugins: [] }));
    expect(file).toMatchObject({ stamp_queue: "file" });
    expect(file.stamp_queue_note).toBeUndefined();
    const req = JSON.parse(startupLine(createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, stamp: { ...stamp, mode: "required" } }), { host: "h", port: 1, keyId: id.keyId, routes: 0, plugins: [] }));
    expect(req.stamp_queue).toBeUndefined();
  });
});

describe("review fixes", () => {
  it("keeps a plugin refusal's headers on the early check", async () => {
    const authorize = () => new Response('{"error":"slow_down"}', { status: 429, headers: { "content-type": "application/json", "retry-after": "7", "www-authenticate": "Bearer" } });
    const port = await start(ok, { authorize });
    const r = await rawSocket(port, "POST /out/crm HTTP/1.1\r\nhost: x\r\ncontent-length: 10\r\n\r\n{").closed;
    expect(r.text).toMatch(/^HTTP\/1\.1 429/);
    expect(r.text.toLowerCase()).toContain("retry-after: 7");
    expect(r.text.toLowerCase()).toContain("www-authenticate: bearer");
    expect(r.text.toLowerCase()).toContain("connection: close");
  });

  it("drops upstream content-encoding and length headers from a body already decoded", async () => {
    const port = await start(async () => new Response('{"ok":true}', { headers: { "content-type": "application/json", "content-encoding": "gzip", "content-length": "999" } }));
    const r = await Promise.race([fetch(`http://127.0.0.1:${port}/healthz`).then((x) => x.json()), new Promise((x) => setTimeout(() => x("hung"), 3000))]);
    expect(r).toEqual({ ok: true });
  });

  it("reports the token settings in force after plugins configure the gateway", async () => {
    const id = await createIdentity();
    const sets: GatewayPlugin = { name: "t", configure: (c) => ({ ...c, localToken: TOKEN, signToken: "s".repeat(32) }) };
    const h = createGateway({ identity: id, peers: [], routes: [], plugins: [sets] });
    expect(JSON.parse(startupLine(h, { host: "h", port: 1, keyId: id.keyId, routes: 0, localToken: false, signEndpoint: false, plugins: ["t"] }))).toMatchObject({ local_token: true, sign_endpoint: true });
    const none = createGateway({ identity: id, peers: [], routes: [] });
    expect(JSON.parse(startupLine(none, { host: "h", port: 1, keyId: id.keyId, routes: 0, localToken: true, signEndpoint: true, plugins: [] }))).toMatchObject({ local_token: false, sign_endpoint: false });
  });
});

describe("open paths behind a trusted proxy", () => {
  const post = (port: number, xff?: string) =>
    fetch(`http://127.0.0.1:${port}/v1/open`, { method: "POST", headers: { "content-type": "application/json", ...(xff ? { "x-forwarded-for": xff } : {}) }, body: "{}" });

  it("ignores X-Forwarded-For by default (one budget per socket peer)", async () => {
    const port = await start(ok, { openPaths: { paths: ["/v1/open"], perMinute: 1 } });
    expect((await post(port, "203.0.113.1")).status).toBe(200);
    expect((await post(port, "203.0.113.2")).status).toBe(429);
  });

  it("from a trusted proxy, counts per right-most untrusted X-Forwarded-For entry", async () => {
    const port = await start(ok, { openPaths: { paths: ["/v1/open"], perMinute: 1 }, trustedProxies: ["127.0.0.1", "10.0.0.9"] });
    expect((await post(port, "203.0.113.1")).status).toBe(200);
    expect((await post(port, "203.0.113.2")).status).toBe(200);
    expect((await post(port, "203.0.113.1")).status).toBe(429);
    // A client cannot dodge its budget by prepending entries; trusted hops are skipped.
    expect((await post(port, "198.51.100.7, 203.0.113.2, 10.0.0.9")).status).toBe(429);
  });

  it("counts an IPv6 /64 as one client, and matches proxies on the full address", async () => {
    const port = await start(ok, { openPaths: { paths: ["/v1/open"], perMinute: 1 }, trustedProxies: ["127.0.0.1", "2001:db8:0:1::9"] });
    expect((await post(port, "2001:db8:0:1::1")).status).toBe(200);
    expect((await post(port, "2001:db8:0:1:ffff::2")).status).toBe(429);
    expect((await post(port, "2001:db8:0:2::1")).status).toBe(200);
    // The listed proxy is skipped; its neighbour in the same /64 is not.
    expect((await post(port, "203.0.113.7, 2001:db8:0:1::9")).status).toBe(200);
    expect((await post(port, "203.0.113.8, 2001:db8:0:1::8")).status).toBe(429);
  });

  it("reads the trusted proxy list from env", () => {
    expect(trustedProxies({})).toEqual([]);
    expect(trustedProxies({ VERNOT_GATEWAY_TRUSTED_PROXIES: " 10.0.0.1, ::1 ,," })).toEqual(["10.0.0.1", "::1"]);
    expect(() => trustedProxies({ VERNOT_GATEWAY_TRUSTED_PROXIES: "10.0.0.0/8" })).toThrow(/VERNOT_GATEWAY_TRUSTED_PROXIES/);
  });
});

describe("open paths (P2-08)", () => {
  const post = (port: number, path: string, body = "{}") =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });

  it("limits POSTs per client and caps their body, before the handler runs", async () => {
    let calls = 0;
    const port = await start(async () => { calls++; return ok(); }, { openPaths: { paths: ["/v1/open"], perMinute: 3 } });
    for (let i = 0; i < 3; i++) expect((await post(port, "/v1/open")).status).toBe(200);
    expect((await post(port, "/v1/open")).status).toBe(429);
    expect(calls).toBe(3);
    // Other paths are not counted.
    expect((await post(port, "/in/x")).status).toBe(200);
  });

  it("refuses an open-path body over 64 KiB", async () => {
    const port = await start(ok, { openPaths: { paths: ["/v1/open"] } });
    expect((await post(port, "/v1/open", "x".repeat(70 * 1024))).status).toBe(413);
    expect((await post(port, "/in/x", "x".repeat(70 * 1024))).status).toBe(200);
  });

  it("the handler lists the paths plugins serve without a token", async () => {
    const id = await createIdentity();
    const p: GatewayPlugin = { name: "p", openPaths: ["/v1/open"] };
    expect(createGateway({ identity: id, peers: [], routes: [], plugins: [p, p] }).openPaths).toEqual(["/v1/open"]);
  });
});

describe("kit gateway: per-agent tokens (the open build)", () => {
  it("reads the config's agents member; absent means none", async () => {
    const { agentsFromConfig } = await import("../../../kit/vernot-gateway/src/run");
    const { agentTokenSha256 } = await import("../gateway/agentTokens");
    expect(agentsFromConfig(undefined)).toBeUndefined();
    const h = agentTokenSha256("vat_x");
    expect(agentsFromConfig({ tokens: [{ name: "procurement", token_sha256: h }] })).toEqual({ agents: [{ name: "procurement", token_sha256: h }] });
    expect(agentsFromConfig({ tokens: [{ name: "a", token_sha256: h }], allowSharedToken: true })?.allowSharedToken).toBe(true);
  });

  it("the server's early check admits an agent token on /out and refuses the shared one", async () => {
    const { agentTokensPlugin, agentTokenSha256, newAgentToken } = await import("../gateway/agentTokens");
    const id = await createIdentity();
    const agent = newAgentToken();
    const plugin = agentTokensPlugin({ agents: [{ name: "procurement", token_sha256: agentTokenSha256(agent) }] });
    const g = createGateway({ identity: id, peers: [], routes: [], localToken: TOKEN, plugins: [plugin] });
    let called = 0;
    const port = await start(async () => { called++; return ok(); }, { authorize: g.authorize });
    const send = (token: string) => rawSocket(port, `POST /out/crm HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${token}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}`).closed;
    const shared = await send(TOKEN);
    expect(shared.text).toMatch(/^HTTP\/1\.1 401/);
    expect(shared.text).toContain("agent_token_required");
    expect((await send("wrong")).text).toMatch(/^HTTP\/1\.1 401/);
    expect(called).toBe(0);
    expect((await send(agent)).text).toMatch(/^HTTP\/1\.1 200/);
    expect(called).toBe(1);
  });
});
