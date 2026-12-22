// Writes test-vectors/vernot-custody.json (spec 12.2.1): npx tsx test-vectors/generate-custody-vectors.ts
import { writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../src/vernot/codebook";
import { checkKeyCustody, custodyExt, type KeyCustody } from "../src/vernot/custody";
import { custodyChallenge, type CustodyBinding } from "../src/vernot/custodyEvidence";
import { jcs } from "../src/vernot/jcs";

const id = (n: number) => bytesToHex(sha256(Uint8Array.of(n)));
const bindings: Array<[string, CustodyBinding]> = [
  ["bound names the key", { class: "bound", owner: "acct-1", agent_id: "robot-7", key_id: id(1) }],
  ["resident leaves the key id out", { class: "resident", owner: "acct-1", agent_id: "robot-7", key_id: id(1) }],
  ["resident gives the same challenge for another key", { class: "resident", owner: "acct-1", agent_id: "robot-7", key_id: id(2) }],
  ["another agent", { class: "bound", owner: "acct-1", agent_id: "robot-8", key_id: id(1) }],
  ["another owner", { class: "bound", owner: "acct-2", agent_id: "robot-7", key_id: id(1) }],
  ["text outside ASCII is hashed as UTF-8", { class: "bound", owner: "acct-é", agent_id: "机器人/7", key_id: id(1) }],
];
const checked = { class: "bound", kind: "tpm2", verified: true, verified_at: "2026-12-21T00:00:00.000Z", evidence_format: "tpm2-certify", evidence_sha256: id(3) };
const records: Array<[string, unknown]> = [
  ["own statement", { class: "resident", kind: "kms", verified: false }],
  ["checked proof", checked],
  ["software", { class: "software", verified: false }],
  ["hidden from receipts", { ...checked, hide_in_receipts: true }],
  ["verified without the evidence hash", { ...checked, evidence_sha256: undefined }],
  ["verified without a time", { ...checked, verified_at: undefined }],
  ["software with a kind", { class: "software", kind: "tpm2", verified: false }],
  ["software said to be verified", { class: "software", verified: true }],
  ["hardware without a kind", { class: "bound", verified: false }],
  ["unknown kind", { class: "bound", kind: "toaster", verified: false }],
  ["extra member", { ...checked, note: "x" }],
  ["not an object", "resident"],
];
const doc = {
  note: "Section 12.2.1. challenge_hex is SHA-256 of text (UTF-8). A record with valid false is ignored by a verifier; ext is what an attester adds, null for nothing.",
  challenges: bindings.map(([name, b]) => {
    const { key_id, ...rest } = b;
    return { name, binding: b, text: `vernot-custody-v1\n${jcs(b.class === "bound" ? { ...rest, key_id } : rest)}`, challenge_hex: bytesToHex(custodyChallenge(b)) };
  }),
  records: records.map(([name, r]) => {
    const custody = JSON.parse(JSON.stringify(r)) as unknown, valid = checkKeyCustody(custody);
    return { name, custody, valid, ext: valid ? custodyExt(custody as KeyCustody) ?? null : null };
  }),
};
writeFileSync(new URL("./vernot-custody.json", import.meta.url), JSON.stringify(doc, null, 2) + "\n");
