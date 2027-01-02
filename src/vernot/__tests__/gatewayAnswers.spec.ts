// What a gateway reads back from a peer or an internal service has a size limit and a time limit.
import { describe, expect, it } from "vitest";
import { createGateway, type AuditEvent, type GatewayConfig, type GatewayPlugin, type GatewayRoute } from "../gateway/gateway";
import { createIdentity, publicRecord } from "../sdk";

const TOKEN = "local-test-token";
const MAX = 64 * 1024;
const CHUNK = 16 * 1024;
type Kind = GatewayRoute["kind"];
type Net = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const call = { json: { lane: "CHI-DAL" },
  mcp: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quote", arguments: {} } },
  a2a: { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { messageId: "m1", role: "user", kind: "message", parts: [{ kind: "text", text: "hi" }] } } } };

/** Gateway A calls gateway B, which calls a service. `peer` or `service` answers in place of the real one. */
async function pair(at: { peer?: Net; service?: Net }, limits: Partial<GatewayConfig> = {}, limitsB = limits) {
  const a = await createIdentity(), b = await createIdentity();
  const audit: AuditEvent[] = [];
  const kinds: Kind[] = ["json", "mcp", "a2a"];
  const gwB = createGateway({ identity: b, peers: [publicRecord(a)], localToken: TOKEN, fetch: at.service!, audit: (e) => audit.push(e), maxAnswerBytes: MAX, ...limitsB,
    routes: kinds.map((kind) => ({ name: kind, kind, direction: "in" as const, url: `http://${kind}.internal/` })) });
  const gwA = createGateway({ identity: a, peers: [publicRecord(b)], localToken: TOKEN, audit: (e) => audit.push(e), maxAnswerBytes: MAX, ...limits,
    fetch: at.peer ?? ((i, init) => gwB(new Request(i as string, init))),
    routes: kinds.map((kind) => ({ name: kind, kind, direction: "out" as const, url: `https://b.example/in/${kind}`, peer: b.keyId })) });
  const post = (kind: Kind, body: unknown = call[kind]) => gwA(new Request(`http://gw.local/out/${kind}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { post, audit };
}

/** An answer that never ends. `read` is how much of it was taken. */
function endless(type: string, piece = "x".repeat(CHUNK)) {
  const t = { read: 0, stopped: false, net: (async () => new Response(new ReadableStream<Uint8Array>({
    pull(c) { if (t.read > 100 * MAX) { c.close(); return; } const u = new TextEncoder().encode(piece); t.read += u.length; c.enqueue(u); },
    cancel() { t.stopped = true; },
  }), { headers: { "content-type": type } })) as Net };
  return t;
}
const silent: Net = () => new Promise(() => {});
/** Headers and a first piece, then nothing. */
const stalled: Net = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); } }), { headers: { "content-type": "application/json" } });
/** A space every 5 ms for as long as anyone reads. */
const trickle: Net = async () => new Response(new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 5)); c.enqueue(new TextEncoder().encode(" ")); } }), { headers: { "content-type": "application/json" } });

describe("the size of an answer", () => {
  for (const kind of ["json", "mcp", "a2a"] as const) for (const from of ["peer", "service"] as const) {
    it(`${kind}: stops reading a ${from}'s answer at the limit, and says the call may have run`, async () => {
      const big = endless("application/json");
      const t = await pair({ [from]: big.net });
      const res = await t.post(kind);
      const said = await res.text();
      expect(big.read).toBeLessThanOrEqual(MAX + 2 * CHUNK);
      expect(big.stopped).toBe(true);
      expect(said).toContain("may_have_run\":true");
      expect(t.audit.map((e) => e.reason)).toContain("answer_too_large");
    });
  }

  it("names the reason", async () => {
    const t = await pair({ peer: endless("application/json").net });
    expect(await (await t.post("json")).json()).toEqual({ error: "answer_too_large", may_have_run: true });
    expect(t.audit.at(-1)).toMatchObject({ outcome: "refused", reason: "answer_too_large" });
  });

  it("an MCP answer sent as events counts as one answer", async () => {
    const big = endless("text/event-stream", `data: {}\n\n`.repeat(1000));
    expect(await (await (await pair({ peer: big.net })).post("mcp")).text()).toContain("answer_too_large");
    expect(big.stopped).toBe(true);
  });

  it("also holds for a plugin that reads the whole answer itself", async () => {
    const big = endless("text/event-stream");
    const reads: GatewayPlugin = { name: "reads", configure: (c) => ({ ...c, fetch: async (i, init) => new Response(await (await c.fetch!(i, init)).text()) }) };
    expect(await (await (await pair({ service: big.net }, {}, { plugins: [reads] })).post("mcp")).text()).toContain("too large");
    expect(big.stopped).toBe(true);
  });

  it("lets an answer under the limit through", async () => {
    const note = "x".repeat(20_000);
    const t = await pair({ service: async () => Response.json({ note }) });
    const res = await t.post("json");
    expect([res.status, await res.json()]).toEqual([200, { note }]);
  });

  const stream = { ...call.a2a, method: "message/stream" };
  const part = (n: number) => `data: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { kind: "message", messageId: `m${n}`, role: "agent", parts: [{ kind: "text", text: "y".repeat(2000) }] } })}\r\n\r\n`;

  it("lets an A2A stream under the limit through whole", async () => {
    const t = await pair({ service: async () => new Response([0, 1, 2].map(part).join(""), { headers: { "content-type": "text/event-stream" } }) });
    const text = await (await t.post("a2a", stream)).text();
    expect(text.split("\n\n").filter(Boolean)).toHaveLength(3);
    expect(text).not.toContain("error");
  });

  it("an A2A stream from a service counts as one answer, and ends by saying the call may have run", async () => {
    const big = endless("text/event-stream", ": ping\n\n".repeat(1000));
    const t = await pair({ service: big.net }, { maxAnswerBytes: 10 * MAX }, {});
    expect(await (await t.post("a2a", stream)).text()).toMatch(/too large.*may_have_run":true/);
    expect(big.read).toBeLessThanOrEqual(MAX + 2 * CHUNK);
    expect(t.audit).toContainEqual(expect.objectContaining({ direction: "in", outcome: "error", reason: "answer_too_large" }));
  });

  it("an endless A2A stream from a peer is cut, and the log and the last event say why", async () => {
    const big = endless("text/event-stream", ": ping\n\n".repeat(1000));
    const t = await pair({ peer: big.net });
    const last = (await (await t.post("a2a", stream)).text()).trim().split("\n\n").at(-1)!;
    expect(JSON.parse(last.slice(6))).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "gateway: the answer was too large", data: { may_have_run: true } } });
    expect(t.audit.at(-1)).toMatchObject({ direction: "out", outcome: "error", reason: "answer_too_large" });
  });

  it("an A2A stream with a 5xx is not read past the limit", async () => {
    const big = endless("text/event-stream", ": ping\n\n".repeat(1000));
    const res = await (await pair({ peer: async (i, n) => new Response((await big.net(i, n)).body, { status: 500, headers: { "content-type": "text/event-stream" } }) })).post("a2a", stream);
    expect(await res.text()).toContain("may_have_run\":true");
    expect(big.read).toBeLessThanOrEqual(MAX + 2 * CHUNK);
  });

  it("the check of an MCP peer names the limit too", async () => {
    for (const [net, why] of [[endless("application/json").net, "answer_too_large"], [silent, "answer_timed_out"]] as const) {
      const t = await pair({ peer: net }, { checkPeers: true, answerTimeoutMs: 200 });
      expect(await (await t.post("mcp")).json()).toEqual({ error: why });
      expect(t.audit.at(-1)).toMatchObject({ reason: why });
    }
  });
});

describe("an answer nobody reads", () => {
  /** An event stream that stays open. */
  const held = () => { const t = { stopped: 0, net: (async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(": hi\n\n")); }, cancel() { t.stopped++; } }), { headers: { "content-type": "text/event-stream" } })) as Net }; return t; };

  it("is closed, after a notification and after an A2A send", async () => {
    const t = held(), p = await pair({ peer: t.net });
    await p.post("mcp", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(t.stopped).toBe(1);
    await p.post("a2a");
    expect(t.stopped).toBe(2);
  });

  it("is not logged as a failure when the caller leaves", async () => {
    let stopped = false;
    const p = await pair({ peer: async () => new Response(new ReadableStream({
      async pull(c) { await new Promise((f) => setTimeout(f, 20)); c.enqueue(new TextEncoder().encode(": hi\n\n")); }, cancel() { stopped = true; },
    }), { headers: { "content-type": "text/event-stream" } }) });
    const r = (await p.post("a2a", { ...call.a2a, method: "message/stream" })).body!.getReader();
    await r.read();
    void r.read();
    await r.cancel();
    await new Promise((f) => setTimeout(f, 80));
    expect([stopped, p.audit.map((e) => e.outcome)]).toEqual([true, ["ok"]]);
  });
});

it("a stream item that cannot be signed is named as such", async () => {
  const item = `data: {"jsonrpc":"2.0","id":1,"result":{"kind":"message","messageId":"m","role":"agent","parts":[{"kind":"data","data":{"n":12345678901234567890}}]}}\n\n`;
  const t = await pair({ service: async () => new Response(item, { headers: { "content-type": "text/event-stream" } }) });
  expect(await (await t.post("a2a", { ...call.a2a, method: "message/stream" })).text()).toContain("answer_not_ijson");
  expect(t.audit).toContainEqual(expect.objectContaining({ direction: "in", outcome: "error", reason: "answer_not_ijson" }));
});

describe("the time an answer takes", () => {
  for (const [what, net] of [["nothing at all", silent], ["a start and then nothing", stalled], ["a byte at a time", trickle]] as const) {
    for (const kind of ["json", "mcp", "a2a"] as const) it(`${kind}: gives up on a peer that sends ${what}`, async () => {
      const res = await (await pair({ peer: net }, { answerTimeoutMs: 60 })).post(kind);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "answer_timed_out", may_have_run: true });
    }, 2_000);
  }

  it("stops the request it gave up on", async () => {
    let signal: AbortSignal | null | undefined;
    await (await pair({ peer: (_i, init) => { signal = init?.signal; return silent(""); } }, { answerTimeoutMs: 30 })).post("json");
    expect(signal?.aborted).toBe(true);
  }, 2_000);

  it("a stream that keeps sending is not cut", async () => {
    let n = 0;
    const slow: Net = async () => new Response(new ReadableStream({ async pull(c) {
      await new Promise((r) => setTimeout(r, 25));
      c.enqueue(new TextEncoder().encode(n++ < 8 ? ": still here\n\n" : `data: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [], isError: false } })}\n\n`));
      if (n > 8) c.close();
    } }), { headers: { "content-type": "text/event-stream" } });
    const res = await (await pair({ service: slow }, {}, { answerTimeoutMs: 120 })).post("mcp");
    expect(await res.text()).toContain("isError\":false");
  }, 2_000);

  it("refuses a limit that is not a whole number over 0", async () => {
    const id = await createIdentity();
    for (const bad of [0, -1, 1.5, Number.NaN]) for (const k of ["maxAnswerBytes", "answerTimeoutMs"]) expect(() => createGateway({ identity: id, routes: [], [k]: bad } as never)).toThrow(k);
  });
});
