/**
 * Signed `vernot.*` members of an MCP tools/call `_meta` (spec 6.4, "Signed _meta").
 * A capability or session id in `_meta["vernot.cap"]` must not be changed, dropped, added or
 * moved onto another call without breaking the call's signature. Calls with no `vernot.*`
 * member sign exactly what they signed before.
 */
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { VernotMcpTransport, VERNOT_ERROR_CODE, type JsonRpcMessage, type McpTransport } from "../wrap/mcp";
import { MCP_META_KEY, jcs, fromEnvelope, toolCallMessage, attachToolCall, bindToolCall, signedMcpMeta } from "../mcpEnvelope";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";

const T0 = Date.parse("2026-12-04T06:00:00.000Z");
const now = () => T0;
const clone = <T>(m: T): T => JSON.parse(JSON.stringify(m));

/** A client wrapper and a server wrapper joined by hand, so a test can change the call in between. */
async function pair() {
  const client = await createIdentity();
  const server = await createIdentity();
  const peers = [publicRecord(client), publicRecord(server)];
  const sent: JsonRpcMessage[] = [];
  const replies: JsonRpcMessage[] = [];
  const cInner: McpTransport = { start: async () => {}, close: async () => {}, send: async (m) => { sent.push(clone(m)); } };
  const sInner: McpTransport = { start: async () => {}, close: async () => {}, send: async (m) => { replies.push(clone(m)); } };
  const c = new VernotMcpTransport(cInner, { identity: client, peers, to: server.keyId, now });
  const s = new VernotMcpTransport(sInner, { identity: server, peers, now });
  const ran: JsonRpcMessage[] = [];
  s.onmessage = (m) => { ran.push(clone(m)); };
  s.onerror = () => {};
  /** Delivers a (possibly changed) signed call to the server and waits for it to be handled. */
  const deliver = async (m: JsonRpcMessage) => {
    sInner.onmessage!(clone(m));
    await (s as unknown as { queue: Promise<void> }).queue;
  };
  return { c, s, sent, replies, ran, deliver, client, server };
}

const call = (id: number, meta?: Record<string, unknown>): JsonRpcMessage => ({
  jsonrpc: "2.0", id, method: "tools/call",
  params: { name: "pay", arguments: { amount: 100 }, ...(meta ? { _meta: meta } : {}) },
});
const capOf = (session: string) => ({ vernot: 1, format: "NQ2", key_id: "k", wire: `cap-for-${session}` });
const refusal = (r: JsonRpcMessage[]) => (r[0]?.error?.data as { vernot?: string } | undefined)?.vernot;

describe("MCP wrapper: signed vernot.* _meta", () => {
  it("a changed vernot.cap no longer verifies", async () => {
    const p = await pair();
    await p.c.send(call(1, { "vernot.cap": capOf("s1"), "vernot.session": "s1" }));
    const m = p.sent[0];
    (m.params!._meta as Record<string, unknown>)["vernot.cap"] = capOf("s2");
    await p.deliver(m);
    expect(p.ran).toHaveLength(0);
    expect(p.replies[0].error?.code).toBe(VERNOT_ERROR_CODE);
    expect(refusal(p.replies)).toBe("binding_mismatch");
  });

  it("a capability lifted onto another session's call does not verify", async () => {
    const p = await pair();
    await p.c.send(call(1, { "vernot.cap": capOf("s1"), "vernot.session": "s1" }));
    await p.c.send(call(2, { "vernot.cap": capOf("s2"), "vernot.session": "s2" }));
    const [a, b] = p.sent;
    // Swap the capabilities between the two signed calls.
    const metaA = a.params!._meta as Record<string, unknown>, metaB = b.params!._meta as Record<string, unknown>;
    [metaA["vernot.cap"], metaB["vernot.cap"]] = [metaB["vernot.cap"], metaA["vernot.cap"]];
    await p.deliver(a);
    await p.deliver(b);
    expect(p.ran).toHaveLength(0);
    expect(p.replies.map((r) => (r.error?.data as { vernot?: string }).vernot)).toEqual(["binding_mismatch", "binding_mismatch"]);
  });

  it("a dropped or an added vernot.* member does not verify", async () => {
    const p = await pair();
    await p.c.send(call(1, { "vernot.cap": capOf("s1") }));
    await p.c.send(call(2));
    const [a, b] = p.sent;
    delete (a.params!._meta as Record<string, unknown>)["vernot.cap"];
    (b.params!._meta as Record<string, unknown>)["vernot.cap"] = capOf("s1");
    await p.deliver(a);
    await p.deliver(b);
    expect(p.ran).toHaveLength(0);
    expect(p.replies.map((r) => (r.error?.data as { vernot?: string }).vernot)).toEqual(["binding_mismatch", "binding_mismatch"]);
  });

  it("an intact call verifies and the tool sees the signed vernot.* members", async () => {
    const p = await pair();
    await p.c.send(call(1, { "vernot.cap": capOf("s1"), "vernot.session": "s1", progressToken: 7 }));
    // Members outside vernot.* stay unsigned and may change on the way.
    (p.sent[0].params!._meta as Record<string, unknown>).progressToken = 8;
    await p.deliver(p.sent[0]);
    expect(p.replies).toHaveLength(0);
    expect(p.ran).toHaveLength(1);
    const meta = p.ran[0].params!._meta as Record<string, unknown>;
    expect(meta["vernot.cap"]).toEqual(capOf("s1"));
    expect(meta["vernot.session"]).toBe("s1");
    expect(meta.progressToken).toBe(8);
  });

  it("a call with no vernot.* member signs exactly {name, arguments}, as before", async () => {
    const p = await pair();
    await p.c.send(call(1, { progressToken: 3 }));
    await p.c.send(call(2));
    for (const m of p.sent) {
      const wire = fromEnvelope((m.params!._meta as Record<string, unknown>)[MCP_META_KEY]);
      const v = await verifyVernot(wire, { resolver: new StaticKeyResolver([publicRecord(p.client), publicRecord(p.server)]), mode: "live", replayGuard: new ReplayGuard({ now }), recipientKeyIds: [p.server.keyId], now });
      expect(v.rejectReason ?? v.verified).toBe(true);
      const msg = v.msg;
      expect(msg.content).toBe(jcs({ name: "pay", arguments: { amount: 100 } }));
      expect(msg.metadata).toEqual({});
      await p.deliver(m);
    }
    expect(p.replies).toHaveLength(0);
    expect(p.ran).toHaveLength(2);
  });

  it("an unsigned call passed through (requireSigned: false) has its vernot.* members removed", async () => {
    const server = await createIdentity();
    const out: JsonRpcMessage[] = [];
    const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async () => {} };
    const s = new VernotMcpTransport(inner, { identity: server, peers: [publicRecord(server)], requireSigned: false, now });
    s.onmessage = (m) => { out.push(m); };
    inner.onmessage!(call(1, { "vernot.cap": capOf("s1"), progressToken: 1 }));
    await (s as unknown as { queue: Promise<void> }).queue;
    expect(out[0].params!._meta).toEqual({ progressToken: 1 });
  });
});

describe("bindToolCall: signed vernot.* _meta", () => {
  async function parties() {
    const client = await generateMLDSA44KeyPair();
    const server = await generateMLDSA44KeyPair();
    const rec = (k: typeof client): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
    return { client, server, resolver: new StaticKeyResolver([rec(client), rec(server)]) };
  }

  it("returns the verified members as `meta`, and leaves it out when there are none", async () => {
    const p = await parties();
    const meta = { "vernot.session": "s1" };
    const w = await encodeVernotNQ2(await toolCallMessage("t", { a: 1 }, "call_0123456789ab", undefined, meta), p.client.secretKey, p.client.publicKey, p.server.keyId);
    const params = attachToolCall({ name: "t", arguments: { a: 1 }, _meta: meta }, w);
    const v = await verifyVernot(w, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.server.keyId] });
    expect(await bindToolCall(params, v.msg, "NQ2")).toEqual({ ok: true, name: "t", arguments: { a: 1 }, meta });
    const w2 = await encodeVernotNQ2(await toolCallMessage("t", { a: 1 }, "call_0123456789ac"), p.client.secretKey, p.client.publicKey, p.server.keyId);
    const v2 = await verifyVernot(w2, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.server.keyId] });
    expect(await bindToolCall(attachToolCall({ name: "t", arguments: { a: 1 } }, w2), v2.msg, "NQ2")).toEqual({ ok: true, name: "t", arguments: { a: 1 } });
  });

  it("BQE: the vernot.* members travel only encrypted, and a plain one is refused", async () => {
    const p = await parties();
    const kem = generateBQERecipientKeyPair();
    const meta = { "vernot.cap": capOf("s1"), "vernot.session": "s1" };
    const w = await encodeVernotBQE(await toolCallMessage("t", { a: 1 }, "call_0123456789ad", undefined, meta), p.client.secretKey, p.client.publicKey, kem.publicKey);
    const params = attachToolCall({ name: "t", arguments: { a: 1 }, _meta: { ...meta, progressToken: 4 } }, w);
    // No cleartext cap or session beside the encrypted body; other members stay.
    expect(Object.keys(params._meta!).sort()).toEqual(["progressToken", MCP_META_KEY]);
    expect(params.arguments).toEqual({});
    expect(JSON.stringify(params)).not.toContain("cap-for-s1");
    const v = await verifyVernot(w, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey });
    expect(v.verified).toBe(true);
    // The decrypted signed members come back as `meta`.
    expect(await bindToolCall(params, v.msg, "BQE")).toEqual({ ok: true, name: "t", arguments: { a: 1 }, meta });
    // A plain vernot.* member is refused, whether it equals the signed one or not.
    for (const extra of [{ "vernot.session": "s1" }, { "vernot.session": "s2" }, { "vernot.cap": capOf("s2") }]) {
      expect(await bindToolCall({ ...params, _meta: { ...params._meta, ...extra } }, v.msg, "BQE")).toEqual({ ok: false, reason: "binding_mismatch" });
    }
  });

  it("BQE: a call signed with no vernot.* member binds with none, and refuses one added in plain", async () => {
    const p = await parties();
    const kem = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(await toolCallMessage("t", { a: 1 }, "call_0123456789af"), p.client.secretKey, p.client.publicKey, kem.publicKey);
    const params = attachToolCall({ name: "t", arguments: { a: 1 } }, w);
    const v = await verifyVernot(w, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey });
    expect(await bindToolCall(params, v.msg, "BQE")).toEqual({ ok: true, name: "t", arguments: { a: 1 } });
    expect(await bindToolCall({ ...params, _meta: { ...params._meta, "vernot.cap": capOf("s1") } }, v.msg, "BQE")).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("refuses a signed _meta that is empty, or holds a member outside vernot.*", async () => {
    const p = await parties();
    for (const body of [{ name: "t", arguments: {}, _meta: {} }, { name: "t", arguments: {}, _meta: { x: 1 } }, { name: "t", arguments: {}, extra: 1 }]) {
      const msg = { ...(await toolCallMessage("t", {}, "call_0123456789ae")), content: jcs(body) };
      expect(await bindToolCall({ name: "t", arguments: {}, _meta: body._meta as Record<string, unknown> }, msg, "NQ2")).toEqual({ ok: false, reason: "invalid_message" });
    }
    void p;
  });

  it("signedMcpMeta picks the vernot.* members only, and never the envelope", () => {
    expect(signedMcpMeta({ [MCP_META_KEY]: {}, "vernot.cap": 1, progressToken: 2, "vernotx": 3 })).toEqual({ "vernot.cap": 1 });
    expect(signedMcpMeta({ progressToken: 2 })).toBeUndefined();
    expect(signedMcpMeta(undefined)).toBeUndefined();
  });
});

describe("signed vernot.* _meta: review fixes", () => {
  it("toolCallMessage refuses a signed member that is not I-JSON", async () => {
    const bad: unknown[] = [undefined, () => 1, 2 ** 53, Number.NaN, Infinity, { n: 2 ** 60 }, "\uD800", new Date(0)];
    for (const v of bad) {
      await expect(toolCallMessage("t", {}, "call_0123456789b0", undefined, { "vernot.cap": v })).rejects.toThrow(/I-JSON/);
    }
    // Members outside vernot.* are not signed, so they are not checked here.
    await expect(toolCallMessage("t", {}, "call_0123456789b1", undefined, { progressToken: undefined, x: () => 1 })).resolves.toBeTruthy();
  });

  it("a _meta that is not an object is refused, never coerced", async () => {
    for (const meta of ["vernot.cap", ["vernot.cap"], 7]) {
      await expect(toolCallMessage("t", {}, "call_0123456789b2", undefined, meta as never)).rejects.toThrow(/plain JSON object/);
      const msg = await toolCallMessage("t", {}, "call_0123456789b3");
      expect(await bindToolCall({ name: "t", arguments: {}, _meta: meta as never }, msg, "NQ2")).toEqual({ ok: false, reason: "invalid_message" });
      expect(() => attachToolCall({ name: "t", arguments: {}, _meta: meta as never }, new Uint8Array(0))).toThrow(/plain JSON object/);
    }
  });

  it("the wrapper refuses a tools/call whose _meta is a string or an array", async () => {
    for (const requireSigned of [true, false]) {
      const server = await createIdentity();
      const out: JsonRpcMessage[] = [];
      const replies: JsonRpcMessage[] = [];
      const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async (m) => { replies.push(m); } };
      const s = new VernotMcpTransport(inner, { identity: server, peers: [publicRecord(server)], requireSigned, now });
      s.onmessage = (m) => { out.push(m); };
      inner.onmessage!({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pay", arguments: {}, _meta: "vernot.cap" } });
      inner.onmessage!({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pay", arguments: {}, _meta: ["vernot.cap"] } });
      await (s as unknown as { queue: Promise<void> }).queue;
      expect(out).toHaveLength(0);
      expect(replies.map((r) => (r.error?.data as { vernot?: string }).vernot)).toEqual(["invalid_message", "invalid_message"]);
    }
  });

  it("the client wrapper refuses to sign a call whose vernot.* member is not I-JSON", async () => {
    const p = await pair();
    await expect(p.c.send(call(1, { "vernot.cap": 2 ** 53 + 2 }))).rejects.toThrow(/I-JSON/);
    expect(p.sent).toHaveLength(0);
  });
});
