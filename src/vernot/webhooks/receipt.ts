/**
 * Optional receipts for signed webhooks. The sender wraps the delivery's digest D in
 * an ordinary VERNOT NQ2 message (broadcast recipient), signed with the same ML-DSA key,
 * and sends that wire to the stamp service. The attester checks it and the receipt log
 * records it, so anyone can later prove the delivery existed at that time, unchanged.
 * The body itself never leaves the sender: only D does.
 */
import { bytesToHex } from "../../lib/hex";
import { encodeVernotNQ2, decodeVernotNQ2, NQ2_BROADCAST } from "../encoderNQ";
import type { VernotJ } from "../core";
import { webhookDigest, type WebhookFacts } from "./webhook";
import type { SigningKey } from "./keys";

export const RECEIPT_KIND = "vernot-webhook-v1";

/** The message whose NQ2 wire is stamped. Content is fixed text, so any party can rebuild it. */
export function webhookReceiptMessage(f: WebhookFacts): VernotJ {
  const d = bytesToHex(webhookDigest(f));
  return {
    id: f.msgId,
    type: "agent_output",
    content: `${RECEIPT_KIND} ${f.endpointId} ${f.msgId} ${f.timestamp} ${d}`,
    confidence: null,
    metadata: { receipt_kind: RECEIPT_KIND },
    timestamp: new Date(f.timestamp * 1000).toISOString(),
    signature: "",
  };
}

/** The wire to send to POST /api/vernot/stamp. */
export function webhookReceiptWire(f: WebhookFacts, key: SigningKey): Promise<Uint8Array> {
  if (key.alg !== "ml-dsa-44") throw new Error("invalid_keys: receipts are signed with an ml-dsa-44 key");
  return encodeVernotNQ2(webhookReceiptMessage(f), key.secretKey, key.publicKey, NQ2_BROADCAST);
}

/**
 * True when a stamped wire is the receipt for this exact delivery, signed by the given key.
 * Check the receipt itself (log inclusion, attester) with receipts/attestation verifyReceipt.
 */
export async function receiptWireMatches(wire: Uint8Array, f: WebhookFacts, publicKey: Uint8Array): Promise<boolean> {
  try {
    const r = await decodeVernotNQ2(wire, publicKey, { recipientKeyIds: [], acceptBroadcast: true });
    if (!r.verified) return false;
    const want = webhookReceiptMessage(f);
    return r.msg.id === want.id && r.msg.content === want.content && r.msg.timestamp === want.timestamp && r.msg.type === want.type;
  } catch {
    return false;
  }
}
