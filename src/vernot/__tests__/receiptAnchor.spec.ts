// Audit M2: a receipt's time comes from the operator's own keys unless an outside anchor dates it.
import { describe, expect, it, vi } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt } from "../receipts/attestation";
import { verifyCheckpoint, signCheckpoint } from "../receipts/checkpoint";
import { ANCHOR_TYPE, type AnchorRecord } from "../receipts/anchor";
import type { VernotJ } from "../core";

// Real TSA tokens are bound to fixed digests (anchor.spec.ts tests them); here the TSA check
// is stubbed to report a time, so these tests cover only how the receipt uses it.
const tsa = vi.hoisted(() => ({ at: "", ok: true }));
vi.mock("../receipts/anchor", async (orig) => {
  const m = await orig<typeof import("../receipts/anchor")>();
  return { ...m, verifyAnchor: async () => (tsa.ok ? { ok: true, anchored_at: tsa.at } : { ok: false, reason: "too_few_tsa" }) };
});

const iso = (ms: number) => new Date(ms).toISOString();
const rec = (k: { keyId: string; publicKey: Uint8Array }): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});

async function setup(clock: number) {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const now = () => clock;
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "t/v1", attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]), now }), logKey, now });
  const m: VernotJ = { id: "req_0123456789ab", type: "agent_message", content: "hi", confidence: null, metadata: {}, timestamp: iso(clock), signature: "" };
  const wire = await encodeVernotNQ2(m, sender.secretKey, sender.publicKey, recipient.keyId);
  const verify = { resolver: new StaticKeyResolver([rec(attester)]), logs: [{ publicKey: logKey.publicKey, origin: "t/v1" }], signerResolver: new StaticKeyResolver([rec(sender)]) };
  const r = await log.attest(wire);
  const anchor = (notes: string[]): AnchorRecord => ({ statement: { type: ANCHOR_TYPE, checkpoints: notes }, digest: "", tsa: [], ots: null, rekor: null, created_at: "" } as unknown as AnchorRecord);
  return { r, wire, verify, logKey, anchor };
}

describe("M2: requireAnchor dates a receipt by outside time-stamps, not the operator's clock", () => {
  it("refuses an unanchored receipt when an anchor is required", async () => {
    const s = await setup(Date.now());
    expect((await verifyReceipt(s.r, s.wire, s.verify)).ok).toBe(true);
    expect(await verifyReceipt(s.r, s.wire, { ...s.verify, requireAnchor: true })).toEqual({ ok: false, reason: "unanchored" });
  });

  it("accepts a receipt whose checkpoint an outside anchor dated soon after, and reports anchoredAt", async () => {
    const real = Date.now();
    const s = await setup(real);
    tsa.ok = true; tsa.at = iso(real + 3600_000);
    const v = await verifyReceipt(s.r, s.wire, { ...s.verify, requireAnchor: true, anchor: { record: s.anchor([s.r.checkpoint]) } });
    expect(v).toMatchObject({ ok: true, anchoredAt: iso(real + 3600_000) });
  });

  it("refuses a backdated receipt: the operator signs an old time, but the anchor only saw it now", async () => {
    // Operator holds both keys, dates the attestation and checkpoint 3 days back; outside TSAs dated it today.
    const real = Date.now();
    const s = await setup(real - 72 * 3600_000);
    tsa.ok = true; tsa.at = iso(real);
    expect(await verifyReceipt(s.r, s.wire, { ...s.verify, requireAnchor: true, anchor: { record: s.anchor([s.r.checkpoint]) } }))
      .toEqual({ ok: false, reason: "anchor_too_late" });
  });

  it("refuses an anchor that failed TSA checks, names another log, or misses the leaf", async () => {
    const real = Date.now();
    const s = await setup(real);
    const opts = (record: AnchorRecord) => ({ ...s.verify, requireAnchor: true, anchor: { record } });
    tsa.ok = false;
    expect(await verifyReceipt(s.r, s.wire, opts(s.anchor([s.r.checkpoint])))).toEqual({ ok: false, reason: "anchor_too_few_tsa" });
    tsa.ok = true; tsa.at = iso(real + 60_000);
    expect(await verifyReceipt(s.r, s.wire, opts(s.anchor(["not a checkpoint"])))).toEqual({ ok: false, reason: "anchor_no_checkpoint" });
    // A checkpoint for the same log but a tree without this leaf (size 0).
    const cp = verifyCheckpoint(s.r.checkpoint, s.logKey.publicKey, "t/v1")!;
    const empty = signCheckpoint({ ...cp, size: 0, root: new Uint8Array(32) }, s.logKey.secretKey, s.logKey.publicKey);
    expect(await verifyReceipt(s.r, s.wire, opts(s.anchor([empty])))).toEqual({ ok: false, reason: "anchor_bad_inclusion" });
    // An anchor dated before the attestation cannot have seen it.
    tsa.at = iso(real - 60_000);
    expect(await verifyReceipt(s.r, s.wire, opts(s.anchor([s.r.checkpoint])))).toEqual({ ok: false, reason: "anchor_before_attestation" });
  });
});
