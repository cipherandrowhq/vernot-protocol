/** Signed MCP resources/read (spec 6.4, "Resource reads") through withVernot. In-memory, no network. */
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { withVernot, VERNOT_ERROR_CODE, type McpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { MCP_META_KEY, CONTENT_MAX_BYTES, resourceReadMessage, bindResourceRead } from "../mcpEnvelope";

const now = () => Date.parse("2026-12-06T10:30:00.000Z");
const clone = <T>(m: T): T => JSON.parse(JSON.stringify(m));

function link() {
  type End = McpTransport & { peer?: End; fault?: (m: JsonRpcMessage) => JsonRpcMessage };
  const mk = (): End => {
    const e: End = {
      async start() {}, async close() {},
      async send(m) { const x = e.fault ? e.fault(clone(m)) : clone(m); queueMicrotask(() => e.peer!.onmessage?.(x)); },
    };
    return e;
  };
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  return { ct: a, st: b };
}

const DOC = "file:///rates/chi-dal.json";

async function setup(opts: { format?: "binary" | "json"; text?: string; serverFault?: (m: JsonRpcMessage) => JsonRpcMessage; clientFault?: (m: JsonRpcMessage) => JsonRpcMessage; signServer?: boolean; signClient?: boolean } = {}) {
  const client = await createIdentity();
  const server = await createIdentity();
  const peers = [publicRecord(client), publicRecord(server)];
  const { ct, st } = link();
  ct.fault = opts.clientFault;
  st.fault = opts.serverFault;
  const c: McpTransport = opts.signClient === false ? ct : withVernot(ct, { identity: client, peers, to: server.keyId, format: opts.format, now });
  const s: McpTransport = opts.signServer === false ? st : withVernot(st, { identity: server, peers, format: opts.format, now });
  const reads: string[] = [];
  s.onmessage = (m) => {
    if (m.method !== "resources/read") return;
    const uri = (m.params as { uri: string }).uri;
    reads.push(uri);
    void s.send({ jsonrpc: "2.0", id: m.id, result: { contents: [{ uri, mimeType: "application/json", text: opts.text ?? '{"rate":2.15}' }] } });
  };
  const got = new Promise<JsonRpcMessage>((resolve) => { c.onmessage = resolve; });
  await c.send({ jsonrpc: "2.0", id: 9, method: "resources/read", params: { uri: DOC } });
  return { reply: await got, reads };
}

const text = (m: JsonRpcMessage) => ((m.result as { contents: { text: string }[] }).contents[0].text);

describe("signed resources/read", () => {
  for (const format of ["binary", "json"] as const) {
    it(`delivers a signed read and its signed contents (${format})`, async () => {
      const { reply, reads } = await setup({ format });
      expect(reply.error).toBeUndefined();
      expect(text(reply)).toBe('{"rate":2.15}');
      expect((reply.result as { _meta: Record<string, unknown> })._meta[MCP_META_KEY]).toBeDefined();
      expect(reads).toEqual([DOC]);
    });
  }

  it("signs large contents by digest", async () => {
    const big = "x".repeat(CONTENT_MAX_BYTES + 10);
    const { reply } = await setup({ text: big });
    expect(reply.error).toBeUndefined();
    expect(text(reply)).toBe(big);
  });

  it("refuses contents changed on the way back", async () => {
    const { reply } = await setup({
      serverFault: (m) => (m.result ? { ...m, result: { ...m.result, contents: [{ uri: DOC, text: '{"rate":9.99}' }] } } : m),
    });
    expect(reply.error).toMatchObject({ code: VERNOT_ERROR_CODE, message: "vernot: binding_mismatch" });
  });

  it("refuses an unsigned answer", async () => {
    const { reply } = await setup({ signServer: false });
    expect(reply.error?.message).toBe("vernot: signature_required");
  });

  it("the server refuses an unsigned read, and a read whose URI was swapped", async () => {
    const unsigned = await setup({ signClient: false });
    expect(unsigned.reply.error?.message).toBe("vernot: signature_required");
    expect(unsigned.reads).toEqual([]);
    const swapped = await setup({
      clientFault: (m) => (m.method === "resources/read" ? { ...m, params: { ...m.params, uri: "file:///secrets.json" } } : m),
    });
    expect(swapped.reply.error?.message).toBe("vernot: binding_mismatch");
    expect(swapped.reads).toEqual([]);
  });

  it("a signed tool call cannot pass as a resource read, nor the reverse", async () => {
    const read = await resourceReadMessage(DOC, "read_1");
    expect(bindResourceRead({ uri: DOC }, { ...read, metadata: {} }, "NQ2")).toMatchObject({ ok: false, reason: "binding_mismatch" });
    expect(bindResourceRead({ uri: DOC }, { ...read, content: '{"arguments":{},"name":"x"}' }, "NQ2")).toMatchObject({ ok: false, reason: "invalid_message" });
    expect(bindResourceRead({ uri: DOC }, read, "BQE")).toMatchObject({ ok: false, reason: "invalid_message" });
  });
});

describe("key document", () => {
  it("the server still serves vernot://keys/public to an unsigned reader", async () => {
    const server = await createIdentity();
    const { ct, st } = link();
    const s = withVernot(st, { identity: server, peers: [publicRecord(server)], now });
    s.onmessage = (m) => { if (m.method === "resources/read") void s.send({ jsonrpc: "2.0", id: m.id, result: { contents: [{ uri: "vernot://keys/public", text: "{}" }] } }); };
    const got = new Promise<JsonRpcMessage>((resolve) => { ct.onmessage = resolve; });
    await ct.send({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "vernot://keys/public" } });
    expect((await got).error).toBeUndefined();
  });
});
