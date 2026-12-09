// Verify a VERNOT signed webhook in Node 18+. npm i @noble/post-quantum @noble/hashes
// Pass the raw body exactly as received and your own endpoint id (from your config).
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";

const CTX = new TextEncoder().encode("vernot-webhook-v1");
const ID = /^[A-Za-z0-9_:\-]{1,256}$/;
const TOLERANCE_SEC = 300;

/** keys: [{ alg: "ml-dsa-44", public_key: base64 }] from the sender's key set. */
export function verifyVernotWebhook({ endpointId, headers, body, keys, nowSec = Math.floor(Date.now() / 1000) }) {
  const get = (n) => headers[n] ?? headers[n.toLowerCase()];
  const id = get("webhook-id"), ts = get("webhook-timestamp"), sigs = get("webhook-signature");
  if (!id || !ts || !sigs || !ID.test(id) || !ID.test(endpointId) || !/^[0-9]{1,15}$/.test(ts)) return false;
  if (Math.abs(nowSec - Number(ts)) > TOLERANCE_SEC) return false;
  const raw = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const prefix = new TextEncoder().encode(`${endpointId}.${id}.${ts}.`);
  const joined = new Uint8Array(prefix.length + raw.length);
  joined.set(prefix); joined.set(raw, prefix.length);
  const digest = sha256(joined);
  const pks = keys.filter((k) => k.alg === "ml-dsa-44" && k.status !== "revoked").map((k) => Buffer.from(k.public_key, "base64"));
  for (const t of sigs.trim().split(/ +/).slice(0, 16)) {
    if (!t.startsWith("vn1,")) continue;
    const sig = Buffer.from(t.slice(4), "base64");
    for (const pk of pks) {
      try { if (ml_dsa44.verify(sig, digest, pk, { context: CTX })) return true; } catch {}
    }
  }
  return false;
  // Then dedupe on (endpointId, webhook-id): reply 2xx to a repeat you already handled.
}
