/**
 * VERNOT for agent commerce: verify the signatures AP2, UCP, ACP and x402 already use,
 * record what was verified as signed evidence, and log it for neutral, long-lived receipts.
 */
import { jcs } from "../jcs";
import { paymentBinding, type PaymentPayloadLike } from "../x402RequestReceipt";
import { sha256b64 } from "./jose";
import type { Evidence } from "./evidence";

export * from "./evidence";
export * as jose from "./jose";
export * as sdjwt from "./sdjwt";
export * as ap2 from "./ap2";
export * as ucp from "./ucp";
export * as acp from "./acp";

/**
 * Evidence for an x402 payment. `x402_payload` is the same hash the request-receipt
 * extension signs (x402RequestReceipt.paymentBinding), so the two join. `checkoutHash` links
 * the payment to an AP2 checkout when x402 is the AP2 payment method.
 */
export async function x402Evidence(payment: PaymentPayloadLike, o: { network: string; checkoutHash?: string; outcome?: string | null } ): Promise<Evidence> {
  const b = await paymentBinding(payment);
  return {
    v: 1, protocol: "x402", protocol_version: String(payment.x402Version), artifact: "payment_payload",
    digest: sha256b64(jcs({ accepted: payment.accepted, payload: payment.payload })), signatures: [],
    links: { x402_payload: b.x402_payload, ...(o.checkoutHash ? { checkout_hash: o.checkoutHash } : {}) },
    outcome: o.outcome ?? null,
  };
}
