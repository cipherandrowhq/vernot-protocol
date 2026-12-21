// Batched receipts (spec 10.4): stamps in one window share one attester signature over a
// batch root and one checkpoint, and each receipt still verifies on its own.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { b64url, fromB64url } from "../mcpEnvelope";
import { ReceiptLog, MemoryLogStore, LocalAttester, AttestError, type Attester } from "../receipts/log";
import { verifyReceipt, type Receipt } from "../receipts/attestation";
import { blindStampRequest, BLIND_RULE_SET } from "../receipts/blind";
import { handleAttestBatchRequest, ServiceAttester, type AttesterWorkerEnv } from "../receipts/attesterService";
import { signRecord } from "../registryAuthority";
import { MockKms } from "../kms/mockKms";
import { awsKmsSigner } from "../kms/awsKms";

const ORIGIN = "receipts.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const msg = (): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "")}`, type: "agent_message", content: "Ship lane CHI-DAL at $2.10",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function setup(batch = { windowMs: 20, maxSize: 8 }, attesterFor?: (a: LocalAttester) => Attester) {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
  const local = new LocalAttester({ keyPair: attester, resolver: signers });
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey, attester: attesterFor ? attesterFor(local) : local, signerResolver: signers, batch });
  const wire = () => encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
  const verify = (r: Receipt, w: Uint8Array) => verifyReceipt(r, w, {
    resolver: { resolve: (id: string) => (id === attester.keyId ? rec(attester) : null) },
    logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers,
  });
  return { sender, recipient, attester, logKey, log, wire, verify, local };
}

describe("batched receipts", () => {
  it("one window gives one attester signature and one checkpoint, and every receipt verifies", async () => {
    const t = await setup();
    const wires = await Promise.all([1, 2, 3, 4, 5].map(() => t.wire()));
    const receipts = await Promise.all(wires.map((w) => t.log.attest(w)));
    expect(new Set(receipts.map((r) => r.batch!.signature)).size).toBe(1);
    expect(new Set(receipts.map((r) => r.checkpoint)).size).toBe(1);
    expect(receipts.map((r) => r.attestation.log_index)).toEqual([0, 1, 2, 3, 4]);
    for (const [i, r] of receipts.entries()) {
      expect(r.signature).toBeUndefined();
      expect(await t.verify(r, wires[i])).toMatchObject({ ok: true, logIndex: i, treeSize: 5 });
    }
    // A receipt does not verify against another wire of the same batch.
    expect(await t.verify(receipts[0], wires[1])).toEqual({ ok: false, reason: "message_mismatch" });
  });

  it("records how long each phase of a batch waited", async () => {
    const slow = (a: LocalAttester): Attester => ({
      publicKey: a.publicKey, signerResolver: a.signerResolver, attest: (w, c) => a.attest(w, c),
      attestBatch: async (w, c) => { await new Promise((r) => setTimeout(r, 40)); return a.attestBatch(w, c); },
    });
    const t = await setup({ windowMs: 20, maxSize: 8 }, slow);
    const wires = await Promise.all([1, 2, 3].map(() => t.wire()));
    await Promise.all(wires.map((w) => t.log.attest(w)));
    const timing = t.log.timingAt(1)!;
    expect(timing).toMatchObject({ first_index: 0, size: 3 });
    expect(timing.queue_ms).toBeGreaterThanOrEqual(15);
    expect(timing.attest_ms).toBeGreaterThanOrEqual(35);
    expect(timing.total_ms).toBeGreaterThanOrEqual(timing.precheck_ms + timing.attest_ms + timing.write_ms + timing.checkpoint_ms);
    expect(t.log.timingAt(3)).toBeUndefined();
    expect(t.log.recentTimings()).toHaveLength(1);
  });

  it("blind and full stamps share a batch; each verifies against its wire", async () => {
    const t = await setup();
    const wires = await Promise.all([1, 2, 3].map(() => t.wire()));
    const sent = [wires[0], blindStampRequest(wires[1], t.sender.publicKey), wires[2]];
    const receipts = await Promise.all(sent.map((w) => t.log.attest(w)));
    expect(new Set(receipts.map((r) => r.batch!.signature)).size).toBe(1);
    expect(receipts[1].attestation.rule_set).toBe(BLIND_RULE_SET);
    for (const [i, r] of receipts.entries()) expect(await t.verify(r, wires[i])).toMatchObject({ ok: true });
    expect(await t.verify(receipts[1], sent[1])).toMatchObject({ ok: true });
  });

  it("an instant stamp signs alone at once while a batch is still waiting", async () => {
    const t = await setup({ windowMs: 60_000, maxSize: 8 });
    const [w1, w2, w3] = await Promise.all([1, 2, 3].map(() => t.wire()));
    let batchedDone = false;
    const batched = Promise.all([t.log.attest(w1), t.log.attest(w2)]).then((r) => { batchedDone = true; return r; });
    const instant = await t.log.attest(w3, { instant: true });
    expect(batchedDone).toBe(false);
    expect(instant.batch).toBeUndefined();
    expect(typeof instant.signature).toBe("string");
    expect(instant.attestation.log_index).toBe(0);
    expect(await t.verify(instant, w3)).toMatchObject({ ok: true, logIndex: 0 });
    await t.log.flush();
    const [r1, r2] = await batched;
    expect(r1.batch!.signature).toBe(r2.batch!.signature);
    expect([r1.attestation.log_index, r2.attestation.log_index]).toEqual([1, 2]);
    expect(await t.verify(r2, w2)).toMatchObject({ ok: true, treeSize: 3 });
  });

  it("flushes that arrive while a batch is being signed join one next batch, not one batch each", async () => {
    const slow = (a: LocalAttester): Attester => ({
      publicKey: a.publicKey, signerResolver: a.signerResolver, attest: (w, c) => a.attest(w, c),
      attestBatch: async (w, c) => { await new Promise((r) => setTimeout(r, 60)); return a.attestBatch(w, c); },
    });
    const t = await setup({ windowMs: 500, maxSize: 64 }, slow);
    const wires = await Promise.all(Array.from({ length: 8 }, () => t.wire()));
    // Four callers (stamp batchers), 5 ms apart, each queue two stamps and ask for a flush.
    const all: Promise<Receipt>[] = [];
    for (let g = 0; g < 4; g++) {
      all.push(t.log.attest(wires[2 * g]), t.log.attest(wires[2 * g + 1]));
      void t.log.flush();
      await new Promise((r) => setTimeout(r, 5));
    }
    const receipts = await Promise.all(all);
    expect(receipts.map((r) => r.batch!.size)).toEqual([2, 2, 6, 6, 6, 6, 6, 6]);
    expect(receipts.map((r) => r.attestation.log_index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const [i, r] of receipts.entries()) expect(await t.verify(r, wires[i])).toMatchObject({ ok: true });
  });

  it("a full batch goes at once; the rest wait for the next window", async () => {
    const t = await setup({ windowMs: 50, maxSize: 3 });
    // Sign all four first, then attest in one tick: signing inside the map let the 50 ms
    // window close on the first wire under full-suite load ([1, 3, 3, 3], 2026-12-11).
    const wires = await Promise.all([1, 2, 3, 4].map(() => t.wire()));
    const receipts = await Promise.all(wires.map((w) => t.log.attest(w)));
    expect(receipts.map((r) => r.batch!.size)).toEqual([3, 3, 3, 1]);
    expect(receipts[3].batch!.first_index).toBe(3);
  });

  it("refuses only the bad wire in a batch", async () => {
    const t = await setup();
    const good = await t.wire();
    const bad = (await t.wire()).slice();
    bad[bad.length - 9] ^= 1;
    const [r1, r2] = await Promise.allSettled([t.log.attest(good), t.log.attest(bad)]);
    expect(r1.status).toBe("fulfilled");
    expect(r2).toMatchObject({ status: "rejected", reason: expect.any(AttestError) });
    expect(t.log.size()).toBe(1);
    expect(await t.verify((r1 as PromiseFulfilledResult<Receipt>).value, good)).toMatchObject({ ok: true });
  });

  it("refuses tampered batch proofs", async () => {
    const t = await setup();
    const w = [await t.wire(), await t.wire()];
    const [r0] = await Promise.all(w.map((x) => t.log.attest(x)));
    const flip = (s: string) => { const b = fromB64url(s); b[3] ^= 1; return b64url(b); };
    const cases: [string, (r: Receipt) => Receipt][] = [
      ["signature", (r) => ({ ...r, batch: { ...r.batch!, signature: flip(r.batch!.signature) } })],
      ["root", (r) => ({ ...r, batch: { ...r.batch!, root: flip(r.batch!.root) } })],
      ["path", (r) => ({ ...r, batch: { ...r.batch!, path: r.batch!.path.map(flip) } })],
      ["size", (r) => ({ ...r, batch: { ...r.batch!, size: 3 } })],
      ["both forms", (r) => ({ ...r, signature: r.batch!.signature })],
    ];
    for (const [name, f] of cases) {
      const v = await t.verify(f(r0), w[0]);
      expect(v.ok, name).toBe(false);
    }
  });

  it("refuses an attester batch signed by another key, and logs nothing", async () => {
    const other = await generateMLDSA44KeyPair();
    const t = await setup(undefined, (inner) => ({
      publicKey: inner.publicKey, signerResolver: inner.signerResolver,
      attest: (w, c) => inner.attest(w, c),
      attestBatch: async (wires, ctx) => {
        const real = await inner.attestBatch(wires, ctx);
        const forged = await new LocalAttester({ keyPair: { publicKey: inner.publicKey, secretKey: other.secretKey }, resolver: inner.signerResolver }).attestBatch(wires, ctx);
        return { items: real.items, signature: forged.signature };
      },
    }));
    await expect(t.log.attest(await t.wire())).rejects.toThrow("attester_bad_signature");
    expect(t.log.size()).toBe(0);
  });

  it("old single-signature receipts still verify next to batched ones", async () => {
    const t = await setup();
    const single = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: t.logKey, attester: t.local, signerResolver: t.local.signerResolver });
    const w = await t.wire();
    const r = await single.attest(w);
    expect(r.batch).toBeUndefined();
    expect(await t.verify(r, w)).toMatchObject({ ok: true });
  });

  it("the attester worker signs a batch through KMS with one Sign call", async () => {
    const mock = new MockKms({ region: "us-east-1", credentials: { accessKeyId: "A", secretAccessKey: "S" } });
    const attPk = mock.createKey("alias/attester");
    const [sender, recipient, registry, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
    const NOW = Date.now();
    const env: AttesterWorkerEnv = {
      VERNOT_ATTESTER_PK: b64url(attPk), VERNOT_REGISTRY_PK: b64url(registry.publicKey), VERNOT_ATTESTER_KMS_KEY_ID: "alias/attester",
      VERNOT_KMS_REGION: "us-east-1", VERNOT_KMS_ACCESS_KEY_ID: "A", VERNOT_KMS_SECRET_ACCESS_KEY: "S", VERNOT_KMS_ENDPOINT: "https://kms.mock.test/",
    };
    const stored = {
      key_id: sender.keyId, public_key_b64: btoa(String.fromCharCode(...sender.publicKey)), algorithm: "ML-DSA-44" as const, agent_id: "a", owner: "o",
      registered_at: "2026-12-01T00:00:00.000Z", expires_at: "2027-12-01T00:00:00.000Z", revoked_at: null,
    };
    const sr = signRecord(stored, registry.secretKey, NOW);
    const binding = {
      attest: async () => ({ ok: false as const, code: "unused" }),
      attestBatch: (req: Parameters<typeof handleAttestBatchRequest>[0]) => handleAttestBatchRequest(structuredClone(req), env, Date.now(), mock.fetch),
    };
    const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
    const log = new ReceiptLog({
      store: new MemoryLogStore(), origin: ORIGIN, logKey, signerResolver: signers, batch: { windowMs: 10, maxSize: 64 },
      attester: new ServiceAttester(binding, attPk, async (id) => (id === sender.keyId ? sr : null)),
    });
    const wires = await Promise.all(Array.from({ length: 10 }, () => encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId)));
    const receipts = await Promise.all(wires.map((w) => log.attest(w)));
    expect(mock.calls.filter((c) => c.action === "Sign").length).toBe(1);
    const v = await verifyReceipt(receipts[7], wires[7], {
      resolver: { resolve: (id: string) => (id === receipts[7].attestation.attester_key_id ? { ...rec(sender), key_id: id, public_key: attPk } : null) },
      logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers,
    });
    expect(v).toMatchObject({ ok: true });
  });
});
