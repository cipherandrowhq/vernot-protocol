/**
 * Human approvals (spec 12.10): a person's sign-off on one agent action, signed by the person's
 * own key or by a key acting under their delegation grant. The approval names the agent, the
 * action and the SHA-256 of exactly what was approved (in a trail, the wire of the tool call),
 * so it cannot be moved to another call. It holds hashes only: no arguments, no note text.
 */
import { jcs } from "./jcs";
import { b64url } from "./mcpEnvelope";
import { bytesToHex } from "./codebook";
import { sha256 } from "@noble/hashes/sha2.js";
import { keyTrustedAt, resolveKey, type KeyRecord, type KeyResolver } from "./verifier";
import { parseChain, signWithContext, verifyDelegation, verifyWithContext, type DelegationGrant } from "./delegation";
import type { VernotIdentity } from "./sdk";

export const APPROVAL_CONTEXT = new TextEncoder().encode("vernot-approval-v1");
/** Longest an approval may stay usable. Short ones (minutes) are the intended use. */
export const MAX_APPROVAL_LIFETIME_MS = 7 * 24 * 3600 * 1000;
/** Clock skew allowed on signed_at. */
export const APPROVAL_SKEW_MS = 30_000;
/** Prefix of the delegated action an approver key needs: `approve:<action>`. */
export const APPROVE_SCOPE_PREFIX = "approve:";

export type ApprovalDecision = "approved" | "denied";

export interface HumanApproval {
  vernot_approval: 1;
  id: string;
  /** key_id that signs the approval: the person's key, or a key holding their grant (`chain`). */
  approver: string;
  /** Who approved, for people reading it (e.g. `mailto:jane@acme.com`). Not checked. */
  principal?: string;
  decision: ApprovalDecision;
  /** What was approved, e.g. `mcp:tool:transfer_funds`. */
  action: string;
  /** key_id of the agent that takes the action. */
  agent: string;
  /** SHA-256 (hex) of what was approved. In a trail: the tool call record's wire_sha256. */
  target: string;
  /** Trail id, when the approval belongs to a trail. */
  trail?: string;
  /** SHA-256 (hex) of the person's note. The note itself is never carried. */
  reason_sha256?: string;
  /** How the person confirmed, e.g. `passkey`, `sso`, `hardware_key`. Not checked. */
  method?: string;
  signed_at: string;
  /** After this the approval no longer covers the action. */
  expires_at?: string;
  /** Grants from the person to `approver`, when the approver key is not the person's own. */
  chain?: DelegationGrant[];
  /** base64url signature by `approver` over APPROVAL_CONTEXT and the JCS text of every other field. */
  sig: string;
}

export type ApprovalReason =
  | "approval_invalid" | "approval_untrusted" | "approval_signature" | "approval_expired" | "approval_mismatch" | "unavailable";

export type ApprovalResult =
  | { ok: true; decision: ApprovalDecision; approver: string; rootKeyId: string; principal?: string; method?: string; expiresAt?: string }
  | { ok: false; reason: ApprovalReason; detail?: string };

export interface ApprovalCheckOptions {
  resolver: KeyResolver;
  /** Key ids trusted to approve (directly, or as the root of the approver's grant chain), or a test on the record. Required. */
  approvers: string[] | ((rec: KeyRecord) => boolean);
  /** Time to judge keys at: now for live use, a receipt's trusted time for archive checks. */
  at?: number;
  /** When the action runs, for the expiry check. Default `at`. */
  actionAt?: number;
  /** Fields that must match. */
  expect?: { agent?: string; action?: string; target?: string; decision?: ApprovalDecision; trail?: string };
}

const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ACTION_RE = /^[a-z0-9_-]+(:[^\s:*]+)*$/;
const FIELDS = new Set(["vernot_approval", "id", "approver", "principal", "decision", "action", "agent", "target", "trail", "reason_sha256", "method", "signed_at", "expires_at", "chain", "sig"]);
const te = new TextEncoder();
const hex = (b: Uint8Array) => bytesToHex(sha256(b));
const iso = (ms: number) => new Date(ms).toISOString();

function signingBytes(a: Omit<HumanApproval, "sig">): Uint8Array {
  const { sig: _drop, ...rest } = a as HumanApproval;
  return te.encode(jcs(rest));
}

/** SHA-256 (hex) of an approval's JCS text, signature included: what a trail record signs. */
export const approvalHash = (a: HumanApproval): string => hex(te.encode(jcs(a)));

/** SHA-256 (hex) of `{action, args}` in JCS: a target for an approval given outside a trail. */
export const actionTarget = (action: string, args: unknown): string => hex(te.encode(jcs({ action, args: args ?? null })));

/** SHA-256 (hex) of a note, for `reason_sha256`. */
export const noteHash = (note: string): string => hex(te.encode(note));

function shapeProblem(a: unknown): string | null {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "approval is not an object";
  const o = a as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!FIELDS.has(k)) return `unknown field ${k}`;
  if (o.vernot_approval !== 1) return "vernot_approval must be 1";
  if (typeof o.id !== "string" || o.id.length < 1 || o.id.length > 128) return "bad id";
  for (const k of ["approver", "agent", "target"]) if (typeof o[k] !== "string" || !HEX64.test(o[k] as string)) return `bad ${k}`;
  if (o.principal !== undefined && (typeof o.principal !== "string" || o.principal.length > 512)) return "bad principal";
  if (o.decision !== "approved" && o.decision !== "denied") return "bad decision";
  if (typeof o.action !== "string" || o.action.length > 256 || !ACTION_RE.test(o.action)) return "bad action";
  if (o.trail !== undefined && (typeof o.trail !== "string" || o.trail.length < 1 || o.trail.length > 128)) return "bad trail";
  if (o.reason_sha256 !== undefined && (typeof o.reason_sha256 !== "string" || !HEX64.test(o.reason_sha256))) return "bad reason_sha256";
  if (o.method !== undefined && (typeof o.method !== "string" || !/^[a-z0-9_-]{1,64}$/.test(o.method))) return "bad method";
  if (typeof o.signed_at !== "string" || !TS_RE.test(o.signed_at) || !Number.isFinite(Date.parse(o.signed_at))) return "bad signed_at";
  if (o.expires_at !== undefined) {
    if (typeof o.expires_at !== "string" || !TS_RE.test(o.expires_at) || !Number.isFinite(Date.parse(o.expires_at))) return "bad expires_at";
    const life = Date.parse(o.expires_at) - Date.parse(o.signed_at);
    if (!(life > 0) || life > MAX_APPROVAL_LIFETIME_MS) return "lifetime must be above 0 and at most 7 days";
  }
  if (o.chain !== undefined && (!Array.isArray(o.chain) || parseChain(jcs(o.chain)) === null)) return "bad chain";
  if (typeof o.sig !== "string") return "bad sig";
  return null;
}

/** Parses an approval. Null when it is not well formed. */
export function parseApproval(v: unknown): HumanApproval | null {
  return shapeProblem(v) ? null : (v as HumanApproval);
}

/**
 * Signs a person's decision on one action. `approver` is the person's identity, or a key that
 * holds their grant for `approve:<action>` (pass the grants as `chain`). Pass `reason` to sign
 * its hash; the text is not kept.
 */
export async function signApproval(approver: VernotIdentity, p: {
  agent: string; action: string; target: string; decision?: ApprovalDecision; trail?: string;
  reason?: string; reasonSha256?: string; method?: string; principal?: string; ttlMs?: number;
  chain?: DelegationGrant[]; now?: () => number;
}): Promise<HumanApproval> {
  if (p.reason !== undefined && p.reasonSha256 !== undefined) throw new TypeError("signApproval: give reason or reasonSha256, not both");
  const now = (p.now ?? Date.now)();
  const reason = p.reason !== undefined ? noteHash(p.reason) : p.reasonSha256;
  const body: Omit<HumanApproval, "sig"> = {
    vernot_approval: 1,
    id: `apv_${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`,
    approver: approver.keyId,
    ...(p.principal !== undefined ? { principal: p.principal } : {}),
    decision: p.decision ?? "approved",
    action: p.action,
    agent: p.agent,
    target: p.target,
    ...(p.trail !== undefined ? { trail: p.trail } : {}),
    ...(reason !== undefined ? { reason_sha256: reason } : {}),
    ...(p.method !== undefined ? { method: p.method } : {}),
    signed_at: iso(now),
    // Under a grant chain the approval always expires, by default when the first grant does (at most 7 days).
    ...(p.ttlMs !== undefined ? { expires_at: iso(now + p.ttlMs) }
      : p.chain ? { expires_at: iso(Math.min(now + MAX_APPROVAL_LIFETIME_MS, ...p.chain.map((g) => Date.parse(g.expires_at)))) } : {}),
    ...(p.chain ? { chain: p.chain } : {}),
  };
  const problem = shapeProblem({ ...body, sig: "" });
  if (problem) throw new TypeError(`signApproval: ${problem}`);
  if (p.chain && p.chain[p.chain.length - 1].subject !== approver.keyId) throw new TypeError("signApproval: the last grant is not for this key");
  // A delegated approver's yes must end inside its grants (spec 12.10), so an expired grant cannot back new approvals.
  if (p.chain && Date.parse(body.expires_at!) > Math.min(...p.chain.map((g) => Date.parse(g.expires_at)))) {
    throw new TypeError("signApproval: ttlMs runs past a grant's expires_at");
  }
  return { ...body, sig: b64url(await signWithContext(approver, signingBytes(body), APPROVAL_CONTEXT)) };
}

/**
 * Spec 12.10: checks an approval's shape, its signer, its signature, its time and the fields
 * in `expect`. A well-formed, trusted `denied` approval is `ok: true` with `decision: "denied"`;
 * pass `expect.decision: "approved"` to refuse it.
 */
export async function verifyApproval(a: unknown, opts: ApprovalCheckOptions): Promise<ApprovalResult> {
  const at = opts.at ?? Date.now();
  const actionAt = opts.actionAt ?? at;
  const problem = shapeProblem(a);
  if (problem) return { ok: false, reason: "approval_invalid", detail: problem };
  const ap = a as HumanApproval;
  const e = opts.expect ?? {};
  for (const k of ["agent", "action", "target", "decision", "trail"] as const) {
    if (e[k] !== undefined && e[k] !== ap[k]) return { ok: false, reason: "approval_mismatch", detail: k };
  }
  const rec = await resolveKey(opts.resolver, ap.approver);
  if (rec === "unavailable") return { ok: false, reason: "unavailable" };
  if (!rec) return { ok: false, reason: "approval_untrusted", detail: "approver key unknown" };
  if (rec.key_id !== ap.approver || hex(rec.public_key) !== ap.approver) return { ok: false, reason: "approval_untrusted", detail: "approver record does not match" };
  if (keyTrustedAt(rec, at) !== "active") return { ok: false, reason: "approval_untrusted", detail: "approver key not active" };
  let rootKeyId = ap.approver, principal = ap.principal;
  if (ap.chain) {
    const d = await verifyDelegation(ap.chain, ap.approver, { action: `${APPROVE_SCOPE_PREFIX}${ap.action}` }, {
      resolver: opts.resolver, trustedRoots: opts.approvers, at: Date.parse(ap.signed_at),
    });
    if (!d.ok) return d.reason === "unavailable" ? { ok: false, reason: "unavailable" } : { ok: false, reason: "approval_untrusted", detail: `${d.reason}${d.detail ? `: ${d.detail}` : ""}` };
    // The grants must still be usable now, not only when the approval was signed.
    for (const g of ap.chain) {
      const r = await resolveKey(opts.resolver, g.issuer);
      if (r === "unavailable") return { ok: false, reason: "unavailable" };
      if (!r || keyTrustedAt(r, at) !== "active") return { ok: false, reason: "approval_untrusted", detail: "grant issuer key not active" };
    }
    // signed_at is the approver's own claim: an approval under grants must also expire by the time they do,
    // or a delegate whose grant ran out could backdate signed_at and approve forever.
    if (ap.expires_at === undefined) return { ok: false, reason: "approval_untrusted", detail: "an approval under a grant chain needs expires_at" };
    if (Date.parse(ap.expires_at) > Date.parse(d.expiresAt)) return { ok: false, reason: "approval_untrusted", detail: "expires_at is after a grant's expires_at" };
    rootKeyId = d.rootKeyId;
    principal = d.principal ?? principal;
  } else {
    const trusted = Array.isArray(opts.approvers) ? opts.approvers.includes(rec.key_id) : opts.approvers(rec);
    if (!trusted) return { ok: false, reason: "approval_untrusted", detail: "approver is not trusted" };
  }
  if (!verifyWithContext(rec, ap.sig, signingBytes(ap), APPROVAL_CONTEXT)) return { ok: false, reason: "approval_signature" };
  if (Date.parse(ap.signed_at) > at + APPROVAL_SKEW_MS) return { ok: false, reason: "approval_expired", detail: "signed in the future" };
  if (ap.expires_at !== undefined && actionAt >= Date.parse(ap.expires_at)) return { ok: false, reason: "approval_expired" };
  return {
    ok: true, decision: ap.decision, approver: ap.approver, rootKeyId,
    ...(principal !== undefined ? { principal } : {}), ...(ap.method !== undefined ? { method: ap.method } : {}),
    ...(ap.expires_at !== undefined ? { expiresAt: ap.expires_at } : {}),
  };
}
