// A receipt read back days after its stamp must still pass offline (spec 10.4: checkpoint within 24 hours).
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt, type Receipt } from "../receipts/attestation";
import { datedReceipt, type DatedReceiptDeps } from "../receipts/datedReceipt";

const ORIGIN = "receipts.test/vernot/v1", HOUR = 3600_000;

async function setup() {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  let at = Date.now() - 30 * 24 * HOUR;
  const now = () => at;
  const rec = (k: typeof sender) => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44" as const, agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });
  const signers = { resolve: (id: string) => (id === sender.keyId ? rec(sender) : null) };
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey, attester: new LocalAttester({ keyPair: attester, resolver: signers, now }), signerResolver: signers, now, checkpointReuseMs: 0 });
  const stamp = async () => {
    const wire = await encodeVernotNQ2({ id: `req_${crypto.randomUUID().replace(/-/g, "")}`, type: "agent_message", content: "hi", confidence: null, metadata: {}, timestamp: new Date(at).toISOString(), signature: "" }, sender.secretKey, sender.publicKey, recipient.keyId);
    return { wire, receipt: await log.attest(wire) };
  };
  const anchors: Array<{ id: number; record: string; created_at: string }> = [];
  const anchor = async (extra: string[] = []) => {
    const created_at = new Date(at).toISOString();
    anchors.push({ id: anchors.length + 1, created_at, record: JSON.stringify({ created_at, statement: { checkpoints: [...extra, await log.checkpoint()] } }) });
  };
  const deps: DatedReceiptDeps = {
    origin: ORIGIN,
    anchorsSince: async (iso, n) => anchors.filter((a) => a.created_at >= iso).slice(0, n),
    inclusionAt: (i, size) => log.inclusionAt(i, size),
  };
  const verify = (r: Receipt, w: Uint8Array) => verifyReceipt(r, w, { resolver: { resolve: (id: string) => (id === attester.keyId ? rec(attester) : null) }, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers });
  return { log, stamp, anchor, deps, verify, later: (ms: number) => { at += ms; } };
}

describe("a receipt read back later", () => {
  it("fails with a checkpoint signed now, and passes under the first anchored one", async () => {
    const t = await setup();
    await t.stamp();
    const s = await t.stamp();
    t.later(HOUR); await t.anchor(["other.log/v1\n99\nroot\nvernot-time 2020-01-01T00:00:00.000Z\n"]);
    await t.stamp();
    t.later(HOUR); await t.anchor();
    t.later(9 * 24 * HOUR); await t.stamp();
    const again = await t.log.receipt(1);
    expect(await t.verify(again, s.wire)).toEqual({ ok: false, reason: "bad_timestamp" });
    const dated = await datedReceipt(again, t.deps);
    expect(dated.inclusion.tree_size).toBe(2);
    expect(dated.attestation).toEqual(s.receipt.attestation);
    expect(await t.verify(dated, s.wire)).toMatchObject({ ok: true, logIndex: 1, treeSize: 2 });
  });

  it("is left alone on its first day, with no anchor from its day, and when the anchors cannot be read", async () => {
    const t = await setup();
    await t.stamp();
    t.later(23 * HOUR);
    const early = await t.log.receipt(0);
    expect(await datedReceipt(early, { ...t.deps, anchorsSince: () => { throw new Error("not read"); } })).toBe(early);
    t.later(2 * HOUR); await t.anchor(); // 25 hours after the stamp: too late to date it
    const late = await t.log.receipt(0);
    expect(await datedReceipt(late, t.deps)).toBe(late);
    expect(await datedReceipt(late, { ...t.deps, anchorsSince: async () => { throw new Error("down"); } })).toBe(late);
  });
});
