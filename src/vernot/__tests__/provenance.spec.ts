import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { fromEnvelope } from "../mcpEnvelope";
import { verifyVernot } from "../verifier";
import V from "../../../test-vectors/vernot-provenance.json";
import { checkProvenance, encodeProvenance, modelProvenance, parseProvenance, promptHash, MODEL_META_KEY } from "../provenance";

const me = await createIdentity();
const peers = [publicRecord(me)];
const SYSTEM = "You are a freight pricing agent.";

const base = { provider: "anthropic", model: "claude-opus-5-5", version: "2026-11-01" };

describe("model provenance (spec 12.9)", () => {
  it("hashes prompts and never carries their text", async () => {
    const p = await modelProvenance({ ...base, prompt: [{ role: "user", content: "quote CHI-DAL" }], systemPrompt: SYSTEM });
    expect(p.system_prompt_sha256).toBe(await promptHash(SYSTEM));
    expect(p.prompt_sha256).toMatch(/^[0-9a-f]{64}$/);
    const text = encodeProvenance(p);
    expect(text).not.toContain("freight");
    expect(text).not.toContain("CHI-DAL");
    expect(parseProvenance(text)).toEqual(p);
  });

  it("refuses unknown fields, bad hashes and non-JCS text", async () => {
    await expect(modelProvenance({ ...base, promptSha256: "abc" })).rejects.toThrow(/prompt_sha256/);
    await expect(modelProvenance({ ...base, provider: "" })).rejects.toThrow(/provider/);
    await expect(modelProvenance({ ...base, prompt: "x", promptSha256: "0".repeat(64) })).rejects.toThrow(/not both/);
    expect(parseProvenance(JSON.stringify({ vernot_model: 1, provider: "a", model: "b", extra: 1 }))).toBeNull();
    expect(parseProvenance(JSON.stringify({ vernot_model: 2, provider: "a", model: "b" }))).toBeNull();
    expect(parseProvenance('{"vernot_model":1, "provider":"a","model":"b"}')).toBeNull();
  });

  it("is signed: every message from a configured agent carries it, and an edit breaks the signature", async () => {
    const model = await modelProvenance({ ...base, systemPrompt: SYSTEM });
    const v = vernot({ identity: me, peers, model });
    const env = await v.sign({ id: "msg_1", type: "agent_output", content: "ok", confidence: null, timestamp: new Date().toISOString(), signature: "", metadata: {} }, me.keyId);
    const r = await verifyVernot(fromEnvelope(env as never), { mode: "archive", resolver: v.resolver, recipientKeyIds: [me.keyId] });
    expect(r.verified).toBe(true);
    expect(checkProvenance(r.msg, { required: true, model: "claude-opus-5-5", systemPromptSha256: await promptHash(SYSTEM) })).toEqual({ ok: true, model });
    expect(checkProvenance(r.msg, { model: ["gpt-x"] })).toEqual({ ok: false, reason: "provenance_mismatch", detail: "model" });
    expect(checkProvenance({ metadata: {} }, { required: true })).toEqual({ ok: false, reason: "provenance_required" });
    expect(checkProvenance({ metadata: { [MODEL_META_KEY]: "{}" } })).toEqual({ ok: false, reason: "provenance_invalid" });
    // Swap the model name in the signed bytes: the signature no longer holds.
    const wire = fromEnvelope(env as never);
    const at = new TextDecoder("latin1").decode(wire).indexOf("claude-opus-5-5");
    expect(at).toBeGreaterThan(0);
    const forged = wire.slice(); forged[at] = "X".charCodeAt(0);
    expect((await verifyVernot(forged, { mode: "archive", resolver: v.resolver, recipientKeyIds: [me.keyId] })).verified).toBe(false);
  });

  it("a message that sets its own record keeps it", async () => {
    const v = vernot({ identity: me, peers, model: await modelProvenance(base), format: "json" });
    const other = encodeProvenance(await modelProvenance({ provider: "openai", model: "gpt-x" }));
    const env = await v.sign({ id: "msg_2", type: "agent_output", content: "ok", confidence: null, timestamp: new Date().toISOString(), signature: "", metadata: { [MODEL_META_KEY]: other } }, me.keyId);
    expect(JSON.stringify(env)).toContain("gpt-x");
  });

  it("trails report the models and can require one", async () => {
    const model = await modelProvenance(base);
    const t = new Trail({ identity: me, peers, model });
    await t.call("k", "quote", { lane: "CHI-DAL" });
    await t.result("k", "$2150");
    await t.seal();
    const rep = await verifyTrail(t.records, peers, { model: { required: true, provider: "anthropic" } });
    expect(rep.problems).toEqual([]);
    expect(rep.models).toEqual([model]);
    const plain = new Trail({ identity: me, peers });
    await plain.output("hi");
    const rep2 = await verifyTrail(plain.records, peers, { model: { required: true } });
    expect(rep2.ok).toBe(false);
    expect(rep2.problems[0]).toMatch(/provenance_required/);
    expect((await verifyTrail(plain.records, peers)).models).toEqual([]);
  });
});

describe("provenance vectors (shared with Python)", () => {
  const d = V as { vectors: { name: string; input: Record<string, any>; prompt_sha256: string; system_prompt_sha256?: string; metadata: string }[]; invalid_metadata: string[] };
  for (const v of d.vectors) {
    it(v.name, async () => {
      const p = await modelProvenance({ provider: v.input.provider, model: v.input.model, version: v.input.version, prompt: v.input.prompt, systemPrompt: v.input.system_prompt });
      expect(p.prompt_sha256).toBe(v.prompt_sha256);
      if (v.system_prompt_sha256) expect(p.system_prompt_sha256).toBe(v.system_prompt_sha256);
      expect(encodeProvenance(p)).toBe(v.metadata);
      expect(parseProvenance(v.metadata)).toEqual(p);
    });
  }
  it("refuses every invalid metadata value", () => {
    for (const bad of d.invalid_metadata) expect(parseProvenance(bad)).toBeNull();
  });
});
