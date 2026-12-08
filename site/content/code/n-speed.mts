/**
 * Is VERNOT-N always slower? Unsigned N against JSON, signed N (NQ v2) against signed J (SJ1),
 * and end to end with transfer time on a 1 Mbps and a 100 Mbps link. Medians of 5 timed runs.
 * Run from the reference repo root as benchmark/_nspeed.mts:
 *   npx tsx benchmark/_nspeed.mts site/vernot/content/data/n-speed.json
 */
import { writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { encodeVernotN, decodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair, computeKeyId } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { signJ, sjSigningInput, SJ_CONTEXT } from "../src/vernot/signedJ";

const te = new TextEncoder();
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const fromB64url = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));
const ts = "2026-12-04T06:00:00.000Z";
async function mk(id: string, type: string, content: string, metadata: Record<string, unknown>): Promise<VernotJ> {
  const m = { id, type, content, confidence: 0.95, metadata, timestamp: ts, signature: "" } as VernotJ;
  m.signature = await signMessage(m.id, m.type, m.content, m.timestamp);
  return m;
}
const para = "The carrier confirmed pickup at 08:00 with a dry van, rate held at the quoted amount, fuel surcharge per the agreed table. ";
const MSGS = [
  ["small", await mk("resp_3f9a0c12be44", "approval_granted", "Approved. Book the load at the quoted rate.", { deal_id: "deal_7f21" })],
  ["medium", await mk("resp_9b1e2f7a0c33", "agent_output", para.repeat(5), { deal_id: "deal_7f21", lane: "CHI-DAL", equipment_type: "dry_van" })],
  ["large", await mk("resp_1c4d8e2b9a77", "agent_output", para.repeat(66), { deal_id: "deal_7f21", report: "weekly" })],
] as const;

async function median(fn: () => unknown, ms = 150): Promise<number> {
  const runs: number[] = [];
  for (let r = 0; r < 5; r++) {
    let n = 0; const t0 = performance.now();
    while (performance.now() - t0 < ms) { await fn(); n++; }
    runs.push(((performance.now() - t0) * 1000) / n);
  }
  return runs.sort((a, b) => a - b)[2];
}
const us = (x: number) => Math.round(x * 100) / 100;
const linkUs = (bytes: number, mbps: number) => (bytes * 8) / mbps; // microseconds

const kp = await generateMLDSA44KeyPair();
const to = await computeKeyId((await generateMLDSA44KeyPair()).publicKey);
const out: Record<string, unknown>[] = [];
for (const [key, m] of MSGS) {
  const json = JSON.stringify(m);
  const n = await encodeVernotN(m);
  const nq = await encodeVernotNQ2(m, kp.secretKey, kp.publicKey, to);
  const nqEnv = JSON.stringify({ vernot: 1, format: "NQ2", key_id: "0".repeat(64), wire: b64url(nq) });
  const sj = await signJ(m, { alg: "ML-DSA-44", secretKey: kp.secretKey, publicKey: kp.publicKey }, to);
  const sjText = JSON.stringify(sj);
  const row = {
    key, j_bytes: te.encode(json).length, n_bytes: n.length,
    unsigned_us: {
      json_encode: us(await median(() => JSON.stringify(m))), json_decode: us(await median(() => JSON.parse(json))),
      n_encode: us(await median(() => encodeVernotN(m))), n_decode: us(await median(() => decodeVernotN(n))),
    },
    signed_bytes: { nq2_raw: nq.length, nq2_envelope: te.encode(nqEnv).length, sj1: te.encode(sjText).length },
    signed_us: {
      nq2_sign: us(await median(() => encodeVernotNQ2(m, kp.secretKey, kp.publicKey, to))),
      nq2_verify: us(await median(() => decodeVernotNQ2(nq, kp.publicKey, { recipientKeyIds: [to] }))),
      sj1_sign: us(await median(async () => JSON.stringify(await signJ(m, { alg: "ML-DSA-44", secretKey: kp.secretKey, publicKey: kp.publicKey }, to)))),
      sj1_verify: us(await median(() => { const e = JSON.parse(sjText); const { sig, ...rest } = e; return ml_dsa44.verify(fromB64url(sig), sjSigningInput(rest), kp.publicKey, { context: SJ_CONTEXT }); })),
    },
  };
  const tx = (b: number) => ({ mbps1: us(linkUs(b, 1)), mbps100: us(linkUs(b, 100)) });
  Object.assign(row, { transfer_us: { j: tx(row.j_bytes), n: tx(row.n_bytes), nq2_raw: tx(row.signed_bytes.nq2_raw), nq2_envelope: tx(row.signed_bytes.nq2_envelope), sj1: tx(row.signed_bytes.sj1) } });
  out.push(row);
}
const result = { node: process.version, generated_at: new Date().toISOString(), rows: out };
writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 1));
