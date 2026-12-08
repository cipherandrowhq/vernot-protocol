import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import {
  jcs, toEnvelope, fromEnvelope, MCP_META_KEY, toolCallMessage, attachToolCall, bindToolCall,
  toolResultMessage, attachToolResult, bindToolResultChecked, CONTENT_MAX_BYTES, BQE_PLACEHOLDER_CONTENT, type VernotEnvelope,
} from "../mcpEnvelope";

async function parties() {
  const client = await generateMLDSA44KeyPair();
  const server = await generateMLDSA44KeyPair();
  const kem = generateBQERecipientKeyPair();
  const rec = (k: typeof client): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
  return { client, server, kem, resolver: new StaticKeyResolver([rec(client), rec(server)]) };
}

describe("jcs", () => {
  it("sorts keys and drops whitespace", () => {
    expect(jcs({ b: 1, a: [true, null, "x"], c: { z: 1.5, y: -0 } })).toBe('{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":1.5}}');
  });
  it("refuses non-finite numbers", () => {
    expect(() => jcs({ a: NaN })).toThrow();
  });
});

describe("envelope", () => {
  it("round-trips and refuses a mismatched key_id hint", async () => {
    const { client, server } = await parties();
    const w = await encodeVernotNQ2(await toolCallMessage("t", {}, "call_0123456789ab"), client.secretKey, client.publicKey, server.keyId);
    const env = toEnvelope(w);
    expect(env).toMatchObject({ vernot: 1, format: "NQ2", key_id: client.keyId });
    expect(fromEnvelope(JSON.parse(JSON.stringify(env)))).toEqual(w);
    expect(() => fromEnvelope({ ...env, key_id: server.keyId })).toThrow(/key_mismatch/);
    expect(() => fromEnvelope({ ...env, format: "BQE" })).toThrow(/format/);
  });
});

describe("signed tools/call over NQ v2", () => {
  async function call() {
    const p = await parties();
    const args = { dot: "694445", country: "US" };
    const m = await toolCallMessage("cr_verify_carrier", args, "call_0123456789ab");
    const w = await encodeVernotNQ2(m, p.client.secretKey, p.client.publicKey, p.server.keyId);
    const params = attachToolCall({ name: "cr_verify_carrier", arguments: args }, w);
    return { ...p, params };
  }
  async function serverVerify(p: Awaited<ReturnType<typeof call>>, params: typeof p.params) {
    const wire = fromEnvelope((params._meta as Record<string, VernotEnvelope>)[MCP_META_KEY]);
    const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.server.keyId] });
    expect(v.verified).toBe(true);
    return await bindToolCall(params, v.msg, v.format as "NQ2");
  }

  it("binds the signed message to the plain params", async () => {
    const p = await call();
    expect(await serverVerify(p, p.params)).toEqual({ ok: true, name: "cr_verify_carrier", arguments: { dot: "694445", country: "US" } });
  });

  it("refuses changed arguments or a changed tool name", async () => {
    const p = await call();
    expect(await serverVerify(p, { ...p.params, arguments: { dot: "1", country: "US" } })).toEqual({ ok: false, reason: "binding_mismatch" });
    expect(await serverVerify(p, { ...p.params, name: "cr_add_partner" })).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("ignores argument key order", async () => {
    const p = await call();
    expect((await serverVerify(p, { ...p.params, arguments: { country: "US", dot: "694445" } })).ok).toBe(true);
  });
});

describe("signed tools/call over BQE", () => {
  it("empties the plain arguments and runs with the decrypted ones", async () => {
    const p = await parties();
    const args = { note: "private" };
    const w = await encodeVernotBQE(await toolCallMessage("t", args, "call_0123456789ab"), p.client.secretKey, p.client.publicKey, p.kem.publicKey);
    const params = attachToolCall({ name: "t", arguments: args }, w);
    expect(params.arguments).toEqual({});
    const wire = fromEnvelope((params._meta as Record<string, VernotEnvelope>)[MCP_META_KEY]);
    const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: p.kem.secretKey });
    expect(await bindToolCall(params, v.msg, "BQE")).toEqual({ ok: true, name: "t", arguments: args });
    expect(await bindToolCall({ ...params, arguments: { note: "x" } }, v.msg, "BQE")).toEqual({ ok: false, reason: "binding_mismatch" });
  });
});

describe("signed tool result", () => {
  it("is tied to the request id and the result bytes", async () => {
    const p = await parties();
    const result = { content: [{ type: "text", text: "score 25" }], structuredContent: { score: 25 } };
    const m = await toolResultMessage(result, "call_0123456789ab", "res_0123456789ab");
    const w = await encodeVernotNQ2(m, p.server.secretKey, p.server.publicKey, p.client.keyId);
    const signed = attachToolResult(result, w);
    const v = await verifyVernot(fromEnvelope((signed._meta as Record<string, VernotEnvelope>)[MCP_META_KEY]), {
      resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.client.keyId],
    });
    expect(v.verified).toBe(true);
    expect((await bindToolResultChecked(signed, v.msg, "call_0123456789ab", "NQ2", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(true);
    expect((await bindToolResultChecked(signed, v.msg, "call_other000000", "NQ2", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
    expect((await bindToolResultChecked({ ...signed, structuredContent: { score: 90 } }, v.msg, "call_0123456789ab", "NQ2", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
  });
});

describe("encrypted tool result (BQE)", () => {
  it("sends only a placeholder in clear and returns the decrypted result", async () => {
    const p = await parties();
    const result = { content: [{ type: "text", text: "score 25" }], structuredContent: { score: 25 } };
    const m = await toolResultMessage(result, "call_0123456789ab", "res_0123456789ab");
    const w = await encodeVernotBQE(m, p.server.secretKey, p.server.publicKey, p.kem.publicKey);
    const sent = attachToolResult(result, w);
    expect(sent.content).toEqual(BQE_PLACEHOLDER_CONTENT);
    expect(sent.structuredContent).toBeUndefined();
    const v = await verifyVernot(fromEnvelope((sent._meta as Record<string, VernotEnvelope>)[MCP_META_KEY]), {
      resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: p.kem.secretKey,
    });
    expect(v.verified).toBe(true);
    expect(await bindToolResultChecked(sent, v.msg, "call_0123456789ab", "BQE", { signer: v, expected: { keyIds: [v.keyId] } })).toEqual({ ok: true, result: { content: result.content, isError: false, structuredContent: { score: 25 } } });
    expect((await bindToolResultChecked({ ...sent, structuredContent: { score: 90 } }, v.msg, "call_0123456789ab", "BQE", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
    expect((await bindToolResultChecked({ ...sent, isError: true }, v.msg, "call_0123456789ab", "BQE", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
  });
});

describe("bodies over 65,535 bytes", () => {
  it("signs a large result by digest and still binds it byte for byte", async () => {
    const p = await parties();
    const big = { content: [{ type: "text", text: "x".repeat(CONTENT_MAX_BYTES + 10) }] };
    const m = await toolResultMessage(big, "call_0123456789ab", "res_0123456789ab");
    expect(JSON.parse(m.content)).toMatchObject({ vernot_digest: "sha256-jcs" });
    const w = await encodeVernotNQ2(m, p.server.secretKey, p.server.publicKey, p.client.keyId);
    const v = await verifyVernot(w, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.client.keyId] });
    expect(v.verified).toBe(true);
    expect((await bindToolResultChecked(big, v.msg, "call_0123456789ab", "NQ2", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(true);
    const changed = { content: [{ type: "text", text: "y" + "x".repeat(CONTENT_MAX_BYTES + 9) }] };
    expect((await bindToolResultChecked(changed, v.msg, "call_0123456789ab", "NQ2", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
  });

  it("signs a large call by digest; the server runs the plain arguments it checked", async () => {
    const p = await parties();
    const args = { blob: "z".repeat(CONTENT_MAX_BYTES) };
    const w = await encodeVernotNQ2(await toolCallMessage("t", args, "call_0123456789ab"), p.client.secretKey, p.client.publicKey, p.server.keyId);
    const params = attachToolCall({ name: "t", arguments: args }, w);
    const v = await verifyVernot(w, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.server.keyId] });
    expect(await bindToolCall(params, v.msg, "NQ2")).toEqual({ ok: true, name: "t", arguments: args });
    expect(await bindToolCall({ ...params, arguments: { blob: "q" } }, v.msg, "NQ2")).toEqual({ ok: false, reason: "binding_mismatch" });
    expect(await bindToolCall({ ...params, name: "u" }, v.msg, "NQ2")).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("refuses to put a large call in BQE", async () => {
    const p = await parties();
    const args = { blob: "z".repeat(CONTENT_MAX_BYTES) };
    const small = await toolCallMessage("t", {}, "call_0123456789ab");
    const w = await encodeVernotBQE(small, p.client.secretKey, p.client.publicKey, p.kem.publicKey);
    expect(() => attachToolCall({ name: "t", arguments: args }, w)).toThrow(/attachment/);
  });
});
