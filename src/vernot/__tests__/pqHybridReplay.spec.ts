/**
 * VERNOT-BQE suite 0x02 (X-Wing hybrid KEM) and replay protection for BQE + NQ.
 */

import { describe, it, expect } from "vitest";
import {
  encodeVernotBQE,
  decodeVernotBQE,
  generateBQERecipientKeyPair,
  generateMLKEM768KeyPair,
  BQE_SUITE,
  encodeVernotBQELegacyArchivalOnly,
} from "../encoderBQE";
import { encodeVernotNQ, decodeVernotNQ, generateMLDSA44KeyPair } from "../encoderNQ";
import { ReplayGuard } from "../replayGuard";
import { VERSION } from "../codebook";
import type { VernotJ } from "../core";

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);

function makeMsg(overrides: Partial<VernotJ> = {}): VernotJ {
  return {
    id: "resp_abc123def456",
    type: "deal_counter",
    content: "Counter at $1.95/mile for the Chicago-Dallas lane",
    confidence: 0.88,
    metadata: { deal_id: "deal_0001" },
    timestamp: new Date(T0).toISOString(),
    signature: "a".repeat(64),
    ...overrides,
  };
}

function guardAt(ms: { now: number }) {
  return new ReplayGuard({ windowMs: 60_000, maxSkewMs: 5_000, now: () => ms.now });
}

describe("ReplayGuard", () => {
  it("accepts once, then refuses the same id as a replay", async () => {
    const clock = { now: T0 };
    const g = guardAt(clock);
    expect(await g.check("k", "m1", T0)).toEqual({ ok: true });
    expect(await g.check("k", "m1", T0)).toEqual({ ok: false, reason: "replay" });
    expect(await g.check("k2", "m1", T0)).toEqual({ ok: true }); // other sender
  });

  it("refuses stale, future and unparseable timestamps", async () => {
    const g = guardAt({ now: T0 });
    expect(await g.check("k", "a", T0 - 60_001)).toEqual({ ok: false, reason: "stale" });
    expect(await g.check("k", "b", T0 + 5_001)).toEqual({ ok: false, reason: "future" });
    expect(await g.check("k", "c", NaN)).toEqual({ ok: false, reason: "bad_timestamp" });
  });

  it("still refuses a replay until the message turns stale", async () => {
    const clock = { now: T0 };
    const g = guardAt(clock);
    await g.check("k", "m", T0);
    clock.now = T0 + 59_000;
    expect((await g.check("k", "m", T0)).ok).toBe(false);
    clock.now = T0 + 61_000;
    expect(await g.check("k", "m", T0)).toEqual({ ok: false, reason: "stale" });
  });
});

describe("VERNOT-BQE suite 0x02 (X-Wing hybrid)", () => {
  it("round-trips with an X-Wing recipient key and marks the suite", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { nowMs: T0, suite: 0x02 });

    expect(enc[0]).toBe(VERSION.BQE);
    expect(enc[4]).toBe(BQE_SUITE.HYBRID_XWING);

    const r = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey);
    expect(r.verified).toBe(true);
    expect(r.decrypted).toBe(true);
    expect(r.hybrid).toBe(true);
    expect(r.sentAtMs).toBe(T0);
    expect(r.messageId).toMatch(/^[0-9a-f]{32}$/);
    expect(r.keyId).toBe(dsa.keyId);
    expect(r.msg.content).toBe(makeMsg().content);
    expect(r.msg.confidence).toBeCloseTo(0.88, 3);
  });

  it("gives every message a fresh id", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const a = await decodeVernotBQE(await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 }), dsa.publicKey, kem.secretKey);
    const b = await decodeVernotBQE(await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 }), dsa.publicKey, kem.secretKey);
    expect(a.messageId).not.toBe(b.messageId);
  });

  it("fails verification when the signed timestamp is altered", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { nowMs: T0, suite: 0x02 });
    enc[61] ^= 0x01; // last byte of the timestamp
    const r = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey);
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false); // header is AES-GCM AAD too
  });

  it("fails verification when the message id is altered", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
    enc[40] ^= 0xff;
    expect((await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey)).verified).toBe(false);
  });

  it("does not verify a suite-0x02 signature downgraded to suite 0x01", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
    enc[4] = BQE_SUITE.LEGACY_MLKEM768;
    let verified = false;
    try {
      verified = (await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey)).verified;
    } catch {
      verified = false;
    }
    expect(verified).toBe(false);
  });

  it("fails decryption with the wrong recipient key", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const other = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
    expect((await decodeVernotBQE(enc, dsa.publicKey, other.secretKey)).decrypted).toBe(false);
  });

  it("refuses a replayed message and a stale one when a guard is given", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const clock = { now: T0 };
    const guard = guardAt(clock);
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { nowMs: T0, suite: 0x02 });

    const first = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { replayGuard: guard });
    expect(first.verified).toBe(true);

    const again = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { replayGuard: guard });
    expect(again.verified).toBe(false);
    expect(again.rejectReason).toBe("replay");

    const old = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { nowMs: T0 - 120_000, suite: 0x02 });
    const stale = await decodeVernotBQE(old, dsa.publicKey, kem.secretKey, { replayGuard: guard });
    expect(stale.verified).toBe(false);
    expect(stale.rejectReason).toBe("stale");
  });

  it("rejects an unknown suite byte", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const enc = await encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
    enc[4] = 0x7f;
    await expect(decodeVernotBQE(enc, dsa.publicKey, kem.secretKey)).rejects.toThrow(/unknown suite/);
  });

  it("rejects a recipient key of the wrong size", async () => {
    const dsa = await generateMLDSA44KeyPair();
    await expect(
      encodeVernotBQE(makeMsg(), dsa.secretKey, dsa.publicKey, new Uint8Array(100))
    ).rejects.toThrow(/recipient key/);
  });
});

describe("VERNOT-BQE legacy suite 0x01", () => {
  it("decodes only with allowLegacy, reports no hybrid, and requireHybrid still refuses", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const enc = await encodeVernotBQELegacyArchivalOnly(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey);
    expect(enc[4]).toBe(BQE_SUITE.LEGACY_MLKEM768);

    const r = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { allowLegacy: true });
    expect(r.verified).toBe(true);
    expect(r.hybrid).toBe(false);

    const strict = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { allowLegacy: true, requireHybrid: true });
    expect(strict.verified).toBe(false);
    expect(strict.rejectReason).toBe("legacy_suite");
  });

  it("replay-checks legacy messages by their signed id and timestamp", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const guard = guardAt({ now: T0 });
    const enc = await encodeVernotBQELegacyArchivalOnly(makeMsg(), dsa.secretKey, dsa.publicKey, kem.publicKey);
    expect((await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { replayGuard: guard, allowLegacy: true })).verified).toBe(true);
    const again = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { replayGuard: guard, allowLegacy: true });
    expect(again.verified).toBe(false);
    expect(again.rejectReason).toBe("replay");
  });
});

describe("VERNOT-NQ replay protection", () => {
  it("accepts once, refuses the replay and a stale message", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const guard = guardAt({ now: T0 });
    const enc = await encodeVernotNQ(makeMsg({ type: "deal_proposal" }), dsa.secretKey, dsa.publicKey);

    const first = await decodeVernotNQ(enc, dsa.publicKey, { replayGuard: guard });
    expect(first.verified).toBe(true);
    expect(first.replay).toEqual({ ok: true });

    const again = await decodeVernotNQ(enc, dsa.publicKey, { replayGuard: guard });
    expect(again.verified).toBe(false);
    expect(again.replay).toEqual({ ok: false, reason: "replay" });

    const old = await encodeVernotNQ(
      makeMsg({ id: "req_000000000001", type: "deal_proposal", timestamp: new Date(T0 - 120_000).toISOString() }),
      dsa.secretKey, dsa.publicKey
    );
    const stale = await decodeVernotNQ(old, dsa.publicKey, { replayGuard: guard });
    expect(stale.verified).toBe(false);
    expect(stale.replay).toEqual({ ok: false, reason: "stale" });
  });
});
