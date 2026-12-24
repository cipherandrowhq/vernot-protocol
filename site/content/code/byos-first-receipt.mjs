// Bring your own stack guide, TypeScript. Run against @vernotprotocol/sdk 0.2.0 and a VERNOT Cloud API key:
// VERNOT_API_KEY=... node byos-first-receipt.mjs  (prints "1. verified: true" ... "4. receipt: ok, <time>")
import {
  loadOrCreateIdentity, createIdentity, publicRecord, newMessage, vernot,
  registerAgentKey, Stamper, verifyReceipt, StaticKeyResolver,
  keyRecordFromJson, fromEnvelope,
} from "@vernotprotocol/sdk";

const apiUrl = process.env.VERNOT_API_URL ?? "https://api.vernot.dev";
const apiKey = process.env.VERNOT_API_KEY; // your sandbox key

// 1. Your agent's ML-DSA-44 key. Made once, kept in ~/.vernot/identity.json.
const me = await loadOrCreateIdentity();
// Agent names are shared by every account, so make yours unique: here, part of the key id.
const agentId = `billing-bot-${me.keyId.slice(0, 8)}`;
const partner = await createIdentity(); // stands in for the system you talk to

// 2. Sign a message to the partner, and check it as the partner would.
const peers = [publicRecord(me, agentId), publicRecord(partner, "erp")];
const envelope = await vernot({ identity: me, peers })
  .sign(newMessage("task_request", "Pay invoice INV-2209, $4,180.00"), partner.keyId);
const check = await vernot({ identity: partner, peers }).verify(envelope, { from: me.keyId });
console.log("1. verified:", check.actionable);

// 3. Register the agent's public key with your account. Once per key.
const reg = await registerAgentKey({ apiUrl, apiKey, identity: me, agentId });
if (reg.status === "failed") throw new Error(`${reg.error}: ${reg.next}`);
console.log("2. key:", reg.status);

// 4. Stamp it. Only the key id, a 64 byte hash and the signature leave your machine.
const out = await new Stamper({ apiUrl, apiKey, signerPublicKey: me.publicKey }).stamp(envelope);
if (out.status !== "stamped") throw new Error(`${out.status}: ${out.reason} ${out.next ?? ""}`);
console.log("3. stamped, log index", out.receipt.attestation.log_index);

// 5. Check the receipt offline with VERNOT Cloud's public keys (pin them in production).
const tk = await (await fetch(`${apiUrl}/v1/trust-keys`)).json();
const attester = keyRecordFromJson({
  ...tk.attester, agent_id: "receipt-attester", owner: "Cipher & Row",
  registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const verdict = await verifyReceipt(out.receipt, fromEnvelope(envelope), {
  resolver: new StaticKeyResolver([attester]),
  logs: [{ publicKey: Buffer.from(tk.receipt_log.public_key, "base64url"), origin: tk.receipt_log.origin }],
  signerResolver: new StaticKeyResolver([publicRecord(me)]),
});
console.log("4. receipt:", verdict.ok ? `ok, ${verdict.trustedTime}` : verdict.reason);
