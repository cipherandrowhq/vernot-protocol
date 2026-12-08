/**
 * VERNOT pre-hash vectors (spec 8.4 NQ v3, 9.7 BQE suite 0x04, 12.2 `formats`).
 *
 * Emits test-vectors/vernot-prehash.json: a FIPS 204 HashML-DSA-44/SHA-256
 * known answer (M' spelled out), then verifier cases for NQ v3 and suite 0x04.
 * Keys come from the same seeds as vernot-negative.json. Signatures are
 * randomised, so signed bytes change per run; expected results do not.
 *
 *   npx tsx test-vectors/generate-prehash-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { VernotJ } from "../src/vernot/core";
import { encodeVernotNQ2, encodeVernotNQ3 } from "../src/vernot/encoderNQ";
import { encodeVernotBQE } from "../src/vernot/encoderBQE";
import { hashMlDsa44Sha256 } from "../src/vernot/hashMlDsa";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const te = new TextEncoder();
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) { out.set(x, o); o += x.length; }
  return out;
};
const seed = (label: string) => { const s = new Uint8Array(32); s.set(te.encode(label).slice(0, 32)); return s; };
const SHA256_OID_DER = Uint8Array.from([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);
const TS = Date.parse("2026-12-03T12:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();
const SIG = 2420;

async function main() {
  const signer = ml_dsa44.keygen(seed("vernot test signer key 1"));
  const recipient = ml_kem768_x25519.keygen(seed("vernot test recipient key 1"));
  const me = hex(sha256(ml_dsa44.keygen(seed("vernot test recipient signing 1")).publicKey));
  const keyId = sha256(signer.publicKey);

  // FIPS 204 Algorithm 4: M' = 0x01 || len(ctx) || ctx || OID(SHA-256) || SHA-256(M).
  const kaMsg = te.encode("VERNOT pre-hash known answer");
  const kaCtx = te.encode("vernot-nq-v3");
  const kaMp = cat(Uint8Array.of(0x01, kaCtx.length), kaCtx, SHA256_OID_DER, sha256(kaMsg));
  const kaSig = hashMlDsa44Sha256.sign(kaMsg, signer.secretKey, { context: kaCtx });

  const msg = (content = "hello", over: Partial<VernotJ> = {}): VernotJ => ({
    id: "ph-0001", type: "agent_message", content, confidence: null, metadata: {},
    timestamp: at(TS), signature: "", ...over,
  });
  const big = "x".repeat(60_000);
  const nq3 = await encodeVernotNQ3(msg(), signer.secretKey, signer.publicKey, me);
  const nq3Big = await encodeVernotNQ3(msg(big), signer.secretKey, signer.publicKey, me);
  const nq2 = await encodeVernotNQ2(msg(), signer.secretKey, signer.publicKey, me);
  const bqe4 = await encodeVernotBQE(msg(), signer.secretKey, signer.publicKey, recipient.publicKey, { nowMs: TS, suite: 0x04 });
  const bqe4Big = await encodeVernotBQE(msg(big), signer.secretKey, signer.publicKey, recipient.publicKey, { nowMs: TS, suite: 0x04 });

  // NQ v3 bytes signed with pure ML-DSA under the v3 context: must not verify.
  const nq3Body = nq3.slice(0, nq3.length - SIG);
  const nq3PureSig = cat(nq3Body, ml_dsa44.sign(nq3Body, signer.secretKey, { context: kaCtx }));
  // NQ v2 relabelled as v3 and the other way round: the version byte is signed.
  const relabel = (w: Uint8Array, v: number) => { const c = w.slice(); c[0] = v; return c; };
  // Suite 0x04 relabelled as 0x03 and 0x03 as 0x04: the suite byte is signed.
  const bqe3 = await encodeVernotBQE(msg(), signer.secretKey, signer.publicKey, recipient.publicKey, { nowMs: TS, suite: 0x03 });
  const resuite = (w: Uint8Array, s: number) => { const c = w.slice(); c[4] = s; return c; };

  const PH = ["NQ2", "NQ3", "BQE3", "BQE4"];
  type V = { section: string; description: string; wire: Uint8Array; formats?: string[]; expect: string };
  const V: V[] = [
    { section: "8.4", description: "NQ v3, key lists NQ3", wire: nq3, formats: PH, expect: "verified" },
    { section: "8.4", description: "NQ v3 with 60,000-byte content, key lists NQ3", wire: nq3Big, formats: PH, expect: "verified" },
    { section: "12.2", description: "NQ v3, key has no formats field", wire: nq3, expect: "format_not_allowed" },
    { section: "12.2", description: "NQ v3, key lists only NQ2", wire: nq3, formats: ["NQ2"], expect: "format_not_allowed" },
    { section: "8.4", description: "NQ v3 body with a pure ML-DSA signature", wire: nq3PureSig, formats: PH, expect: "bad_signature" },
    { section: "8.4", description: "NQ v2 wire relabelled 0x12", wire: relabel(nq2, 0x12), formats: PH, expect: "bad_signature" },
    { section: "8.4", description: "NQ v3 wire relabelled 0x11", wire: relabel(nq3, 0x11), formats: PH, expect: "bad_signature" },
    { section: "8.4", description: "NQ v2 still verifies for a key that lists pre-hash formats", wire: nq2, formats: PH, expect: "verified" },
    { section: "9.7", description: "suite 0x04, key lists BQE4", wire: bqe4, formats: PH, expect: "verified" },
    { section: "9.7", description: "suite 0x04 with 60,000-byte content, key lists BQE4", wire: bqe4Big, formats: PH, expect: "verified" },
    { section: "12.2", description: "suite 0x04, key has no formats field", wire: bqe4, expect: "format_not_allowed" },
    { section: "12.2", description: "suite 0x04, key lists only NQ3", wire: bqe4, formats: ["NQ3"], expect: "format_not_allowed" },
    { section: "9.7", description: "suite 0x04 wire relabelled 0x03", wire: resuite(bqe4, 0x03), formats: PH, expect: "bad_signature" },
    { section: "9.7", description: "suite 0x03 wire relabelled 0x04", wire: resuite(bqe3, 0x04), formats: PH, expect: "bad_signature" },
    { section: "9.1", description: "suite byte 0x06 not assigned", wire: resuite(bqe4, 0x06), formats: PH, expect: "unknown_suite" },
  ];

  const out = {
    spec: "docs/spec/VERNOT-SPEC.md (draft-cipherandrow-vernot-00), Sections 8.4, 9.7, 12.2",
    note: "Test keys only. Same seeds as vernot-negative.json. Verify each case once in live mode at clock 2026-12-03T12:00:00.000Z with a fresh replay window (W 5 min, K 30 s), signer active, own key IDs [recipient_signing_key_id_hex], own X-Wing key IDs [recipient_xwing_key_id_hex], signer key resolved from a registry. 'formats' absent means the key record has no formats field.",
    keys: {
      signer_public_key_b64: b64(signer.publicKey),
      signer_key_id_hex: hex(keyId),
      recipient_secret_key_b64: b64(recipient.secretKey),
      recipient_signing_key_id_hex: me,
      recipient_xwing_key_id_hex: hex(sha256(recipient.publicKey)),
    },
    hash_ml_dsa_known_answer: {
      section: "8.4",
      algorithm: "HashML-DSA-44 with SHA-256 (FIPS 204 Algorithm 4)",
      message_hex: hex(kaMsg),
      context_hex: hex(kaCtx),
      m_prime_hex: hex(kaMp),
      signature_b64: b64(kaSig),
      note: "ML-DSA.Verify_internal(pk, m_prime, sig) must be true; pure ML-DSA-44.Verify(pk, message, sig, ctx) must be false.",
    },
    clock: at(TS),
    verify: V.map((v) => ({ section: v.section, description: v.description, wire_b64: b64(v.wire), ...(v.formats ? { formats: v.formats } : {}), expect: v.expect })),
  };
  writeFileSync(resolve(__dirname, "vernot-prehash.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(`wrote vernot-prehash.json: 1 known answer, ${V.length} verify`);
}
main();
