// Generated message ids carry 128 random bits, so collisions cannot cause false replay refusals.
// Old 48-bit compact ids still encode, decode and verify.
import { describe, expect, it } from "vitest";
import { generateId } from "../core";
import { freshId } from "../sdk";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { verifyVernot, StaticKeyResolver } from "../verifier";
import { ReplayGuard } from "../replayGuard";

const msg = (id: string) => ({ id, type: "agent_message", content: "x", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });

describe("message id length", () => {
  it("generateId and freshId draw 128 random bits", () => {
    expect(generateId("resp")).toMatch(/^resp_[0-9a-f]{32}$/);
    expect(freshId("msg")).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(new Set(Array.from({ length: 1000 }, () => generateId("req"))).size).toBe(1000);
  });

  it("new ids round-trip through VERNOT-N in the raw form", async () => {
    const id = generateId("req");
    expect(decodeVernotN(await encodeVernotN(msg(id))).id).toBe(id);
  });

  it("an old 48-bit compact id still round-trips and verifies", async () => {
    const old = "resp_3f9a0c12be44";
    expect(decodeVernotN(await encodeVernotN(msg(old))).id).toBe(old);
    const [a, b] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const resolver = new StaticKeyResolver([{ key_id: a.keyId, public_key: a.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null }]);
    const w = await encodeVernotNQ2(msg(old), a.secretKey, a.publicKey, b.keyId);
    const v = await verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard({}), recipientKeyIds: [b.keyId] });
    expect(v).toMatchObject({ verified: true });
    expect(v.msg.id).toBe(old);
  });
});
