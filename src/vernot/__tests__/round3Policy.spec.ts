/**
 * Site-judge spec gaps (3 Dec): suite 0x02 only by policy, archive results never
 * actionable, replay namespaces and window cap, and the BQE sent_at/timestamp rule.
 */
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard, MemoryReplayStore } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import type { VernotJ } from "../core";

const msg = (timestamp = new Date().toISOString()): VernotJ => ({
  id: "task_0123456789ab", type: "task_request", content: "Reconcile invoices", confidence: null,
  metadata: {}, timestamp, signature: "",
});

async function setup() {
  const k = await generateMLDSA44KeyPair();
  const rec: KeyRecord = { key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null };
  const kem = generateBQERecipientKeyPair();
  return { k, kem, resolver: new StaticKeyResolver([rec]) };
}

describe("downgrade: suite 0x02 only by policy", () => {
  it("verifyVernot refuses suite 0x02 unless allowed", async () => {
    const { k, kem, resolver } = await setup();
    const w = await encodeVernotBQE(msg(), k.secretKey, k.publicKey, kem.publicKey, { suite: 0x02 });
    const base = { resolver, mode: "live" as const, recipientSecretKey: kem.secretKey };
    expect((await verifyVernot(w, { ...base, replayGuard: new ReplayGuard() })).rejectReason).toBe("legacy_suite");
    expect((await verifyVernot(w, { ...base, replayGuard: new ReplayGuard(), allowBQESuite2: true })).verified).toBe(true);
  });

  it("a suite 0x03 wire relabelled as 0x02 does not verify", async () => {
    const { k, kem } = await setup();
    const w = await encodeVernotBQE(msg(), k.secretKey, k.publicKey, kem.publicKey);
    w[4] = 0x02;
    let ok = false;
    try { ok = (await decodeVernotBQE(w, k.publicKey, kem.secretKey)).verified; } catch { ok = false; }
    expect(ok).toBe(false);
  });
});

describe("actionable needs live mode and the sender you expected", () => {
  it("marks only a live result from an expected sender actionable", async () => {
    const { k, resolver } = await setup();
    const me = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ2(msg(), k.secretKey, k.publicKey, me.keyId);
    const live = await verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [me.keyId], from: k.keyId });
    const noFrom = await verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [me.keyId] });
    const arch = await verifyVernot(w, { resolver, mode: "archive", recipientKeyIds: [me.keyId], from: [k.keyId] });
    expect(live).toMatchObject({ verified: true, actionable: true });
    // Any registered key verifies; without `from` nothing says it is a sender you act for.
    expect(noFrom).toMatchObject({ verified: true, actionable: false });
    expect(arch).toMatchObject({ verified: true, actionable: false });
    // A result that is not actionable says why, so a caller does not read verified:true as "act on it".
    expect(noFrom.notActionableReason).toBe("sender_not_named");
    expect(arch.notActionableReason).toBe("archive_mode");
    expect(live.notActionableReason).toBeUndefined();
  });

  it("refuses a message from another registered key with sender_mismatch, before touching the replay set", async () => {
    const { k, resolver } = await setup();
    const me = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ2(msg(), k.secretKey, k.publicKey, me.keyId);
    const guard = new ReplayGuard();
    const other = "ab".repeat(32);
    expect(await verifyVernot(w, { resolver, mode: "live", replayGuard: guard, recipientKeyIds: [me.keyId], from: other }))
      .toMatchObject({ verified: false, actionable: false, rejectReason: "sender_mismatch", keyId: k.keyId });
    expect(await verifyVernot(w, { resolver, mode: "live", replayGuard: guard, recipientKeyIds: [me.keyId], from: [other, k.keyId] }))
      .toMatchObject({ verified: true, actionable: true });
    await expect(verifyVernot(w, { resolver, mode: "live", replayGuard: guard, recipientKeyIds: [me.keyId], from: "ABC" })).rejects.toThrow(/from must be/);
  });
});

describe("replay store", () => {
  it("keeps NQ ids and BQE nonces in separate namespaces", async () => {
    const store = new MemoryReplayStore();
    const g = new ReplayGuard({ store });
    const t = Date.now();
    expect((await g.check("k", "x", t, "nq")).ok).toBe(true);
    expect((await g.check("k", "x", t, "bqe")).ok).toBe(true);
    expect((await g.check("k", "x", t, "nq")).ok).toBe(false);
  });

  it("caps the window at 24 hours", () => {
    expect(() => new ReplayGuard({ windowMs: 24 * 3600e3 + 1 })).toThrow(/24 hours/);
  });
});

describe("BQE inner timestamp against sent_at", () => {
  it("refuses a timestamp later than sent_at plus skew", async () => {
    const { k, kem } = await setup();
    const now = Date.now();
    const w = await encodeVernotBQE(msg(new Date(now + 60_000).toISOString()), k.secretKey, k.publicKey, kem.publicKey, { nowMs: now });
    expect((await decodeVernotBQE(w, k.publicKey, kem.secretKey)).rejectReason).toBe("invalid_message");
  });

  it("refuses a timestamp more than 24 hours before sent_at", async () => {
    const { k, kem } = await setup();
    const now = Date.now();
    const w = await encodeVernotBQE(msg(new Date(now - 25 * 3600e3).toISOString()), k.secretKey, k.publicKey, kem.publicKey, { nowMs: now });
    expect((await decodeVernotBQE(w, k.publicKey, kem.secretKey)).rejectReason).toBe("invalid_message");
  });

  it("accepts a message written an hour before it was sent", async () => {
    const { k, kem } = await setup();
    const now = Date.now();
    const w = await encodeVernotBQE(msg(new Date(now - 3600e3).toISOString()), k.secretKey, k.publicKey, kem.publicKey, { nowMs: now });
    expect((await decodeVernotBQE(w, k.publicKey, kem.secretKey)).verified).toBe(true);
  });
});
