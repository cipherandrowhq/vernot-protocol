/**
 * Optimized path numbers: bytes and signing time per message for one signature each (NQ v2),
 * a batch (NB, spec 8.6) and a stream (NS, spec 8.7), with the same log message.
 * Run from the reference repo root as benchmark/_hv.mts:
 *   npx tsx benchmark/_hv.mts site/vernot/content/data/high-volume.json
 */
import { writeFileSync } from "node:fs";
import { encodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair, computeKeyId } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { signBatch, StreamSigner } from "../src/vernot/batchStream";

const te = new TextEncoder();
const kp = await generateMLDSA44KeyPair();
const rx = await generateMLDSA44KeyPair();
const to = await computeKeyId(rx.publicKey);
const signer = { alg: "ML-DSA-44" as const, secretKey: kp.secretKey, publicKey: kp.publicKey };
const msg = async (i: number): Promise<VernotJ> => {
  const m = { id: "msg_" + (0x10000000 + i).toString(16) + "a0b1", type: "task_update", timestamp: new Date(Date.UTC(2026, 11, 4, 15, 30, 0, i)).toISOString(),
    confidence: 0.99, content: `Pallet ${1000 + i} scanned at dock 4, temperature 3.8 C, seal intact.`,
    metadata: { dock: "4", reading_c: 3.8, seal: "intact" }, signature: "" } as VernotJ;
  m.signature = await signMessage(m.id, m.type, m.content, m.timestamp);
  return m;
};
const one = await msg(0);
const J = te.encode(JSON.stringify(one)).length;
const N = (await encodeVernotN(one)).length;
const nq = await encodeVernotNQ2(one, kp.secretKey, kp.publicKey, to);
let t0 = performance.now(); for (let i = 0; i < 20; i++) await encodeVernotNQ2(one, kp.secretKey, kp.publicKey, to);
const nqMs = (performance.now() - t0) / 20;

const out: Record<string, unknown> = { message: one, j_bytes: J, n_bytes: N,
  single: { bytes_per_msg: nq.length, sign_ms_per_msg: +nqMs.toFixed(3) }, batch: [], stream: [] };

for (const n of [256, 4096]) {
  const items = await Promise.all(Array.from({ length: n }, async (_, i) => ({ msg: await msg(i), to })));
  let wires: Uint8Array[] = [];
  const t = performance.now(); wires = await signBatch(items, signer, { signedAt: Date.UTC(2026, 11, 4, 15, 30) }); const ms = performance.now() - t;
  const total = wires.reduce((a, w) => a + w.length, 0);
  (out.batch as unknown[]).push({ size: n, bytes_per_msg: Math.round(total / n), sign_ms_per_msg: +(ms / n).toFixed(4), signatures: 1 });
}
for (const n of [256, 4096]) {
  let clock = Date.UTC(2026, 11, 4, 15, 30);
  const s = new StreamSigner(signer, to, { startedAt: clock, now: () => clock });
  const recs: Uint8Array[] = [];
  const msgs = await Promise.all(Array.from({ length: n }, (_, i) => msg(i)));
  const t = performance.now();
  recs.push(s.open());
  for (let i = 0; i < n; i++) { clock += 4; recs.push(...s.frame(msgs[i])); }
  const f = s.flush(); if (f) recs.push(f); recs.push(s.end());
  const ms = performance.now() - t;
  const total = recs.reduce((a, w) => a + w.length, 0);
  const sigs = recs.filter(r => r[1] === 0x03).length;
  (out.stream as unknown[]).push({ frames: n, bytes_per_msg: Math.round(total / n), sign_ms_per_msg: +(ms / n).toFixed(4), signatures: sigs, frame_ms: 4 });
}
out.node = process.version;
writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, (k, v) => (k === "message" ? undefined : v), 2));
