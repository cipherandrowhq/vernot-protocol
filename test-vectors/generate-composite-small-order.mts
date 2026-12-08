// SPDX-License-Identifier: Apache-2.0
// Negative vectors for hybrid (ML-DSA-44 + Ed25519) signatures: a valid ML-DSA-44 half next to
// an Ed25519 half under a small-order Ed25519 public key. Every verifier must refuse them, so the
// hybrid holds only while both halves are sound. Deterministic: npx tsx test-vectors/generate-composite-small-order.mts
import { writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { compositeMPrime, COMPOSITE_LABEL } from "../src/vernot/composite";
import { bytesToHex } from "../src/vernot/codebook";

const te = new TextEncoder();
const seed = new Uint8Array(32).fill(7);
const { publicKey: mPk, secretKey: mSk } = ml_dsa44.keygen(seed);
const msg = te.encode("VERNOT composite small-order vector");
const mp = compositeMPrime(msg);
const mSig = ml_dsa44.sign(mp, mSk, { context: COMPOSITE_LABEL, extraEntropy: false });
const hex = (b: Uint8Array) => bytesToHex(b);
const zeros = new Uint8Array(32);
// [S]B = R + [k]A holds for any message when A is small order and R = [S]B with S = 0.
// The identity key (order 1): OpenSSL accepts this Ed25519 half, @noble/curves strict refuses it.
const cases = [
  ["identity Ed25519 key (order 1)", "0100000000000000000000000000000000000000000000000000000000000000", "0100000000000000000000000000000000000000000000000000000000000000"],
];
const out = {
  note: "Hybrid id-MLDSA44-Ed25519-SHA512 signatures (spec 8.5) whose ML-DSA-44 half is valid and whose Ed25519 public key is small order. A verifier MUST return false (bad_signature). Message is UTF-8 of `message`, empty ctx.",
  message: "VERNOT composite small-order vector",
  mldsa44_seed_hex: hex(seed),
  vectors: cases.map(([name, edPk, r]) => ({
    name,
    public_key_hex: hex(mPk) + edPk,
    signature_hex: hex(mSig) + r + hex(zeros),
    expect: false,
  })),
};
writeFileSync(new URL("./composite-small-order.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote ${out.vectors.length} vectors`);
