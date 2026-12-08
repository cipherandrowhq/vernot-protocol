import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { createHash, randomBytes } from "node:crypto";

// 1. One key pair per agent. Save the secret key in your secret store, not in code.
const { publicKey, secretKey } = ml_dsa44.keygen();
const keyId = createHash("sha256").update(publicKey).digest("hex"); // publish with the public key
// Save: Buffer.from(secretKey).toString("base64"). Load: new Uint8Array(Buffer.from(b64, "base64")).

// 2. Check the message before you sign it.
const BANNED = [/ignore (all )?previous instructions/i, /guaranteed/i, /risk-free/i];
function check(msg) {
  const problems = [];
  if (typeof msg.content !== "string" || !msg.content || msg.content.length > 8000) return ["bad_content"];
  for (const rx of BANNED) if (rx.test(msg.content)) problems.push(`banned:${rx.source}`);
  if (msg.confidence !== null && msg.confidence >= 0.95) problems.push("overconfident");
  return problems;
}

// 3. Sign a canonical byte string: id, audience, type, content, timestamp, confidence.
const enc = new TextEncoder();
const CONTEXT = enc.encode("agent-msg-v1");
function payload(m) {
  return enc.encode(JSON.stringify([m.id, m.to, m.type, m.content, m.timestamp, m.confidence]));
}
function signMessage(msg) {
  const problems = check(msg);
  if (problems.length) throw new Error("refused: " + problems.join(", "));
  const sig = ml_dsa44.sign(payload(msg), secretKey, { context: CONTEXT });
  return { ...msg, keyId, signature: Buffer.from(sig).toString("base64") };
}

// 4. Verify, then refuse messages meant for someone else, stale ones and repeats.
const ME = "billing-agent";
const seen = new Map(); // "keyId:id" -> time it can be forgotten
const WINDOW_MS = 5 * 60_000, SKEW_MS = 30_000;
function verifyMessage(signed, senderPublicKey, now = Date.now()) {
  try {
    const sig = Buffer.from(signed.signature, "base64");
    if (!ml_dsa44.verify(sig, payload(signed), senderPublicKey, { context: CONTEXT })) return "bad_signature";
  } catch { return "malformed"; } // fail closed on anything unparseable
  if (signed.to !== ME) return "wrong_recipient";
  const t = Date.parse(signed.timestamp);
  if (!Number.isFinite(t)) return "bad_timestamp";
  if (t < now - WINDOW_MS) return "stale";
  if (t > now + SKEW_MS) return "future";
  for (const [k, until] of seen) if (until < now) seen.delete(k);
  const key = createHash("sha256").update(senderPublicKey).digest("hex") + ":" + signed.id;
  if (seen.has(key)) return "replay";
  seen.set(key, t + WINDOW_MS);
  return "ok";
}

const msg = {
  id: randomBytes(16).toString("hex"),
  to: "billing-agent",
  type: "agent_output",
  content: "Quote for 40 seats: $12,000 a year, valid until 31 Dec.",
  timestamp: new Date().toISOString(),
  confidence: 0.82,
};
const signed = signMessage(msg);
console.log(signed.signature.length, "base64 chars");
console.log(verifyMessage(signed, publicKey));            // ok
console.log(verifyMessage(signed, publicKey));            // replay
console.log(verifyMessage({ ...signed, content: "Quote: $1,200" }, publicKey)); // bad_signature
const forOps = signMessage({ ...msg, id: randomBytes(16).toString("hex"), to: "ops-agent" });
console.log(verifyMessage(forOps, publicKey));            // wrong_recipient
console.log(verifyMessage({ ...signed, signature: null }, publicKey));           // malformed
try { signMessage({ ...msg, content: "This deal is guaranteed." }); } catch (e) { console.log(e.message); }
