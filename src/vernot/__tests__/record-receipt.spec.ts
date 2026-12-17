// Stamp any record: a bundle stamped blind through a receipt log, then checked with its receipt
// (like trail-seal.spec.ts does for trails).
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { stampRecord, verifyRecord } from "../record";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReceiptLog, LocalAttester, MemoryLogStore } from "../receipts/log";
import { blindStampRequest } from "../receipts/blind";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import type { Stamper } from "../stampQueue";

const HOUR = 3600_000;
const audio = new Uint8Array([9, 8, 7, 6]);
const items = [
  { name: "CA9.wav", kind: "recording" as const, bytes: audio },
  { name: "CA9.txt", kind: "transcript" as const, bytes: "Agent: no setup fee." },
];
const files = { "CA9.wav": audio, "CA9.txt": "Agent: no setup fee." };

async function setup() {
  const id = await createIdentity();
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const live = publicRecord(id, "agent", "owner");
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "record.test/vernot/v1",
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([live]) }), logKey });
  const sent: Uint8Array[] = [];
  // Blind, like the real Stamper's default: only the blind request reaches the log.
  const stamper = {
    stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => {
      const req = blindStampRequest(w, o.signerPublicKey!);
      sent.push(req);
      return { status: "stamped" as const, receipt: await log.attest(req) };
    },
  } as unknown as Stamper;
  const attesterRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "log",
    registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
  const receipts = { resolver: new StaticKeyResolver([attesterRec]), logs: [{ publicKey: logKey.publicKey, origin: "record.test/vernot/v1" }] };
  return { id, live, stamper, receipts, sent };
}

describe("stamp any record: with a receipt", () => {
  it("a stamped bundle verifies with its receipt, and the log never saw a file name or hash", async () => {
    const { id, live, stamper, receipts, sent } = await setup();
    const { bundle, stamp } = await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything", subject: "call CA9", stamper });
    expect(stamp?.status).toBe("stamped");
    expect(bundle!.stamp?.status).toBe("stamped");
    const r = await verifyRecord(bundle!, files, [live], { receipts, requireStamped: true });
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ ok: true, stamped: true, signer: id.keyId });
    expect(typeof r.stampedAt).toBe("string");
    // One stamp for the whole bundle, and it carries no name or file hash.
    expect(sent).toHaveLength(1);
    const seen = Buffer.from(sent[0]).toString("latin1");
    for (const it of bundle!.manifest.items) {
      expect(seen).not.toContain(it.name);
      expect(seen).not.toContain(it.sha256);
      expect(Buffer.from(sent[0]).toString("hex")).not.toContain(it.sha256);
    }
  });

  it("the key expired after the stamp: verifies with the receipt, fails without", async () => {
    const { id, live, stamper, receipts } = await setup();
    const { bundle } = await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything", stamper });
    const past = { ...live, expires_at: new Date(Date.now() - 1).toISOString(), registered_at: new Date(Date.now() - 2 * HOUR).toISOString() };
    const plain = await verifyRecord(bundle!, files, [past]);
    expect(plain.ok).toBe(false);
    expect(plain.problems.join()).toMatch(/key_expired/);
    const withReceipt = await verifyRecord(bundle!, files, [past], { receipts, requireStamped: true });
    expect(withReceipt.problems).toEqual([]);
    expect(withReceipt.ok).toBe(true);
  });

  it("another bundle's receipt, a missing receipt, or a compromise before the stamp fails", async () => {
    const { id, live, stamper, receipts } = await setup();
    const a = (await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything", stamper })).bundle!;
    const b = (await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything", stamper })).bundle!;
    const swapped = { ...a, stamp: b.stamp };
    const r1 = await verifyRecord(swapped, files, [live], { receipts });
    expect(r1.ok).toBe(false);
    expect(r1.problems[0]).toMatch(/^receipt /);
    const unstamped = { ...a, stamp: undefined };
    const r2 = await verifyRecord(unstamped, files, [live], { receipts, requireStamped: true });
    expect(r2.ok).toBe(false);
    expect(r2.problems.join()).toMatch(/no receipt/);
    const compromised = { ...live, revoked_at: new Date().toISOString(), compromised_since: new Date(Date.now() - 10 * HOUR).toISOString() };
    expect((await verifyRecord(a, files, [compromised], { receipts })).ok).toBe(false);
    // An edited file still fails even with a good receipt.
    const edited = await verifyRecord(a, { ...files, "CA9.txt": "Agent: a $50 setup fee." }, [live], { receipts, requireStamped: true });
    expect(edited.ok).toBe(false);
    expect(edited.problems.join()).toMatch(/CA9.txt/);
  });

  it("a key or format that cannot be stamped blind is refused before anything is sent; blind: false stamps the whole bundle", async () => {
    const { stamper, sent } = await setup();
    const json = await createIdentity();
    await expect(stampRecord({ v: { identity: json, peers: [], format: "json" }, items, scope: "everything", stamper })).rejects.toThrow(/cannot be stamped blind/);
    const hybrid = await createIdentity({ hybrid: true });
    await expect(stampRecord({ v: { identity: hybrid, peers: [] }, items, scope: "everything", stamper })).rejects.toThrow(/cannot be stamped blind/);
    expect(sent).toHaveLength(0);
    const full: Uint8Array[] = [];
    const fullStamper = { stamp: async (w: Uint8Array, o: { blind?: boolean } = {}) => { expect(o.blind).toBe(false); full.push(w); return { status: "stamped" as const, receipt: {} }; } } as unknown as Stamper;
    const r = await stampRecord({ v: { identity: hybrid, peers: [] }, items, scope: "everything", stamper: fullStamper, blind: false });
    expect(r.stamp?.status).toBe("stamped");
    expect(full).toHaveLength(1);
    await expect(stampRecord({ v: { identity: json, peers: [], format: "json" }, items, scope: "everything", stamper: fullStamper, blind: false })).rejects.toThrow(/SJ1/);
  });
});
