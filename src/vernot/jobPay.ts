/**
 * Tells your own payment system that a finished job may be paid: a signed webhook, sent by you, to you.
 * VERNOT is not in between, holds no money and never sees the call.
 *
 *   await job.pay(payWebhook({ url: "https://pay.acme.com/hooks/vernot", endpointId: "acme-pay", keys: [key] }));
 *
 * The receiver checks it with verifyWebhook() and pays once per `webhook-id`, which is the same for every
 * try of one job. Any 2xx means it was taken; a body of { "ref": "..." } is signed into the job.
 */
import { signWebhook, type SigningKey } from "./webhooks";
import type { OkayToPay } from "./job";

export const OKAY_TO_PAY = "job.okay_to_pay";
export interface PayWebhookOptions {
  url: string;
  /** What the receiver calls this endpoint. It is signed, so the message works nowhere else. */
  endpointId: string;
  /** At least one ml-dsa-44 key. */
  keys: SigningKey[];
  /** For a receiver that only knows Standard Webhooks v1. The quantum safe signature is sent as well. */
  hmacSecret?: string;
  headers?: Record<string, string>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}
export function payWebhook(o: PayWebhookOptions): (p: OkayToPay) => Promise<string | undefined> {
  const u = new URL(o.url), local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !local) throw new TypeError("payWebhook: url must be https");
  return async (p) => {
    const ms = (o.now ?? Date.now)(), body = JSON.stringify({ type: OKAY_TO_PAY, timestamp: new Date(ms).toISOString(), data: p });
    const signed = signWebhook({ endpointId: o.endpointId, msgId: p.idempotencyKey, timestamp: Math.floor(ms / 1000), body }, o.keys, o.hmacSecret ? { hmacSecret: o.hmacSecret } : {});
    // A redirect would hand the message to somebody else's address.
    const r = await (o.fetch ?? fetch)(u.href, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { ...o.headers, "Content-Type": "application/json", ...signed }, body });
    const text = await r.text().catch(() => "");
    if (!r.ok) throw new Error(`payWebhook: your payment system answered ${r.status}. Nothing was signed; try again.`);
    try { const ref = (JSON.parse(text) as { ref?: unknown }).ref; return typeof ref === "string" && ref ? ref : undefined; } catch { return undefined; }
  };
}
