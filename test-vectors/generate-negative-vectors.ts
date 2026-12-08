/**
 * VERNOT negative, boundary and freshness vectors (spec: docs/spec/VERNOT-SPEC.md, Section 19).
 *
 * Emits test-vectors/vernot-negative.json. Each MUST-reject rule in the spec has
 * at least one vector, tagged with its section. Keys come from the same seeds as
 * vernot-core.json. Signatures are randomised, so the signed bytes change on every
 * regeneration; the expected results do not.
 *
 *   npx tsx test-vectors/generate-negative-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import type { VernotJ } from "../src/vernot/core";
import { encodeVernotNQ, encodeVernotNQ2 } from "../src/vernot/encoderNQ";
import { encodeVernotBQE } from "../src/vernot/encoderBQE";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const te = new TextEncoder();
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) { out.set(x, o); o += x.length; }
  return out;
};
const u8 = (...b: number[]) => Uint8Array.from(b);
const u16 = (n: number) => u8(n >> 8, n & 0xff);
const u64 = (n: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; };
const f64 = (n: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, n); return b; };
const lp16 = (s: string | Uint8Array) => { const b = typeof s === "string" ? te.encode(s) : s; return cat(u16(b.length), b); };
const seed = (label: string) => { const s = new Uint8Array(32); s.set(te.encode(label).slice(0, 32)); return s; };
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));

// ── VERNOT-N body builder (Section 7.1) ──────────────────────────────────────
const TS = Date.parse("2026-12-03T12:00:00.000Z");
const W = 5 * 60_000;
const K = 30_000;
const rawId = (s: string | Uint8Array) => cat(u8(0x00), lp16(s));
const lit = (k: string) => cat(u8(0x00), lp16(k));
const str = (v: string | Uint8Array) => cat(u8(0x03), lp16(v));
const meta = (...entries: Uint8Array[]) => cat(u16(entries.length), ...entries);
interface Body { ver?: number; type?: number; conf?: number; id?: Uint8Array; ts?: number; content?: Uint8Array; meta?: Uint8Array; tail?: Uint8Array }
const body = (b: Body = {}) => cat(
  u8(b.ver ?? 0x0e, b.type ?? 0x30), u16(b.conf ?? 0xffff),
  b.id ?? rawId("neg-0001"), u64(b.ts ?? TS),
  b.content ? cat(u16(b.content.length), b.content) : lp16("hello"),
  b.meta ?? meta(), b.tail ?? new Uint8Array(0),
);
const nWire = (b: Body = {}) => cat(body(b), new Uint8Array(32)); // digest bytes are zero: decoders reject before reading them

function nested(depth: number): Uint8Array {
  // depth = depth of the innermost object; top-level metadata is depth 0
  let inner = meta();
  for (let i = 0; i < depth; i++) inner = meta(cat(lit("d"), u8(0x05), inner));
  return inner;
}

const N_DECODE: Array<{ description: string; section: string; wire: Uint8Array; expect: string }> = [
  { section: "7.1", description: "three bytes, no room for a header", wire: u8(0x0e, 0x30, 0xff), expect: "truncated" },
  { section: "5.1", description: "type code 0x7e not assigned", wire: nWire({ type: 0x7e }), expect: "unknown_type" },
  { section: "5.1", description: "type code 0x00 never assigned", wire: nWire({ type: 0x00 }), expect: "unknown_type" },
  { section: "7.1", description: "confidence 10001", wire: nWire({ conf: 10001 }), expect: "invalid_message" },
  { section: "7.1", description: "confidence 65534", wire: nWire({ conf: 0xfffe }), expect: "invalid_message" },
  { section: "5.2", description: "ID prefix code 0x09 reserved", wire: nWire({ id: cat(u8(0x09), new Uint8Array(6)) }), expect: "invalid_message" },
  { section: "7.2", description: "raw ID with a compact form", wire: nWire({ id: rawId("req_0123456789ab") }), expect: "invalid_message" },
  { section: "4", description: "empty ID", wire: nWire({ id: rawId("") }), expect: "invalid_message" },
  { section: "7.1", description: "raw ID length runs past the body", wire: nWire({ id: cat(u8(0x00), u16(0xffff), te.encode("x")) }), expect: "truncated" },
  { section: "7.1", description: "ID is invalid UTF-8", wire: nWire({ id: rawId(u8(0x61, 0xc3, 0x28)) }), expect: "invalid_message" },
  { section: "4", description: "ID holds an encoded surrogate (CESU-8)", wire: nWire({ id: rawId(u8(0xed, 0xa0, 0x80)) }), expect: "invalid_message" },
  { section: "7.1", description: "timestamp after 9999-12-31T23:59:59.999Z", wire: nWire({ ts: 253402300800000 }), expect: "invalid_message" },
  { section: "7.1", description: "content length runs past the body", wire: cat(body().slice(0, 4 + 11 + 8), u16(500), te.encode("hi"), new Uint8Array(32)), expect: "truncated" },
  { section: "7.1", description: "content is invalid UTF-8", wire: nWire({ content: u8(0xc3, 0x28) }), expect: "invalid_message" },
  { section: "4", description: "content is only white space", wire: nWire({ content: te.encode(" \t\n") }), expect: "invalid_message" },
  { section: "4", description: "content is only U+0085 (NEL, Unicode White_Space)", wire: nWire({ content: te.encode("\u0085") }), expect: "invalid_message" },
  { section: "4", description: "content is only U+3000 (ideographic space)", wire: nWire({ content: te.encode("\u3000\u00a0") }), expect: "invalid_message" },
  { section: "7.4", description: "metadata key byte 0x01 reserved", wire: nWire({ meta: meta(cat(u8(0x01), u8(0x00))) }), expect: "invalid_message" },
  { section: "5.3", description: "metadata key code 0x0c not assigned", wire: nWire({ meta: meta(cat(u8(0x8c), u8(0x00))) }), expect: "unknown_metadata_key" },
  { section: "5.3", description: "industry key code 0x20 not interoperable", wire: nWire({ meta: meta(cat(u8(0xa0), u8(0x00))) }), expect: "unknown_metadata_key" },
  { section: "5.3", description: "core key written literally", wire: nWire({ meta: meta(cat(lit("deal_id"), str("x"))) }), expect: "invalid_message" },
  { section: "5.4", description: "core value written literally", wire: nWire({ meta: meta(cat(lit("terms_x"), str("NET-30"))) }), expect: "invalid_message" },
  { section: "7.4", description: "value tag 0x04 reserved", wire: nWire({ meta: meta(cat(lit("a"), u8(0x04), u16(0))) }), expect: "invalid_message" },
  { section: "7.4", description: "value tag 0x07 reserved", wire: nWire({ meta: meta(cat(lit("a"), u8(0x07))) }), expect: "invalid_message" },
  { section: "5.4", description: "value code 0x0d not assigned", wire: nWire({ meta: meta(cat(lit("a"), u8(0x02, 0x0d))) }), expect: "unknown_metadata_value" },
  { section: "7.4", description: "boolean byte 0x02", wire: nWire({ meta: meta(cat(lit("a"), u8(0x06, 0x02))) }), expect: "invalid_message" },
  { section: "7.4", description: "number is NaN", wire: nWire({ meta: meta(cat(lit("a"), u8(0x01), f64(NaN))) }), expect: "invalid_message" },
  { section: "7.4", description: "number is +Infinity", wire: nWire({ meta: meta(cat(lit("a"), u8(0x01), f64(Infinity))) }), expect: "invalid_message" },
  { section: "7.4", description: "duplicate key", wire: nWire({ meta: meta(cat(lit("a"), u8(0x00)), cat(lit("a"), u8(0x00))) }), expect: "invalid_message" },
  { section: "7.4", description: "metadata nested 65 deep", wire: nWire({ meta: nested(65) }), expect: "invalid_message" },
  { section: "7.4", description: "metadata count 2 with one entry", wire: nWire({ meta: cat(u16(2), lit("a"), u8(0x00)) }), expect: "truncated" },
  { section: "7.1", description: "one byte left after the metadata", wire: nWire({ tail: u8(0x00) }), expect: "invalid_message" },
];

// Positive boundaries: these MUST decode.
const N_ACCEPT: Array<{ description: string; section: string; wire: Uint8Array; confidence?: number | null }> = [
  { section: "7.1", description: "confidence 10000 reads as 1", wire: nWire({ conf: 10000 }), confidence: 1 },
  { section: "7.1", description: "confidence 0 reads as 0", wire: nWire({ conf: 0 }), confidence: 0 },
  { section: "7.1", description: "confidence 0xFFFF reads as null", wire: nWire({ conf: 0xffff }), confidence: null },
  { section: "7.4", description: "metadata nested exactly 64 deep", wire: nWire({ meta: nested(64) }) },
  { section: "7.1", description: "timestamp 9999-12-31T23:59:59.999Z", wire: nWire({ ts: 253402300799999 }) },
  { section: "4", description: "content is only U+FEFF (not Unicode White_Space)", wire: nWire({ content: te.encode("\ufeff") }) },
  { section: "4", description: "content is only U+200B (zero width space, not White_Space)", wire: nWire({ content: te.encode("\u200b") }) },
];

// Section 7.1: floor(c * 10000 + 0.5) in binary64.
const CONFIDENCE = [0, 0.00004, 0.00005, 0.00015, 0.12345, 0.5, 0.94, 0.99994, 0.99995, 1].map((c) => ({
  confidence: c, uint16: Math.floor(c * 10000 + 0.5),
}));

async function main() {
  const signer = ml_dsa44.keygen(seed("vernot test signer key 1"));
  const recipient = ml_kem768_x25519.keygen(seed("vernot test recipient key 1"));
  const otherRecipient = ml_kem768_x25519.keygen(seed("vernot test recipient key 2"));
  const me = hex(await sha(ml_dsa44.keygen(seed("vernot test recipient signing 1")).publicKey));
  const xme = hex(await sha(recipient.publicKey));
  const someoneElse = hex(await sha(ml_dsa44.keygen(seed("vernot test recipient signing 2")).publicKey));
  const signerKeyId = await sha(signer.publicKey);
  const NQ2_CTX = te.encode("vernot-nq-v2");

  const msg = (over: Partial<VernotJ> = {}): VernotJ => ({
    id: "neg-0001", type: "agent_message", content: "hello", confidence: null, metadata: {},
    timestamp: new Date(TS).toISOString(), signature: "", ...over,
  });
  const nq2 = (m: VernotJ, to = me) => encodeVernotNQ2(m, signer.secretKey, signer.publicKey, to);
  /** Sign arbitrary P bytes as NQ v2, so a malformed body reaches the decoder after the signature passes. */
  const nq2Raw = (p: Uint8Array, to = me, ctx: Uint8Array | null = NQ2_CTX) => {
    const signed = cat(p, Buffer.from(to, "hex"), signerKeyId);
    const sig = ctx ? ml_dsa44.sign(signed, signer.secretKey, { context: ctx }) : ml_dsa44.sign(signed, signer.secretKey);
    return cat(signed, sig);
  };
  const bqe = (m: VernotJ, suite: 0x02 | 0x03, rpk = recipient.publicKey, sentAt = TS) =>
    encodeVernotBQE(m, signer.secretKey, signer.publicKey, rpk, { nowMs: sentAt, suite });
  const edit = (w: Uint8Array, f: (w: Uint8Array) => Uint8Array | void) => { const c = w.slice(); return f(c) ?? c; };

  const good = await nq2(msg());
  const b3 = await bqe(msg(), 0x03);
  const E3 = new DataView(b3.buffer, b3.byteOffset).getUint32(1258);

  type Delivery = { clock: string; expect: string };
  type Verifier = { signer_status?: "active" | "revoked" | "expired" | "unknown"; own_key_ids?: string[]; accept_broadcast?: boolean; allow_legacy_nq?: boolean; allow_bqe_suite2?: boolean };
  const at = (ms: number) => new Date(ms).toISOString();
  const once = (expect: string, clock = TS): Delivery[] => [{ clock: at(clock), expect }];
  const V: Array<{ description: string; section: string; wire: Uint8Array; verifier?: Verifier; deliveries: Delivery[] }> = [];
  const add = (section: string, description: string, wire: Uint8Array, deliveries: Delivery[], verifier: Verifier = {}) =>
    V.push({ section, description, wire, verifier, deliveries });

  // Dispatch (Section 13)
  add("13", "unknown version byte 0x42", edit(good, (w) => { w[0] = 0x42; }), once("unknown_version"));
  add("8.1", "NQ v2 wire of 100 bytes", good.slice(0, 100), once("truncated"));
  add("8.1", "NQ v1 refused by default", await encodeVernotNQ(msg(), signer.secretKey, signer.publicKey), once("legacy_version"));
  add("8.1", "NQ v1 accepted when policy allows", await encodeVernotNQ(msg(), signer.secretKey, signer.publicKey), once("verified"), { allow_legacy_nq: true });

  // Keys (Section 12)
  add("12.6", "signer key not in the resolver", good, once("key_unknown"), { signer_status: "unknown" });
  add("12.4", "signer key revoked", good, once("key_revoked"), { signer_status: "revoked" });
  add("12.4", "signer key expired", good, once("key_expired"), { signer_status: "expired" });

  // Signature (Section 8.3)
  add("8.3", "NQ v2 signed with an empty context", nq2Raw(good.slice(0, good.length - 2420 - 64), me, null), once("bad_signature"));
  add("8.3", "content byte changed", edit(good, (w) => { w[30] ^= 1; }), once("bad_signature"));
  add("8.3", "addressed to another recipient", await nq2(msg(), someoneElse), once("recipient_mismatch"));
  add("8.3", "addressed to any recipient, refused by default", await nq2(msg(), "0".repeat(64)), once("recipient_mismatch"));
  add("8.3", "addressed to any recipient, accepted when policy allows", await nq2(msg(), "0".repeat(64)), once("verified"), { accept_broadcast: true });

  // Body checks after a valid signature (Sections 4, 7, 8.3)
  const p = (b: Body) => body({ ver: 0x11, ...b });
  add("5.1", "signed body with type code 0x7e", nq2Raw(p({ type: 0x7e })), once("unknown_type"));
  add("7.1", "signed body with confidence 10001", nq2Raw(p({ conf: 10001 })), once("invalid_message"));
  add("7.1", "signed body with a trailing byte", nq2Raw(p({ tail: u8(0x00) })), once("invalid_message"));
  add("4", "signed body with empty content", nq2Raw(p({ content: new Uint8Array(0) })), once("invalid_message"));
  add("5.3", "signed body with an unknown key code", nq2Raw(p({ meta: meta(cat(u8(0x8c), u8(0x00))) })), once("unknown_metadata_key"));

  // Freshness and replay (Section 11.2): W = 5 min, K = 30 s
  add("11.2", "second delivery inside the window", good, [{ clock: at(TS), expect: "verified" }, { clock: at(TS + 1000), expect: "replay" }]);
  add("11.2", "same id and key, different content", await nq2(msg({ content: "first" })), [{ clock: at(TS), expect: "verified" }]);
  const second = await nq2(msg({ content: "second" }));
  add("11.2", "a different message reusing an accepted id (delivered after the previous vector's message, same verifier)", second, [{ clock: at(TS), expect: "replay" }]);
  (V[V.length - 1] as { shares_state_with_previous?: boolean }).shares_state_with_previous = true;
  add("11.2", "exactly W old: accepted", good, once("verified", TS + W));
  add("11.2", "1 ms older than W: stale", good, once("stale", TS + W + 1));
  add("11.2", "exactly K ahead: accepted", good, once("verified", TS - K));
  add("11.2", "1 ms more than K ahead: future", good, once("future", TS - K - 1));

  // BQE (Sections 9, 13, 15.8)
  const b2 = await bqe(msg(), 0x02);
  add("15.8", "suite 0x02 refused by default", b2, once("legacy_suite"));
  add("15.8", "suite 0x02 accepted when policy allows, then replay", b2, [{ clock: at(TS), expect: "verified" }, { clock: at(TS + 1), expect: "replay" }], { allow_bqe_suite2: true });
  add("9.1", "suite 0x02 wire of 200 bytes", b2.slice(0, 200), once("truncated"), { allow_bqe_suite2: true });
  add("9.4", "suite 0x01 refused", edit(b3, (w) => { w[4] = 0x01; }), once("legacy_suite"));
  add("5.6", "suite 0x7f", edit(b3, (w) => { w[4] = 0x7f; }), once("unknown_suite"));
  add("9.5", "flags bit 1 set", edit(b3, (w) => { w[5] |= 0x02; }), once("invalid_message"));
  add("9.5", "signature length field 2419", edit(b3, (w) => { w[1278 + E3] = 0x09; w[1279 + E3] = 0x73; }), once("invalid_message"));
  add("9.5", "one byte short", b3.slice(0, b3.length - 1), once("truncated"));
  add("9.5", "one byte extra", cat(b3, u8(0)), once("invalid_message"));
  add("9.5", "header byte changed", edit(b3, (w) => { w[90] ^= 1; }), once("bad_signature"));
  add("9.5", "encrypted to another X-Wing key", await bqe(msg(), 0x03, otherRecipient.publicKey), once("recipient_mismatch"));
  add("11.2", "suite 0x03 second delivery", b3, [{ clock: at(TS), expect: "verified" }, { clock: at(TS + 1), expect: "replay" }]);
  add("11.2", "suite 0x03 sent_at older than W", b3, once("stale", TS + W + 1));
  add("11.2", "suite 0x03 sent_at more than K ahead", b3, once("future", TS - K - 1));
  add("9.5", "inner timestamp 24 h + 1 ms before sent_at", await bqe(msg({ timestamp: at(TS - 86_400_001) }), 0x03), once("invalid_message"));
  add("9.5", "inner timestamp 31 s after sent_at", await bqe(msg({ timestamp: at(TS + 31_000) }), 0x03), once("invalid_message"));
  add("9.5", "inner timestamp exactly 24 h before sent_at: accepted", await bqe(msg({ timestamp: at(TS - 86_400_000) }), 0x03), once("verified"));

  const out = {
    spec: "docs/spec/VERNOT-SPEC.md (draft-cipherandrow-vernot-00)",
    note: "Test keys only. Same seeds as vernot-core.json; 'vernot test recipient key 2' and 'vernot test recipient signing 2' are other parties. Signed bytes are randomised per generation; expected results are fixed.",
    keys: {
      signer_public_key_b64: b64(signer.publicKey),
      signer_key_id_hex: hex(signerKeyId),
      recipient_secret_key_b64: b64(recipient.secretKey),
      recipient_signing_key_id_hex: me,
      recipient_xwing_key_id_hex: xme,
    },
    verifier_defaults: {
      window_ms: W, skew_ms: K, signer_status: "active", own_key_ids: [me], own_xwing_key_ids: [xme], key_mode: "registry",
      accept_broadcast: false, allow_legacy_nq: false, allow_bqe_suite2: false, mode: "live",
      note: "Each vector starts with an empty seen-set unless shares_state_with_previous is true. 'expired' means expires_at is 1 ms before the clock; 'revoked' means revoked_at is 1 ms before it.",
    },
    n_decode_reject: N_DECODE.map((v) => ({ section: v.section, description: v.description, wire_hex: hex(v.wire), expect: v.expect })),
    n_decode_accept: N_ACCEPT.map((v) => ({ section: v.section, description: v.description, wire_hex: hex(v.wire), ...(v.confidence !== undefined ? { confidence: v.confidence } : {}) })),
    confidence_encoding: CONFIDENCE,
    verify: V.map((v) => ({ section: v.section, description: v.description, wire_b64: b64(v.wire), verifier: v.verifier, deliveries: v.deliveries, ...((v as { shares_state_with_previous?: boolean }).shares_state_with_previous ? { shares_state_with_previous: true } : {}) })),
  };
  writeFileSync(resolve(__dirname, "vernot-negative.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(`wrote vernot-negative.json: ${N_DECODE.length} N rejects, ${N_ACCEPT.length} N accepts, ${CONFIDENCE.length} confidence, ${V.length} verify`);
}
main();
