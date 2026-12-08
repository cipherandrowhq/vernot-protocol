/**
 * Fault tests for the MCP wrapper (withVernot). A fake peer stalls, drops replies, sends
 * bad bytes, answers twice or replays an old answer. The wrapper must refuse cleanly: the
 * caller gets a VERNOT error or nothing, never an unverified result, and the transport
 * keeps working for the next call. Mocks only, no network.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { withVernot, VernotMcpTransport, VERNOT_ERROR_CODE, type McpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { MCP_META_KEY } from "../mcpEnvelope";

const T0 = Date.parse("2026-12-04T06:00:00.000Z");
const now = () => T0;
const tick = () => new Promise((r) => setTimeout(r, 20));
/** Every wrapper pair made by setup() in the current test, and the server answers still being signed. */
let live: Array<{ c: VernotMcpTransport; s: VernotMcpTransport; ends: { sent: unknown[] }[]; delivered: unknown[]; pending: Set<Promise<unknown>> }> = [];
beforeEach(() => { live = []; });
/**
 * Lets in-flight work finish: both wrappers' receive queues and any answer being signed, then one
 * quiet 20 ms with nothing new sent. Signing can outlast a fixed pause on a loaded machine.
 */
async function flush() {
  const size = () => live.reduce((n, l) => n + l.delivered.length + l.ends[0].sent.length + l.ends[1].sent.length + l.pending.size, 0);
  const end = Date.now() + 2000;
  for (;;) {
    const before = size();
    await Promise.all(live.flatMap((l) => [(l.c as unknown as { queue: Promise<void> }).queue, (l.s as unknown as { queue: Promise<void> }).queue, ...l.pending]));
    await tick();
    if ((size() === before && live.every((l) => l.pending.size === 0)) || Date.now() > end) return;
  }
}
/** Waits until `done()` holds (signing can take longer than one flush on a loaded machine), up to 2 s. */
async function until(done: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await tick();
}
const clone = <T>(m: T): T => JSON.parse(JSON.stringify(m));

/** One end of an in-memory link. `fault` rewrites (or drops, by returning []) what this end sends. */
function link() {
  type End = McpTransport & { peer?: End; fault?: (m: JsonRpcMessage) => JsonRpcMessage[]; sent: JsonRpcMessage[] };
  const mk = (): End => {
    const e: End = {
      sent: [],
      async start() {}, async close() {},
      async send(m) {
        const out = e.fault ? e.fault(clone(m)) : [clone(m)];
        for (const x of out) { e.sent.push(x); queueMicrotask(() => e.peer!.onmessage?.(clone(x))); }
      },
    };
    return e;
  };
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  return { ct: a, st: b };
}

async function setup(format: "binary" | "json" = "binary") {
  const client = await createIdentity();
  const server = await createIdentity();
  const peers = [publicRecord(client), publicRecord(server)];
  const { ct, st } = link();
  const c = withVernot(ct, { identity: client, peers, to: server.keyId, format, now }) as VernotMcpTransport;
  const s = withVernot(st, { identity: server, peers, format, now }) as VernotMcpTransport;
  const delivered: JsonRpcMessage[] = [];
  const errors: Error[] = [];
  c.onmessage = (m) => { delivered.push(m); };
  c.onerror = (e) => { errors.push(e); };
  const ran: unknown[] = [];
  const pending = new Set<Promise<unknown>>();
  live.push({ c, s, ends: [ct, st], delivered, pending });
  let answer = true;
  s.onmessage = (m) => {
    if (m.method !== "tools/call") return;
    ran.push((m.params as { arguments: unknown }).arguments);
    if (answer) {
      const p = s.send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `ok ${ran.length}` }] } }).catch(() => undefined);
      pending.add(p); void p.finally(() => pending.delete(p));
    }
  };
  const call = (id: number, args: Record<string, unknown> = { lane: "CHI-DAL" }) =>
    c.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "quote", arguments: args } });
  return { c, s, ct, st, delivered, errors, ran, call, client, server, peers, setAnswer: (v: boolean) => { answer = v; } };
}

const ok = (m: JsonRpcMessage) => m.error === undefined && m.result !== undefined;
const refused = (m: JsonRpcMessage, reason?: string) =>
  m.error?.code === VERNOT_ERROR_CODE && (reason === undefined || m.error.message === `vernot: ${reason}`);
const resultEnv = (m: JsonRpcMessage) => ((m.result as { _meta: Record<string, unknown> })._meta)[MCP_META_KEY];
const withResultEnv = (m: JsonRpcMessage, env: unknown): JsonRpcMessage =>
  ({ ...m, result: { ...m.result, _meta: { [MCP_META_KEY]: env } } });
const withCallEnv = (m: JsonRpcMessage, env: unknown): JsonRpcMessage =>
  ({ ...m, params: { ...m.params, _meta: { [MCP_META_KEY]: env } } });

/** Garbage a broken or hostile peer could put where the envelope goes. */
function badEnvelopes(real: Record<string, unknown>): [string, unknown][] {
  const wire = String(real.wire ?? "");
  return [
    ["null", null],
    ["a number", 42],
    ["a string", "not an envelope"],
    ["an array", [1, 2, 3]],
    ["an empty object", {}],
    ["random bytes", { ...real, wire: Buffer.from(crypto.getRandomValues(new Uint8Array(400))).toString("base64url") }],
    ["truncated wire", { ...real, wire: wire.slice(0, Math.floor(wire.length / 2)) }],
    ["one flipped byte", { ...real, wire: flipLast(wire) }],
    ["non-base64 wire", { ...real, wire: "%%%%not*base64%%%%" }],
    ["empty wire", { ...real, wire: "" }],
    ["wrong key_id hint", { ...real, key_id: "k_" + "0".repeat(32) }],
    ["unknown version", { ...real, vernot: 2 }],
  ];
}
function flipLast(b64: string): string {
  const bytes = Buffer.from(b64, "base64url");
  bytes[bytes.length - 5] ^= 0x01;
  return bytes.toString("base64url");
}

describe("MCP wrapper faults: stalls and drops", () => {
  it("a stalled server leaves the caller waiting without errors, and the next call still works", async () => {
    const t = await setup();
    t.setAnswer(false);
    await t.call(1);
    await flush();
    expect(t.ran).toHaveLength(1);
    expect(t.delivered).toHaveLength(0); // timing out is the MCP client's job, not the wrapper's
    t.setAnswer(true);
    await t.call(2);
    await flush();
    expect(t.delivered).toHaveLength(1);
    expect(t.delivered[0].id).toBe(2);
    expect(ok(t.delivered[0])).toBe(true);
    expect(t.errors).toHaveLength(0);
  });

  it("a reply lost in transit is not invented, and later calls are unaffected", async () => {
    const t = await setup();
    let dropNext = true;
    t.st.fault = (m) => (dropNext && m.id === 1 ? (dropNext = false, []) : [m]);
    await t.call(1);
    await t.call(2);
    await flush();
    expect(t.ran).toHaveLength(2);
    expect(t.delivered.map((m) => m.id)).toEqual([2]);
    expect(ok(t.delivered[0])).toBe(true);
  });

  it("frees a call the client cancelled, and drops the late answer instead of passing it through", async () => {
    const t = await setup();
    let held: JsonRpcMessage | undefined;
    t.st.fault = (m) => (m.id === 1 ? (held = m, []) : [m]);
    await t.call(1);
    await flush();
    // What the MCP SDK sends when its request timeout fires.
    await t.c.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1, reason: "timeout" } });
    expect(pending(t.c)).toBe(0);
    t.ct.onmessage!(held!); // the server's answer finally arrives
    await flush();
    expect(t.delivered).toHaveLength(0);
    expect(t.errors.map((e) => e.message)).toEqual(["vernot: dropped a reply to a call that was already settled or cancelled (id 1)"]);
  });

  it("a send that fails underneath does not leave the call pending", async () => {
    const t = await setup();
    t.ct.send = async () => { throw new Error("socket closed"); };
    await expect(t.call(1)).rejects.toThrow("socket closed");
    expect(pending(t.c)).toBe(0);
  });
});

describe("MCP wrapper faults: bad bytes", () => {
  it("refuses every malformed result envelope and never hands over the result", async () => {
    const t = await setup();
    const real = await (async () => {
      const r = await setup();
      await r.call(1); await flush();
      return resultEnv(r.delivered[0]) as Record<string, unknown>;
    })();
    const cases = badEnvelopes(real);
    let next = 100;
    for (const [label, env] of cases) {
      const id = next++;
      t.st.fault = (m) => (m.id === id ? [withResultEnv(m, env)] : [m]);
      await t.call(id);
      await flush();
      const got = t.delivered.find((m) => m.id === id);
      expect(got, label).toBeDefined();
      expect(refused(got!), `${label}: ${JSON.stringify(got)}`).toBe(true);
    }
    expect(t.delivered).toHaveLength(cases.length);
    expect(t.errors).toHaveLength(0);
  });

  it("refuses every malformed call envelope with an answer, and the tool never runs", async () => {
    const t = await setup();
    const real = await (async () => {
      const r = await setup();
      let env: unknown;
      r.ct.fault = (m) => { env = (m.params as { _meta: Record<string, unknown> })._meta[MCP_META_KEY]; return [m]; };
      await r.call(1); await flush();
      return env as Record<string, unknown>;
    })();
    const cases = badEnvelopes(real);
    let next = 200;
    for (const [label, env] of cases) {
      const id = next++;
      t.ct.fault = (m) => (m.id === id ? [withCallEnv(m, env)] : [m]);
      await t.call(id);
      await flush();
      const got = t.delivered.find((m) => m.id === id);
      expect(got, label).toBeDefined();
      expect(refused(got!), `${label}: ${JSON.stringify(got)}`).toBe(true);
    }
    expect(t.ran).toHaveLength(0);
  });

  it("refuses a result that is not an object, and keeps working", async () => {
    const t = await setup();
    t.st.fault = (m) => (m.id === 1 ? [{ jsonrpc: "2.0", id: 1, result: "surprise" as unknown as Record<string, unknown> }] : [m]);
    await t.call(1);
    await t.call(2);
    await until(() => [1, 2].every((id) => t.delivered.some((m) => m.id === id)));
    expect(refused(t.delivered.find((m) => m.id === 1)!, "signature_required")).toBe(true);
    expect(ok(t.delivered.find((m) => m.id === 2)!)).toBe(true);
  });

  it("passes a protocol error through as an error, never as a result", async () => {
    const t = await setup();
    t.st.fault = (m) => (m.id === 1 ? [{ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "boom" } }] : [m]);
    await t.call(1);
    await flush();
    expect(t.delivered[0]).toMatchObject({ id: 1, error: { code: -32603 } });
    expect(t.delivered[0].result).toBeUndefined();
  });
});

describe("MCP wrapper faults: double answers and replays", () => {
  it("delivers the first good answer once and drops a second answer for the same call", async () => {
    const t = await setup();
    t.st.fault = (m) => (m.id === 1
      ? [m, { ...m, result: { content: [{ type: "text", text: "rate changed to $9.99" }] } }]
      : [m]);
    await t.call(1);
    await flush();
    expect(t.delivered).toHaveLength(1);
    expect(ok(t.delivered[0])).toBe(true);
    expect(JSON.stringify(t.delivered[0])).not.toContain("9.99");
    expect(t.errors).toHaveLength(1);
  });

  it("an exact duplicate of a good answer is also dropped", async () => {
    const t = await setup();
    t.st.fault = (m) => (m.id === 1 ? [m, m] : [m]);
    await t.call(1);
    await flush();
    expect(t.delivered).toHaveLength(1);
  });

  it("a tampered first answer is refused, and a later good one for the same call is dropped", async () => {
    const t = await setup();
    t.st.fault = (m) => {
      if (m.id !== 1) return [m];
      const forged = clone(m);
      (forged.result as { content: { text: string }[] }).content[0].text = "rate changed to $9.99";
      return [forged, m];
    };
    await t.call(1);
    await flush();
    expect(t.delivered).toHaveLength(1);
    expect(refused(t.delivered[0], "binding_mismatch")).toBe(true);
  });

  it("refuses a valid signed answer replayed onto a different call", async () => {
    const t = await setup();
    let first: JsonRpcMessage | undefined;
    t.st.fault = (m) => {
      if (m.id === 1) { first = m; return [m]; }
      if (m.id === 2) return [{ ...clone(first!), id: 2 }];
      return [m];
    };
    await t.call(1);
    await t.call(2);
    await flush();
    expect(ok(t.delivered.find((m) => m.id === 1)!)).toBe(true);
    const second = t.delivered.find((m) => m.id === 2)!;
    expect(refused(second)).toBe(true);
    expect(t.ran).toHaveLength(2);
  });

  it("refuses a replayed tool call, so the tool runs once", async () => {
    const t = await setup();
    t.ct.fault = (m) => (m.method === "tools/call" ? [m, { ...m, id: 99 }] : [m]);
    await t.call(1);
    await flush();
    expect(t.ran).toHaveLength(1);
    const replay = t.delivered.find((m) => m.id === 99);
    // The client never sent id 99, so the server's refusal is passed on as-is.
    expect(replay?.error?.code).toBe(VERNOT_ERROR_CODE);
  });

  it("works the same in the readable JSON format", async () => {
    const t = await setup("json");
    t.st.fault = (m) => (m.id === 1 ? [m, { ...m, result: { content: [{ type: "text", text: "x" }] } }] : [m]);
    await t.call(1);
    await flush();
    expect(t.delivered).toHaveLength(1);
    expect(ok(t.delivered[0])).toBe(true);
  });
});

function pending(c: VernotMcpTransport): number {
  return (c as unknown as { outgoing: Map<unknown, unknown> }).outgoing.size;
}
