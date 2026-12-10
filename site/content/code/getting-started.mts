// Run from the root of the VERNOT reference repo: npx tsx getting-started.mts
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";
import { toEnvelope, fromEnvelope } from "./src/vernot/mcpEnvelope";
import { ReceiptLog, MemoryLogStore } from "./src/vernot/receipts/log";
import { LocalAttester } from "./src/vernot/receipts/attester";
import { verifyReceipt } from "./src/vernot/receipts/attestation";

// 1. One ML-DSA-44 key pair per agent. Receivers trust key records, never keys sent in a message.
const buyer = await generateMLDSA44KeyPair();
const seller = await generateMLDSA44KeyPair();
const record = (k: typeof buyer, agent_id: string): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id, owner: "acme",
  registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null,
});
const keys = new StaticKeyResolver([record(buyer, "buyer-bot"), record(seller, "seller-bot")]);

// 2. Sign a message addressed to one recipient (NQ v2: the recipient is inside the signature).
const wire = await encodeVernotNQ2({
  id: "req_5b20c9e1f377", type: "task_request",
  content: "Order 40 units of SKU 1182 at $12.50", confidence: null,
  metadata: {}, timestamp: new Date().toISOString(), signature: "",
}, buyer.secretKey, buyer.publicKey, seller.keyId);
const envelope = toEnvelope(wire); // { vernot: 1, format: "NQ2", key_id, wire }
console.log(envelope.format, wire.length, "bytes");

// 3. Verify on arrival: key status, signature, recipient, freshness, replay.
const guard = new ReplayGuard(); // in production: a shared store with expiry
const live = (w: Uint8Array) => verifyVernot(w, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [seller.keyId], from: buyer.keyId });
const first = await live(fromEnvelope(envelope));
console.log(first.verified, first.actionable, first.agentId);
console.log((await live(wire)).rejectReason); // the same message again

// 4. Get a receipt: a third party checks the signature and logs the hash.
// Here a local log stands in for the hosted one; it uses its own two keys.
const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
const log = new ReceiptLog({
  store: new MemoryLogStore(), origin: "log.example.test/receipts/v1", logKey,
  attester: new LocalAttester({ keyPair: attester, resolver: keys }),
});
const receipt = await log.attest(wire);
console.log(receipt.attestation.results, JSON.stringify(receipt).includes("SKU 1182"));

// 5. Years later, anyone holding the wire and the receipt checks both offline.
const verdict = await verifyReceipt(receipt, wire, {
  resolver: new StaticKeyResolver([record(attester, "attester")]), signerResolver: keys,
  logs: [{ publicKey: logKey.publicKey, origin: "log.example.test/receipts/v1" }],
});
if (!verdict.ok) throw new Error(verdict.reason);
const archive = await verifyVernot(wire, { resolver: keys, mode: "archive", trustedTime: verdict.trustedTime, recipientKeyIds: [seller.keyId] });
console.log(verdict.ok, archive.verified, archive.actionable);
