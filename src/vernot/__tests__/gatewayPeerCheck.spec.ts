// A tool must not run behind a route whose answer the gateway will refuse, and when an answer is refused
// after the tool ran, the agent is told it may have run.
import { describe, expect, it } from "vitest";
import { createGateway, type GatewayConfig } from "../gateway/gateway";
import { VernotMcpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { createIdentity, publicRecord } from "../sdk";

const TOKEN = "agent-token";
type Rpc = JsonRpcMessage & { result?: Record<string, unknown> };
type Far = (body: string) => Promise<Response> | Response;

async function world(far: (ids: { a: Awaited<ReturnType<typeof createIdentity>>; b: Awaited<ReturnType<typeof createIdentity>>; ran: string[] }) => Far, o: Partial<GatewayConfig> = {}) {
  const a = await createIdentity(), b = await createIdentity();
  const ran: string[] = [], methods: string[] = [];
  const answer = far({ a, b, ran });
  const doFetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    methods.push((JSON.parse(String(init!.body)) as { method?: string }).method ?? "json");
    return answer(String(init!.body));
  }) as typeof fetch;
  const h = createGateway({ identity: a, peers: [publicRecord(b)], localToken: TOKEN, fetch: doFetch, checkPeers: true, routes: [
    { name: "tools", kind: "mcp", direction: "out", url: "https://far.example/mcp", peer: b.keyId },
    { name: "crm", kind: "json", direction: "out", url: "https://far.example/crm", peer: b.keyId },
  ], ...o });
  const post = async (path: string, body: unknown) => { const r = await h(new Request(`http://gw.local${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) })); return { status: r.status, body: (await r.json()) as any }; };
  const call = (id = 1) => post("/out/tools", { jsonrpc: "2.0", id, method: "tools/call", params: { name: "pay", arguments: { amount: 5 } } });
  return { call, post, ran, methods };
}

const TOOLS = ["pay"];
/** An MCP server that knows nothing of VERNOT. */
const plain = (ran: string[]) => (m: Rpc): Rpc => {
  if (m.method === "tools/list") return { jsonrpc: "2.0", id: m.id, result: { tools: TOOLS.map((name) => ({ name, inputSchema: { type: "object" } })) } };
  const name = (m.params as { name: string }).name;
  if (!TOOLS.includes(name)) return { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Unknown tool: ${name}` } };
  ran.push(name);
  return { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "paid" }] } };
};
type Ids = Parameters<Parameters<typeof world>[0]>[0];
const signing = ({ a, b, ran }: Ids, o: { requireSigned?: boolean; now?: () => number } = {}): Far => async (text) => {
  let done!: (m: JsonRpcMessage) => void;
  const out = new Promise<JsonRpcMessage>((r) => { done = r; });
  const w = new VernotMcpTransport({ start: async () => {}, close: async () => {}, send: async (m) => done(m) }, { identity: b, peers: [publicRecord(a)], ...o } as never);
  w.onmessage = (m) => { void w.send(plain(ran)(m as Rpc)); };
  (w as unknown as { inner: { onmessage: (m: unknown) => void } }).inner.onmessage(JSON.parse(text));
  return Response.json(await out);
};

describe("gateway: the far end is checked before the first tool call", () => {
  it("an ordinary MCP server never runs the tool", async () => {
    const w = await world(({ ran }) => (t) => Response.json(plain(ran)(JSON.parse(t) as Rpc)));
    for (let i = 1; i < 3; i++) {
      const r = await w.call(i);
      expect(r.body.error.data).toEqual({ vernot: "peer_not_vernot" });
      expect(r.body.error.message).toContain("the tool did not run");
    }
    expect(w.ran).toEqual([]);
  });

  it("a VERNOT server is asked once, then called", async () => {
    const w = await world((ids) => signing(ids));
    expect((await w.call(1)).body.result.content[0].text).toBe("paid");
    expect((await w.call(2)).body.result.content[0].text).toBe("paid");
    expect(w.methods).toEqual(["tools/call", "tools/call", "tools/call"]);
    expect(w.ran).toEqual(["pay", "pay"]);
  });

  it("a server that takes unsigned calls but signs its answers still works", async () => {
    const w = await world((ids) => signing(ids, { requireSigned: false }));
    expect((await w.call()).body.result.content[0].text).toBe("paid");
    expect(w.ran).toEqual(["pay"]);
  });

  it("an error page or an outage refuses the call without sending it, and the next call asks again", async () => {
    let up = false;
    const w = await world((ids) => { const s = signing(ids); return (t) => (up ? s(t) : new Response("down", { status: 503 })); });
    expect((await w.call()).status).toBe(502);
    up = true;
    expect((await w.call()).body.result).toBeDefined();
    expect(w.ran).toEqual(["pay"]);
  });
});

describe("gateway: an answer refused after the tool ran", () => {
  it("says the tool may have run", async () => {
    const w = await world((ids) => signing(ids, { requireSigned: true, now: () => Date.now() - 3_600_000 }), { checkPeers: false, now: () => Date.now() - 3_600_000 });
    expect((await w.call()).body.result).toBeDefined();
    // The far end's reply is an hour old by the gateway's clock.
    const stale = await world((ids) => { const now = Date.now() - 3_600_000; const s = signing(ids, { now: () => now }); return s; }, { checkPeers: false });
    const inboundStale = await stale.call();
    expect(inboundStale.body.error.data.may_have_run).toBeUndefined(); // refused by the far end: it did not run
    expect(stale.ran).toEqual([]);
    const lost = await world(({ ran }) => (t) => Response.json(plain(ran)(JSON.parse(t) as Rpc)), { checkPeers: false });
    const r = await lost.call();
    expect(r.body.error.data).toEqual({ vernot: "signature_required", may_have_run: true });
    expect(r.body.error.message).toContain("may have run");
    expect(lost.ran).toEqual(["pay"]);
  });

  it("a connection lost after sending may have run; one never made did not", async () => {
    const fail = (cause?: unknown) => () => (): Response => { throw Object.assign(new TypeError("fetch failed"), cause ? { cause } : {}); };
    for (const path of ["/out/crm", "/out/tools"]) {
      const body = path === "/out/crm" ? { a: 1 } : { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pay", arguments: {} } };
      expect((await (await world(fail({ code: "ECONNRESET" }), { checkPeers: false })).post(path, body)).body).toEqual({ error: "peer_unreachable", may_have_run: true });
      expect((await (await world(fail({ code: "ECONNREFUSED" }), { checkPeers: false })).post(path, body)).body).toEqual({ error: "peer_unreachable" });
    }
  });
});
