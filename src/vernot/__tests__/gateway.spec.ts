// The self-hosted gateway: two gateways (A sends, B receives) carry plain JSON, MCP and A2A
// traffic as signed VERNOT between them. Each internal service only ever sees plain traffic.
import { describe, expect, it } from "vitest";
import { createGateway, checkGatewayConfig, type AuditEvent, type GatewayConfig } from "../gateway/gateway";
import { createIdentity, kmsIdentity, publicRecord, type VernotIdentity } from "../sdk";
import { MockKms } from "../kms/mockKms";
import { awsKmsSigner } from "../kms/awsKms";
import { MCP_META_KEY } from "../mcpEnvelope";

type Json = Record<string, unknown>;
const TOKEN = "local-test-token";
const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

/** Internal services behind gateway B. They record what they saw. */
function services() {
  const seen: { json: unknown[]; mcp: Json[]; a2a: Json[] } = { json: [], mcp: [], a2a: [] };
  const handlers: Record<string, (req: Request) => Promise<Response>> = {
    "http://rates.internal/quote": async (req) => {
      const b = await req.json() as { lane: string };
      seen.json.push(b);
      return Response.json({ lane: b.lane, rate: 2.15 }, { status: 201 });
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

async function pair(opts: { aIdentity?: VernotIdentity; allow?: (a: VernotIdentity) => string[] } = {}) {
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
    identity: b, peers: [publicRecord(a)], localToken: TOKEN, fetch: net, audit: (e) => auditB.push(e),
    routes: [
      { name: "quote", kind: "json", direction: "in", url: "http://rates.internal/quote", allow: opts.allow?.(a) },
      { name: "other", kind: "json", direction: "in", url: "http://rates.internal/quote" },
      { name: "tools", kind: "mcp", direction: "in", url: "http://tools.internal/mcp" },
      { name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a" },
    ],
  };
  gwB = createGateway(cfgB);
  const gwA = createGateway({
    identity: a, peers: [publicRecord(b)], localToken: TOKEN, fetch: net, audit: (e) => auditA.push(e),
    routes: [
      { name: "quote", kind: "json", direction: "out", url: "https://gw-b.example/in/quote", peer: b.keyId },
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
      identity: t.a, peers: [publicRecord(t.b)], localToken: TOKEN,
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
      identity: t.a, peers: [publicRecord(t.b)], localToken: TOKEN,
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
    expect(t.seen.json).toEqual([]);
    expect(t.auditB.at(-1)).toMatchObject({ outcome: "refused", reason: "key_unknown" });
  });

  it("needs the local token for /out and /v1, and fails closed without one", async () => {
    const t = await pair();
    expect((await t.post(t.gwA, "/out/quote", { lane: "x" }, { authorization: "Bearer nope" })).status).toBe(401);
    const open = createGateway({ identity: t.a, peers: [], routes: [] });
    expect((await t.post(open, "/v1/sign", { message: { content: "hi" }, to: "0".repeat(64) })).status).toBe(503);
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
    const signed = await (await t.post(t.gwA, "/v1/sign", { message: { content: "hello", type: "agent_message" }, to: t.b.keyId })).json() as Json;
    const v = await (await t.post(t.gwB, "/v1/verify", { envelope: signed.envelope })).json() as Json;
    expect(v).toMatchObject({ verified: true, signer: { key_id: t.a.keyId }, message: { content: "hello" } });
    const wk = await (await t.gwA(new Request("http://gw.local/.well-known/vernot-gateway"))).json() as Json;
    expect(wk.key_id).toBe(t.a.keyId);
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
