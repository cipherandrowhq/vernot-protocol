// The vectors Section 19 still wanted before 1.0 (test-vectors/vernot-v1.json): every step of the suite
// 0x03 key schedule, suite 0x03 messages only a hand-written signer can make, the JSON envelope, the
// receive policy codes, and the reply signer check. Built from the spec text, not from src/vernot.
// Deterministic: running it twice gives the same file. Needs only @noble/*.
//   node test-vectors/generate-v1-vectors.mjs
import { writeFileSync } from "node:fs";
import { createCipheriv } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const te = new TextEncoder();
const hex = (b) => Buffer.from(b).toString("hex");
const b64 = (b) => Buffer.from(b).toString("base64");
const url = (b) => Buffer.from(b).toString("base64url");
const cat = (...a) => Uint8Array.from(Buffer.concat(a));
const u16 = (n) => Uint8Array.of(n >> 8, n & 255);
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const label = (s, n = 32) => sha256(te.encode(`vernot v1 vector ${s}`)).slice(0, n);

const seeds = { signer: label("signer"), recipient_signing: label("recipient signing"), recipient_xwing: label("recipient xwing") };
const signer = ml_dsa44.keygen(seeds.signer), me = ml_dsa44.keygen(seeds.recipient_signing), rcpt = xwing.keygen(seeds.recipient_xwing);
const signerId = sha256(signer.publicKey), meId = sha256(me.publicKey), rcptId = sha256(rcpt.publicKey);
const sign = (m, ctx, sk = signer.secretKey) => ml_dsa44.sign(m, sk, { context: te.encode(ctx), extraEntropy: false });

// ── Suite 0x03, Section 9.5 step by step ─────────────────────────────────────
const SENT = "2026-12-24T12:00:00.000Z";
const T = { id: "v1-0001", content: "Confirm 2 pallets for dock 4", metadata: { po: "A-17" }, timestamp: SENT };
function suite3(o = {}) {
  const t = o.t ?? te.encode(JSON.stringify(T));
  const msgNonce = label("message nonce", 16), gcmNonce = label("gcm nonce", 12);
  const eseed = cat(label("encaps 1"), label("encaps 2"));
  const { cipherText: ct, sharedSecret: ss } = xwing.encapsulate(rcpt.publicKey, eseed);
  const k = hkdf(sha256, ss, new Uint8Array(0), cat(te.encode("vernot-bqe-v3"), Uint8Array.of(3), signerId, rcptId, msgNonce), 32);
  const kc = o.kc ?? sha256(cat(te.encode("vernot-bqe-v3-commit"), Uint8Array.of(0), k));
  const A = cat(Uint8Array.of(0x08, o.type ?? 0x30), u16(o.conf ?? 0xffff), Uint8Array.of(3, 0), signerId, rcptId, msgNonce, u64(Date.parse(SENT)), kc, ct);
  const len = u32(o.len ?? t.length);
  const blocks = o.size ?? Math.ceil((4 + t.length) / 256) * 256;
  const Pt = new Uint8Array(blocks);
  Pt.set(len, 0); Pt.set(t, 4);
  if (o.pad) Pt[blocks - 1] = o.pad;
  const c = createCipheriv("aes-256-gcm", k, gcmNonce);
  c.setAAD(A);
  const C = Buffer.concat([c.update(Pt), c.final()]);
  const tag = c.getAuthTag();
  if (o.tag) tag[0] ^= o.tag;
  const U = cat(A, gcmNonce, u32(C.length), C, tag);
  const sig = sign(U, "vernot-bqe-v3");
  return { wire: cat(U, u16(2420), sig), parts: { eseed, ct, ss, k, kc, A, T: t, Pt, gcm_nonce: gcmNonce, C, tag, U_sha256: sha256(U) } };
}
const good = suite3();
const tJson = (o) => te.encode(JSON.stringify({ ...T, ...o }));
const { metadata: _m, ...noMetadata } = T;
const bqe3 = [
  ["9.5", "the message above", {}, "verified"],
  ["9.5", "padding longer than needed, all zero", { size: 1024 }, "verified"],
  ["9.2", "T with its members in another order and white space", { t: te.encode(` { "timestamp":"${SENT}", "metadata":{"po":"A-17"},\n"content":${JSON.stringify(T.content)},"id":"v1-0001" } `) }, "verified"],
  ["9.5", "E is not a multiple of 256", { size: 300 }, "invalid_message"],
  ["9.5", "key commitment is not the commitment to k", { kc: label("wrong commitment") }, "decrypt_failed"],
  ["9.5", "last padding byte is 0x01", { pad: 1 }, "decrypt_failed"],
  ["9.5", "length prefix runs past the plaintext", { len: 253 }, "decrypt_failed"],
  ["9.5", "AES-GCM tag changed before signing", { tag: 1 }, "decrypt_failed"],
  ["9.3", "T has a fifth member", { t: tJson({ type: "task_request" }) }, "invalid_message"],
  ["9.3", "T has no metadata", { t: te.encode(JSON.stringify(noMetadata)) }, "invalid_message"],
  ["9.3", "T repeats a member", { t: te.encode(JSON.stringify(T).replace("{", '{"id":"other",')) }, "invalid_message"],
  ["9.3", "T is an array", { t: te.encode("[]") }, "invalid_message"],
  ["4", "T has empty content", { t: tJson({ content: "" }) }, "invalid_message"],
  ["9.5", "timestamp 30 seconds after sent_at", { t: tJson({ timestamp: "2026-12-24T12:00:30.000Z" }) }, "verified"],
  ["9.5", "timestamp 30.001 seconds after sent_at", { t: tJson({ timestamp: "2026-12-24T12:00:30.001Z" }) }, "invalid_message"],
  ["9.5", "timestamp 24 hours before sent_at", { t: tJson({ timestamp: "2026-12-23T12:00:00.000Z" }) }, "verified"],
  ["9.5", "timestamp 24 hours and 1 ms before sent_at", { t: tJson({ timestamp: "2026-12-23T11:59:59.999Z" }) }, "invalid_message"],
  ["13", "signed type code 0x7e", { type: 0x7e }, "unknown_type"],
  ["13", "signed confidence 10001", { conf: 10001 }, "invalid_message"],
].map(([section, description, o, expect]) => ({ section, description, wire_b64: b64(suite3(o).wire), expect }));

// ── NQ version 2, Sections 7.1 and 8.3, for the envelope and policy cases ────
const lp = (s) => { const b = te.encode(s); return cat(u16(b.length), b); };
const nBody = (id, content) => cat(Uint8Array.of(0x0e, 0x30), u16(0xffff), Uint8Array.of(0), lp(id), u64(Date.parse(SENT)), lp(content), u16(0));
const jDigest = (id, content) => sha256(te.encode(`${id}|agent_message|${content}|${SENT}`));
function nq2(id, content) {
  const p = nBody(id, content);
  p[0] = 0x11;
  const signed = cat(p, meId, signerId);
  return cat(signed, sign(signed, "vernot-nq-v2"));
}

const wire = nq2("v1-0002", "hello");
const env = { vernot: 1, format: "NQ2", key_id: hex(signerId), wire: url(wire) };
const envelope = [
  ["the envelope of an NQ version 2 message", env, "verified"],
  ["an unknown member is ignored", { ...env, note: "x" }, "verified"],
  ["format names another version", { ...env, format: "NQ3" }, "invalid_message"],
  ["format is lower case", { ...env, format: "nq2" }, "invalid_message"],
  ["key_id is another key's", { ...env, key_id: hex(meId) }, "key_mismatch"],
  ["key_id is upper case", { ...env, key_id: hex(signerId).toUpperCase() }, "key_mismatch"],
  ["key_id missing", { vernot: 1, format: "NQ2", wire: env.wire }, "invalid_message"],
  ["wire missing", { vernot: 1, format: "NQ2", key_id: env.key_id }, "invalid_message"],
  ["vernot is 2", { ...env, vernot: 2 }, "invalid_message"],
].map(([description, e, expect]) => ({ section: "6.3", description, json: JSON.stringify(e), expect }));

// ── Receive policy, Section 13 steps 1 to 3 ──────────────────────────────────
const j = (sig) => JSON.stringify({ id: "v1-0003", type: "agent_message", content: "hello", confidence: null, metadata: {}, timestamp: SENT, signature: sig });
const digest = jDigest("v1-0003", "hello");
const nPlain = (d) => cat(nBody("v1-0003", "hello"), d);
const flipped = Uint8Array.from(digest); flipped[0] ^= 1;
const policy = [
  ["VERNOT-J where a signature is required", { text: j(hex(digest)) }, {}, "signature_required"],
  ["VERNOT-N where a signature is required", { bytes_b64: b64(nPlain(digest)) }, {}, "signature_required"],
  ["an unknown first byte where a signature is required", { bytes_b64: b64(Uint8Array.of(0x7f, 0, 0, 0)) }, {}, "signature_required"],
  ["VERNOT-J, unsigned allowed, right digest", { text: j(hex(digest)) }, { require_signed: false, check_digest: true }, "unverified"],
  ["VERNOT-J, unsigned allowed, wrong digest", { text: j(hex(flipped)) }, { require_signed: false, check_digest: true }, "bad_digest"],
  ["VERNOT-J, wrong digest, not checked", { text: j(hex(flipped)) }, { require_signed: false }, "unverified"],
  ["VERNOT-N, unsigned allowed, right digest", { bytes_b64: b64(nPlain(digest)) }, { require_signed: false, check_digest: true }, "unverified"],
  ["VERNOT-N, unsigned allowed, wrong digest", { bytes_b64: b64(nPlain(flipped)) }, { require_signed: false, check_digest: true }, "bad_digest"],
  ["a signed message while the key registry is down", { bytes_b64: b64(wire) }, { registry: "unreachable" }, "unavailable"],
  ["a signed message while the replay store is down", { bytes_b64: b64(wire) }, { replay_store: "unreachable" }, "unavailable"],
].map(([description, input, verifier, expect]) => ({ section: "13", description, ...input, verifier, expect }));

// ── Who signed a reply, Section 6.4 ──────────────────────────────────────────
const S = hex(signerId), M = hex(meId);
const reply_signer = [
  ["the key the request went to", { key_id: S, agent_id: "a", owner: "o" }, { key_ids: [S] }, "ok"],
  ["another key of the same agent and owner", { key_id: M, agent_id: "a", owner: "o" }, { key_ids: [S], agent_id: "a", owner: "o" }, "ok"],
  ["another registered key", { key_id: M, agent_id: "b", owner: "x" }, { key_ids: [S], agent_id: "a", owner: "o" }, "wrong_signer"],
  ["the same agent name under another owner", { key_id: M, agent_id: "a", owner: "x" }, { key_ids: [S], agent_id: "a", owner: "o" }, "wrong_signer"],
  ["nothing expected", { key_id: S, agent_id: "a", owner: "o" }, {}, "wrong_signer"],
].map(([description, signerOf, expected, expect]) => ({ section: "6.4", description, signer: signerOf, expected, expect }));

const out = {
  spec: "docs/spec/VERNOT-SPEC.md", section: "19", generator: "test-vectors/generate-v1-vectors.mjs",
  note: "Test keys only. Signatures are deterministic ML-DSA-44 (rnd = 32 zero bytes); senders sign randomized. Each vector starts with an empty seen-set.",
  keys: {
    signer_seed_hex: hex(seeds.signer), signer_key_id_hex: S, signer_public_key_b64: b64(signer.publicKey),
    recipient_signing_seed_hex: hex(seeds.recipient_signing), recipient_signing_key_id_hex: M,
    recipient_xwing_seed_hex: hex(seeds.recipient_xwing), recipient_xwing_key_id_hex: hex(rcptId), recipient_xwing_public_key_b64: b64(rcpt.publicKey),
  },
  verifier: { now: SENT, window_ms: 300000, skew_ms: 30000, own_key_ids: [M], own_xwing_key_ids: [hex(rcptId)], require_signed: true, check_digest: false },
  bqe3_key_schedule: {
    section: "9.5",
    note: "eseed is the 64-byte input of the derandomised X-Wing encapsulation, for tests only. Values in the order of the sending steps.",
    ...Object.fromEntries(Object.entries(good.parts).map(([n, v]) => [`${n}_hex`, hex(v)])),
  },
  bqe3, envelope, policy, reply_signer,
};
writeFileSync(new URL("./vernot-v1.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
