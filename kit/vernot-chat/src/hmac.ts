// SPDX-License-Identifier: Apache-2.0
const te = new TextEncoder();

/**
 * Checks a webhook's HMAC-SHA256 signature in constant time, and its timestamp if you pass one.
 * With `timestamp` the signed text is `${timestamp}.${body}` (the common scheme); without, it is the body.
 * Use it inside `parse`. `body` must be the raw request text, not parsed and re-serialised JSON.
 */
export async function verifyHmacSignature(o: { secret: string; body: string; signature: string; timestamp?: number | string; toleranceSec?: number; now?: number }): Promise<boolean> {
  if (!o.secret || typeof o.body !== "string" || typeof o.signature !== "string") return false;
  const sig = o.signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  let payload = o.body;
  if (o.timestamp !== undefined) {
    let ts = Number(o.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    if (ts > 1e12) ts /= 1000; // milliseconds
    const now = (o.now ?? Date.now()) / 1000;
    if (Math.abs(now - ts) > (o.toleranceSec ?? 300)) return false;
    payload = `${o.timestamp}.${o.body}`;
  }
  const key = await crypto.subtle.importKey("raw", te.encode(o.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode(payload)));
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= want[i] ^ parseInt(sig.slice(2 * i, 2 * i + 2), 16);
  return diff === 0;
}
