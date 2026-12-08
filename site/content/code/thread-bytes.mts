/**
 * Bytes on the wire as a run of messages from one agent to another grows: plain JSON, plain N,
 * signed one by one (NQ v2), one batch (NB) and one stream (NS, a frame every 4 ms, so checkpoints
 * come every 256 frames). Totals come from the real encoders, not formulas.
 * Run from the reference repo root as benchmark/_thread.mts:
 *   npx tsx benchmark/_thread.mts site/vernot/content/data/thread-bytes.json
 */
import { writeFileSync } from "node:fs";
import { encodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair, computeKeyId } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { signBatch, StreamSigner } from "../src/vernot/batchStream";

const te = new TextEncoder();
const kp = await generateMLDSA44KeyPair();
const to = await computeKeyId((await generateMLDSA44KeyPair()).publicKey);
const signer = { alg: "ML-DSA-44" as const, secretKey: kp.secretKey, publicKey: kp.publicKey };
const msg = async (i: number): Promise<VernotJ> => {
  const m = { id: "msg_" + (0x10000000 + i).toString(16) + "a0b1", type: "task_update", timestamp: new Date(Date.UTC(2026, 11, 4, 15, 30, 0, i)).toISOString(),
    confidence: 0.99, content: `Pallet ${1000 + i} scanned at dock 4, temperature 3.8 C, seal intact.`,
    metadata: { dock: "4", reading_c: 3.8, seal: "intact" }, signature: "" } as VernotJ;
  m.signature = await signMessage(m.id, m.type, m.content, m.timestamp);
  return m;
};
const sizes = [1, 4, 16, 64, 256, 1024, 4096];
const all = await Promise.all(Array.from({ length: Math.max(...sizes) }, (_, i) => msg(i)));
const sum = (a: Uint8Array[]) => a.reduce((s, w) => s + w.length, 0);
const rows = [];
for (const n of sizes) {
  const ms = all.slice(0, n);
  const json = ms.reduce((s, m) => s + te.encode(JSON.stringify(m)).length, 0);
  const plainN = sum(await Promise.all(ms.map((m) => encodeVernotN(m))));
  // One signature per message: measured on the first 64, then scaled (each NQ2 wire is the same length here).
  const sample = await Promise.all(ms.slice(0, 64).map((m) => encodeVernotNQ2(m, kp.secretKey, kp.publicKey, to)));
  const signed = Math.round((sum(sample) / sample.length) * n);
  const batch = sum(await signBatch(ms.map((m) => ({ msg: m, to })), signer, { signedAt: Date.UTC(2026, 11, 4, 15, 30) }));
  let clock = Date.UTC(2026, 11, 4, 15, 30);
  const s = new StreamSigner(signer, to, { startedAt: clock, now: () => clock });
  const recs = [s.open()];
  for (const m of ms) { clock += 4; recs.push(...s.frame(m)); }
  const f = s.flush(); if (f) recs.push(f); recs.push(s.end());
  rows.push({ messages: n, json, n: plainN, signed, batch, stream: sum(recs) });
}
const out = { node: process.version, message_j_bytes: te.encode(JSON.stringify(all[0])).length, frame_ms: 4, rows };
writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + "\n");
console.table(rows.map((r) => ({ ...r, json_pm: Math.round(r.json / r.messages), signed_pm: Math.round(r.signed / r.messages), batch_pm: Math.round(r.batch / r.messages), stream_pm: Math.round(r.stream / r.messages) })));
