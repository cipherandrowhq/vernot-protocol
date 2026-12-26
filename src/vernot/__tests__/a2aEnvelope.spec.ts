import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { b64url, CONTENT_MAX_BYTES, jcs } from "../mcpEnvelope";
import {
  A2A_META_KEY, VERNOT_SIGN_EXT, VERNOT_KEYS_EXT, LEGACY_SIGN_EXT, LEGACY_KEYS_EXT, SIGN_EXT_HEADER, BQE_PLACEHOLDER_PARTS,
  a2aMessageToVernot, attachA2AMessage, a2aEnvelopeWire, bindA2AMessage,
  a2aArtifactToVernot, attachA2AArtifact, bindA2AArtifact,
  parseExtensionsHeader, wantsVernotSigning, vernotAgentExtensions, readAgentCardKeys, checkParts,
  type A2AMessage, type A2AArtifact,
} from "../a2aEnvelope";

async function parties() {
  const client = await generateMLDSA44KeyPair();
  const agent = await generateMLDSA44KeyPair();
  const kem = generateBQERecipientKeyPair();
  const rec = (k: typeof client): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
  return { client, agent, kem, resolver: new StaticKeyResolver([rec(client), rec(agent)]) };
}

const request = (): A2AMessage => ({
  messageId: "msg_7c1f0a2b9e3d4c5a",
  role: "ROLE_USER",
  contextId: "ctx-1",
  taskId: "task-1",
  parts: [
    { text: "Book the 9am slot" },
    { data: { slot: "09:00", tz: "America/Chicago" }, mediaType: "application/json" },
  ],
});

type P = Awaited<ReturnType<typeof parties>>;

async function signRequest(p: P, m = request()) {
  const v = await a2aMessageToVernot(m);
  const w = await encodeVernotNQ2(v, p.client.secretKey, p.client.publicKey, p.agent.keyId);
  return attachA2AMessage(m, w);
}

async function agentReceives(p: P, sent: A2AMessage, guard = new ReplayGuard()) {
  const wire = a2aEnvelopeWire(sent);
  if (!wire) throw new Error("unsigned");
  const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: guard, recipientKeyIds: [p.agent.keyId], recipientSecretKey: p.kem.secretKey });
  return { v, bind: v.verified ? await bindA2AMessage(sent, v.msg, v.format!) : null };
}

describe("A2A message over NQ v2", () => {
  it("puts the envelope in metadata, lists the extension, and binds", async () => {
    const p = await parties();
    const sent = await signRequest(p);
    expect(sent.metadata?.[A2A_META_KEY]).toMatchObject({ vernot: 1, format: "NQ2", key_id: p.client.keyId });
    expect(sent.extensions).toEqual([VERNOT_SIGN_EXT]);
    // Survives a JSON round trip, as on the wire.
    const { v, bind } = await agentReceives(p, JSON.parse(JSON.stringify(sent)));
    expect(v.verified).toBe(true);
    expect(v.msg.type).toBe("task_request");
    expect(v.msg.id).toBe("msg_7c1f0a2b9e3d4c5a");
    expect(bind).toEqual({ ok: true, type: "task_request", parts: request().parts });
  });

  it("refuses changed parts, ids, role or task", async () => {
    const p = await parties();
    const sent = await signRequest(p);
    const wire = a2aEnvelopeWire(sent)!;
    const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.agent.keyId] });
    expect(v.verified).toBe(true);
    const mm = { ok: false, reason: "binding_mismatch" };
    expect(await bindA2AMessage({ ...sent, parts: [{ text: "Book the 5pm slot" }, sent.parts[1]] }, v.msg, "NQ2")).toEqual(mm);
    expect(await bindA2AMessage({ ...sent, messageId: "msg_other" }, v.msg, "NQ2")).toEqual(mm);
    expect(await bindA2AMessage({ ...sent, role: "ROLE_AGENT" }, v.msg, "NQ2")).toEqual(mm);
    expect(await bindA2AMessage({ ...sent, taskId: "task-2" }, v.msg, "NQ2")).toEqual(mm);
    expect(await bindA2AMessage({ ...sent, contextId: undefined }, v.msg, "NQ2")).toEqual(mm);
    expect(await bindA2AMessage({ ...sent, referenceTaskIds: ["task-0"] }, v.msg, "NQ2")).toEqual(mm);
  });

  it("ignores key order inside parts and other metadata members", async () => {
    const p = await parties();
    const sent = await signRequest(p);
    const reordered: A2AMessage = {
      ...sent,
      parts: [sent.parts[0], { mediaType: "application/json", data: { tz: "America/Chicago", slot: "09:00" } }],
      metadata: { ...sent.metadata, trace: "abc" },
    };
    expect((await agentReceives(p, reordered)).bind?.ok).toBe(true);
  });

  it("rejects a replayed message and a wrong recipient", async () => {
    const p = await parties();
    const sent = await signRequest(p);
    const guard = new ReplayGuard();
    expect((await agentReceives(p, sent, guard)).v.verified).toBe(true);
    expect((await agentReceives(p, sent, guard)).v.rejectReason).toBe("replay");
    const other = await generateMLDSA44KeyPair();
    const v = await verifyVernot(a2aEnvelopeWire(sent)!, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [other.keyId] });
    expect(v.rejectReason).toBe("recipient_mismatch");
  });

  it("binds a reply to the request id", async () => {
    const p = await parties();
    const reply: A2AMessage = { messageId: "msg_reply_000000001", role: "ROLE_AGENT", contextId: "ctx-1", taskId: "task-1", parts: [{ text: "Booked" }] };
    const w = await encodeVernotNQ2(await a2aMessageToVernot(reply, { inReplyTo: "msg_7c1f0a2b9e3d4c5a" }), p.agent.secretKey, p.agent.publicKey, p.client.keyId);
    const signed = attachA2AMessage(reply, w);
    const v = await verifyVernot(a2aEnvelopeWire(signed)!, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.client.keyId] });
    expect(v.msg.type).toBe("agent_message");
    const from = { signer: v, expected: { keyIds: [p.agent.keyId] } };
    expect((await bindA2AMessage(signed, v.msg, "NQ2", { inReplyTo: "msg_7c1f0a2b9e3d4c5a", ...from })).ok).toBe(true);
    expect(await bindA2AMessage(signed, v.msg, "NQ2", { inReplyTo: "msg_someone_else", ...from })).toEqual({ ok: false, reason: "binding_mismatch" });
    expect(await bindA2AMessage(signed, v.msg, "NQ2", { inReplyTo: "msg_7c1f0a2b9e3d4c5a" })).toEqual({ ok: false, reason: "wrong_signer" });
    expect(await bindA2AMessage(signed, v.msg, "NQ2")).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("signs large parts by digest and binds them byte for byte", async () => {
    const p = await parties();
    const m: A2AMessage = { messageId: "msg_big_000000000001", role: "ROLE_USER", parts: [{ text: "x".repeat(CONTENT_MAX_BYTES + 5) }] };
    const vm = await a2aMessageToVernot(m);
    expect(JSON.parse(vm.content)).toMatchObject({ vernot_digest: "sha256-jcs" });
    const sent = attachA2AMessage(m, await encodeVernotNQ2(vm, p.client.secretKey, p.client.publicKey, p.agent.keyId));
    expect((await agentReceives(p, sent)).bind?.ok).toBe(true);
    const changed = { ...sent, parts: [{ text: "y" + "x".repeat(CONTENT_MAX_BYTES + 4) }] };
    expect((await agentReceives(p, changed)).bind).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("signs an A2A 0.3 role as its 1.0 name", async () => {
    const ts = "2026-12-08T00:00:00.000Z";
    const a = await a2aMessageToVernot({ ...request(), role: "user" as never }, { timestamp: ts });
    const b = await a2aMessageToVernot({ ...request(), role: "ROLE_USER" }, { timestamp: ts });
    expect(a).toEqual(b);
    expect(a.metadata.a2a_role).toBe("ROLE_USER");
  });

  it("refuses to sign bad A2A shapes", async () => {
    await expect(a2aMessageToVernot({ ...request(), parts: [] })).rejects.toThrow(/parts/);
    await expect(a2aMessageToVernot({ ...request(), parts: [{ text: "a", data: {} }] })).rejects.toThrow(/parts/);
    await expect(a2aMessageToVernot({ ...request(), role: "robot" as never })).rejects.toThrow(/role/);
    await expect(a2aMessageToVernot({ ...request(), role: "" as never })).rejects.toThrow(/role/);
    await expect(a2aMessageToVernot({ ...request(), messageId: "" })).rejects.toThrow(/messageId/);
    await expect(a2aMessageToVernot(request(), { type: "deal_accept" as never })).rejects.toThrow(/type/);
    expect(checkParts([{ url: "https://x" }, { raw: "AAEC", filename: "a.bin" }])).toBe(true);
  });

  it("refuses a tool_call signed message presented as A2A", async () => {
    const p = await parties();
    const m = request();
    const vm = { ...(await a2aMessageToVernot(m)), type: "tool_call" };
    const sent = attachA2AMessage(m, await encodeVernotNQ2(vm, p.client.secretKey, p.client.publicKey, p.agent.keyId));
    expect((await agentReceives(p, sent)).bind).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("returns null for an unsigned message and throws on a forged envelope hint", async () => {
    const p = await parties();
    expect(a2aEnvelopeWire(request())).toBeNull();
    const sent = await signRequest(p);
    const env = sent.metadata![A2A_META_KEY] as Record<string, unknown>;
    expect(() => a2aEnvelopeWire({ metadata: { [A2A_META_KEY]: { ...env, key_id: p.agent.keyId } } })).toThrow(/key_mismatch/);
  });
});

describe("A2A message over BQE suite 0x03", () => {
  it("sends placeholder parts and acts on the decrypted ones", async () => {
    const p = await parties();
    const m = request();
    const w = await encodeVernotBQE(await a2aMessageToVernot(m), p.client.secretKey, p.client.publicKey, p.kem.publicKey);
    const sent = attachA2AMessage(m, w);
    expect(sent.parts).toEqual(BQE_PLACEHOLDER_PARTS);
    // The wire is random-looking base64 that can contain "9am" by chance; check everything else.
    const outside = JSON.stringify(sent, (k, val) => (k === "wire" ? undefined : val));
    expect(outside).not.toContain("9am");
    expect(outside).not.toContain("Book the");
    const { v, bind } = await agentReceives(p, sent);
    expect(v.verified).toBe(true);
    expect(bind).toEqual({ ok: true, type: "task_request", parts: m.parts });
    expect(await bindA2AMessage({ ...sent, parts: [{ text: "injected" }] }, v.msg, "BQE")).toEqual({ ok: false, reason: "binding_mismatch" });
  });

  it("refuses a BQE message too large for one envelope", async () => {
    const p = await parties();
    const big: A2AMessage = { ...request(), parts: [{ text: "z".repeat(CONTENT_MAX_BYTES) }] };
    const w = await encodeVernotBQE(await a2aMessageToVernot(request()), p.client.secretKey, p.client.publicKey, p.kem.publicKey);
    expect(() => attachA2AMessage(big, w)).toThrow(/attachment/);
  });
});

describe("A2A artifacts", () => {
  it("binds an artifact to its id and task", async () => {
    const p = await parties();
    const a: A2AArtifact = { artifactId: "art-1", name: "booking", parts: [{ data: { confirmation: "K9X2" } }] };
    const w = await encodeVernotNQ2(await a2aArtifactToVernot(a, "task-1", "out_000000000001"), p.agent.secretKey, p.agent.publicKey, p.client.keyId);
    const signed = attachA2AArtifact(a, w);
    expect(signed.extensions).toEqual([VERNOT_SIGN_EXT]);
    const v = await verifyVernot(a2aEnvelopeWire(signed)!, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.client.keyId] });
    expect(v.msg.type).toBe("agent_output");
    expect(await bindA2AArtifact(signed, "task-1", v.msg, "NQ2")).toEqual({ ok: true, type: "agent_output", parts: a.parts });
    expect((await bindA2AArtifact(signed, "task-2", v.msg, "NQ2")).ok).toBe(false);
    expect((await bindA2AArtifact({ ...signed, artifactId: "art-2" }, "task-1", v.msg, "NQ2")).ok).toBe(false);
    expect((await bindA2AArtifact({ ...signed, parts: [{ data: { confirmation: "ZZZZ" } }] }, "task-1", v.msg, "NQ2")).ok).toBe(false);
  });
});

describe("extension activation and Agent Card keys", () => {
  it("parses the A2A-Extensions header", () => {
    expect(parseExtensionsHeader(" https://a/x ,https://vernot.dev/ext/sign/v1,, ")).toEqual(["https://a/x", VERNOT_SIGN_EXT]);
    expect(wantsVernotSigning(`https://a/x, ${VERNOT_SIGN_EXT}`)).toBe(true);
    expect(wantsVernotSigning(null)).toBe(false);
  });

  it("accepts the older urn names, and lists them where older peers look", async () => {
    expect(wantsVernotSigning("urn:vernot:ext:sign:v1")).toBe(true);
    expect(parseExtensionsHeader(SIGN_EXT_HEADER)).toEqual([VERNOT_SIGN_EXT, LEGACY_SIGN_EXT]);
    const p = await parties();
    const key = { use: "sign" as const, alg: "ML-DSA-44" as const, key_id: p.agent.keyId, public_key: b64url(p.agent.publicKey), expires_at: "2027-06-01T00:00:00Z" };
    const doc = { vernot: 1 as const, agent_id: "a", keys: [key] };
    const old = { capabilities: { extensions: [{ uri: "urn:vernot:ext:keys:v1", params: doc as unknown as Record<string, unknown> }] } };
    expect(await readAgentCardKeys(old)).toHaveLength(1);
  });

  it("publishes and reads a key document, dropping keys whose id does not match", async () => {
    const p = await parties();
    const good = { use: "sign" as const, alg: "ML-DSA-44" as const, key_id: p.agent.keyId, public_key: b64url(p.agent.publicKey), expires_at: "2027-06-01T00:00:00Z" };
    const bad = { ...good, key_id: p.client.keyId };
    const exts = vernotAgentExtensions({ vernot: 1, agent_id: "booking-agent", keys: [good, bad] });
    expect(exts.map((e) => e.uri)).toEqual([VERNOT_KEYS_EXT, VERNOT_SIGN_EXT, LEGACY_KEYS_EXT]);
    const card = JSON.parse(JSON.stringify({ name: "Booking", capabilities: { streaming: true, extensions: exts } }));
    const keys = await readAgentCardKeys(card);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ key_id: p.agent.keyId, agent_id: "booking-agent", trusted: false });
    expect(await readAgentCardKeys({ capabilities: {} })).toEqual([]);
  });

  it("jcs of parts is what is signed", async () => {
    const m = request();
    expect((await a2aMessageToVernot(m)).content).toBe(jcs(m.parts));
  });
});
