// Vectors for batch signing (spec 8.6) and stream signing (spec 8.7). Deterministic ML-DSA-44
// (rnd = 32 zero bytes), so running it twice gives the same file. Needs only @noble packages.
//   node test-vectors/generate-batch-stream-vectors.mjs
import { writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";

const te = new TextEncoder();
const hex = (b) => Buffer.from(b).toString("hex");
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const u8 = (n) => new Uint8Array([n]);
const u16 = (n) => new Uint8Array([n >> 8, n & 255]);
const u32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u64 = (n) => cat(u32(Math.floor(n / 2 ** 32)), u32(n >>> 0));
const H = (...a) => sha256(cat(...a));

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const signer = ml_dsa44.keygen(sha256(te.encode("vernot test batch-stream signer")));
const keyId = sha256(signer.publicKey);
const to = sha256(te.encode("vernot test batch-stream recipient key id"));
const sign = (msg, ctx) => ml_dsa44.sign(msg, signer.secretKey, { context: te.encode(ctx), extraEntropy: false });

// VERNOT-N body (spec 7.1) without the digest: literal id, no metadata. First byte set by the caller.
function body(first, { type = 0x31, id, ts, content }) {
  const i = te.encode(id), c = te.encode(content);
  return cat(u8(first), u8(type), u16(0xffff), u8(0), u16(i.length), i, u64(ts), u16(c.length), c, u16(0));
}

// RFC 9162 2.1.1 tree hash and 2.1.3 inclusion proof.
const leafHash = (d) => H(u8(0), d);
const node = (l, r) => H(u8(1), l, r);
const split = (n) => { let k = 1; while (k * 2 < n) k *= 2; return k; };
function mth(leaves) { if (leaves.length === 1) return leaves[0]; const k = split(leaves.length); return node(mth(leaves.slice(0, k)), mth(leaves.slice(k))); }
function path(m, leaves) {
  if (leaves.length === 1) return [];
  const k = split(leaves.length);
  return m < k ? [...path(m, leaves.slice(0, k)), mth(leaves.slice(k))] : [...path(m - k, leaves.slice(k)), mth(leaves.slice(0, k))];
}
// RFC 9162 2.1.3.2 verification; returns the root or null.
function rootFromPath(i, n, leaf, p) {
  if (i >= n) return null;
  let fn = i, sn = n - 1, r = leaf;
  for (const q of p) {
    if (sn === 0) return null;
    if ((fn & 1) === 1 || fn === sn) { r = node(q, r); if ((fn & 1) === 0) while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; } }
    else r = node(r, q);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 ? r : null;
}

// ── Batch ──
function makeBatch(msgs, batchId) {
  const Ps = msgs.map((m) => body(0x14, m));
  const leaves = Ps.map((P) => leafHash(cat(to, P)));
  const root = mth(leaves);
  const n = msgs.length;
  const BH = cat(u8(0x14), u8(0x01), keyId, batchId, u32(n), u64(T0), root);
  const sig = sign(BH, "vernot-nb-v1");
  const wires = Ps.map((P, i) => {
    const p = path(i, leaves);
    if (hex(rootFromPath(i, n, leaves[i], p)) !== hex(root)) throw new Error("proof self-check");
    return cat(u8(0x14), u8(0x01), u8(p.length), u32(i), u32(n), u64(T0), batchId, keyId, to, ...p, sig, P.slice(1));
  });
  return { root, BH, wires };
}
const msgs = [0, 1, 2, 3, 4].map((i) => ({ id: `log-000${i}`, ts: T0 + i * 1000, content: `reading ${i}` }));
const batch = makeBatch(msgs, sha256(te.encode("batch id 1")).slice(0, 16));
const tamper = (w, at, x = 1) => { const c = Uint8Array.from(w); c[at] ^= x; return c; };
// Header offsets: alg 1, k 2, i 3, n 7, signed_at 11, batch_id 19, key_id 35, to 67, path 99.
const w2 = batch.wires[2];
const t2 = { kOff: 2, iOff: 3, nOff: 7 };
const toolBatch = makeBatch([{ type: 0x32, id: "cmd-0001", ts: T0, content: "{\"name\":\"stop\"}" }], sha256(te.encode("batch id 2")).slice(0, 16));
const setU32 = (w, off, v) => { const c = Uint8Array.from(w); c.set(u32(v), off); return c; };
const batch_vectors = [
  ...batch.wires.map((w, i) => ({ description: `message ${i} of 5`, wire: hex(w), expect: "verified" })),
  { description: "message 2, content byte changed", wire: hex(tamper(w2, w2.length - 4)), expect: "bad_signature" },
  { description: "message 2 claiming index 3", wire: hex(setU32(w2, t2.iOff, 3)), expect: "bad_signature" },
  { description: "message 2 claiming index 5 of 5", wire: hex(setU32(w2, t2.iOff, 5)), expect: "invalid_message" },
  { description: "message 2 claiming size 0", wire: hex(setU32(w2, t2.nOff, 0)), expect: "invalid_message" },
  { description: "message 2 with one proof hash removed", wire: hex(cat(w2.slice(0, 2), u8(2), w2.slice(3, 99), w2.slice(99 + 32))), expect: "invalid_message" },
  { description: "a tool_call in a batch", wire: hex(toolBatch.wires[0]), expect: "format_not_allowed" },
];

// ── Stream ──
const streamId = sha256(te.encode("stream id 1")).slice(0, 16);
const c0 = H(te.encode("vernot-ns-v1"), u8(0), u8(0x01), keyId, to, streamId, u64(T0));
const frames = [1, 2, 3, 4].map((j) => body(0x15, { type: 0x35, id: `tel-000${j}`, ts: T0 + j * 100, content: `pos ${j}` }));
const chain = [c0];
frames.forEach((P, k) => chain.push(H(chain[k], u32(k + 1), sha256(P))));
const frame = (j, P = frames[j - 1]) => cat(u8(0x15), u8(0x02), streamId, u32(j), u32(P.length), P);
function checkpoint(j, end = false, c = chain[j]) {
  const unsigned = cat(u8(0x15), u8(0x03), u8(end ? 1 : 0), u8(0x01), keyId, to, streamId, u64(T0), u32(j), c);
  return cat(unsigned, sign(unsigned, "vernot-ns-v1"));
}
const ok = [checkpoint(0), frame(1), frame(2), checkpoint(2), frame(3), frame(4), checkpoint(4, true)];
const changed = Uint8Array.from(frames[2]); changed[changed.length - 3] ^= 1;
const S = (records) => records.map(hex);
const stream_vectors = [
  { description: "intact stream", records: S(ok), delivered: [1, 2, 3, 4], result: "ok" },
  { description: "frame 3 dropped", records: S([ok[0], ok[1], ok[2], ok[3], ok[5], ok[6]]), delivered: [1, 2], result: "invalid_message" },
  { description: "frames 3 and 4 swapped", records: S([ok[0], ok[1], ok[2], ok[3], ok[5], ok[4], ok[6]]), delivered: [1, 2], result: "invalid_message" },
  { description: "frame 2 repeated", records: S([ok[0], ok[1], ok[2], ok[2], ok[3]]), delivered: [], result: "invalid_message" },
  { description: "frame 3 content changed", records: S([ok[0], ok[1], ok[2], ok[3], frame(3, changed), ok[5], ok[6]]), delivered: [1, 2], result: "bad_signature" },
  { description: "closed before the end checkpoint", records: S(ok.slice(0, 6)), delivered: [1, 2], result: "truncated" },
  { description: "frame after the end checkpoint", records: S([...ok, frame(5, frames[0])]), delivered: [1, 2, 3, 4], result: "invalid_message" },
  { description: "frame before the opening checkpoint", records: S([ok[1], ...ok]), delivered: [], result: "invalid_message" },
];

const out = {
  spec: "draft-cipherandrow-vernot-00",
  note: "Batch (8.6) and stream (8.7) signing. Deterministic ML-DSA-44 (rnd = 32 zero bytes); hedged signatures verify the same way. Test keys only. The verifier's own key ID is `to`, its clock is 2026-12-03T12:00:01.000Z, W and K are the defaults, NB and NS are in the signer's formats and allowed by policy, and each vector starts with an empty seen-set.",
  signer_seed_hex: hex(sha256(te.encode("vernot test batch-stream signer"))),
  signer_public_key_hex: hex(signer.publicKey),
  signer_key_id: hex(keyId),
  to: hex(to),
  batch: { section: "8.6", n: 5, root: hex(batch.root), header_hex: hex(batch.BH), vectors: batch_vectors },
  stream: {
    section: "8.7", stream_id: hex(streamId), started_at_ms: T0, chain: chain.map(hex),
    note: "records are delivered in order; delivered lists the frames passed on as verified; result is the stream's end state.",
    vectors: stream_vectors,
  },
};
writeFileSync(new URL("./vernot-batch-stream.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote test-vectors/vernot-batch-stream.json");
