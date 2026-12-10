// Run from the root of the VERNOT reference repo with @toon-format/toon installed: npx tsx toon.mts
import { encode, decode } from "@toon-format/toon";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";

const [ordersBot, buyerBot] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
const rec = (k: typeof ordersBot, agent_id: string): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey,
  algorithm: "ML-DSA-44", agent_id, owner: "acme", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
const keys = new StaticKeyResolver([rec(ordersBot, "orders-bot"), rec(buyerBot, "buyer-bot")]);
const guard = new ReplayGuard();

// 1. The sender writes the payload as TOON, for the model that will read it.
const orders = { orders: [
  { id: "A-1042", sku: "PAL-48", qty: 12, unitPrice: 41.5, status: "approved" },
  { id: "A-1043", sku: "PAL-40", qty: 6, unitPrice: 38.0, status: "approved" },
  { id: "A-1044", sku: "STR-02", qty: 200, unitPrice: 0.85, status: "hold" },
] };
const toon = encode(orders);
console.log(toon);
console.log("TOON", toon.length, "bytes; JSON", JSON.stringify(orders).length, "bytes");

// 2. VERNOT signs the TOON text as is: it is the message content, untouched.
const wire = await encodeVernotNQ2({
  id: "resp_7c1d9e2a4b60", type: "task_result", content: toon, confidence: null,
  metadata: { content_type: "text/toon" }, timestamp: new Date().toISOString(), signature: "",
} as any, ordersBot.secretKey, ordersBot.publicKey, buyerBot.keyId);
console.log("signed", wire.length, "bytes");

// 3. The receiver verifies first, then parses, then gives the TOON to its model.
const r = await verifyVernot(wire, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [buyerBot.keyId], from: ordersBot.keyId });
if (!r.verified || !r.actionable) throw new Error(r.rejectReason);
const parsed = decode(r.msg.content) as typeof orders;
console.log(r.agentId, r.msg.content === toon, parsed.orders[2].qty);

// 4. One changed row is refused before anything parses it.
const bad = Buffer.from(wire); const at = bad.indexOf(Buffer.from("200,0.85")); bad[at] = 0x39; // 200 -> 900
console.log((await verifyVernot(bad, { resolver: keys, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [buyerBot.keyId] })).rejectReason);
