// SPDX-License-Identifier: Apache-2.0
// Checks for the webhooks that carry a human's click or reply: Slack v0 signatures, replay keys, Teams (Bot Framework) tokens.
// Offline: keys are passed in, nothing is fetched.
import { createHmac, createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKeyInput } from "node:crypto";

export interface SlackCheck { secret: string; timestamp: string | undefined; signature: string | undefined; body: string | Uint8Array; now?: number; toleranceSec?: number }

/** Slack's `v0` check: HMAC-SHA256 of `v0:<ts>:<raw body>`, constant-time compare, timestamp within 5 minutes (default). Pass the body exactly as received. */
export function verifySlackSignature(o: SlackCheck): { ok: boolean; reason?: string } {
  if (!o.secret) return { ok: false, reason: "no signing secret" };
  if (!o.timestamp || !o.signature) return { ok: false, reason: "missing signature or timestamp" };
  if (!/^\d{1,12}$/.test(o.timestamp)) return { ok: false, reason: "bad timestamp" };
  const tol = o.toleranceSec ?? 300;
  if (Math.abs((o.now ?? Date.now()) / 1000 - Number(o.timestamp)) > tol) return { ok: false, reason: "stale timestamp" };
  if (!/^v0=[0-9a-f]{64}$/.test(o.signature)) return { ok: false, reason: "bad signature shape" };
  const want = createHmac("sha256", o.secret).update(`v0:${o.timestamp}:`).update(o.body).digest();
  const got = Buffer.from(o.signature.slice(3), "hex");
  return got.length === want.length && timingSafeEqual(got, want) ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

/** Remembers keys it has seen, for a while, up to a cap. `firstSeen` is true once per key: use it before stamping anything. */
export class ReplayGuard {
  private m = new Map<string, number>();
  constructor(private o: { ttlMs?: number; max?: number } = {}) {}
  get size(): number { return this.m.size; }
  firstSeen(key: string, now = Date.now()): boolean {
    const ttl = this.o.ttlMs ?? 24 * 3600_000, max = this.o.max ?? 10_000;
    for (const [k, t] of this.m) { if (now - t > ttl) this.m.delete(k); else break; }
    if (this.m.has(key)) return false;
    this.m.set(key, now);
    while (this.m.size > max) this.m.delete(this.m.keys().next().value as string);
    return true;
  }
}

/** One key for every delivery of the same Slack event: `event_id`, else `trigger_id`, else a hash of the body. Retry headers play no part. */
export function slackEventKey(body: string): string {
  try {
    const j = JSON.parse(body) as { event_id?: unknown; trigger_id?: unknown };
    if (typeof j.event_id === "string") return "slack:ev:" + j.event_id;
    if (typeof j.trigger_id === "string") return "slack:trig:" + j.trigger_id;
  } catch { /* form-encoded or not JSON: hash it */ }
  return "slack:body:" + createHash("sha256").update(body).digest("hex");
}

/** One key for every redelivery of a Teams activity. */
export function activityKey(a: { id?: string; channelId?: string; conversation?: { id?: string } }): string {
  return `teams:${a.channelId ?? ""}:${a.conversation?.id ?? ""}:${a.id ?? ""}`;
}

export interface BotCheck { keys: (JsonWebKey & { kid?: string })[]; audience: string; issuer: string | string[]; now?: number; skewSec?: number }

/** Verifies a Bot Framework bearer token (RS256 only) against keys you pass in: signature, `aud`, `iss`, `exp` (required) and `nbf`. */
export async function verifyBotToken(token: string, o: BotCheck): Promise<{ ok: true; claims: Record<string, unknown> } | { ok: false; reason: string }> {
  const bad = (reason: string) => ({ ok: false as const, reason });
  if (typeof token !== "string" || token.length > 16_384) return bad("bad token");
  const p = token.split(".");
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return bad("bad token");
  try {
    const h = JSON.parse(Buffer.from(p[0], "base64url").toString("utf8")) as { alg?: unknown; kid?: unknown };
    if (h.alg !== "RS256") return bad("alg not allowed");
    const jwk = o.keys.find((k) => k.kid !== undefined && k.kid === h.kid);
    if (!jwk) return bad("unknown key");
    if (!verify("RSA-SHA256", Buffer.from(`${p[0]}.${p[1]}`), createPublicKey({ key: jwk as JsonWebKeyInput["key"], format: "jwk" }), Buffer.from(p[2], "base64url"))) return bad("bad signature");
    const c = JSON.parse(Buffer.from(p[1], "base64url").toString("utf8")) as Record<string, unknown>;
    const now = (o.now ?? Date.now()) / 1000, skew = o.skewSec ?? 300;
    if (typeof c.exp !== "number" || c.exp < now - skew) return bad("expired");
    if (c.nbf !== undefined && (typeof c.nbf !== "number" || c.nbf > now + skew)) return bad("not yet valid");
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(o.audience)) return bad("wrong audience");
    if (!(Array.isArray(o.issuer) ? o.issuer : [o.issuer]).includes(c.iss as string)) return bad("wrong issuer");
    return { ok: true, claims: c };
  } catch { return bad("bad token"); }
}
