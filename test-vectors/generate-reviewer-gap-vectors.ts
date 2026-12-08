/**
 * Vectors for canonical VERNOT-J (spec 6.1), signed JSON SJ1 (spec 6.6) and hybrid NQ
 * version 4 (spec 8.5). Keys come from fixed seeds; signatures are hedged, so a rerun
 * gives new signature bytes that verify the same way.
 *
 *   npx tsx test-vectors/generate-reviewer-gap-vectors.ts > test-vectors/vernot-sj-nq4.json
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { compositeKeygen } from "../src/vernot/composite";
import { canonicalJ } from "../src/vernot/canonicalJ";
import { signJ } from "../src/vernot/signedJ";
import { encodeVernotNQ4 } from "../src/vernot/encoderNQ";
import type { VernotJ } from "../src/vernot/core";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sha = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const seed = (n: number, len: number) => Uint8Array.from({ length: len }, (_, i) => (n * 31 + i) & 0xff);

const NOW = "2026-12-04T06:00:00.000Z";
const msg: VernotJ = {
  id: "resp_3f9a0c12be44", type: "agent_message", content: "Load 4471 accepted at $2.15/mi",
  confidence: 0.95, metadata: { rate_per_mile: 2.15, lane: "CHI-DAL", nested: { b: true, a: null } },
  timestamp: NOW, signature: "",
};

async function main() {
  const ml = ml_dsa44.keygen(seed(1, 32));
  const mlId = await sha(ml.publicKey);
  const comp = compositeKeygen(seed(2, 64));
  const compId = await sha(comp.publicKey);
  const recipient = await sha(ml_dsa44.keygen(seed(3, 32)).publicKey);

  const sjPure = await signJ(msg, { alg: "ML-DSA-44", secretKey: ml.secretKey, publicKey: ml.publicKey }, recipient);
  const sjHybrid = await signJ(msg, { alg: "MLDSA44-Ed25519", secretKey: comp.secretKey }, recipient);
  const nq4 = await encodeVernotNQ4(msg, comp.secretKey, comp.publicKey, recipient);
  const tampered = { ...sjHybrid, message: { ...sjHybrid.message, content: "Load 4471 accepted at $3.15/mi" } };
  const badEd = Uint8Array.from(nq4); badEd[badEd.length - 1] ^= 1;
  const asV2 = Uint8Array.from(nq4); asV2[0] = 0x11;

  const out = {
    description: "VERNOT canonical J, SJ1 and NQ4 vectors (spec 6.1, 6.6, 8.5).",
    verifier: {
      now: NOW, window_ms: 300000, skew_ms: 30000, recipient_key_ids: [recipient], accept_broadcast: false,
      note: "Each positive vector is checked with a fresh seen-set. Keys are trusted as listed under keys.",
    },
    keys: [
      { key_id: mlId, algorithm: "ML-DSA-44", public_key: hex(ml.publicKey), seed: hex(seed(1, 32)) },
      { key_id: compId, algorithm: "MLDSA44-Ed25519", public_key: hex(comp.publicKey), secret_key: hex(comp.secretKey) },
    ],
    canonical_j: [
      { input: JSON.stringify(msg), canonical: canonicalJ(msg) },
      { input: '{"b":1,"a":{"z":"é","\\u00e9":2,"y":1.50e-7,"x":4.0}}', canonical: '{"a":{"x":4,"y":1.5e-7,"z":"é","é":2},"b":1}' },
    ],
    sj1: [
      { name: "pure ML-DSA-44", envelope: sjPure, expect: "verified" },
      { name: "composite ML-DSA-44 + Ed25519", envelope: sjHybrid, expect: "verified" },
      { name: "tampered content", envelope: tampered, expect: "bad_signature" },
      { name: "alg swapped (signature length no longer fits)", envelope: { ...sjHybrid, alg: "ML-DSA-44" }, expect: "invalid_message" },
    ],
    nq4: [
      { name: "composite", wire: hex(nq4), expect: "verified" },
      { name: "Ed25519 half broken", wire: hex(badEd), expect: "bad_signature" },
      { name: "version byte set to NQ2 (key_id read from the wrong offset)", wire: hex(asV2), expect: "key_unknown" },
    ],
  };
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}
void main();
