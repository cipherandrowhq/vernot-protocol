// Vectors for the places the build-from-spec test had to guess (test-vectors/from-spec/README.md).
// Deterministic: running it twice gives the same file. Needs only @noble/post-quantum and @noble/hashes.
//   node test-vectors/generate-gap-vectors.mjs
import { writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";

const te = new TextEncoder();
const hex = (b) => Buffer.from(b).toString("hex");
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const u16 = (n) => new Uint8Array([n >> 8, n & 255]);
const u32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u64 = (n) => cat(u32(Math.floor(n / 2 ** 32)), u32(n >>> 0));

// ── JCS numbers (RFC 8785 3.2.2.3: the ECMAScript Number-to-String algorithm) ──
const f64 = (bitsHex) => Buffer.from(bitsHex, "hex").readDoubleBE(0);
const bitsOf = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return b.toString("hex"); };
const NUMBER_BITS = [
  "0000000000000000", "8000000000000000", "3ff0000000000000", "bff0000000000000",
  "3fb999999999999a", "3fc999999999999a", "3fd3333333333334", "4000cccccccccccd",
  "4012000000000000", "3e7ad7f29abcaf48", "3eb0c6f7a0b5ed8d", "444b1ae4d6e2ef50",
  "44b52d02c7e14af6", "44b52d02c7e14af7", "4340000000000001", "7fefffffffffffff",
  "0000000000000001", "0010000000000000", "41b2a05f20000000", "c4b52d02c7e14af6",
  "4415af1d78b58c40", "3ea5d08b5c3a3c6a",
];
const jcs_numbers = NUMBER_BITS.map((b) => ({ binary64_hex: b, jcs: JSON.stringify(f64(b)) }));
for (const v of jcs_numbers) if (bitsOf(Number(v.jcs)) !== v.binary64_hex && v.binary64_hex !== "8000000000000000") throw new Error(`round trip ${v.binary64_hex}`);

const jcs_objects = [
  { input: '{"b":1,"a":{"z":2.10,"\\u00e9":true,"A":null},"\\ud83d\\ude00":"x","\\ufb33":1e0}',
    note: "members sorted by UTF-16 code units at every level; U+1F600 (surrogates d83d de00) sorts before U+FB33" },
  { input: '{"n":{"a":1.50E-7,"b":-0.0,"c":0.000001,"d":1e2,"e":12345678.90,"f":9007199254740991}}', note: "number forms; -0 is written 0" },
].map((v) => {
  const sort = (x) => Array.isArray(x) ? x.map(sort) : x && typeof x === "object"
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
  const ser = (x) => Array.isArray(x) ? `[${x.map(ser).join(",")}]` : x && typeof x === "object"
    ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${ser(x[k])}`).join(",")}}` : JSON.stringify(x);
  return { ...v, jcs: ser(sort(JSON.parse(v.input))) };
});

// ── I-JSON numbers (Section 4): what a receiver of JSON text accepts ──
const ijson_numbers = [
  ["2.10", true], ["1e2", true], ["-0.0", true], ["0.1", true], ["9007199254740991", true], ["-9007199254740991", true],
  ["1.5e-300", true], ["0.30000000000000004", true],
  ["9007199254740992", false, "integer beyond 2^53 - 1"], ["1E30", false, "integer beyond 2^53 - 1"],
  ["1.5e300", false, "integer beyond 2^53 - 1"], ["100.4999999999999999999", false, "not the value of its binary64"],
  ["0.3000000000000000444", false, "not the value of its binary64"], ["1e400", false, "outside binary64"],
].map(([literal, accept, why]) => ({ literal, json: `{"x":${literal}}`, accept, ...(why ? { why } : {}) }));

// ── HashML-DSA-44 with SHA-256, deterministic (FIPS 204 Algorithm 4, rnd = 32 zero bytes) ──
const SHA256_OID = Uint8Array.from([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);
const hashSigner = ml_dsa44.prehash(sha256);
const seed = sha256(te.encode("vernot gap vector hashmldsa"));
const { publicKey, secretKey } = ml_dsa44.keygen(seed);
const hashmldsa44 = [
  { message: "", ctx: "vernot-nq-v3" },
  { message: "abc", ctx: "vernot-nq-v3" },
  { message: "x".repeat(70000), ctx: "vernot-bqe-v4", note: "message is 'x' repeated 70000 times" },
].map(({ message, ctx, note }) => {
  const m = te.encode(message);
  const c = te.encode(ctx);
  const mPrime = cat(new Uint8Array([0x01, c.length]), c, SHA256_OID, sha256(m));
  const sig = hashSigner.sign(m, secretKey, { context: c, extraEntropy: false });
  if (!hashSigner.verify(sig, m, publicKey, { context: c })) throw new Error("hashmldsa verify");
  if (hex(ml_dsa44.internal.sign(mPrime, secretKey, { extraEntropy: false })) !== hex(sig)) throw new Error("M' mismatch");
  if (ml_dsa44.verify(sig, m, publicKey, { context: c })) throw new Error("pure mode accepted a pre-hash signature");
  return {
    ...(note ? { note } : { message_utf8: message }), message_sha256: hex(sha256(m)), ctx_utf8: ctx,
    m_prime_hex: hex(mPrime), signature_hex: hex(sig),
  };
});

// ── VERNOT-N decode: which error wins (Section 7.1) ──
const lit = (s) => { const b = te.encode(s); return cat(new Uint8Array([0]), u16(b.length), b); };
function nWire({ type = 0x01, conf = 0xffff, id = lit("neg-0001"), ts = 1764763200000, content = "hello", meta = u16(0), extra = new Uint8Array(0) } = {}) {
  const c = te.encode(content);
  return cat(new Uint8Array([0x0e, type]), u16(conf), id, u64(ts), u16(c.length), c, meta, extra, new Uint8Array(32));
}
const metaKey = (keyByte) => cat(u16(1), new Uint8Array([keyByte, 0x00]));
const n_decode_precedence = [
  { description: "type 0x7e and confidence 10001: type comes first", wire: nWire({ type: 0x7e, conf: 10001 }), error: "unknown_type" },
  { description: "confidence 10001 and an unknown key code: confidence comes first", wire: nWire({ conf: 10001, meta: metaKey(0x8c) }), error: "invalid_message" },
  { description: "key byte 0x80 (code 0x00)", wire: nWire({ meta: metaKey(0x80) }), error: "unknown_metadata_key" },
  { description: "key code 0x0c (reserved in the core codebook)", wire: nWire({ meta: metaKey(0x8c) }), error: "unknown_metadata_key" },
  { description: "key code 0x20 (industry codebook, not interoperable)", wire: nWire({ meta: metaKey(0xa0) }), error: "unknown_metadata_key" },
  { description: "key first byte 0x05 (reserved)", wire: nWire({ meta: metaKey(0x05) }), error: "invalid_message" },
  { description: "unknown key code whose value runs past the body: the key comes first", wire: nWire({ meta: cat(u16(1), new Uint8Array([0x8c, 0x03, 0xff, 0xff])) }), error: "unknown_metadata_key" },
  { description: "empty content and a trailing byte: framing before the Section 4 checks", wire: nWire({ content: "", extra: new Uint8Array([0]) }), error: "invalid_message" },
  { description: "35 bytes with type 0x7e: too short for a header and digest", wire: cat(new Uint8Array([0x0e, 0x7e]), new Uint8Array(33)), error: "truncated" },
].map((v) => ({ ...v, wire: hex(v.wire) }));

// ── BQE suite 0x03 framing: which error wins (Section 9.5 step 2) ──
const A_LEN = 1246, E_AT = 1258;
function bqe({ flags = 0, E = 256, S = 2420, len }) {
  const b = new Uint8Array(len);
  b.set([0x08, 0x01, 0xff, 0xff, 0x03, flags].slice(0, len));
  if (len >= E_AT + 4) b.set(u32(E), E_AT);
  const sAt = E_AT + 4 + E + 16;
  if (len >= sAt + 2) b.set(u16(S), sAt);
  return b;
}
const full = E_AT + 4 + 256 + 16 + 2 + 2420;
const bqe_framing_precedence = [
  { description: "5 bytes", wire: bqe({ len: 5 }), error: "truncated" },
  { description: "flag bit 1 set, wire 10 bytes: flags come before length", wire: bqe({ flags: 2, len: 10 }), error: "invalid_message" },
  { description: "E = 100, wire ends right after E: the fixed minimum (1,280 bytes) comes before E", wire: bqe({ E: 100, len: E_AT + 4 }), error: "truncated" },
  { description: "E = 100 (not a multiple of 256), wire of exactly 1,280 bytes", wire: bqe({ E: 100, len: E_AT + 4 + 16 + 2 }), error: "invalid_message" },
  { description: "E = 256, wire ends one byte into S", wire: bqe({ len: E_AT + 4 + 256 + 16 + 1 }), error: "truncated" },
  { description: "S = 2419, wire ends right after S", wire: bqe({ S: 2419, len: E_AT + 4 + 256 + 16 + 2 }), error: "invalid_message" },
  { description: "S = 2420, wire one byte short", wire: bqe({ len: full - 1 }), error: "truncated" },
  { description: "S = 2420, wire one byte long", wire: bqe({ len: full + 1 }), error: "invalid_message" },
].map((v) => ({ ...v, wire_b64: Buffer.from(v.wire).toString("base64") , wire: undefined }));

// ── Envelope wire alphabet (Section 6.3) ──
const envWire = cat(new Uint8Array([0x11]), new Uint8Array([0xfb, 0xff]), new Uint8Array(3 + 32 + 32 + 2420));
const std = Buffer.from(envWire).toString("base64");
const url = std.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const kid = hex(envWire.slice(envWire.length - 2420 - 32, envWire.length - 2420));
const envelope = [
  { description: "base64url without padding: decodes", envelope: { vernot: 1, format: "NQ2", key_id: kid, wire: url }, result: "decodes" },
  { description: "standard base64 ('+', '/', '=')", envelope: { vernot: 1, format: "NQ2", key_id: kid, wire: std }, error: "invalid_message" },
  { description: "base64url with '=' padding", envelope: { vernot: 1, format: "NQ2", key_id: kid, wire: url + "=" }, error: "invalid_message" },
];
if (!/[+/=]/.test(std)) throw new Error("standard base64 sample has no + / =");

const out = {
  spec: "draft-cipherandrow-vernot-00",
  note: "Vectors for the points the build-from-spec test had to guess. Deterministic. Test keys only.",
  jcs_numbers: { section: "6.1", rule: "RFC 8785 Section 3.2.2.3", vectors: jcs_numbers },
  jcs_objects: { section: "6.1", vectors: jcs_objects },
  ijson_numbers: { section: "4", note: "accept false means invalid_message for VERNOT-J and SJ1, binding_mismatch for plain MCP or A2A JSON (Section 6.4).", vectors: ijson_numbers },
  hashmldsa44_sha256: {
    section: "8.4, 9.7",
    note: "Deterministic HashML-DSA-44 (FIPS 204 Algorithm 4 with rnd = 32 zero bytes, pre-hash SHA-256). The key pair is ML-DSA-44.KeyGen(seed). m_prime is the string pure ML-DSA signs internally: 0x01 || len(ctx) || ctx || DER(OID 2.16.840.1.101.3.4.2.1) || SHA-256(message). VERNOT signers MAY use hedged signing; a verifier must accept both.",
    seed_hex: hex(seed), public_key_sha256: hex(sha256(publicKey)), public_key_hex: hex(publicKey), vectors: hashmldsa44,
  },
  n_decode_precedence: { section: "7.1", note: "Digest bytes are zero; decode does not check them.", vectors: n_decode_precedence },
  bqe_framing_precedence: { section: "9.5", note: "Framing only (Section 13 step 4.1); the bytes carry no valid key, ciphertext or signature.", vectors: bqe_framing_precedence },
  envelope_wire: { section: "6.3", note: "The wire is an NQ version 2 shell; only envelope parsing is under test.", vectors: envelope },
};
writeFileSync(new URL("./vernot-gaps.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote test-vectors/vernot-gaps.json");
