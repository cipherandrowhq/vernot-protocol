/**
 * The conforming verifier resolves key_id through a resolver, enforces key status,
 * and needs a replay guard in live mode (round-2 crypto H1/H2, code M3).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotNQ, encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, keyRecordStatus, type KeyRecord } from "../verifier";
import type { VernotJ } from "../core";

const msg = (): VernotJ => ({
  id: "req_0123456789ab", type: "deal_proposal", content: "Offer $2.10/mile", confidence: 0.9,
  metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function signer(patch: Partial<KeyRecord> = {}) {
  const k = await generateMLDSA44KeyPair();
  const rec: KeyRecord = {
    key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "agent_a", owner: "co_a",
    registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...patch,
  };
  return { k, rec, resolver: new StaticKeyResolver([rec]) };
}

describe("verifyVernot (NQ)", () => {
  it("verifies a registered key in live mode", async () => {
    const { k, resolver } = await signer();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    const r = await verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard() });
    expect(r.verified).toBe(true);
    expect(r.mode).toBe("live");
    expect(r.msg.content).toBe("Offer $2.10/mile");
  });

  it("refuses a key the resolver does not know, with no message fields", async () => {
    const { k } = await signer();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    const r = await verifyVernot(w, { resolver: new StaticKeyResolver([]), mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard() });
    expect(r).toMatchObject({ verified: false, rejectReason: "key_unknown" });
    expect(r.msg.content).toBe("");
  });

  it("refuses revoked and expired keys", async () => {
    for (const [patch, reason] of [
      [{ revoked_at: "2026-12-02T00:00:00.000Z" }, "key_revoked"],
      [{ expires_at: "2026-12-02T00:00:00+05:00" }, "key_expired"],
    ] as const) {
      const { k, resolver } = await signer(patch);
      const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
      const r = await verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard() });
      expect(r.rejectReason).toBe(reason);
    }
  });

  it("refuses a record whose key does not hash to its key_id", async () => {
    const { k, rec } = await signer();
    const other = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    const r = await verifyVernot(w, { resolver: new StaticKeyResolver([{ ...rec, public_key: other.publicKey }]), mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard() });
    expect(r.rejectReason).toBe("key_mismatch");
  });

  it("refuses a record for an encryption key", async () => {
    const { k, rec } = await signer();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    const r = await verifyVernot(w, { resolver: new StaticKeyResolver([{ ...rec, algorithm: "X-Wing" }]), mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard() });
    expect(r.rejectReason).toBe("key_unknown");
  });

  it("live mode needs a replay guard", async () => {
    const { k, resolver } = await signer();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    await expect(verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true } as never)).rejects.toThrow(/replayGuard/);
  });

  it("live mode refuses a replay", async () => {
    const { k, resolver } = await signer();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    const guard = new ReplayGuard();
    expect((await verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true, replayGuard: guard })).verified).toBe(true);
    expect((await verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true, replayGuard: guard })).rejectReason).toBe("replay");
  });

  it("archive mode has no window and says so", async () => {
    const { k, resolver } = await signer();
    const old = { ...msg(), timestamp: "2026-01-01T00:00:00.000Z" };
    const w = await encodeVernotNQ(old, k.secretKey, k.publicKey);
    const r = await verifyVernot(w, { resolver, mode: "archive", allowLegacyNQ: true });
    expect(r).toMatchObject({ verified: true, mode: "archive" });
  });

  it("archive mode still refuses a retired key (no trusted time yet)", async () => {
    const { k, resolver } = await signer({ revoked_at: "2026-12-02T00:00:00.000Z" });
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    expect((await verifyVernot(w, { resolver, mode: "archive", allowLegacyNQ: true })).rejectReason).toBe("key_revoked");
  });

  it("refuses an unknown version byte", async () => {
    const { resolver } = await signer();
    const r = await verifyVernot(new Uint8Array([0x0e, 1, 2]), { resolver, mode: "archive", allowLegacyNQ: true });
    expect(r.rejectReason).toBe("unknown_version");
  });
});

describe("verifyVernot (NQ versions)", () => {
  it("refuses NQ version 1 unless allowed, and verifies NQ version 2 for its recipient", async () => {
    const { k, resolver } = await signer();
    const me = await generateMLDSA44KeyPair();
    const v1 = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    expect((await verifyVernot(v1, { resolver, mode: "live", replayGuard: new ReplayGuard() })).rejectReason).toBe("legacy_version");
    const v2 = await encodeVernotNQ2(msg(), k.secretKey, k.publicKey, me.keyId);
    const ok = await verifyVernot(v2, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [me.keyId] });
    expect(ok).toMatchObject({ verified: true, format: "NQ2" });
    const other = await verifyVernot(v2, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [k.keyId] });
    expect(other.rejectReason).toBe("recipient_mismatch");
  });
});

describe("verifyVernot (BQE)", () => {
  it("verifies and decrypts with a registered key, and refuses an unregistered one", async () => {
    const { k, resolver } = await signer();
    const kem = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(msg(), k.secretKey, k.publicKey, kem.publicKey);
    const ok = await verifyVernot(w, { resolver, mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey });
    expect(ok).toMatchObject({ verified: true, decrypted: true });
    expect(ok.msg.content).toBe("Offer $2.10/mile");
    const no = await verifyVernot(w, { resolver: new StaticKeyResolver([]), mode: "live", allowLegacyNQ: true, replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey });
    expect(no).toMatchObject({ verified: false, rejectReason: "key_unknown" });
  });
});

describe("keyRecordStatus", () => {
  it("compares times as instants, not strings", () => {
    const now = Date.parse("2026-12-03T10:00:00Z");
    expect(keyRecordStatus({ expires_at: "2026-12-03T12:00:00+05:00", revoked_at: null }, now)).toBe("expired");
    expect(keyRecordStatus({ expires_at: "2026-12-03T16:00:00+05:00", revoked_at: null }, now)).toBe("active");
    expect(keyRecordStatus({ expires_at: "garbage", revoked_at: null }, now)).toBe("expired");
  });
});
