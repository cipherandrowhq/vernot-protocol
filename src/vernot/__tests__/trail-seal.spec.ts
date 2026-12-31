import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail, type TrailRecord } from "../trail";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReceiptLog, LocalAttester, MemoryLogStore } from "../receipts/log";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import type { Stamper } from "../stampQueue";

const HOUR = 3600_000;

async function fiveRecords(t: Trail) {
  await t.call("k1", "transfer", { amount: 10 });
  await t.result("k1", "ok");
  await t.call("k2", "transfer", { amount: 999_999 });
  await t.result("k2", "ok");
  await t.output("done");
}

describe("trail: records cut from the end", () => {
  it("an unsealed trail cut short still verifies, but says it is not sealed", async () => {
    const id = await createIdentity();
    const t = new Trail({ identity: id, peers: [] });
    await fiveRecords(t);
    const rec = publicRecord(id);
    const cut = await verifyTrail(t.records.slice(0, 2), [rec]);
    expect(cut).toMatchObject({ ok: true, sealed: false, records: 2 });
    const strict = await verifyTrail(t.records.slice(0, 2), [rec], { requireSealed: true });
    expect(strict.ok).toBe(false);
    expect(strict.problems.join()).toMatch(/not sealed/);
  });

  it("a sealed trail verifies, and any cut from the end is caught", async () => {
    const id = await createIdentity();
    const t = new Trail({ identity: id, peers: [] });
    await fiveRecords(t);
    const end = await t.seal();
    expect(end.kind).toBe("task_result");
    expect(end.seq).toBe(5);
    const rec = publicRecord(id);
    const full = await verifyTrail(t.records, [rec], { requireSealed: true });
    expect(full).toMatchObject({ ok: true, sealed: true, records: 6, head: end.wire_sha256 });
    for (let n = 0; n < 6; n++) {
      const r = await verifyTrail(t.records.slice(0, n), [rec], { requireSealed: true });
      expect(r.ok, `cut to ${n}`).toBe(false);
    }
    // Dropping the closing record alone is the same as cutting the end.
    expect((await verifyTrail(t.records.slice(0, 5), [rec], { requireSealed: true })).ok).toBe(false);
    // Nothing can be added after the seal.
    await expect(t.output("more")).rejects.toThrow(/trail_sealed/);
  });

  it("refuses a record placed after the closing record", async () => {
    const id = await createIdentity();
    const a = new Trail({ identity: id, peers: [] }, { trailId: "trail_same" });
    await a.call("k", "x", {});
    await a.seal();
    // A second writer with the same id and key continues the chain past the seal.
    const b = new Trail({ identity: id, peers: [] }, { trailId: "trail_same" });
    (b as unknown as { seq: number; prev: string }).seq = 2;
    (b as unknown as { seq: number; prev: string }).prev = a.records[1].wire_sha256;
    const extra = await b.output("smuggled");
    const r = await verifyTrail([...a.records, extra], [publicRecord(id)]);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/after the trail's closing record/);
  });

  it("head: a copy must end where the holder was told it ends", async () => {
    const id = await createIdentity();
    const t = new Trail({ identity: id, peers: [] });
    await fiveRecords(t);
    const rec = publicRecord(id);
    const head = (await verifyTrail(t.records, [rec])).head;
    expect((await verifyTrail(t.records, [rec], { head })).ok).toBe(true);
    expect((await verifyTrail(t.records.slice(0, 4), [rec], { head })).ok).toBe(false);
  });
});

describe("trail: stamped records after the key expires", () => {
  async function stampedTrail() {
    const id = await createIdentity();
    const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const live = publicRecord(id, "agent", "owner");
    const signers = new StaticKeyResolver([live]);
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "trail.test/vernot/v1", attester: new LocalAttester({ keyPair: attester, resolver: signers }), logKey });
    const stamper = { stamp: async (w: Uint8Array) => ({ status: "stamped" as const, receipt: await log.attest(w) }) } as unknown as Stamper;
    const t = new Trail({ identity: id, peers: [] }, { stamper, stamp: "required" });
    await fiveRecords(t);
    await t.seal();
    const attesterRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "log", registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
    const receipts = { resolver: new StaticKeyResolver([attesterRec]), logs: [{ publicKey: logKey.publicKey, origin: "trail.test/vernot/v1" }] };
    return { t, live, receipts };
  }

  it("without receipts an expired key fails every record; with receipts it verifies", async () => {
    const { t, live, receipts } = await stampedTrail();
    const notYet = { ...live, expires_at: new Date(Date.now() + HOUR).toISOString() };
    // An expiry that has just passed: every record and receipt is from a moment before it.
    // Signing takes under a millisecond, so step past the last receipt first.
    await new Promise((r) => setTimeout(r, 5));
    const past = { ...live, expires_at: new Date(Date.now() - 1).toISOString(), registered_at: new Date(Date.now() - 2 * HOUR).toISOString() };
    expect((await verifyTrail(t.records, [notYet])).ok).toBe(true);
    const plain = await verifyTrail(t.records, [past]);
    expect(plain.ok).toBe(false);
    expect(plain.problems[0]).toMatch(/key_expired/);
    // The receipts were logged before the expiry, so the key is judged at their time.
    const withReceipts = await verifyTrail(t.records, [past], { receipts, requireSealed: true });
    expect(withReceipts.problems).toEqual([]);
    expect(withReceipts).toMatchObject({ ok: true, sealed: true, stamped: 6 });
  });

  it("a receipt that does not hold fails the record, and a compromise before the stamps still fails", async () => {
    const { t, live, receipts } = await stampedTrail();
    const swapped: TrailRecord[] = t.records.map((r, i) => (i === 1 ? { ...r, stamp: t.records[0].stamp } : r));
    const r1 = await verifyTrail(swapped, [live], { receipts });
    expect(r1.ok).toBe(false);
    expect(r1.problems[0]).toMatch(/record 1: receipt/);
    const compromised = { ...live, revoked_at: new Date().toISOString(), compromised_since: new Date(Date.now() - 10 * HOUR).toISOString() };
    expect((await verifyTrail(t.records, [compromised], { receipts })).ok).toBe(false);
  });
});
