import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";

type Json = Record<string, unknown>;
const URL_ = "https://agent.example/a2a";

/** SSE body delivered in 7-byte chunks, so events straddle chunk boundaries. */
function sse(events: unknown[], sep = "\n"): Response {
  const text = events.map((e) => `event: message${sep}data: ${JSON.stringify(e)}${sep}${sep}`).join("");
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) { if (i >= bytes.length) { c.close(); return; } c.enqueue(bytes.slice(i, i + 7)); i += 7; },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function readEvents(res: Response): Promise<Json[]> {
  const text = await res.text();
  return text.split("\n\n").filter((b) => b.includes("data:")).map((b) =>
    JSON.parse(b.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")) as Json);
}

const v03 = (id: number) => [
  { jsonrpc: "2.0", id, result: { kind: "task", id: "t1", contextId: "c1", status: { state: "submitted" } } },
  { jsonrpc: "2.0", id, result: { kind: "status-update", taskId: "t1", contextId: "c1", final: false,
    status: { state: "working", message: { messageId: "s1", role: "ROLE_AGENT", parts: [{ text: "checking lanes" }] } } } },
  { jsonrpc: "2.0", id, result: { kind: "artifact-update", taskId: "t1", contextId: "c1", append: false, lastChunk: false,
    artifact: { artifactId: "a1", parts: [{ text: "rate: " }] } } },
  { jsonrpc: "2.0", id, result: { kind: "artifact-update", taskId: "t1", contextId: "c1", append: true, lastChunk: true,
    artifact: { artifactId: "a1", parts: [{ text: "$2.15/mi" }] } } },
  { jsonrpc: "2.0", id, result: { kind: "status-update", taskId: "t1", contextId: "c1", final: true, status: { state: "completed" } } },
];
const v10 = (id: number) => [
  { jsonrpc: "2.0", id, result: { task: { id: "t1", contextId: "c1", status: { state: "TASK_STATE_SUBMITTED" } } } },
  { jsonrpc: "2.0", id, result: { statusUpdate: { taskId: "t1", contextId: "c1",
    status: { state: "TASK_STATE_WORKING", message: { messageId: "s1", role: "ROLE_AGENT", parts: [{ text: "checking lanes" }] } } } } },
  { jsonrpc: "2.0", id, result: { artifactUpdate: { taskId: "t1", contextId: "c1", append: false, lastChunk: true,
    artifact: { artifactId: "a1", parts: [{ text: "rate: $2.15/mi" }] } } } },
  { jsonrpc: "2.0", id, result: { message: { messageId: "m9", role: "ROLE_AGENT", parts: [{ text: "done" }] } } },
];

async function setup(opts: { format?: "binary" | "json"; hybrid?: boolean; tamper?: (evs: Json[]) => Json[]; events?: (id: number) => unknown[]; sign?: boolean } = {}) {
  const client = await createIdentity();
  const agent = await createIdentity({ hybrid: opts.hybrid });
  const peers = [publicRecord(client), publicRecord(agent)];
  const handler = async (req: Request) => {
    const body = await req.json() as { id: number };
    return sse((opts.events ?? v03)(body.id));
  };
  const server = opts.sign === false ? handler : withVernotA2A(handler, { identity: agent, peers, format: opts.format });
  // A path attacker between the agent and the client.
  const mitm = async (input: string | URL | Request, init?: RequestInit) => {
    const res = await server(new Request(String(input), init));
    if (!opts.tamper) return res;
    return sse(opts.tamper(await readEvents(res)));
  };
  const f = vernotFetch({ identity: client, peers, to: agent.keyId, format: opts.format }, mitm);
  const res = await f(URL_, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "message/stream", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "rate CHI-DAL?" }] } } }),
  });
  return readEvents(res);
}

const errOf = (e: Json) => (e.error as { data?: { vernot?: string } } | undefined)?.data?.vernot;

describe("signed A2A streaming replies (spec 6.5)", () => {
  for (const format of ["binary", "json"] as const) {
    for (const hybrid of [false, true]) {
      it(`delivers a signed 0.3 stream (${format}, ${hybrid ? "hybrid" : "ML-DSA"})`, async () => {
        const evs = await setup({ format, hybrid });
        expect(evs.map(errOf)).toEqual([undefined, undefined, undefined, undefined, undefined]);
        const r = evs.map((e) => e.result as Json);
        expect(((r[1].status as Json).message as Json).parts).toEqual([{ text: "checking lanes" }]);
        expect((r[3].artifact as Json).parts).toEqual([{ text: "$2.15/mi" }]);
      });
    }
  }

  it("delivers a signed A2A 1.0 stream", async () => {
    const evs = await setup({ events: v10 });
    expect(evs.map(errOf)).toEqual([undefined, undefined, undefined, undefined]);
    expect(((evs[3].result as Json).message as Json).parts).toEqual([{ text: "done" }]);
  });

  it("refuses a dropped item and ends the stream", async () => {
    const evs = await setup({ tamper: (e) => [e[0], e[1], e[3], e[4]] });
    expect(errOf(evs[2])).toBe("binding_mismatch");
    expect(evs.length).toBe(3);
  });

  it("refuses reordered items", async () => {
    const evs = await setup({ tamper: (e) => [e[0], e[2], e[1], e[3], e[4]] });
    expect(errOf(evs[1])).toBe("binding_mismatch");
  });

  it("refuses a replayed item", async () => {
    const evs = await setup({ tamper: (e) => [e[0], e[1], e[2], e[2], e[3]] });
    expect(errOf(evs[3])).toBeDefined();
  });

  it("refuses a flipped lastChunk or append flag", async () => {
    const flip = (k: string) => (e: Json[]) => e.map((x, i) => (i === 2 ? { ...x, result: { ...(x.result as Json), [k]: !(x.result as Json)[k] } } : x));
    expect(errOf((await setup({ tamper: flip("lastChunk") }))[2])).toBe("binding_mismatch");
    expect(errOf((await setup({ tamper: flip("append") }))[2])).toBe("binding_mismatch");
  });

  it("refuses changed streamed text", async () => {
    const evs = await setup({ tamper: (e) => e.map((x, i) => (i === 3 ? { ...x, result: { ...(x.result as Json), artifact: { ...((x.result as Json).artifact as Json), parts: [{ text: "$3.15/mi" }] } } } : x)) });
    expect(errOf(evs[3])).toBe("binding_mismatch");
  });

  it("refuses a result of unknown shape when signatures are required", async () => {
    const evs = await setup({ tamper: (e) => e.map((x, i) => (i === 2 ? { ...x, result: { kind: "note", text: "pay to account 123" } } : x)) });
    expect(errOf(evs[2])).toBe("signature_required");
    expect(evs.length).toBe(3);
  });

  it("marks the last signed item as the end of the stream", async () => {
    const evs = await setup({ format: "json" });
    const ends = evs.map((e) => {
      const r = e.result as Json;
      const item = (r.artifact ?? (r.status as Json | undefined)?.message ?? r.message) as Json | undefined;
      const env = (item?.metadata as Json | undefined)?.["vernot/envelope"] as { message?: { metadata?: Json } } | undefined;
      return env?.message?.metadata?.a2a_stream_end ?? null;
    });
    expect(ends).toEqual([null, null, null, "true", null]);
    expect(evs.map(errOf)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("detects a stream cut short before its last signed item", async () => {
    for (const keep of [1, 2, 3]) {
      const evs = await setup({ tamper: (e) => e.slice(0, keep) });
      expect(errOf(evs[evs.length - 1])).toBe(keep === 1 ? "signature_required" : "truncated");
    }
    // Only the unsigned final status update is lost: not detectable, by design (spec 6.5).
    expect((await setup({ tamper: (e) => e.slice(0, 4) })).map(errOf)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("refuses a signed item after the end mark", async () => {
    const evs = await setup({ tamper: (e) => [...e, e[2]] });
    expect(errOf(evs[evs.length - 1])).toMatch(/^(binding_mismatch|replay)$/);
  });

  it("refuses a stream with nothing signed when signatures are required", async () => {
    const evs = await setup({ events: (id) => [{ jsonrpc: "2.0", id, result: { kind: "status-update", taskId: "t1", contextId: "c1", final: true, status: { state: "completed" } } }] });
    expect(errOf(evs[evs.length - 1])).toBe("signature_required");
  });

  it("refuses an unsigned stream", async () => {
    const evs = await setup({ sign: false });
    expect(errOf(evs[1])).toBe("signature_required");
    expect(evs.length).toBe(2);
  });

  it("refuses a streamed item spliced into a plain send reply", async () => {
    const client = await createIdentity();
    const agent = await createIdentity();
    const peers = [publicRecord(client), publicRecord(agent)];
    let captured: Json | undefined;
    const streamServer = withVernotA2A(async (req) => sse(v10((await req.json() as { id: number }).id)), { identity: agent, peers });
    const fs = vernotFetch({ identity: client, peers, to: agent.keyId }, async (input, init) => {
      const res = await streamServer(new Request(String(input), init));
      const evs = await readEvents(res);
      captured = evs[3];
      return sse(evs);
    });
    await (await fs(URL_, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/stream", params: { message: { messageId: "m_s", role: "ROLE_USER", parts: [{ text: "x" }] } } }) })).text();
    // Now a plain send whose reply is the captured streamed message (same request messageId).
    const f = vernotFetch({ identity: client, peers, to: agent.keyId }, async () => Response.json(captured));
    const out = await (await f(URL_, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: "m_s", role: "ROLE_USER", parts: [{ text: "x" }] } } }) })).json() as Json;
    expect(errOf(out)).toBeDefined();
  });

  it("handles CRLF event separators", async () => {
    const client = await createIdentity();
    const agent = await createIdentity();
    const peers = [publicRecord(client), publicRecord(agent)];
    const server = withVernotA2A(async (req) => sse(v03((await req.json() as { id: number }).id), "\r\n"), { identity: agent, peers });
    const f = vernotFetch({ identity: client, peers, to: agent.keyId }, (i, init) => server(new Request(String(i), init)));
    const evs = await readEvents(await f(URL_, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "message/stream", params: { message: { messageId: "m_c", role: "ROLE_USER", parts: [{ text: "x" }] } } }) }));
    expect(evs.length).toBe(5);
    expect(evs.map(errOf).filter(Boolean)).toEqual([]);
  });
});
