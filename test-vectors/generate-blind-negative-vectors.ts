/**
 * Adds the receipt key-rotation set to test-vectors/vernot-blind-negative.json.
 *
 * The blind_request and salted_value sections of that file are kept as they are (they were
 * drafted with the Python SDK and are checked by both SDKs' tests). This script only rewrites
 * receipt_rotation: one real blind receipt from the TypeScript receipt log for the published
 * vernot-blind.json NQ2 request, and the attester key records to judge it under:
 *
 *   - attester key active                              -> ok
 *   - revoked after attested_at, no pinned checkpoint  -> unanchored_after_revocation
 *   - revoked after attested_at, pinned checkpoint     -> ok (later revocation does not undo it)
 *   - revoked before attested_at                       -> key_revoked
 *
 * ML-DSA signing is hedged, so each run gives a new receipt; the verdicts never change.
 *
 *   npx tsx test-vectors/generate-blind-negative-vectors.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { StaticKeyResolver, type KeyRecord } from "../src/vernot/verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../src/vernot/receipts/log";
import { verifyReceipt, type ReceiptVerifyOptions } from "../src/vernot/receipts/attestation";
import { verifyCheckpoint } from "../src/vernot/receipts/checkpoint";

const ORIGIN = "receipts.example/vernot/v1";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const kp = (n: number) => { const k = ml_dsa44.keygen(new Uint8Array(32).fill(n)); return { ...k, keyId: createHash("sha256").update(k.publicKey).digest("hex") }; };
const rec = (pk: Uint8Array, revokedAt: string | null): KeyRecord => ({
  key_id: createHash("sha256").update(pk).digest("hex"), public_key: pk, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: revokedAt, formats: ["NQ2", "NQ3"],
});

async function main() {
  const out = resolve(__dirname, "vernot-blind-negative.json");
  const doc = JSON.parse(readFileSync(out, "utf8"));
  const blind = JSON.parse(readFileSync(resolve(__dirname, "vernot-blind.json"), "utf8"));
  const signerPk = unhex(blind.public_key);
  const request = unhex(blind.cases.find((c: { name: string }) => c.name === "NQ2").request);

  const [attester, logKey] = [0x71, 0x72].map(kp);
  let clock = Date.parse("2026-12-11T12:00:05.000Z");
  const now = () => clock;
  const signers = new StaticKeyResolver([rec(signerPk, null)]);
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers, now }), logKey, now, checkpointReuseMs: 0 });
  const receipt = await log.attest(request);
  clock += 1000;
  const at = Date.parse(receipt.attestation.attested_at);
  const cp = verifyCheckpoint(receipt.checkpoint, logKey.publicKey, ORIGIN)!;
  const pin = { log_id: receipt.attestation.log_id, size: cp.size, root: b64(cp.root), time: cp.time };

  const later = new Date(at + 60_000).toISOString(), earlier = new Date(at - 60_000).toISOString();
  const cases = [
    { name: "attester key active at attested_at", attester_revoked_at: null, pinned: false, expect: "ok" },
    { name: "attester key revoked after attested_at, no checkpoint pinned before the revocation", attester_revoked_at: later, pinned: false, expect: "unanchored_after_revocation" },
    { name: "attester key revoked after attested_at, receipt included under a checkpoint pinned before it", attester_revoked_at: later, pinned: true, expect: "ok" },
    { name: "attester key revoked before attested_at", attester_revoked_at: earlier, pinned: false, expect: "key_revoked" },
  ];
  for (const c of cases) {
    const opts: ReceiptVerifyOptions = {
      resolver: new StaticKeyResolver([rec(attester.publicKey, c.attester_revoked_at)]),
      logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }],
      signerResolver: signers,
      ...(c.pinned ? { pinned: [{ ...pin, root: cp.root }] } : {}),
    };
    const r = await verifyReceipt(c.pinned ? { ...receipt, pinned_inclusion: receipt.inclusion } : receipt, request, opts);
    const got = r.ok ? "ok" : r.reason;
    if (got !== c.expect) throw new Error(`${c.name}: TypeScript says ${got}, expected ${c.expect}`);
  }
  doc.receipt_rotation = {
    note: "One blind receipt for the vernot-blind.json NQ2 request (signer key: that file's public_key, formats NQ2 and NQ3, registered 2026-12-01). Check it against `request` with the attester key record of each case, the log key, and the signer key record. The attester key's status is judged at attested_at; a key revoked later still needs the receipt under a checkpoint pinned before the revocation (pinned: true uses `pin` and the receipt's own inclusion proof as pinned_inclusion).",
    origin: ORIGIN,
    attester_public_key: hex(attester.publicKey),
    log_public_key: hex(logKey.publicKey),
    signer_public_key: "published",
    request: hex(request),
    receipt,
    pin,
    cases,
  };
  writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
  console.log(`wrote receipt_rotation (${cases.length} cases) into vernot-blind-negative.json`);
}
main();
