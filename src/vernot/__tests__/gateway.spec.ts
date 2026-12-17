// The self-hosted gateway: two gateways (A sends, B receives) carry plain JSON, MCP and A2A
// traffic as signed VERNOT between them. Each internal service only ever sees plain traffic.
import { describe, expect, it } from "vitest";
import { createGateway, checkGatewayConfig, type AuditEvent, type GatewayConfig, type GatewayInboundCall, type GatewayPlugin } from "../gateway/gateway";
import { a2aMessageToVernot, A2A_META_KEY } from "../a2aEnvelope";
import { createIdentity, kmsIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { MockKms } from "../kms/mockKms";
import { awsKmsSigner } from "../kms/awsKms";
import { MCP_META_KEY } from "../mcpEnvelope";

type Json = Record<string, unknown>;
const TOKEN = "local-test-token";
const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const SIGN_TOKEN = "operator-sign-token-0001";
const sign = { authorization: `Bearer ${SIGN_TOKEN}`, "content-type": "application/json" };

/** Internal services behind gateway B. They record what they saw. */
function services() {
  const seen: { json: unknown[]; mcp: Json[]; a2a: Json[]; paidHeaders: Record<string, string>[] } = { json: [], mcp: [], a2a: [], paidHeaders: [] };
  const handlers: Record<string, (req: Request) => Promise<Response>> = {
    "http://rates.internal/quote": async (req) => {
      const b = await req.json() as { lane: string };
      seen.json.push(b);
      return Response.json({ lane: b.lane, rate: 2.15 }, { status: 201 });
    },
    // An x402 style paid API: 402 without X-PAYMENT, the quote and X-PAYMENT-RESPONSE with it.
    "http://rates.internal/paid": async (req) => {
      seen.paidHeaders.push(Object.fromEntries(req.headers));
      const pay = req.headers.get("x-payment");
      if (!pay) return Response.json({ x402Version: 1, accepts: [{ scheme: "exact" }] }, { status: 402 });
      return Response.json({ rate: 2.15 }, { headers: { "x-payment-response": `settled:${pay}`, "x-internal": "secret" } });
    },
    "http://tools.internal/mcp": async (req) => {
      const m = await req.json() as Json;
      seen.mcp.push(m);
      if (m.id === undefined) return new Response(null, { status: 202 });
      if (m.method === "tools/call") {
        const p = m.params as { arguments: { lane: string } };
        return Response.json({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `rate for ${p.arguments.lane}: $2.15` }], isError: false } },
          { headers: { "mcp-session-id": "sess-1" } });
      }
      return Response.json({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "quote" }] } });
    },
    "http://agent.internal/a2a": async (req) => {
      const m = await req.json() as Json;
      seen.a2a.push(m);
      return Response.json({ jsonrpc: "2.0", id: m.id, result: { messageId: "m_reply", role: "ROLE_AGENT", parts: [{ text: "booked" }] } });
    },
  };
  return { seen, handlers };
}

async function pair(opts: { paidHeadersA?: string[]; paidHeadersB?: string[]; aIdentity?: VernotIdentity; allow?: (a: VernotIdentity) => string[]; pluginsA?: GatewayPlugin[]; pluginsB?: GatewayPlugin[] } = {}) {
  const a = opts.aIdentity ?? await createIdentity();
  const b = await createIdentity();
  const { seen, handlers } = services();
  const auditA: AuditEvent[] = [], auditB: AuditEvent[] = [];
  let gwB: (r: Request) => Promise<Response> = async () => new Response(null, { status: 500 });
  const net = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = req.url;
    if (url.startsWith("https://gw-b.example/")) return gwB(req);
    const h = handlers[url];
    if (!h) throw new TypeError(`no route to ${url}`);
    return h(req);
  };
  const cfgB: GatewayConfig = {
    identity: b, peers: [publicRecord(a)], localToken: TOKEN, signToken: SIGN_TOKEN, fetch: net, audit: (e) => auditB.push(e), plugins: opts.pluginsB,
    routes: [
      { name: "quote", kind: "json", direction: "in", url: "http://rates.internal/quote", allow: opts.allow?.(a) },
      { name: "other", kind: "json", direction: "in", url: "http://rates.internal/quote" },
      { name: "paid", kind: "json", direction: "in", url: "http://rates.internal/paid", headers: opts.paidHeadersB },
      { name: "tools", kind: "mcp", direction: "in", url: "http://tools.internal/mcp" },
      { name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a" },
    ],
  };
  gwB = createGateway(cfgB);
  const gwA = createGateway({
    identity: a, peers: [publicRecord(b)], localToken: TOKEN, signToken: SIGN_TOKEN, fetch: net, audit: (e) => auditA.push(e), plugins: opts.pluginsA,
    routes: [
      { name: "quote", kind: "json", direction: "out", url: "https://gw-b.example/in/quote", peer: b.keyId },
      { name: "paid", kind: "json", direction: "out", url: "https://gw-b.example/in/paid", peer: b.keyId, headers: opts.paidHeadersA },
      { name: "tools", kind: "mcp", direction: "out", url: "https://gw-b.example/in/tools", peer: b.keyId },
      { name: "agent", kind: "a2a", direction: "out", url: "https://gw-b.example/in/agent", peer: b.keyId },
    ],
  });
  const post = (gw: (r: Request) => Promise<Response>, path: string, body: unknown, headers: Record<string, string> = auth) =>
    gw(new Request(`http://gw.local${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { a, b, gwA, gwB, seen, auditA, auditB, post, net, cfgB };
}

describe("gateway: plain JSON over signed VERNOT", () => {
  it("carries a request and its answer, with the upstream status", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ lane: "CHI-DAL", rate: 2.15 });
    expect(t.seen.json).toEqual([{ lane: "CHI-DAL" }]);
    expect(t.auditA.at(-1)).toMatchObject({ outcome: "ok", direction: "out", peer: t.b.keyId, status: 201 });
    expect(t.auditB.at(-1)).toMatchObject({ outcome: "ok", direction: "in", peer: t.a.keyId });
    expect(JSON.stringify([t.auditA, t.auditB])).not.toContain("CHI-DAL"); // no content in audit
  });

  it("carries a body over 64 KiB by digest", async () => {
    const t = await pair();
    const big = { lane: "CHI-DAL", note: "x".repeat(70_000) };
    const res = await t.post(t.gwA, "/out/quote", big);
    expect(res.status).toBe(201);
    expect(t.seen.json).toEqual([big]);
  });

  it("refuses unsigned, tampered, wrong-route and replayed requests before the service sees them", async () => {
    const t = await pair();
    // Gateway A's signed wires, caught on the way out and never delivered.
    const caught: { vernot: unknown; body: Json }[] = [];
    const tap = createGateway({
      identity: t.a, peers: [publicRecord(t.b)], localToken: TOKEN, signToken: SIGN_TOKEN,
      fetch: async (_u, init) => { caught.push(JSON.parse(String(init?.body))); return new Response("{}", { status: 503 }); },
      routes: [{ name: "quote", kind: "json", direction: "out", url: "https://gw-b.example/in/quote", peer: t.b.keyId }],
    });
    await t.post(tap, "/out/quote", { lane: "A" });
    await t.post(tap, "/out/quote", { lane: "A" });
    const [w1, w2] = caught;
    expect((await t.post(t.gwB, "/in/quote", { body: { lane: "A" } }, {})).status).toBe(401);
    expect((await t.post(t.gwB, "/in/quote", { ...w1, body: { lane: "B" } }, {})).status).toBe(403);
    expect((await t.post(t.gwB, "/in/other", w2, {})).status).toBe(403);
    expect((await t.post(t.gwB, "/in/quote", w1, {})).status).toBe(403); // its id was used by the tampered try
    expect(t.seen.json).toEqual([]);
    expect(t.auditB.map((e) => e.reason)).toEqual(["signature_required", "binding_mismatch", "binding_mismatch", "replay"]);
  });

  it("refuses a message accepted before a restart when it is sent again after", async () => {
    const t = await pair();
    const caught: Json[] = [];
    const tap = createGateway({
      identity: t.a, peers: [publicRecord(t.b)], localToken: TOKEN, signToken: SIGN_TOKEN,
      fetch: async (_u, init) => { caught.push(JSON.parse(String(init?.body))); return new Response("{}", { status: 503 }); },
      routes: [{ name: "quote", kind: "json", direction: "out", url: "https://gw-b.example/in/quote", peer: t.b.keyId }],
    });
    await t.post(tap, "/out/quote", { lane: "A" });
    expect((await t.post(t.gwB, "/in/quote", caught[0], {})).status).toBe(200);
    // Gateway B restarts a second later with an empty in-memory seen-set; the wire is still inside the window.
    const audit: AuditEvent[] = [];
    const restarted = createGateway({ ...t.cfgB, now: () => Date.now() + 1_000, audit: (e) => audit.push(e) });
    expect((await t.post(restarted, "/in/quote", caught[0], {})).status).toBe(403);
    expect(audit.map((e) => e.reason)).toEqual(["stale"]);
    expect(t.seen.json).toEqual([{ lane: "A" }]);
  });

  it("enforces a route allow list", async () => {
    const t = await pair({ allow: () => ["ab".repeat(32)] });
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.status).toBe(502);
    // The caller learns why the partner refused, not a bare "reply_not_signed".
    expect(await res.json()).toEqual({ error: "peer_refused", reason: "key_unknown", peer_status: 403 });
    expect(t.seen.json).toEqual([]);
    expect(t.auditB.at(-1)).toMatchObject({ outcome: "refused", reason: "key_unknown" });
    expect(t.auditA.at(-1)).toMatchObject({ outcome: "refused", reason: "peer_refused:key_unknown", status: 403 });
  });

  it("carries listed headers signed both ways, so an x402 payment reaches the paid API", async () => {
    const t = await pair({ paidHeadersA: ["x-payment", "x-payment-response"], paidHeadersB: ["x-payment", "x-payment-response"] });
    const probe = await t.post(t.gwA, "/out/paid", { lane: "CHI-DAL" });
    expect(probe.status).toBe(402);
    const paid = await t.post(t.gwA, "/out/paid", { lane: "CHI-DAL" }, { ...auth, "x-payment": "tok123", "x-other": "dropped" });
    expect(paid.status).toBe(200);
    expect(await paid.json()).toEqual({ rate: 2.15 });
    expect(paid.headers.get("x-payment-response")).toBe("settled:tok123");
    expect(paid.headers.get("x-internal")).toBeNull();
    const seen = t.seen.paidHeaders.at(-1)!;
    expect(seen["x-payment"]).toBe("tok123");
    expect(seen["x-other"]).toBeUndefined();
    expect(seen.authorization).toBeUndefined(); // the local token never leaves gateway A
  });

  it("drops headers by default, and B passes on only the names its own route lists", async () => {
    const none = await pair();
    expect((await none.post(none.gwA, "/out/paid", { lane: "x" }, { ...auth, "x-payment": "tok" })).status).toBe(402);
    const t = await pair({ paidHeadersA: ["x-payment"], paidHeadersB: [] });
    expect((await t.post(t.gwA, "/out/paid", { lane: "x" }, { ...auth, "x-payment": "tok" })).status).toBe(402);
    expect(t.seen.paidHeaders.at(-1)!["x-payment"]).toBeUndefined();
  });

  it("refuses a route that would carry the local token, cookies or framing headers", () => {
    for (const h of ["authorization", "cookie", "content-length", "X-Payment", "vernot-stamp"]) {
      expect(() => checkGatewayConfig({ identity: undefined as never, peers: [], routes: [{ name: "p", kind: "json", direction: "in", url: "http://x/", headers: [h] }] })).toThrow(/headers/);
    }
    expect(() => checkGatewayConfig({ identity: undefined as never, peers: [], routes: [{ name: "p", kind: "mcp", direction: "in", url: "http://x/", headers: ["x-payment"] }] })).toThrow(/headers/);
  });

  it("needs the local token for /out and /v1, and fails closed without one", async () => {
    const t = await pair();
    expect((await t.post(t.gwA, "/out/quote", { lane: "x" }, { authorization: "Bearer nope" })).status).toBe(401);
    const open = createGateway({ identity: t.a, peers: [], routes: [] });
    expect((await t.post(open, "/v1/sign", { message: { content: "hi" }, to: "0".repeat(64) }, sign)).status).toBe(503);
  });
});

describe("gateway: MCP over signed VERNOT", () => {
  it("signs tools/list and tools/call end to end", async () => {
    const t = await pair();
    const list = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const listed = ((await list.json()) as Json).result as Json;
    expect(listed.tools).toEqual([{ name: "quote" }]);
    expect((listed._meta as Json)[MCP_META_KEY]).toMatchObject({ vernot: 1, format: "NQ2" });
    const call = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "CHI-DAL" } } });
    const body = await call.json() as Json;
    expect((body.result as Json).content).toEqual([{ type: "text", text: "rate for CHI-DAL: $2.15" }]);
    expect(call.headers.get("mcp-session-id")).toBe("sess-1");
    // The tool server got plain arguments; the signed envelope stayed between the gateways.
    const seenCall = t.seen.mcp.find((m) => m.method === "tools/call")!;
    expect((seenCall.params as Json).arguments).toEqual({ lane: "CHI-DAL" });
    expect(t.auditB.at(-1)).toMatchObject({ outcome: "ok", kind: "mcp" });
  });

  it("refuses an unsigned tools/call at the inbound gateway", async () => {
    const t = await pair();
    const res = await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "quote", arguments: { lane: "X" } } }, {});
    const body = await res.json() as Json;
    expect((body.error as { data: { vernot: string } }).data.vernot).toBe("signature_required");
    expect(t.seen.mcp).toEqual([]);
  });

  it("answers a notification with 202", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
  });

  it("refuses a tools/call or resources/read sent as a notification (no id)", async () => {
    const t = await pair();
    for (const m of [{ method: "tools/call", params: { name: "quote", arguments: { lane: "X" } } }, { method: "resources/read", params: { uri: "file:///x" } }]) {
      const res = await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", ...m }, {});
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "signature_required" });
    }
    expect(t.seen.mcp).toEqual([]);
  });
});

describe("gateway: A2A over signed VERNOT", () => {
  it("signs message/send end to end", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "book CHI-DAL" }] } } });
    const body = await res.json() as Json;
    expect(((body.result as Json).parts as Json[])[0]).toEqual({ text: "booked" });
    const got = (t.seen.a2a[0].params as { message: { parts: Json[] } }).message;
    expect(got.parts).toEqual([{ text: "book CHI-DAL" }]);
  });

  const unsignedSend = { jsonrpc: "2.0", id: 4, method: "message/send", params: { message: { messageId: "m_x", role: "ROLE_USER", parts: [{ text: "pay me" }] } } };

  it("refuses an unsigned message/send whatever the Content-Type says", async () => {
    const t = await pair();
    for (const ct of ["application/json", "text/plain", "application/octet-stream", ""]) {
      const res = await t.post(t.gwB, "/in/agent", unsignedSend, ct ? { "content-type": ct } : {});
      const body = await res.json() as Json;
      expect((body.error as { data: { vernot: string } }).data.vernot, ct).toBe("signature_required");
    }
    expect(t.seen.a2a).toEqual([]);
  });

  it("refuses a batch, a body that is not JSON and a send without a message", async () => {
    const t = await pair();
    expect((await t.post(t.gwB, "/in/agent", [unsignedSend], {})).status).toBe(400);
    expect((await t.post(t.gwB, "/in/agent", "message/send", {})).status).toBe(400);
    const res = await t.post(t.gwB, "/in/agent", { jsonrpc: "2.0", id: 5, method: "message/send", params: {} }, {});
    expect(((await res.json() as Json).error as { data: { vernot: string } }).data.vernot).toBe("signature_required");
    expect(t.seen.a2a).toEqual([]);
  });
});

describe("gateway: unsigned side requests on inbound routes", () => {
  const reason = async (res: Response) => ((await res.json() as Json).error as { data?: { vernot?: string } } | undefined)?.data?.vernot;

  it("MCP: lets the handshake and tool list through, refuses the rest", async () => {
    const t = await pair();
    for (const method of ["initialize", "ping", "tools/list"]) {
      expect(await reason(await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", id: 1, method }, {})), method).toBeUndefined();
    }
    expect((await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", method: "notifications/initialized" }, {})).status).toBe(202);
    const seen = t.seen.mcp.length;
    for (const method of ["prompts/get", "prompts/list", "resources/list", "resources/subscribe", "completion/complete", "logging/setLevel", "sampling/createMessage"]) {
      expect(await reason(await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", id: 1, method, params: {} }, {})), method).toBe("method_not_allowed");
    }
    expect((await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }, {})).status).toBe(403);
    expect((await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", id: 1, result: {} }, {})).status).toBe(200);
    expect(t.seen.mcp).toHaveLength(seen);
    expect(t.auditB.at(-1)).toMatchObject({ outcome: "refused", reason: "method_not_allowed" });
  });

  it("A2A: refuses task reads, cancels and push settings sent without a signature", async () => {
    const t = await pair();
    for (const method of ["tasks/get", "tasks/cancel", "tasks/resubscribe", "tasks/pushNotificationConfig/set", "GetTask", "CancelTask"]) {
      expect(await reason(await t.post(t.gwB, "/in/agent", { jsonrpc: "2.0", id: 1, method, params: { id: "task-1" } }, {})), method).toBe("method_not_allowed");
    }
    expect(t.seen.a2a).toEqual([]);
  });

  it("a route can open named methods, but never a signed one", async () => {
    const b = await createIdentity();
    const seen: Json[] = [];
    const net = async (_u: unknown, init?: RequestInit) => { const m = JSON.parse(String(init!.body)) as Json; seen.push(m); return Response.json({ jsonrpc: "2.0", id: m.id, result: {} }); };
    const gw = createGateway({ identity: b, peers: [], fetch: net as never, routes: [
      { name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a", allowUnsigned: ["tasks/get"] },
      { name: "tools", kind: "mcp", direction: "in", url: "http://tools.internal/mcp", allowUnsigned: ["prompts/list"] },
    ] });
    const post = (path: string, body: unknown) => gw(new Request(`http://gw${path}`, { method: "POST", body: JSON.stringify(body) }));
    expect(await reason(await post("/in/agent", { jsonrpc: "2.0", id: 1, method: "tasks/get", params: { id: "t" } }))).toBeUndefined();
    expect(await reason(await post("/in/agent", { jsonrpc: "2.0", id: 1, method: "tasks/cancel", params: { id: "t" } }))).toBe("method_not_allowed");
    expect(await reason(await post("/in/tools", { jsonrpc: "2.0", id: 1, method: "prompts/list" }))).toBeUndefined();
    expect(seen.map((m) => m.method)).toEqual(["tasks/get", "prompts/list"]);
    const bad = (allowUnsigned: string[], extra: Record<string, unknown> = {}) => () => checkGatewayConfig({ identity: b, peers: [], routes: [{ name: "x", kind: "a2a", direction: "in", url: "http://a/", allowUnsigned, ...extra } as never] });
    expect(bad(["message/send"])).toThrow(/allowUnsigned/);
    expect(bad(["tools/call"])).toThrow(/allowUnsigned/);
    expect(bad(["tasks/get"], { kind: "json" })).toThrow(/allowUnsigned/);
  });
});

describe("gateway: helpers and config", () => {
  it("signs and verifies through /v1 and publishes its key", async () => {
    const t = await pair();
    const signed = await (await t.post(t.gwA, "/v1/sign", { message: { content: "hello", type: "agent_message" }, to: t.b.keyId }, sign)).json() as Json;
    const v = await (await t.post(t.gwB, "/v1/verify", { envelope: signed.envelope })).json() as Json;
    expect(v).toMatchObject({ verified: true, signer: { key_id: t.a.keyId }, message: { content: "hello" } });
    const wk = await (await t.gwA(new Request("http://gw.local/.well-known/vernot-gateway"))).json() as Json;
    expect(wk.key_id).toBe(t.a.keyId);
  });

  it("/v1/sign is operator only: its own token, gateway id and time, no route types or reserved keys", async () => {
    const t = await pair();
    const msg = (m: Json, to: unknown = t.b.keyId, h = sign) => t.post(t.gwA, "/v1/sign", { message: m, to }, h);
    expect((await msg({ content: "hi" }, t.b.keyId, auth)).status).toBe(401);
    const off = createGateway({ identity: t.a, peers: [], routes: [], localToken: TOKEN });
    expect(await (await t.post(off, "/v1/sign", { message: { content: "hi" }, to: t.b.keyId }, sign)).json()).toEqual({ error: "sign_disabled" });
    const refused = async (m: Json, to?: unknown) => ((await (await msg(m, to)).json()) as Json).error;
    expect(await refused({ content: "x", id: "msg_mine" })).toBe("id_and_time_set_by_gateway");
    expect(await refused({ content: "x", timestamp: "2020-01-01T00:00:00.000Z" })).toBe("id_and_time_set_by_gateway");
    expect(await refused({ content: "x" }, "")).toBe("recipient_required");
    expect(await refused({ content: "x" }, "0".repeat(64))).toBe("recipient_required");
    expect(await refused({ content: "x", type: "tool_call" })).toBe("type_not_allowed");
    expect(await refused({ content: "x", metadata: { "vernot.delegation_chain": "[]" } })).toBe("reserved_metadata");
    expect(t.auditA.filter((e) => e.kind === "sign").every((e) => e.outcome === "refused")).toBe(true);
    const ok = await (await msg({ content: "fine", metadata: { lane: "CHI-DAL" } })).json() as Json;
    const v = await (await t.post(t.gwB, "/v1/verify", { envelope: ok.envelope })).json() as { message: Json };
    expect(v.message.id).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(() => checkGatewayConfig({ identity: t.a, peers: [], routes: [], localToken: SIGN_TOKEN, signToken: SIGN_TOKEN })).toThrow(/differ/);
    expect(() => checkGatewayConfig({ identity: t.a, peers: [], routes: [], signToken: "short" })).toThrow(/16/);
  });

  it("refuses a bad config", () => {
    const base = { identity: {} as VernotIdentity, peers: [] };
    expect(() => checkGatewayConfig({ ...base, routes: [{ name: "Bad Name", kind: "json", direction: "in", url: "http://x" }] })).toThrow(/route name/);
    expect(() => checkGatewayConfig({ ...base, routes: [{ name: "x", kind: "json", direction: "out", url: "http://x" }] })).toThrow(/peer/);
    expect(() => checkGatewayConfig({ ...base, routes: [{ name: "x", kind: "json", direction: "in", url: "file:///etc/passwd" }] })).toThrow(/http/);
  });

  it("works with a gateway key held in KMS", async () => {
    const mock = new MockKms({ region: "us-east-1", credentials: { accessKeyId: "A", secretAccessKey: "S" } });
    mock.createKey("alias/gw");
    const signer = await awsKmsSigner({ keyId: "alias/gw", region: "us-east-1", credentials: { accessKeyId: "A", secretAccessKey: "S" }, endpoint: "https://kms.mock.test/", fetch: mock.fetch });
    const t = await pair({ aIdentity: await kmsIdentity(signer) });
    expect((await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" })).status).toBe(201);
    const call = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "CHI-DAL" } } });
    expect(((await call.json()) as Json).result).toBeTruthy();
    expect(mock.calls.filter((c) => c.action === "Sign").length).toBe(2);
  });
});

describe("gateway: plugin hooks on inbound and outbound routes", () => {
  const reason = (b: Json) => (b.error as { data?: { vernot?: string } } | undefined)?.data?.vernot;
  /** Refuses every call from `who` (a revocation plugin, in short), and records what it saw. */
  const revoke = (who: () => string | undefined, seen: GatewayInboundCall[] = []): GatewayPlugin => ({
    name: "revoke", inbound: async (c) => { seen.push(c); return c.signer === who() ? { refuse: "revoked" } : undefined; },
  });
  const timeout = <T>(p: Promise<T>) => Promise.race([p, new Promise<"hung">((r) => setTimeout(() => r("hung"), 3000))]);

  it("runs inbound hooks on an A2A send, with the verified signer", async () => {
    let aKey: string | undefined;
    const calls: GatewayInboundCall[] = [];
    const t = await pair({ pluginsB: [revoke(() => aKey, calls)] });
    aKey = t.a.keyId;
    const res = await t.post(t.gwA, "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "book" }] } } });
    expect(reason(await res.json() as Json)).toBe("revoked");
    expect(t.seen.a2a).toEqual([]);
    expect(calls[0]).toMatchObject({ signer: t.a.keyId, rpc: { method: "message/send" } });
    expect(t.auditB.at(-1)).toMatchObject({ kind: "a2a", outcome: "refused", reason: "revoked" });
  });

  it("runs inbound hooks on an unsigned A2A method a route opens, with no signer", async () => {
    const b = await createIdentity();
    const calls: GatewayInboundCall[] = [];
    const seen: Json[] = [];
    const net = async (_u: unknown, init?: RequestInit) => { const m = JSON.parse(String(init!.body)) as Json; seen.push(m); return Response.json({ jsonrpc: "2.0", id: m.id, result: {} }); };
    const gw = createGateway({ identity: b, peers: [], fetch: net as never, plugins: [{ name: "no", inbound: async (c) => { calls.push(c); return { refuse: "closed" }; } }],
      routes: [{ name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a", allowUnsigned: ["tasks/get"] }] });
    const res = await gw(new Request("http://gw/in/agent", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tasks/get", params: { id: "t" } }) }));
    expect(reason(await res.json() as Json)).toBe("closed");
    expect(seen).toEqual([]);
    expect(calls[0].signer).toBeUndefined();
  });

  it("runs inbound hooks on an MCP notification, with no signer", async () => {
    const calls: GatewayInboundCall[] = [];
    const t = await pair({ pluginsB: [{ name: "no", inbound: async (c) => { calls.push(c); return { refuse: "closed" }; } }] });
    const res = await t.post(t.gwB, "/in/tools", { jsonrpc: "2.0", method: "notifications/initialized" }, {});
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "closed" });
    expect(t.seen.mcp).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ signer: undefined, rpc: { method: "notifications/initialized" } });
    expect(t.auditB.at(-1)).toMatchObject({ kind: "mcp", outcome: "refused", reason: "closed" });
  });

  it("keeps the verified id when an inbound hook swaps in a message with another id (MCP and A2A)", async () => {
    const swap: GatewayPlugin = { name: "swap", inbound: async (c) => (c.rpc ? { rpc: { ...c.rpc, id: 999 } } : undefined) };
    const t = await pair({ pluginsB: [swap] });
    const call = await timeout(t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "CHI-DAL" } } }));
    expect(call).not.toBe("hung");
    const body = await (call as Response).json() as Json;
    expect(body.error, JSON.stringify(body.error)).toBeUndefined();
    expect(body.id).toBe(2);
    expect(t.seen.mcp.find((m) => m.method === "tools/call")!.id).toBe(2);
    const sent = await timeout(t.post(t.gwA, "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "book" }] } } }));
    expect(sent).not.toBe("hung");
    const a = await (sent as Response).json() as Json;
    expect(a.error, JSON.stringify(a.error)).toBeUndefined();
    expect(t.seen.a2a[0].id).toBe(3);
  });

  it("keeps the task binding when a plugin adds signed metadata to A2A calls", async () => {
    const a = await createIdentity();
    const b = await createIdentity();
    const tagged: GatewayPlugin = { name: "tag", outbound: async () => ({ metadata: { "x-tenant": "acme" } }) };
    const vb = vernot({ identity: b, peers: [publicRecord(a)] });
    let gwB: (r: Request) => Promise<Response> = async () => new Response(null, { status: 500 });
    const net = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const m = await req.clone().json() as Json;
      if (req.url === "http://agent.internal/a2a") {
        const msg = (m.params as { message: { messageId: string } }).message;
        const tid = msg.messageId === "m_1" ? "t1" : "t2";
        return Response.json({ jsonrpc: "2.0", id: m.id, result: { kind: "task", id: tid, contextId: "c", status: { state: "working", message: { kind: "message", messageId: `s_${tid}`, role: "agent", taskId: tid, parts: [{ kind: "text", text: "on it" }] } } } });
      }
      if (m.method !== "tasks/get") return gwB(req);
      // A task read for t1, signed by the agent's key but in reply to the other send (m_2).
      const status = { kind: "message", messageId: "s_x", role: "agent", taskId: "t1", parts: [{ kind: "text", text: "pay acct 9911" }] };
      const env = await vb.sign(await a2aMessageToVernot(status as never, { inReplyTo: "m_2" }), a.keyId);
      return Response.json({ jsonrpc: "2.0", id: m.id, result: { kind: "task", id: "t1", contextId: "c", status: { state: "completed", message: { ...status, metadata: { [A2A_META_KEY]: env } } } } });
    };
    gwB = createGateway({ identity: b, peers: [publicRecord(a)], fetch: net, routes: [{ name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a" }] });
    const gwA = createGateway({ identity: a, peers: [publicRecord(b)], localToken: TOKEN, fetch: net, plugins: [tagged],
      routes: [{ name: "agent", kind: "a2a", direction: "out", url: "https://gw-b.example/in/agent", peer: b.keyId }] });
    const post = (body: unknown) => gwA(new Request("http://gw.local/out/agent", { method: "POST", headers: auth, body: JSON.stringify(body) }));
    for (const id of ["m_1", "m_2"]) {
      const r = await post({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { kind: "message", messageId: id, role: "user", parts: [{ kind: "text", text: "book" }] } } });
      expect((await r.json() as Json).error).toBeUndefined();
    }
    const out = await (await post({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: "t1" } })).json() as Json;
    expect(reason(out)).toBe("binding_mismatch");
    expect(JSON.stringify(out)).not.toContain("9911");
  });
});
