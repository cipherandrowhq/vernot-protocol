/**
 * VERNOT core test-vector generator (spec: docs/spec/VERNOT-SPEC.md, Section 18).
 *
 * Emits test-vectors/vernot-core.json:
 *   - VERNOT-J integrity digests and VERNOT-N wire bytes (deterministic).
 *   - VERNOT-NQ (versions 1 and 2) and VERNOT-BQE (suites 0x02 and 0x03) messages signed/encrypted with keys
 *     derived from fixed seeds. Signing and encryption are randomised, so these
 *     bytes change on every regeneration; the contract is that they verify and
 *     decrypt with the listed keys, and that the negative copies fail.
 *
 * Regenerate only on a deliberate wire change:
 *   npx tsx test-vectors/generate-core-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { encodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ, encodeVernotNQ2 } from "../src/vernot/encoderNQ";
import { encodeVernotBQE } from "../src/vernot/encoderBQE";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const seed = (label: string) => {
  const s = new Uint8Array(32);
  s.set(new TextEncoder().encode(label).slice(0, 32));
  return s;
};

const MESSAGES: Array<Omit<VernotJ, "signature">> = [
  {
    id: "req_0123456789ab",
    type: "deal_proposal",
    content: "Proposed rate $2.45/mile, 42000 lbs dry van, pickup 2026-12-10.",
    confidence: 0.94,
    timestamp: "2026-12-03T12:00:00.000Z",
    metadata: { deal_id: "deal_000000000001", rate_per_mile: 2.45, payment_terms: "NET-30", equipment_type: "dry_van" },
  },
  {
    id: "agent-7/msg-42",
    type: "support_response",
    content: "Réception confirmée — le POD arrive demain.",
    confidence: null,
    timestamp: "2026-12-03T12:00:01.500Z",
    metadata: { locale: "fr-CA", nested: { ok: true, n: 0 } },
  },
  {
    id: "resp_ffffffffffff",
    type: "deal_accept",
    content: "Accepted.",
    confidence: 1,
    timestamp: "2026-12-03T12:00:02.000Z",
    metadata: {},
  },
  {
    id: "msg_8f14e45fceea167a5a36dedd4bea2543",
    type: "tool_call",
    content: "Call search_invoices with quarter=Q3 and status=unpaid.",
    confidence: null,
    timestamp: "2026-12-03T12:00:03.000Z",
    metadata: { tool: "search_invoices", attachments: { "q3.csv": { sha256: "a".repeat(64), size: 1024, media_type: "text/csv" } } },
  },
];

async function main() {
  const core = [];
  for (const m of MESSAGES) {
    const digest = await signMessage(m.id, m.type, m.content, m.timestamp);
    const msg = { ...m, signature: digest } as VernotJ;
    core.push({ message: msg, j_digest_hex: digest, n_wire_hex: hex(await encodeVernotN(msg)) });
  }

  const signer = ml_dsa44.keygen(seed("vernot test signer key 1"));
  const recipient = ml_kem768_x25519.keygen(seed("vernot test recipient key 1"));
  const recipientSigner = ml_dsa44.keygen(seed("vernot test recipient signing 1"));
  const sha = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
  const to = await sha(recipientSigner.publicKey);
  const sentAt = Date.parse("2026-12-03T12:00:00.000Z");

  const nq = [];
  for (const c of core) nq.push({ message: c.message, wire_b64: b64(await encodeVernotNQ(c.message, signer.secretKey, signer.publicKey)) });

  const bqe = [];
  for (const c of core) {
    const wire = await encodeVernotBQE(c.message, signer.secretKey, signer.publicKey, recipient.publicKey, { nowMs: sentAt, suite: 0x02 });
    bqe.push({ message: c.message, sent_at_ms: sentAt, wire_b64: b64(wire) });
  }

  const nq2 = [];
  for (const c of core) nq2.push({ message: c.message, to_hex: to, wire_b64: b64(await encodeVernotNQ2(c.message, signer.secretKey, signer.publicKey, to)) });

  const bqe3 = [];
  for (const c of core) {
    const wire = await encodeVernotBQE(c.message, signer.secretKey, signer.publicKey, recipient.publicKey, { nowMs: sentAt, suite: 0x03 });
    bqe3.push({ message: c.message, sent_at_ms: sentAt, wire_b64: b64(wire) });
  }

  const out = {
    spec: "docs/spec/VERNOT-SPEC.md (draft-cipherandrow-vernot-00)",
    note: "Test keys only. Seeds are ASCII labels zero-padded to 32 bytes.",
    keys: {
      signer_seed_ascii: "vernot test signer key 1",
      signer_public_key_b64: b64(signer.publicKey),
      signer_key_id_hex: hex(new Uint8Array(await crypto.subtle.digest("SHA-256", signer.publicKey))),
      recipient_seed_ascii: "vernot test recipient key 1",
      recipient_public_key_b64: b64(recipient.publicKey),
      recipient_secret_key_b64: b64(recipient.secretKey),
      recipient_key_id_hex: await sha(recipient.publicKey),
      recipient_signing_seed_ascii: "vernot test recipient signing 1",
      recipient_signing_key_id_hex: to,
    },
    verifier: {
      key_mode: "direct", own_key_ids: [to], own_xwing_key_ids: [await sha(recipient.publicKey)],
      accept_broadcast: false, allow_legacy_nq: true, allow_bqe_suite2: true, window_ms: 300_000, skew_ms: 30_000, mode: "live",
      note: "The signer public key is given to the verifier directly (Section 8.2), so a changed key_id gives key_mismatch. Clock: each vector's timestamp (NQ) or sent_at (BQE). Each vector starts with an empty seen-set.",
    },
    core,
    nq,
    bqe,
    bqe_negative: [
      { description: "sent_at changed", byte_offset: 61, xor: 1, expect: "bad_signature" },
      { description: "message nonce changed", byte_offset: 40, xor: 255, expect: "bad_signature" },
      { description: "X-Wing ciphertext changed", byte_offset: 100, xor: 1, expect: "bad_signature" },
      { description: "suite byte set to 0x01", byte_offset: 4, set: 1, expect: "legacy_suite" },
      { description: "suite byte set to 0x7f", byte_offset: 4, set: 127, expect: "unknown_suite" },
    ],
    nq2,
    nq2_negative: [
      { description: "recipient (to) changed", from_end: 2420 + 64, xor: 1, expect: "bad_signature" },
      { description: "key_id changed", from_end: 2420 + 32, xor: 1, expect: "key_mismatch" },
      { description: "content byte changed", byte_offset: 20, xor: 1, expect: "bad_signature" },
    ],
    bqe3,
    bqe3_negative: [
      { description: "recipient key_id changed", byte_offset: 40, xor: 1, expect: "bad_signature" },
      { description: "key commitment changed", byte_offset: 100, xor: 1, expect: "bad_signature" },
      { description: "sent_at changed", byte_offset: 93, xor: 1, expect: "bad_signature" },
      { description: "X-Wing ciphertext changed", byte_offset: 200, xor: 1, expect: "bad_signature" },
      { description: "type byte set to 0x7e", byte_offset: 1, set: 126, expect: "bad_signature" },
    ],
  };
  writeFileSync(resolve(__dirname, "vernot-core.json"), JSON.stringify(out, null, 2) + "\n");
  console.log("wrote vernot-core.json");
}
main();
