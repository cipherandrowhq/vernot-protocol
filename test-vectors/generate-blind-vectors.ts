/**
 * VERNOT blind stamp vectors (spec 10.4.1).
 *
 * Emits test-vectors/vernot-blind.json: an NQ2 and an NQ3 wire, the signer's public key,
 * mu, the blind request and SHA-256 of mu (a blind receipt's message_sha256). Wires are
 * signed once (ML-DSA signing is randomised); everything after them is deterministic.
 *
 *   npx tsx test-vectors/generate-blind-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type { VernotJ } from "../src/vernot/core";
import { encodeVernotNQ2, encodeVernotNQ3 } from "../src/vernot/encoderNQ";
import { blindStampRequest, parseBlindRequest, blindDigestHex, BLIND_REQUEST_SIZE } from "../src/vernot/receipts/blind";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const te = new TextEncoder();
const seed = (label: string) => { const s = new Uint8Array(32); s.set(te.encode(label).slice(0, 32)); return s; };

async function main() {
  const k = ml_dsa44.keygen(seed("vernot test signer key 1"));
  const to = "ab".repeat(32);
  const msg: VernotJ = {
    id: "req_blind_vector_1", type: "agent_message", content: "Ship lane CHI-DAL at $2.10",
    confidence: null, metadata: {}, timestamp: "2026-12-06T12:00:00.000Z", signature: "",
  };
  const cases = [];
  for (const [name, enc] of [["NQ2", encodeVernotNQ2], ["NQ3", encodeVernotNQ3]] as const) {
    const wire = await enc(msg, k.secretKey, k.publicKey, to);
    const req = blindStampRequest(wire, k.publicKey);
    const p = parseBlindRequest(req);
    const tampered = wire.slice(); tampered[10] ^= 1;
    cases.push({
      name, wire: hex(wire), mu: hex(p.mu), request: hex(req), message_sha256: blindDigestHex(p.mu),
      tampered_wire_mu: hex(parseBlindRequest(blindStampRequest(tampered, k.publicKey)).mu),
    });
  }
  const doc = {
    spec: "VERNOT 10.4.1 blind stamp request",
    layout: "0xB1 || version (0x11 NQ2 | 0x12 NQ3) || key_id (32) || mu (64) || signature (2420)",
    request_size: BLIND_REQUEST_SIZE,
    rule_set: "vernot-blind@1",
    mu: "SHAKE256(SHAKE256(pk, 64) || M', 64); NQ2: M' = 0x00 || len(ctx) || ctx || signed, ctx vernot-nq-v2; NQ3: M' = 0x01 || len(ctx) || ctx || OID(SHA-256) || SHA-256(signed), ctx vernot-nq-v3. signed = wire without its last 2420 bytes.",
    public_key: hex(k.publicKey),
    cases,
  };
  writeFileSync(resolve(__dirname, "vernot-blind.json"), JSON.stringify(doc, null, 2) + "\n");
  console.log(`wrote vernot-blind.json (${cases.length} cases)`);
}
main();
