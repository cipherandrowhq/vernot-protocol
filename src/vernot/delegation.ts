/**
 * Delegation grants (spec 12.8): a person's key signs what an agent key may do, for how
 * long and within which limits. Grants chain (person -> agent -> sub-agent); each link can
 * only narrow what the one before it allowed. The chain travels in a signed message's
 * metadata under `vernot.delegation_chain`, so the agent's own signature covers it.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { compositeSign, compositeVerify } from "./composite";
import { SIG_LEVELS, isHigherSig } from "./mlDsaLevels";
import { signWith } from "./kms/mlDsaSigner";
import { jcs } from "./jcs";
import { isIJsonValue, parseIJson } from "./ijson";
import { isTimestamp } from "./signable";
import { b64url, fromB64url } from "./mcpEnvelope";
import { bytesToHex } from "./codebook";
import { keyTrustedAt, resolveKey, type KeyRecord, type KeyResolver } from "./verifier";
import type { VernotIdentity } from "./sdk";
import type { VernotJ } from "./core";
import { grantStatusFor, type GrantStatusMode } from "./grantStatusDefault";

export const GRANT_CONTEXT = new TextEncoder().encode("vernot-grant-v1");
/** Metadata key that carries the chain, as the JCS text of the grant array. */
export const DELEGATION_META_KEY = "vernot.delegation_chain";
export const MAX_CHAIN = 8;
export const MAX_SCOPE = 64;
export const MAX_CAVEATS = 32;
/** Longest life of one grant. Short grants (an hour) are the intended use. */
export const MAX_GRANT_LIFETIME_MS = 7 * 24 * 3600 * 1000;
/** Clock skew allowed on not_before. */
export const GRANT_SKEW_MS = 30_000;

/** One limit on an action. Types a verifier does not know fail closed. */
export type Caveat =
  | { type: "max" | "min"; field: string; value: number }
  | { type: "eq"; field: string; value: string | number | boolean | null }
  | { type: "in"; field: string; values: (string | number | boolean | null)[] }
  | { type: "to"; key_ids: string[] }
  | { type: string; [k: string]: unknown };

export interface DelegationGrant {
  vernot_grant: 1;
  id: string;
  /** key_id that signed this grant. For the first grant, the person's (or service's) key. */
  issuer: string;
  /** key_id this grant hands authority to. */
  subject: string;
  /** Who the issuer is, for people reading the grant (for example `did:web:acme.com:users:jane`). Not checked. */
  principal?: string;
  /** Actions allowed, e.g. `mcp:tool:transfer_funds`, `mcp:tool:*`, `a2a:task_request`. */
  scope: string[];
  caveats: Caveat[];
  not_before: string;
  expires_at: string;
  /** SHA-256 (hex) of the JCS text of the grant before this one, signature included. Absent on the first. */
  parent?: string;
  /** base64url signature by `issuer` over GRANT_CONTEXT and the JCS text of every other field. */
  sig: string;
}

/** What the receiver is about to do on the signer's behalf. */
export interface DelegatedAction {
  /** e.g. `mcp:tool:transfer_funds`. */
  action: string;
  /** The signed arguments the caveats look at (JSON Pointer paths). */
  args?: unknown;
  /** key_id the message was addressed to. */
  recipient?: string;
}

/** Live status of one grant (spec 12.8.1): "unavailable" when the status source cannot be reached. */
export type GrantStatus = "active" | "revoked" | "unavailable";
/**
 * Looks up whether the grant `grantId` from `issuer` was revoked. `fresh` is true when the chain
 * carries a `live_status` caveat: the answer must then be at most 5 seconds old, not a cached one.
 * `action` and `chain` say what is being judged, for a source that does not ask about every call.
 */
export type GrantStatusCheck = (issuer: string, grantId: string, opts: { fresh: boolean; action?: DelegatedAction; chain?: DelegationGrant[] }) => GrantStatus | Promise<GrantStatus>;

/**
 * One use to record for a `once` or `budget` caveat. `key` is ledgerKey(grant, caveat index).
 * `grant` and `caveat` name where it came from, for use reports (spec 12.8.3); a ledger keys on `key` alone.
 */
export type LedgerEntry =
  | { key: string; kind: "once"; expiresAt: number; grant?: { issuer: string; id: string }; caveat?: number }
  | { key: string; kind: "budget"; limit: number; amount: number; expiresAt: number; grant?: { issuer: string; id: string }; caveat?: number };

/**
 * Receiver state for `once` and `budget` caveats (spec 12.8.2). reserve() must be atomic: either
 * every entry fits (nothing used twice, no budget passed) and all are recorded, or none is.
 * Entries may be dropped after their expiresAt, when the grant can no longer be used.
 */
export interface GrantLedger {
  reserve(entries: LedgerEntry[]): "ok" | "exhausted" | "unavailable" | Promise<"ok" | "exhausted" | "unavailable">;
  /** Optional: what is recorded under `key` (0 when nothing is). For use reports (spec 12.8.3). */
  used?(key: string): number | Promise<number>;
}

export interface DelegationCheckOptions {
  resolver: KeyResolver;
  /** Key ids allowed to start a chain, or a test on the root issuer's record. Required: no default trust. */
  trustedRoots: string[] | ((rec: KeyRecord) => boolean);
  /** Time to judge at: now for live use, a trusted time for archive checks. */
  at?: number;
  /** Revocation lookup (spec 12.8.1), for example cloudGrantStatus(). verifyDelegation itself never asks anyone: without it a `live_status` caveat fails closed. */
  grantStatus?: GrantStatusCheck;
  /** Use counter for `once` and `budget` caveats (spec 12.8.2). Without it they fail closed. Archive checks pass ARCHIVE_LEDGER. */
  ledger?: GrantLedger;
}

/** Receiver policy for the MCP and A2A wrappers. */
export interface DelegationPolicy {
  trustedRoots: DelegationCheckOptions["trustedRoots"];
  /** Refuse a message that carries no chain. Default true. */
  required?: boolean;
  /** How to learn that a grant was cancelled (spec 12.8.1): your own source, or a mode. Left out: VERNOT Cloud is asked. */
  grantStatus?: GrantStatusCheck | GrantStatusMode;
  ledger?: GrantLedger;
}

export type DelegationResult =
  | { ok: true; principal?: string; rootKeyId: string; grantIds: string[]; expiresAt: string }
  | { ok: false; reason: DelegationReason; detail?: string };

export type DelegationReason =
  | "delegation_required" | "delegation_invalid" | "delegation_untrusted" | "delegation_signature"
  | "delegation_expired" | "delegation_scope" | "delegation_caveat" | "delegation_caveat_unknown"
  | "delegation_revoked" | "delegation_exhausted" | "unavailable";

const HEX64 = /^[0-9a-f]{64}$/;
// No white space: what JavaScript calls white space, and the five characters only Python does.
export const ACTION_RE = /^[a-z0-9_-]+(:[^\s\x1c-\x1f\x85:*]+)*$/;
const SCOPE_RE = /^(\*|[a-z0-9_-]+(:[^\s\x1c-\x1f\x85:*]+)*(:\*)?)$/;

const te = new TextEncoder();

async function sha256Hex(s: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s))));
}

function signingBytes(g: Omit<DelegationGrant, "sig">): Uint8Array {
  const { sig: _drop, ...rest } = g as DelegationGrant;
  return te.encode(jcs(rest));
}

/** SHA-256 (hex) of a grant's JCS text, signature included: what a child grant puts in `parent`. */
export const grantHash = (g: DelegationGrant): Promise<string> => sha256Hex(jcs(g));

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Signs a grant from `issuer` to `subject` (a key_id). Pass `parent` to extend a chain: the
 * new grant must be issued by the parent's subject and stay inside its scope and time.
 */
export async function issueGrant(issuer: VernotIdentity, p: {
  subject: string; scope: string[]; caveats?: Caveat[]; ttlMs?: number; notBefore?: number;
  principal?: string; parent?: DelegationGrant; now?: () => number;
}): Promise<DelegationGrant> {
  const now = (p.now ?? Date.now)();
  const nb = p.notBefore ?? now;
  const exp = nb + (p.ttlMs ?? 3600_000);
  if (p.parent && p.parent.subject !== issuer.keyId) throw new TypeError("issueGrant: the parent grant was not issued to this key");
  const body: Omit<DelegationGrant, "sig"> = {
    vernot_grant: 1,
    id: `grt_${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`,
    issuer: issuer.keyId,
    subject: p.subject,
    ...(p.principal !== undefined ? { principal: p.principal } : {}),
    scope: p.scope,
    caveats: p.caveats ?? [],
    not_before: iso(nb),
    expires_at: iso(exp),
    ...(p.parent ? { parent: await grantHash(p.parent) } : {}),
  };
  const problem = shapeProblem({ ...body, sig: "" });
  if (problem) throw new TypeError(`issueGrant: ${problem}`);
  return { ...body, sig: b64url(await signWithContext(issuer, signingBytes(body), GRANT_CONTEXT)) };
}

/** Signs bytes with an identity's key under a signing context: grants (12.8) and approvals (12.10). */
export async function signWithContext(id: VernotIdentity, bytes: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
  if (id.keySigner) return signWith(id.keySigner, bytes, context);
  if (id.alg === "MLDSA44-Ed25519") return compositeSign(bytes, id.secretKey, context);
  if (isHigherSig(id.alg)) return SIG_LEVELS[id.alg].noble.sign(bytes, id.secretKey, { context });
  return ml_dsa44.sign(bytes, id.secretKey, { context });
}

/** Checks a base64url signature made by signWithContext against a key record. False on any error. */
export function verifyWithContext(rec: KeyRecord, sigB64: string, bytes: Uint8Array, context: Uint8Array): boolean {
  let sig: Uint8Array;
  try { sig = fromB64url(sigB64); } catch { return false; }
  try {
    if (rec.algorithm === "MLDSA44-Ed25519") return compositeVerify(sig, bytes, rec.public_key, context);
    if (rec.algorithm === "ML-DSA-44") return ml_dsa44.verify(sig, bytes, rec.public_key, { context });
    if (isHigherSig(rec.algorithm)) return SIG_LEVELS[rec.algorithm].noble.verify(sig, bytes, rec.public_key, { context });
  } catch { return false; }
  return false;
}

/** The metadata value to put under `vernot.delegation_chain`. */
export const encodeChain = (chain: DelegationGrant[]): string => jcs(chain);

function shapeProblem(g: unknown): string | null {
  if (!g || typeof g !== "object" || Array.isArray(g)) return "grant is not an object";
  const o = g as Record<string, unknown>;
  const allowed = new Set(["vernot_grant", "id", "issuer", "subject", "principal", "scope", "caveats", "not_before", "expires_at", "parent", "sig"]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) return `unknown field ${k}`;
  if (o.vernot_grant !== 1) return "vernot_grant must be 1";
  if (typeof o.id !== "string" || o.id.length < 1 || o.id.length > 128) return "bad id";
  if (typeof o.issuer !== "string" || !HEX64.test(o.issuer)) return "bad issuer";
  if (typeof o.subject !== "string" || !HEX64.test(o.subject)) return "bad subject";
  if (o.principal !== undefined && (typeof o.principal !== "string" || o.principal.length > 512)) return "bad principal";
  if (!Array.isArray(o.scope) || o.scope.length < 1 || o.scope.length > MAX_SCOPE) return "bad scope";
  for (const s of o.scope) if (typeof s !== "string" || s.length > 256 || !SCOPE_RE.test(s)) return `bad scope entry ${String(s)}`;
  if (!Array.isArray(o.caveats) || o.caveats.length > MAX_CAVEATS) return "bad caveats";
  for (const c of o.caveats) if (!c || typeof c !== "object" || Array.isArray(c) || typeof (c as { type?: unknown }).type !== "string") return "bad caveat";
  if (!isTimestamp(o.not_before)) return "bad not_before";
  if (!isTimestamp(o.expires_at)) return "bad expires_at";
  const life = Date.parse(o.expires_at) - Date.parse(o.not_before);
  if (!(life > 0) || life > MAX_GRANT_LIFETIME_MS) return "lifetime must be above 0 and at most 7 days";
  if (o.parent !== undefined && (typeof o.parent !== "string" || !HEX64.test(o.parent))) return "bad parent";
  if (typeof o.sig !== "string") return "bad sig";
  // jcs() throws on these, and the hash and the signature check both call it.
  if (!isIJsonValue(o)) return "not I-JSON";
  return null;
}

/** Parses the `delegation` metadata value. Null when it is not a well-formed chain. */
export function parseChain(v: unknown): DelegationGrant[] | null {
  if (typeof v !== "string") return null;
  let arr: unknown;
  try { arr = parseIJson(v); } catch { return null; }
  if (!Array.isArray(arr) || arr.length < 1 || arr.length > MAX_CHAIN) return null;
  for (const g of arr) if (shapeProblem(g)) return null;
  return arr as DelegationGrant[];
}

/** Whether `action` is inside one scope entry: exact, `prefix:*`, or `*`. */
export function scopeAllows(scope: string[], action: string): boolean {
  return scope.some((s) => s === "*" || s === action || (s.endsWith(":*") && action.startsWith(s.slice(0, -1))));
}

/** RFC 6901 JSON Pointer lookup. `undefined` when the path is missing. */
function pointer(doc: unknown, path: string): unknown {
  if (path === "") return doc;
  if (!path.startsWith("/")) return undefined;
  let cur: unknown = doc;
  for (const raw of path.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(key)) return undefined;
      cur = cur[Number(key)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
  }
  return cur;
}

const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

/** "ok", "fail" or "unknown" (a caveat type this verifier does not implement, or a malformed one). */
export function checkCaveat(c: Caveat, a: DelegatedAction): "ok" | "fail" | "unknown" {
  const f = (c as { field?: unknown }).field;
  switch (c.type) {
    case "max": case "min": {
      const lim = (c as { value?: unknown }).value;
      if (typeof f !== "string" || typeof lim !== "number" || !Number.isFinite(lim)) return "unknown";
      const v = pointer(a.args, f);
      if (typeof v !== "number" || !Number.isFinite(v)) return "fail";
      return (c.type === "max" ? v <= lim : v >= lim) ? "ok" : "fail";
    }
    case "eq": {
      const want = (c as { value?: unknown }).value;
      if (typeof f !== "string" || !scalar(want)) return "unknown";
      const v = pointer(a.args, f);
      return v !== undefined && scalar(v) && v === want ? "ok" : "fail";
    }
    case "in": {
      const vals = (c as { values?: unknown }).values;
      if (typeof f !== "string" || !Array.isArray(vals) || !vals.every(scalar)) return "unknown";
      const v = pointer(a.args, f);
      return v !== undefined && scalar(v) && vals.includes(v) ? "ok" : "fail";
    }
    case "to": {
      const ids = (c as { key_ids?: unknown }).key_ids;
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return "unknown";
      return a.recipient !== undefined && ids.includes(a.recipient) ? "ok" : "fail";
    }
    default:
      return "unknown";
  }
}

/** Caveats that need more than the message to judge (spec 12.8.1, 12.8.2). checkCaveat calls them unknown. */
const STATEFUL = new Set(["once", "budget", "live_status"]);

/**
 * The ledger key of caveat `index` of a grant: the SHA-256 of the grant's signed text (every
 * member but `sig`) and the index. Not the grant hash: the same signature has more than one
 * base64url spelling (unused low bits of the last character), so a key over `sig` would let the
 * subject reset a `once` or `budget` by re-spelling it.
 */
export const ledgerKey = async (g: DelegationGrant, index: number): Promise<string> =>
  `${bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", signingBytes(g))))}:${index}`;

async function statefulEntry(g: DelegationGrant, j: number, a: DelegatedAction): Promise<LedgerEntry | "live" | "fail" | "unknown"> {
  const c = g.caveats[j] as Record<string, unknown>;
  const expiresAt = Date.parse(g.expires_at);
  if (c.type === "live_status") return Object.keys(c).length === 1 ? "live" : "unknown";
  const from = { grant: { issuer: g.issuer, id: g.id }, caveat: j };
  if (c.type === "once") return Object.keys(c).length === 1 ? { key: await ledgerKey(g, j), kind: "once", expiresAt, ...from } : "unknown";
  // budget
  const f = c.field, lim = c.value;
  if (typeof f !== "string" || typeof lim !== "number" || !Number.isFinite(lim) || lim < 0) return "unknown";
  const v = pointer(a.args, f);
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > lim) return "fail";
  return { key: await ledgerKey(g, j), kind: "budget", limit: lim, amount: v, expiresAt, ...from };
}

/**
 * A GrantLedger in memory, for one process (a gateway with several replicas needs a shared one).
 * `now` drops entries whose grant has ended.
 */
export class MemoryGrantLedger implements GrantLedger {
  private counts = new Map<string, { total: number; expiresAt: number }>();
  constructor(private now: () => number = Date.now) {}
  reserve(entries: LedgerEntry[]): "ok" | "exhausted" {
    const t = this.now();
    for (const [k, v] of this.counts) if (v.expiresAt <= t) this.counts.delete(k);
    const next = new Map<string, number>();
    for (const e of entries) {
      const cur = next.get(e.key) ?? this.counts.get(e.key)?.total ?? 0;
      if (e.kind === "once") { if (cur > 0) return "exhausted"; next.set(e.key, 1); }
      else { const total = cur + e.amount; if (total > e.limit) return "exhausted"; next.set(e.key, total); }
    }
    for (const e of entries) this.counts.set(e.key, { total: next.get(e.key)!, expiresAt: e.expiresAt });
    return "ok";
  }
  used(key: string): number {
    const v = this.counts.get(key);
    return v && v.expiresAt > this.now() ? v.total : 0;
  }
}

/**
 * For archive checks (spec 11.4): once and budget caveats are judged when the action is taken,
 * and cannot be judged again later, so an archive verifier accepts them as they stand.
 */
export const ARCHIVE_LEDGER: GrantLedger = { reserve: () => "ok" };

function sigOk(rec: KeyRecord, g: DelegationGrant): boolean {
  return verifyWithContext(rec, g.sig, signingBytes(g), GRANT_CONTEXT);
}

/** One grant on its own: why its shape is wrong, or null. For services that store grants (Partner access). */
export const grantShapeProblem = (g: unknown): string | null => shapeProblem(g);
/** Whether `rec` (the issuer's key) signed this grant. */
export const grantSignatureOk = (rec: KeyRecord, g: DelegationGrant): boolean => sigOk(rec, g);

/**
 * Spec 12.8: checks that `chain` lets the key `signerKeyId` take `action`. Every grant must
 * be signed by an active key, link to the one before it, be in force at `at`, allow the
 * action, and every caveat of every grant must hold.
 */
export async function verifyDelegation(
  chain: DelegationGrant[], signerKeyId: string, action: DelegatedAction, opts: DelegationCheckOptions,
): Promise<DelegationResult> {
  const at = opts.at ?? Date.now();
  if (chain.length < 1 || chain.length > MAX_CHAIN) return { ok: false, reason: "delegation_invalid", detail: "chain length" };
  if (!ACTION_RE.test(action.action)) return { ok: false, reason: "delegation_scope", detail: "bad action name" };
  // Shape and links first, for the whole chain, before any key lookup or signature check.
  for (let i = 0; i < chain.length; i++) {
    const g = chain[i];
    const problem = shapeProblem(g);
    if (problem) return { ok: false, reason: "delegation_invalid", detail: `grant ${i}: ${problem}` };
    if (i === 0 && g.parent !== undefined) return { ok: false, reason: "delegation_invalid", detail: "first grant has a parent" };
    if (i > 0) {
      const p = chain[i - 1];
      if (g.parent !== await grantHash(p)) return { ok: false, reason: "delegation_invalid", detail: `grant ${i}: parent hash` };
      if (g.issuer !== p.subject) return { ok: false, reason: "delegation_invalid", detail: `grant ${i}: issuer is not the parent's subject` };
      if (Date.parse(g.not_before) < Date.parse(p.not_before) || Date.parse(g.expires_at) > Date.parse(p.expires_at)) {
        return { ok: false, reason: "delegation_invalid", detail: `grant ${i}: outlives its parent` };
      }
      if (!g.scope.every((s) => scopeWithin(s, p.scope))) return { ok: false, reason: "delegation_invalid", detail: `grant ${i}: widens scope` };
    }
  }
  if (chain[chain.length - 1].subject !== signerKeyId) return { ok: false, reason: "delegation_invalid", detail: "last grant is not for the signer" };
  let expiresAt = Infinity;
  let fresh = false;
  const uses: LedgerEntry[] = [];
  for (let i = 0; i < chain.length; i++) {
    const g = chain[i];
    const rec = await resolveKey(opts.resolver, g.issuer);
    if (rec === "unavailable") return { ok: false, reason: "unavailable" };
    if (!rec) return { ok: false, reason: "delegation_untrusted", detail: `grant ${i}: issuer key unknown` };
    // Do not rely on the resolver alone: the record must be the issuer's key.
    if (rec.key_id !== g.issuer || bytesToHex(sha256(rec.public_key)) !== g.issuer) {
      return { ok: false, reason: "delegation_untrusted", detail: `grant ${i}: issuer record does not match` };
    }
    if (i === 0) {
      const trusted = Array.isArray(opts.trustedRoots) ? opts.trustedRoots.includes(rec.key_id) : opts.trustedRoots(rec);
      if (!trusted) return { ok: false, reason: "delegation_untrusted", detail: "root issuer is not trusted" };
    }
    if (keyTrustedAt(rec, at) !== "active") return { ok: false, reason: "delegation_untrusted", detail: `grant ${i}: issuer key not active` };
    if (!sigOk(rec, g)) return { ok: false, reason: "delegation_signature", detail: `grant ${i}` };
    if (at + GRANT_SKEW_MS < Date.parse(g.not_before) || at >= Date.parse(g.expires_at)) {
      return { ok: false, reason: "delegation_expired", detail: `grant ${i}` };
    }
    expiresAt = Math.min(expiresAt, Date.parse(g.expires_at));
    if (!scopeAllows(g.scope, action.action)) return { ok: false, reason: "delegation_scope", detail: `grant ${i}` };
    for (let j = 0; j < g.caveats.length; j++) {
      const c = g.caveats[j];
      if (STATEFUL.has(c.type)) {
        const e = await statefulEntry(g, j, action);
        if (e === "unknown") return { ok: false, reason: "delegation_caveat_unknown", detail: `grant ${i}: ${c.type}` };
        if (e === "fail") return { ok: false, reason: "delegation_caveat", detail: `grant ${i}: ${c.type}` };
        if (e === "live") { fresh = true; if (!opts.grantStatus) return { ok: false, reason: "delegation_caveat_unknown", detail: `grant ${i}: live_status needs a status source` }; continue; }
        if (!opts.ledger) return { ok: false, reason: "delegation_caveat_unknown", detail: `grant ${i}: ${c.type} needs a ledger` };
        uses.push(e);
        continue;
      }
      const r = checkCaveat(c, action);
      if (r === "unknown") return { ok: false, reason: "delegation_caveat_unknown", detail: `grant ${i}: ${c.type}` };
      if (r === "fail") return { ok: false, reason: "delegation_caveat", detail: `grant ${i}: ${c.type}` };
    }
  }
  // Spec 12.8.1: with a status source, every grant of the chain is checked, not only those marked live_status.
  if (opts.grantStatus) {
    for (let i = 0; i < chain.length; i++) {
      let s: GrantStatus;
      try { s = await opts.grantStatus(chain[i].issuer, chain[i].id, { fresh, action, chain }); } catch { s = "unavailable"; }
      if (s === "revoked") return { ok: false, reason: "delegation_revoked", detail: `grant ${i}` };
      if (s !== "active") return { ok: false, reason: "unavailable", detail: `grant ${i}: status` };
    }
  }
  // Spec 12.8.2: uses are recorded last, once everything else holds, so a refused message spends nothing.
  if (uses.length) {
    let r: "ok" | "exhausted" | "unavailable";
    try { r = await opts.ledger!.reserve(uses); } catch { r = "unavailable"; }
    if (r === "exhausted") return { ok: false, reason: "delegation_exhausted" };
    if (r !== "ok") return { ok: false, reason: "unavailable", detail: "ledger" };
  }
  return { ok: true, principal: chain[0].principal, rootKeyId: chain[0].issuer, grantIds: chain.map((g) => g.id), expiresAt: iso(expiresAt) };
}

/** A child scope entry is inside the parent scope when some parent entry allows everything it allows. */
function scopeWithin(child: string, parent: string[]): boolean {
  if (parent.includes("*")) return true;
  if (child === "*") return false;
  if (child.endsWith(":*")) {
    const pre = child.slice(0, -1);
    return parent.some((p) => p === child || (p.endsWith(":*") && pre.startsWith(p.slice(0, -1))));
  }
  return scopeAllows(parent, child);
}

/**
 * Checks the chain a verified message carries. `required` makes a message without one fail
 * with `delegation_required`; otherwise such a message passes with `{ ok: true }` and no root.
 * Asks VERNOT Cloud whether a grant was cancelled unless `grantStatus` says otherwise, or `at` is more than 5 minutes
 * ago: a check of an old record is judged from the record alone.
 */
export async function checkMessageDelegation(
  msg: VernotJ, signerKeyId: string, action: DelegatedAction,
  opts: Omit<DelegationCheckOptions, "grantStatus"> & Pick<DelegationPolicy, "required" | "grantStatus">,
): Promise<DelegationResult | { ok: true; none: true }> {
  const raw = msg.metadata?.[DELEGATION_META_KEY];
  if (raw === undefined) return opts.required ? { ok: false, reason: "delegation_required" } : { ok: true, none: true };
  const chain = parseChain(raw);
  if (!chain) return { ok: false, reason: "delegation_invalid", detail: "metadata is not a grant chain" };
  return verifyDelegation(chain, signerKeyId, action, { ...opts, grantStatus: grantStatusFor(opts.grantStatus, action, chain, opts.at) });
}
