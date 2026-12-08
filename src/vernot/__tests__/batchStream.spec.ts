// Batch (spec 8.6) and stream (spec 8.7) signing against test-vectors/vernot-batch-stream.json.
import { describe, it, expect } from "vitest";
import V from "../../../test-vectors/vernot-batch-stream.json";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { signBatch, verifyBatchMessage, StreamSigner, StreamReceiver, proofLength, type BatchSigner } from "../batchStream";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import { compositeKeygen } from "../composite";
import { hexToBytes } from "../codebook";
import { vernot, createIdentity, publicRecord } from "../sdk";

const NOW = Date.parse("2026-12-03T12:00:01.000Z");
const now = () => NOW;

function record(keyId: string, pk: Uint8Array, algorithm: KeyRecord["algorithm"] = "ML-DSA-44"): KeyRecord {
  return {
    key_id: keyId, public_key: pk, algorithm, agent_id: "a", owner: "o",
    registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null,
    formats: algorithm === "ML-DSA-44" ? ["NQ", "NB", "NS"] : ["NQ4", "NB", "NS"],
  };
}
const vecResolver = () => new StaticKeyResolver([record(V.signer_key_id, hexToBytes(V.signer_public_key_hex))]);

describe("batch vectors (spec 8.6)", () => {
  for (const v of V.batch.vectors) {
    it(v.description, async () => {
      const r = await verifyBatchMessage(hexToBytes(v.wire), {
        resolver: vecResolver(), recipientKeyIds: [V.to], allowBatch: true, mode: "live",
        replayGuard: new ReplayGuard({ now }), now,
      });
      expect(r.verified ? "verified" : r.rejectReason).toBe(v.expect);
    });
  }

  it("refuses batches unless policy allows them", async () => {
    const r = await verifyBatchMessage(hexToBytes(V.batch.vectors[0].wire), { resolver: vecResolver(), recipientKeyIds: [V.to], mode: "live", now });
    expect(r.verified).toBe(false);
    expect(r.rejectReason).toBe("format_not_allowed");
  });

  it("refuses a key that does not list NB", async () => {
    const rec = { ...record(V.signer_key_id, hexToBytes(V.signer_public_key_hex)), formats: ["NQ"] };
    const r = await verifyBatchMessage(hexToBytes(V.batch.vectors[0].wire), { resolver: new StaticKeyResolver([rec]), recipientKeyIds: [V.to], allowBatch: true, mode: "live", now });
    expect(r.rejectReason).toBe("format_not_allowed");
  });

  it("matches RFC 9162 proof lengths", () => {
    expect([proofLength(0, 1), proofLength(2, 5), proofLength(4, 5), proofLength(6, 7), proofLength(0, 8)]).toEqual([0, 3, 1, 2, 3]);
  });
});

describe("stream vectors (spec 8.7)", () => {
  for (const v of V.stream.vectors) {
    it(v.description, async () => {
      const rx = new StreamReceiver({ resolver: vecResolver(), recipientKeyIds: [V.to], allowStream: true, replayGuard: new ReplayGuard({ now }), now });
      const delivered: string[] = [];
      let error: string | undefined, ended = false;
      for (const rec of v.records) {
        const s = await rx.push(hexToBytes(rec));
        delivered.push(...s.delivered.map((m) => m.id));
        if (s.ended) ended = true;
        if (s.error) { error = s.error; break; }
      }
      if (!error) { const s = rx.close(); delivered.push(...s.delivered.map((m) => m.id)); error = s.error; }
      expect(delivered).toEqual(v.delivered.map((j: number) => `tel-000${j}`));
      expect(error ?? "ok").toBe(v.result);
      if (v.result === "ok") expect(ended).toBe(true);
    });
  }
});

function roundtrip(signer: BatchSigner, rec: KeyRecord) {
  const to = rec.key_id;
  const resolver = new StaticKeyResolver([rec]);
  return { to, resolver };
}

describe("roundtrip with hedged signatures", () => {
  const ml = ml_dsa44.keygen(new Uint8Array(32).fill(7));
  const cp = compositeKeygen(new Uint8Array(64).fill(9));
  const keyIdOf = (pk: Uint8Array) => Array.from(sha256(pk), (b) => b.toString(16).padStart(2, "0")).join("");
  const cases: [string, BatchSigner, KeyRecord][] = [
    ["ML-DSA-44", { alg: "ML-DSA-44", ...ml }, record(keyIdOf(ml.publicKey), ml.publicKey)],
    ["composite", { alg: "MLDSA44-Ed25519", ...cp }, record(keyIdOf(cp.publicKey), cp.publicKey, "MLDSA44-Ed25519")],
  ];
  for (const [name, signer, rec] of cases) {
    it(`${name} batch of 37, one signature check with the cache`, async () => {
      const { to, resolver } = roundtrip(signer, rec);
      const items = Array.from({ length: 37 }, (_, i) => ({ to, msg: { type: "agent_output", id: `l${i}`, timestamp: new Date(NOW - 500).toISOString(), content: `row ${i}`, signature: "", confidence: null, metadata: {} } }));
      const wires = await signBatch(items, signer, { signedAt: NOW - 500 });
      const cache = new Set<string>();
      const guard = new ReplayGuard({ now });
      for (let i = 0; i < wires.length; i++) {
        const r = await verifyBatchMessage(wires[i], { resolver, recipientKeyIds: [to], allowBatch: true, mode: "live", replayGuard: guard, now, cache });
        expect(r.rejectReason).toBeUndefined();
        expect(r.msg?.id).toBe(`l${i}`);
      }
      expect(cache.size).toBe(1);
      const again = await verifyBatchMessage(wires[3], { resolver, recipientKeyIds: [to], allowBatch: true, mode: "live", replayGuard: guard, now, cache });
      expect(again.rejectReason).toBe("replay");
    });

    it(`${name} stream with automatic checkpoints`, async () => {
      const { to, resolver } = roundtrip(signer, rec);
      let t = NOW - 900;
      const tx = new StreamSigner(signer, to, { startedAt: NOW - 900, now: () => t });
      const rx = new StreamReceiver({ resolver, recipientKeyIds: [to], allowStream: true, replayGuard: new ReplayGuard({ now }), now: () => t });
      const got: string[] = [];
      const feed = async (recs: Uint8Array[]) => { for (const r of recs) { const s = await rx.push(r); expect(s.error).toBeUndefined(); got.push(...s.delivered.map((m) => m.id)); } };
      await feed([tx.open()]);
      for (let j = 1; j <= 600; j++) await feed(tx.frame({ type: "task_update", id: `f${j}`, timestamp: new Date(t).toISOString(), content: `x${j}`, signature: "", confidence: null, metadata: {} }));
      await feed([tx.end()]);
      expect(got.length).toBe(600);
      expect(got[599]).toBe("f600");
      expect(rx.close().error).toBeUndefined();
    });
  }

  it("never batches or streams an action", async () => {
    const s: BatchSigner = { alg: "ML-DSA-44", ...ml };
    await expect(signBatch([{ to: "00".repeat(32), msg: { type: "tool_call", id: "c", timestamp: new Date(NOW).toISOString(), content: "{}", signature: "", confidence: null, metadata: {} } }], s)).rejects.toThrow(/format_not_allowed/);
  });
});

describe("SDK facade (opt-in)", () => {
  const m = (id: string, type = "agent_output") => ({ id, type, content: id, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });
  it("signBatch/verifyBatch and openStream/receiveStream", async () => {
    const a = await createIdentity(), b = await createIdentity({ hybrid: true });
    const ra = { ...publicRecord(a), formats: ["NQ", "NQ2", "NB", "NS"] };
    const tx = vernot({ identity: a, peers: [] });
    const rx = vernot({ identity: b, peers: [ra], allowBatch: true, allowStream: true });
    const off = vernot({ identity: b, peers: [ra] });
    const wires = await tx.signBatch([m("a"), m("b"), m("c")].map((msg) => ({ msg, to: b.keyId })));
    expect((await off.verifyBatch(wires[0])).rejectReason).toBe("format_not_allowed");
    for (const w of wires) expect((await rx.verifyBatch(w)).verified).toBe(true);
    const s = tx.openStream(b.keyId), r = rx.receiveStream();
    const recs = [s.open(), ...s.frame(m("t1", "task_update")), ...s.frame(m("t2", "task_update")), s.end()];
    const got: string[] = [];
    for (const x of recs) got.push(...(await r.push(x)).delivered.map((d) => d.id));
    expect(got).toEqual(["t1", "t2"]);
  });
});

describe("stream key checks after open (spec 8.7)", () => {
  async function openStream(rec: KeyRecord, k: { secretKey: Uint8Array; publicKey: Uint8Array }, clock: { t: number }) {
    const nowFn = () => clock.t;
    const to = "ab".repeat(32);
    const tx = new StreamSigner({ alg: "ML-DSA-44", secretKey: k.secretKey, publicKey: k.publicKey }, to, { now: nowFn });
    const rx = new StreamReceiver({ resolver: { resolve: () => ({ ...rec }) }, recipientKeyIds: [to], allowStream: true, replayGuard: new ReplayGuard({ now: nowFn }), now: nowFn });
    expect((await rx.push(tx.open())).error).toBeUndefined();
    const send = async (content: string) => {
      const msg = { id: `evt_${content}`, type: "agent_message", content, confidence: null, metadata: {}, timestamp: new Date(clock.t).toISOString(), signature: "" };
      for (const r of tx.frame(msg as never)) expect((await rx.push(r)).error).toBeUndefined();
      return rx.push(tx.flush()!);
    };
    return send;
  }
  const setup = () => {
    const k = ml_dsa44.keygen();
    const keyId = Buffer.from(sha256(k.publicKey)).toString("hex");
    return { k, rec: record(keyId, k.publicKey), clock: { t: Date.parse("2026-12-03T12:00:00.000Z") } };
  };

  it("ends an open stream once its key is revoked", async () => {
    const { k, rec, clock } = setup();
    const send = await openStream(rec, k, clock);
    expect((await send("before")).delivered.map((m) => m.content)).toEqual(["before"]);
    rec.revoked_at = rec.compromised_since = "2026-12-03T12:00:01.000Z";
    clock.t += 2_000;
    const step = await send("after");
    expect(step.error).toBe("key_revoked");
    expect(step.delivered).toEqual([]);
  });

  it("ends an open stream once its key expires", async () => {
    const { k, rec, clock } = setup();
    rec.expires_at = "2026-12-03T12:00:05.000Z";
    const send = await openStream(rec, k, clock);
    clock.t += 10_000;
    expect((await send("late")).error).toBe("key_expired");
  });

  it("ends a stream older than 24 hours with stale", async () => {
    const { k, rec, clock } = setup();
    const send = await openStream(rec, k, clock);
    clock.t += 24 * 3_600_000 + 1;
    expect((await send("old")).error).toBe("stale");
  });
});
