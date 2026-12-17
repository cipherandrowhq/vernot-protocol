/**
 * Idempotency-Key for POST /v1/stamp, so a retry is never stamped or billed twice even when the
 * message was signed again (hedged ML-DSA makes new signature bytes each time):
 *
 * - blind request (spec 10.4.1): hex of mu. mu is fixed for a given message and signer key.
 * - full wire: the message id plus the signer key id ("<id>.<key_id>"), read from NQ2 and NQ3
 *   wires with the signer's public key. Other formats (BQE is encrypted to the recipient) get no
 *   key, and the service dedupes on the wire's hash alone.
 *
 * The service keeps a key for the same window as its retry dedupe and answers 409
 * idempotency_key_reused when one key comes with a different message.
 */
import { bytesToHex } from "../../lib/hex";
import { isBlindRequest, parseBlindRequest } from "./blind";
import { inspectWire } from "./attestation";
import { decodeVernotNQ2, decodeVernotNQ3 } from "../encoderNQ";

/** What the service accepts: 1 to 255 printable ASCII characters, no spaces. */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** The optional `Vernot-Route` label beside a stamp: a route name, never message content. Anything else is dropped. */
export const STAMP_LABEL_RE = /^[a-z0-9_.:-]{1,64}$/;

export async function fullStampIdempotencyKey(wire: Uint8Array, signerPublicKey: Uint8Array): Promise<string | undefined> {
  try {
    const f = inspectWire(wire);
    if ((f.format !== "NQ2" && f.format !== "NQ3") || !f.recipientKeyId) return undefined;
    const dec = f.format === "NQ2" ? decodeVernotNQ2 : decodeVernotNQ3;
    const r = await dec(wire, signerPublicKey, { recipientKeyIds: [f.recipientKeyId], acceptBroadcast: true });
    if (!r.verified || typeof r.msg.id !== "string") return undefined;
    const k = `${r.msg.id}.${f.signerKeyId}`;
    return IDEMPOTENCY_KEY_PATTERN.test(k) ? k : undefined;
  } catch { return undefined; }
}

/** The key for the exact bytes a client is about to POST (a blind request or a full wire). */
export async function stampIdempotencyKey(body: Uint8Array, signerPublicKey?: Uint8Array): Promise<string | undefined> {
  if (isBlindRequest(body)) {
    try { return bytesToHex(parseBlindRequest(body).mu); } catch { return undefined; }
  }
  return signerPublicKey ? fullStampIdempotencyKey(body, signerPublicKey) : undefined;
}
