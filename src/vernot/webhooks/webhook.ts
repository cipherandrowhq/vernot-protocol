/**
 * VERNOT signed webhooks: the Standard Webhooks header layout (webhook-id,
 * webhook-timestamp, webhook-signature) with a quantum-safe signature.
 *
 * Signed content, the same digest Standard Webhooks v2a signs:
 *   D = SHA-256( endpoint_id "." msg_id "." timestamp "." body )
 * Tokens in webhook-signature (space separated, any order):
 *   vn1,<base64 ML-DSA-44(D, ctx "vernot-webhook-v1")>   quantum safe
 *   v2a,<base64 Ed25519(D)>                               Standard Webhooks asymmetric
 *   v1,<base64 HMAC-SHA256(secret, msg_id.timestamp.body)> Standard Webhooks symmetric
 * Receivers that only know v1 or v2a keep working; VERNOT receivers require vn1,
 * or vn1 and v2a together for hybrid. endpoint_id binds the signature to one
 * receiver endpoint, so a captured delivery cannot be replayed to another.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { b64, concat, toBytes, unb64, utf8 } from "./encoding";
import { keyValidAt, signRaw, verifyRaw, type SigningKey, type TrustedKey } from "./keys";
import type { ReplayGuard } from "../replayGuard";
import { timingSafeEqualBytes } from "./timing";

export const WEBHOOK_CONTEXT = utf8("vernot-webhook-v1");
export const TOKEN_PQ = "vn1";
export const TOKEN_ED25519 = "v2a";
export const TOKEN_HMAC = "v1";
/** Standard Webhooks leaves tolerance open; 5 minutes is the common default. */
export const DEFAULT_TOLERANCE_SEC = 300;
const MAX_TOKENS = 16;
/** No "." so the joined content has one reading; same charset as common message ids. */
const ID_RE = /^[A-Za-z0-9_:\-]{1,256}$/;
const TS_RE = /^[0-9]{1,15}$/;

export interface WebhookFacts {
  /** The receiving endpoint's id, as sender and receiver both know it. */
  endpointId: string;
  /** webhook-id. Stays the same across retries, so receivers can dedupe. */
  msgId: string;
  /** webhook-timestamp, whole seconds since the epoch. */
  timestamp: number;
  body: Uint8Array | string;
}

export type WebhookHeaders = { "webhook-id": string; "webhook-timestamp": string; "webhook-signature": string };

function checkIds(endpointId: string, msgId: string): void {
  if (!ID_RE.test(endpointId)) throw new Error("invalid_message: endpoint_id must match [A-Za-z0-9_:-]{1,256}");
  if (!ID_RE.test(msgId)) throw new Error("invalid_message: msg_id must match [A-Za-z0-9_:-]{1,256}");
}

/** D, the 32-byte digest every asymmetric token signs. */
export function webhookDigest(f: WebhookFacts): Uint8Array {
  checkIds(f.endpointId, f.msgId);
  if (!Number.isSafeInteger(f.timestamp) || f.timestamp < 0) throw new Error("invalid_message: timestamp");
  return sha256(concat(utf8(`${f.endpointId}.${f.msgId}.${f.timestamp}.`), toBytes(f.body)));
}

function hmacSecretBytes(secret: string): Uint8Array {
  const raw = unb64(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  if (!raw || raw.length < 24) throw new Error("invalid_secret: whsec_ base64, 24 bytes or more");
  return raw;
}

const hmacV1 = (secret: Uint8Array, f: WebhookFacts): Uint8Array =>
  hmac(sha256, secret, concat(utf8(`${f.msgId}.${f.timestamp}.`), toBytes(f.body)));

export interface SignWebhookOptions {
  /** Optional Standard Webhooks v1 secret (whsec_...), for receivers not yet on VERNOT. */
  hmacSecret?: string;
}

/**
 * Signs one delivery. Pass every current key: during a rotation, both the old and
 * the new ML-DSA key; for hybrid, an Ed25519 key too. Retries reuse msgId with a new timestamp.
 */
export function signWebhook(f: WebhookFacts, keys: SigningKey[], o: SignWebhookOptions = {}): WebhookHeaders {
  if (!keys.some((k) => k.alg === "ml-dsa-44")) throw new Error("invalid_keys: at least one ml-dsa-44 key is required");
  const d = webhookDigest(f);
  const tokens: string[] = [];
  for (const k of keys) {
    if (k.alg === "ml-dsa-44") tokens.push(`${TOKEN_PQ},${b64(signRaw(k, d, WEBHOOK_CONTEXT))}`);
    else tokens.push(`${TOKEN_ED25519},${b64(signRaw(k, d))}`);
  }
  if (o.hmacSecret) tokens.push(`${TOKEN_HMAC},${b64(hmacV1(hmacSecretBytes(o.hmacSecret), f))}`);
  if (tokens.length > MAX_TOKENS) throw new Error("invalid_keys: too many signatures");
  return { "webhook-id": f.msgId, "webhook-timestamp": String(f.timestamp), "webhook-signature": tokens.join(" ") };
}

export type WebhookPolicy = "pq" | "hybrid";

export interface VerifyWebhookOptions {
  /** The sender's keys, from its key set (trustKeySet) or the VERNOT registry. */
  keys: TrustedKey[];
  /** "pq" (default): a valid vn1 is required. "hybrid": a valid vn1 and a valid v2a. */
  policy?: WebhookPolicy;
  toleranceSec?: number;
  /** Seen-set for (endpoint, msg id). Use a window at least as long as the tolerance. */
  replayGuard?: ReplayGuard;
  now?: () => number;
}

export type WebhookVerdict =
  | { ok: true; msgId: string; timestamp: number; pqKeyIds: string[]; classicalKeyIds: string[]; replay: "checked" | "unchecked" }
  | { ok: false; reason: "missing_headers" | "invalid_message" | "stale" | "future" | "no_valid_signature" | "hybrid_required" | "replay" | "unavailable" };

const header = (h: Headers | Record<string, string | undefined>, name: string): string | null => {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name);
  const rec = h as Record<string, string | undefined>;
  for (const k of Object.keys(rec)) if (k.toLowerCase() === name) return rec[k] ?? null;
  return null;
};

/**
 * Verifies a delivery against the sender's keys. Use the raw body bytes exactly as
 * received, and the endpoint id from your own configuration, never from the request.
 * A "replay" verdict on a retry of something you already handled should get a 2xx.
 */
export async function verifyWebhook(
  req: { endpointId: string; headers: Headers | Record<string, string | undefined>; body: Uint8Array | string },
  o: VerifyWebhookOptions,
): Promise<WebhookVerdict> {
  const id = header(req.headers, "webhook-id");
  const tsRaw = header(req.headers, "webhook-timestamp");
  const sigs = header(req.headers, "webhook-signature");
  if (!id || !tsRaw || !sigs) return { ok: false, reason: "missing_headers" };
  if (!ID_RE.test(id) || !ID_RE.test(req.endpointId) || !TS_RE.test(tsRaw)) return { ok: false, reason: "invalid_message" };
  const ts = Number(tsRaw);
  const nowMs = (o.now ?? Date.now)();
  const tol = (o.toleranceSec ?? DEFAULT_TOLERANCE_SEC) * 1000;
  if (ts * 1000 < nowMs - tol) return { ok: false, reason: "stale" };
  if (ts * 1000 > nowMs + tol) return { ok: false, reason: "future" };

  const tokens = sigs.trim().split(/ +/);
  if (tokens.length > MAX_TOKENS) return { ok: false, reason: "invalid_message" };
  const d = webhookDigest({ endpointId: req.endpointId, msgId: id, timestamp: ts, body: req.body });
  const pqKeyIds = new Set<string>();
  const classicalKeyIds = new Set<string>();
  const live = o.keys.filter((k) => keyValidAt(k, ts * 1000));
  for (const t of tokens) {
    const comma = t.indexOf(",");
    if (comma < 1) continue;
    const ver = t.slice(0, comma);
    const sig = unb64(t.slice(comma + 1));
    if (!sig) continue;
    if (ver === TOKEN_PQ) {
      for (const k of live) if (k.alg === "ml-dsa-44" && verifyRaw(k, sig, d, WEBHOOK_CONTEXT)) pqKeyIds.add(k.keyId);
    } else if (ver === TOKEN_ED25519) {
      for (const k of live) if (k.alg === "ed25519" && verifyRaw(k, sig, d)) classicalKeyIds.add(k.keyId);
    }
    // v1 (HMAC) is never enough on its own here: it proves nothing to a third party.
  }
  if (pqKeyIds.size === 0) return { ok: false, reason: "no_valid_signature" };
  if ((o.policy ?? "pq") === "hybrid" && classicalKeyIds.size === 0) return { ok: false, reason: "hybrid_required" };

  let replay: "checked" | "unchecked" = "unchecked";
  if (o.replayGuard) {
    const v = await o.replayGuard.check(req.endpointId, id, ts * 1000, "webhook");
    if (!v.ok) {
      if (v.reason === "replay" || v.reason === "unavailable") return { ok: false, reason: v.reason };
      return { ok: false, reason: v.reason === "future" ? "future" : "stale" };
    }
    replay = "checked";
  }
  return { ok: true, msgId: id, timestamp: ts, pqKeyIds: [...pqKeyIds], classicalKeyIds: [...classicalKeyIds], replay };
}

/** Standard Webhooks v1 check, for receivers mid-migration. Constant time. */
export function verifyHmacV1(f: WebhookFacts, signatureHeader: string, secret: string): boolean {
  const want = hmacV1(hmacSecretBytes(secret), f);
  let ok = false;
  for (const t of signatureHeader.trim().split(/ +/).slice(0, MAX_TOKENS)) {
    if (!t.startsWith(`${TOKEN_HMAC},`)) continue;
    const got = unb64(t.slice(3));
    if (got && timingSafeEqualBytes(got, want)) ok = true;
  }
  return ok;
}
