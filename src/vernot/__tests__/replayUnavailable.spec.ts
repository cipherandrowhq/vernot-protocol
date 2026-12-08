// Simulation finding SIM-4a: a replay store outage was reported as invalid_message. It now fails closed as unavailable.
import { describe, expect, it } from "vitest";
import { ReplayGuard, type ReplayStore } from "../replayGuard";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { verifyVernot, StaticKeyResolver } from "../verifier";

const down: ReplayStore = { addIfAbsent: () => { throw new Error("partition"); } };

describe("replay store outage", () => {
  it("ReplayGuard.check returns unavailable, never ok", async () => {
    expect(await new ReplayGuard({ store: down }).check("k", "id", Date.now())).toEqual({ ok: false, reason: "unavailable" });
  });

  it("verifyVernot refuses with unavailable", async () => {
    const [a, b] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const resolver = new StaticKeyResolver([{ key_id: a.keyId, public_key: a.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null }]);
    const w = await encodeVernotNQ2({ id: "m_0123456789ab", type: "agent_message", content: "x", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" }, a.secretKey, a.publicKey, b.keyId);
    const v = await verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard({ store: down }), recipientKeyIds: [b.keyId] });
    expect(v).toMatchObject({ verified: false, rejectReason: "unavailable" });
  });
});
