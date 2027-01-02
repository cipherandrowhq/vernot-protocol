/**
 * Grant revocation across companies (spec 12.8.1). The issuer of a grant signs a revocation of
 * it; a registry records the revocation and answers status lookups with a signed answer. A
 * receiver in another company checks the status of every grant in a chain before it acts, so
 * the issuer can stop one grant without rotating any key.
 *
 *   const rev = await revokeGrant(jane, grant);                  // Jane's key signs it
 *   await fetch(`${registry}/api/vernot/grant-revocations`, { method: "POST", body: JSON.stringify(rev) });
 *   // Receiver: refuses the chain with delegation_revoked from then on.
 *   checkMessageDelegation(msg, signer, action, { resolver, trustedRoots });   // asks VERNOT Cloud by default (grantStatusDefault.ts)
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { jcs } from "./jcs";
import { isIJsonValue } from "./ijson";
import { isTimestamp } from "./signable";
import { b64url, fromB64url } from "./mcpEnvelope";
import { bytesToHex } from "./codebook";
import { signWithContext, verifyWithContext, type DelegationGrant, type GrantStatus, type GrantStatusCheck } from "./delegation";
import { resolveKey, type KeyRecord, type KeyResolver } from "./verifier";
import { signWith, type MlDsa44KeySigner } from "./kms/mlDsaSigner";
import type { VernotIdentity } from "./sdk";

const te = new TextEncoder();
export const GRANT_REVOCATION_CONTEXT = te.encode("vernot-grant-revocation-v1");
export const GRANT_STATUS_CONTEXT = te.encode("vernot-grant-status-v1");
/** Longest an `active` answer may be used (the same 5 minutes as a key record, spec 12.4). */
export const GRANT_STATUS_MAX_AGE_MS = 300_000;
/** Longest an `active` answer may be used for a chain with a `live_status` caveat. */
export const GRANT_STATUS_FRESH_MS = 5_000;
const FUTURE_SKEW_MS = 30_000;

const HEX64 = /^[0-9a-f]{64}$/;
const okId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 128;

/** What the grant's issuer signs. */
export interface GrantRevocation {
  vernot_grant_revocation: 1;
  /** key_id of the grant's issuer. */
  issuer: string;
  grant_id: string;
  /**
   * key_id that signed, when it is not the issuer: another key the registry lists under the same owner,
   * not revoked (spec 12.8.1). Lets a teammate stop an agent when the person who allowed it is away.
   */
  revoked_by?: string;
  /** The issuer's own time. The registry's time of record is what status answers carry. */
  signed_at: string;
  /** SHA-256 (hex) of a note on why. The note itself is never sent. */
  reason_sha256?: string;
  /** base64url signature by `issuer` over the JCS text of every other member, context vernot-grant-revocation-v1. */
  sig: string;
}

/** The status of one grant as a registry states it. */
export interface GrantStatusBody {
  issuer: string;
  grant_id: string;
  revoked: boolean;
  /** The registry's time of the first revocation it accepted. Present when revoked. */
  revoked_at?: string;
}

/** A registry's signed answer to a status lookup. */
export interface GrantStatusAnswer { status: GrantStatusBody; issued_at: string; signature: string }

const revocationBytes = (r: Omit<GrantRevocation, "sig">) => {
  const { sig: _drop, ...rest } = r as GrantRevocation;
  return te.encode(jcs(rest));
};

/** Signs a revocation of `grant` (or a grant id) with its issuer's identity. */
export async function revokeGrant(signer: VernotIdentity, grant: DelegationGrant | string, p: { reason?: string; now?: () => number; issuer?: string } = {}): Promise<GrantRevocation> {
  const g = typeof grant === "string" ? null : grant;
  const issuer = g ? g.issuer : (p.issuer ?? signer.keyId);
  if (p.issuer !== undefined && g && p.issuer !== g.issuer) throw new TypeError("revokeGrant: issuer does not match the grant");
  const body: Omit<GrantRevocation, "sig"> = {
    vernot_grant_revocation: 1,
    issuer,
    grant_id: g ? g.id : (grant as string),
    ...(issuer !== signer.keyId ? { revoked_by: signer.keyId } : {}),
    signed_at: new Date((p.now ?? Date.now)()).toISOString(),
    ...(p.reason !== undefined ? { reason_sha256: bytesToHex(sha256(te.encode(p.reason))) } : {}),
  };
  if (revocationShapeProblem({ ...body, sig: "" })) throw new TypeError(`revokeGrant: ${revocationShapeProblem({ ...body, sig: "" })}`);
  return { ...body, sig: b64url(await signWithContext(signer, revocationBytes(body), GRANT_REVOCATION_CONTEXT)) };
}

export function revocationShapeProblem(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "not an object";
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["vernot_grant_revocation", "issuer", "grant_id", "revoked_by", "signed_at", "reason_sha256", "sig"].includes(k)) return `unknown field ${k}`;
  if (o.vernot_grant_revocation !== 1) return "vernot_grant_revocation must be 1";
  if (typeof o.issuer !== "string" || !HEX64.test(o.issuer)) return "bad issuer";
  if (!okId(o.grant_id)) return "bad grant_id";
  if (o.revoked_by !== undefined && (typeof o.revoked_by !== "string" || !HEX64.test(o.revoked_by) || o.revoked_by === o.issuer)) return "bad revoked_by";
  if (!isTimestamp(o.signed_at)) return "bad signed_at";
  if (o.reason_sha256 !== undefined && (typeof o.reason_sha256 !== "string" || !HEX64.test(o.reason_sha256))) return "bad reason_sha256";
  if (typeof o.sig !== "string" || o.sig.length > 8192) return "bad sig";
  if (!isIJsonValue(o)) return "not I-JSON";
  return null;
}

/**
 * Checks a revocation: well formed, the issuer key resolves to a record that is really that key,
 * and the signature verifies. The issuer key's status does not matter: revoking only takes authority
 * away, and a grant from a revoked key is refused anyway. When `revoked_by` is set, that key signed:
 * it must resolve, list the same owner as the issuer, and not be revoked.
 */
export async function verifyGrantRevocation(v: unknown, resolver: KeyResolver):
  Promise<{ ok: true; revocation: GrantRevocation; record: KeyRecord } | { ok: false; reason: "invalid" | "unknown_key" | "bad_signature" | "not_same_owner" | "unavailable"; detail?: string }> {
  const problem = revocationShapeProblem(v);
  if (problem) return { ok: false, reason: "invalid", detail: problem };
  const r = v as GrantRevocation;
  const rec = await resolveKey(resolver, r.issuer);
  if (rec === "unavailable") return { ok: false, reason: "unavailable" };
  if (!rec || rec.key_id !== r.issuer || bytesToHex(sha256(rec.public_key)) !== r.issuer) return { ok: false, reason: "unknown_key" };
  let by = rec;
  if (r.revoked_by !== undefined) {
    const t = await resolveKey(resolver, r.revoked_by);
    if (t === "unavailable") return { ok: false, reason: "unavailable" };
    if (!t || t.key_id !== r.revoked_by || bytesToHex(sha256(t.public_key)) !== r.revoked_by) return { ok: false, reason: "unknown_key", detail: "revoked_by" };
    if (t.revoked_at) return { ok: false, reason: "unknown_key", detail: "revoked_by key is revoked" };
    if (!t.owner || t.owner !== rec.owner) return { ok: false, reason: "not_same_owner" };
    by = t;
  }
  if (!verifyWithContext(by, r.sig, revocationBytes(r), GRANT_REVOCATION_CONTEXT)) return { ok: false, reason: "bad_signature" };
  return { ok: true, revocation: r, record: rec };
}

/** Registry side: signs a status answer with the registry key (context vernot-grant-status-v1). */
export function signGrantStatus(status: GrantStatusBody, registrySk: Uint8Array, nowMs = Date.now()): GrantStatusAnswer {
  const body = { status, issued_at: new Date(nowMs).toISOString() };
  return { ...body, signature: b64url(ml_dsa44.sign(te.encode(jcs(body)), registrySk, { context: GRANT_STATUS_CONTEXT })) };
}

/** signGrantStatus with a key signer (KMS or local), as the Cloud registry signs records. */
export async function signGrantStatusWith(status: GrantStatusBody, signer: MlDsa44KeySigner, nowMs = Date.now()): Promise<GrantStatusAnswer> {
  const body = { status, issued_at: new Date(nowMs).toISOString() };
  return { ...body, signature: b64url(await signWith(signer, te.encode(jcs(body)), GRANT_STATUS_CONTEXT)) };
}

/**
 * Client side: what a signed answer says about the grant asked for. Anything wrong (signature,
 * another grant, too old, from the future) reads as "unavailable", so the receiver fails closed.
 */
export function readGrantStatus(a: unknown, registryPk: Uint8Array, issuer: string, grantId: string, nowMs: number, maxAgeMs = GRANT_STATUS_MAX_AGE_MS): GrantStatus {
  if (!a || typeof a !== "object") return "unavailable";
  const x = a as GrantStatusAnswer;
  const s = x.status;
  if (!s || typeof s !== "object" || typeof x.signature !== "string" || !isTimestamp(x.issued_at)) return "unavailable";
  if (s.issuer !== issuer || s.grant_id !== grantId || typeof s.revoked !== "boolean") return "unavailable";
  if (s.revoked_at !== undefined && !isTimestamp(s.revoked_at)) return "unavailable";
  let ok = false;
  try { ok = isIJsonValue(s) && ml_dsa44.verify(fromB64url(x.signature), te.encode(jcs({ status: s, issued_at: x.issued_at })), registryPk, { context: GRANT_STATUS_CONTEXT }); } catch { ok = false; }
  if (!ok) return "unavailable";
  // A revocation never ends, so an old "revoked" answer is still true.
  if (s.revoked) return "revoked";
  const issued = Date.parse(x.issued_at);
  if (issued > nowMs + FUTURE_SKEW_MS || nowMs - issued > maxAgeMs) return "unavailable";
  return "active";
}

/** How long one lookup of a grant may take. A registry that hangs must not hold the call, and the MCP calls behind it. */
export const GRANT_LOOKUP_TIMEOUT_MS = 3_000;

export interface RegistryGrantStatusOptions {
  baseUrl: string; registryPublicKey: Uint8Array; fetch?: typeof fetch; now?: () => number; cacheMs?: number;
  /** Give up on one lookup after this long. Default 3 seconds; 0 sets no limit. */
  timeoutMs?: number;
  /** While the registry cannot be reached, go on using an `active` answer until it is this old (at most 5 minutes). Default 0: refuse. */
  staleMs?: number;
  /** After a lookup that could not reach the registry, do not ask again for this long. Default 0. Never applies to `live_status`. */
  retryMs?: number;
  /** Lookups one root grant may cause in a minute. Its holder can make child grants without end, and the registry counts them all against this receiver. Default: no limit. */
  perRootPerMinute?: number;
}

/**
 * A GrantStatusCheck over a VERNOT registry (GET {baseUrl}/api/vernot/grant-revocations/{issuer}/{grant_id}).
 * Pins the registry key. Caches `revoked` for good, `active` for at most cacheMs (default 30 s,
 * never above 5 minutes), and never uses a cached `active` for a chain with `live_status`.
 */
export function registryGrantStatus(o: RegistryGrantStatusOptions): GrantStatusCheck {
  const look = registryLookup(o);
  return async (issuer, grantId, opts) => (await look(issuer, grantId, opts)).s;
}

/** `down`: the registry could not be asked. `answered`: it said something, if only that it is busy or does not know the address. */
interface Looked { s: GrantStatus; down?: boolean; answered?: boolean }

/** registryGrantStatus that also says why there is no answer. */
export function registryLookup(o: RegistryGrantStatusOptions): (issuer: string, grantId: string, opts: Parameters<GrantStatusCheck>[2]) => Promise<Looked> {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const cacheMs = Math.min(o.cacheMs ?? 30_000, GRANT_STATUS_MAX_AGE_MS);
  const staleMs = Math.min(o.staleMs ?? 0, GRANT_STATUS_MAX_AGE_MS);
  const timeoutMs = o.timeoutMs ?? GRANT_LOOKUP_TIMEOUT_MS;
  const cache = new Map<string, { s: GrantStatus; until: number; issued: number }>();
  const base = o.baseUrl.replace(/\/+$/, "");
  // When a lookup of a grant began. A time, not its promise: in a Worker, requests cannot wait on each other's work.
  const began = new Map<string, number>();
  let retryAt = -Infinity, minute = 0;
  const perRoot = new Map<string, number>();
  return async (issuer, grantId, { fresh, chain }) => {
    const k = `${issuer}/${grantId}`;
    const t = now();
    const hit = cache.get(k);
    if (hit && (hit.s === "revoked" || (!fresh && t < hit.until))) return { s: hit.s };
    const failed = (why: Omit<Looked, "s">): Looked => {
      const held = cache.get(k);   // read again: another lookup may have seen a cancellation meanwhile
      if (held?.s === "revoked") return { s: "revoked", ...why };
      return { s: !fresh && held && now() - held.issued < staleMs ? "active" : "unavailable", ...why };
    };
    if (!fresh && t < retryAt) return failed({ down: true });
    // One lookup at a time for a grant with a known answer: while it runs, other calls go on with that answer.
    if (!fresh && hit && t - hit.issued < staleMs && t - (began.get(k) ?? -Infinity) < timeoutMs) return { s: "active" };
    if (o.perRootPerMinute && chain?.length) {
      const m = Math.floor(t / 60_000), root = `${chain[0].issuer}/${chain[0].id}`;
      if (m !== minute) { minute = m; perRoot.clear(); }
      const n = perRoot.get(root) ?? 0;
      if (n >= o.perRootPerMinute) return failed({});
      perRoot.set(root, n + 1);
    }
    began.set(k, t);
    try { return await lookUp(); } finally { if (began.get(k) === t) began.delete(k); }

    async function lookUp(): Promise<Looked> {
      // Only a registry that is out of reach pauses the lookups of other grants. Whoever makes a grant picks its id,
      // so an answer about one odd id must not.
      const outOfReach = (answered = false) => { retryAt = now() + (o.retryMs ?? 0); return failed({ down: true, answered }); };
      let url: string;
      try { url = `${base}/api/vernot/grant-revocations/${encodeURIComponent(issuer)}/${encodeURIComponent(grantId)}`; } catch { return failed({}); }
      let body: unknown;
      try {
        const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
        // Also counted here, for a fetch of your own that does not stop on the signal.
        const late = signal && new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
        late?.catch(() => {});
        const inTime = <T>(p: Promise<T>): Promise<T> => (late ? Promise.race([p, late]) : p);
        const r = await inTime(f(url, { headers: { accept: "application/json" }, ...(signal ? { signal } : {}) }));
        if (!r.ok) {
          // The registry's own errors are JSON with an `error`; a proxy that blocks it sends something else.
          const answered = typeof ((await inTime(r.json().catch(() => null))) as { error?: unknown } | null)?.error === "string";
          return r.status === 400 || r.status === 404 || r.status === 414 ? failed({ answered }) : outOfReach(answered);
        }
        body = await inTime(r.json());
      } catch { return outOfReach(); }
      const s = readGrantStatus(body, o.registryPublicKey, issuer, grantId, now(), fresh ? GRANT_STATUS_FRESH_MS : GRANT_STATUS_MAX_AGE_MS);
      if (s === "unavailable") return failed({});
      retryAt = -Infinity;
      if (cache.get(k)?.s === "revoked") return { s: "revoked" };   // a cancellation is final
      const issued = Date.parse((body as GrantStatusAnswer).issued_at);
      // An active answer is cached until its own issued_at + 5 minutes at the latest, not from when it
      // arrived: otherwise an answer near its limit would be served for cacheMs past it (spec 12.8.1).
      cache.set(k, { s, issued, until: s === "revoked" ? Infinity : Math.min(t + cacheMs, issued + GRANT_STATUS_MAX_AGE_MS) });
      if (cache.size > 10_000) cache.delete(cache.keys().next().value!);
      return { s };
    }
  };
}

/** A GrantStatusCheck from a fixed list of revoked [issuer, grant_id] pairs: tests, and gateways fed by their own control plane. */
export function staticGrantStatus(revoked: Iterable<readonly [string, string]>): GrantStatusCheck {
  const set = new Set([...revoked].map(([i, g]) => `${i}/${g}`));
  return (issuer, grantId) => (set.has(`${issuer}/${grantId}`) ? "revoked" : "active");
}
