// Two agents, one signed message, four checks. Run from the repo root:
//   npm ci && npm run quickstart
import { createIdentity, publicRecord, vernot, freshId } from "../src/vernot/sdk";

// 1. Each agent gets its own ML-DSA-44 key. Peers get the public record only.
const buyer = await createIdentity();
const seller = await createIdentity();
const peers = [publicRecord(buyer, "buyer-bot", "acme"), publicRecord(seller, "seller-bot", "globex")];

const buyerSide = vernot({ identity: buyer, peers });
const sellerSide = vernot({ identity: seller, peers });

// 2. The buyer signs a message to the seller. The recipient, id and time are inside the signature.
const order = {
  id: freshId("ord"), type: "task_request", content: "Order 40 units of SKU 1182 at $12.50",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
};
const envelope = await buyerSide.sign(order, seller.keyId);
console.log(`signed:    ${envelope.format} envelope from ${buyer.keyId.slice(0, 12)}...`);

// 3. The seller checks it before acting: the sender it expects, signer key, signature, recipient,
// freshness, replay. Without `from`, a verified result is never actionable.
const first = await sellerSide.verify(envelope, { from: buyer.keyId });
console.log(`verified:  ${first.verified} (actionable: ${first.actionable}) "${first.msg.content}"`);

// 4. The same message again is a replay, and is refused.
const again = await sellerSide.verify(envelope, { from: buyer.keyId });
console.log(`replayed:  ${again.verified} (${again.rejectReason})`);

// 5. One changed byte and the signature no longer matches.
const wire = Buffer.from((envelope as { wire: string }).wire, "base64url");
wire[wire.length - 100] ^= 1;
const forged = await vernot({ identity: seller, peers }).verify({ ...envelope, wire: wire.toString("base64url") });
console.log(`tampered:  ${forged.verified} (${forged.rejectReason})`);

if (!first.verified || again.verified || forged.verified) process.exit(1);
