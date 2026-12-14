/**
 * Customer stamp rules: an account's own limits on what it stamps, checked in the stamp
 * route before the shared receipt log, so a refused stamp is never logged or billed.
 *
 * Rules read only the clear parts of a wire (key ids, format, size) and the clock. They
 * never read message content, so they work the same on blind stamps (except recipient and
 * size, see below). Fixed rule types only: no patterns and no customer code.
 */
import { inspectWire, type WireFacts } from "./attestation";

export interface StampRules {
  /** Only these signer key ids (64 hex) may be stamped by this account. */
  signer_keys?: string[] | null;
  /** Only wires addressed to these recipient key ids. Wires with no recipient (blind requests included) are refused. */
  recipient_keys?: string[] | null;
  /** Only these wire formats (NQ, NQ2, NQ3, BQE3, ...). A blind request counts as the format it was made from. */
  formats?: string[] | null;
  /** Largest wire in bytes. A blind request is always 2,518 bytes. */
  max_bytes?: number | null;
  /** Hours (UTC) in which stamps are accepted: from inclusive, to exclusive; wraps past midnight when from > to. */
  hours_utc?: { from: number; to: number } | null;
  /** Stamps a minute for any one signer key. The account-wide limit still applies on top. */
  per_key_per_minute?: number | null;
}

export type RulesTier = "basic" | "payg" | "enterprise";

/** How many rule entries each plan may save. Every list item counts as one, every other set rule as one. */
export const RULE_ENTRY_LIMIT: Record<RulesTier, number> = { basic: 5, payg: 50, enterprise: 500 };
/** Rule types a plan may use. Free and sandbox accounts get the signer allowlist only. */
export const RULE_TYPES: Record<RulesTier, readonly (keyof StampRules)[]> = {
  basic: ["signer_keys"],
  payg: ["signer_keys", "recipient_keys", "formats", "max_bytes", "hours_utc", "per_key_per_minute"],
  enterprise: ["signer_keys", "recipient_keys", "formats", "max_bytes", "hours_utc", "per_key_per_minute"],
};

const KNOWN_FORMATS = new Set(["NQ", "NQ2", "NQ3", "NQ4", "NQ5", "NQ6", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1"]);
const KEY_ID = /^[0-9a-f]{64}$/;
const MAX_BYTES_LIMIT = 2 * 1024 * 1024;
const PER_KEY_LIMIT = 100_000;

export type RuleName = keyof StampRules;

export class StampRulesError extends Error {}

/** Counts rule entries: list items count one each, every other set rule counts one. */
export function ruleEntries(r: StampRules): number {
  let n = 0;
  for (const v of Object.values(r)) {
    if (v === null || v === undefined) continue;
    n += Array.isArray(v) ? v.length : 1;
  }
  return n;
}

/**
 * Checks and normalises rules from the portal. Throws StampRulesError with a plain message.
 * Returns null when no rule is set, so the account stores nothing.
 */
export function parseStampRules(input: unknown, tier: RulesTier): StampRules | null {
  if (input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new StampRulesError("stamp_rules must be an object or null");
  const raw = input as Record<string, unknown>;
  const allowed = RULE_TYPES[tier];
  const out: StampRules = {};
  for (const k of Object.keys(raw)) {
    if (!(RULE_TYPES.enterprise as readonly string[]).includes(k)) throw new StampRulesError(`Unknown rule: ${k}`);
    if (raw[k] === null || raw[k] === undefined) continue;
    if (!(allowed as readonly string[]).includes(k)) throw new StampRulesError(`${k} needs pay as you go or Enterprise`);
  }
  const keyList = (k: "signer_keys" | "recipient_keys") => {
    const v = raw[k];
    if (v === null || v === undefined) return;
    if (!Array.isArray(v) || v.length === 0) throw new StampRulesError(`${k} must be a non-empty list of key ids`);
    const ids = v.map((x) => (typeof x === "string" ? x.trim().toLowerCase() : ""));
    if (ids.some((x) => !KEY_ID.test(x))) throw new StampRulesError(`${k}: every key id is 64 hex characters`);
    out[k] = [...new Set(ids)];
  };
  keyList("signer_keys");
  keyList("recipient_keys");
  if (raw.formats !== null && raw.formats !== undefined) {
    const f = raw.formats;
    if (!Array.isArray(f) || f.length === 0 || f.some((x) => typeof x !== "string" || !KNOWN_FORMATS.has(x))) {
      throw new StampRulesError(`formats must list some of ${[...KNOWN_FORMATS].join(", ")}`);
    }
    out.formats = [...new Set(f as string[])];
  }
  if (raw.max_bytes !== null && raw.max_bytes !== undefined) {
    const n = raw.max_bytes;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > MAX_BYTES_LIMIT) throw new StampRulesError(`max_bytes must be 1 to ${MAX_BYTES_LIMIT}`);
    out.max_bytes = n as number;
  }
  if (raw.hours_utc !== null && raw.hours_utc !== undefined) {
    const h = raw.hours_utc as { from?: unknown; to?: unknown };
    const ok = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 23;
    if (typeof h !== "object" || !ok(h.from) || !ok(h.to) || h.from === h.to) throw new StampRulesError("hours_utc must be { from, to }, whole hours 0 to 23, not equal");
    out.hours_utc = { from: h.from as number, to: h.to as number };
  }
  if (raw.per_key_per_minute !== null && raw.per_key_per_minute !== undefined) {
    const n = raw.per_key_per_minute;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > PER_KEY_LIMIT) throw new StampRulesError(`per_key_per_minute must be 1 to ${PER_KEY_LIMIT}`);
    out.per_key_per_minute = n as number;
  }
  const n = ruleEntries(out);
  if (n === 0) return null;
  if (n > RULE_ENTRY_LIMIT[tier]) throw new StampRulesError(`Your plan allows ${RULE_ENTRY_LIMIT[tier]} rule entries; this has ${n}`);
  return out;
}

export interface RuleRefusal { rule: RuleName | "invalid_message"; message: string }

/**
 * The first rule a stamp request breaks, or null. Synchronous and cheap; the per-key rate
 * is counted by the caller (it needs the shared counter), using facts.signerKeyId.
 */
export function stampRuleRefusal(rules: StampRules, wire: Uint8Array, nowMs: number): { refusal: RuleRefusal | null; facts: WireFacts | null } {
  let facts: WireFacts;
  try { facts = inspectWire(wire); } catch {
    return { refusal: { rule: "invalid_message", message: "The stamp request could not be read, so your stamp rules could not be checked." }, facts: null };
  }
  const no = (rule: RuleName, message: string) => ({ refusal: { rule, message }, facts });
  if (rules.signer_keys && !rules.signer_keys.includes(facts.signerKeyId)) return no("signer_keys", "This signer key is not on the account's allowed list.");
  if (rules.recipient_keys && (facts.recipientKeyId === null || !rules.recipient_keys.includes(facts.recipientKeyId))) {
    return no("recipient_keys", facts.recipientKeyId === null ? "The account only stamps messages to listed recipients, and this request names none (blind requests never do)." : "This recipient is not on the account's allowed list.");
  }
  if (rules.formats && !rules.formats.includes(facts.formatName)) return no("formats", `Format ${facts.formatName} is not allowed on this account.`);
  if (rules.max_bytes && wire.length > rules.max_bytes) return no("max_bytes", `The request is ${wire.length} bytes; this account's limit is ${rules.max_bytes}.`);
  if (rules.hours_utc) {
    const h = new Date(nowMs).getUTCHours(), { from, to } = rules.hours_utc;
    const inside = from < to ? h >= from && h < to : h >= from || h < to;
    if (!inside) return no("hours_utc", `This account stamps only from ${from}:00 to ${to}:00 UTC.`);
  }
  return { refusal: null, facts };
}

/** Which rule allowance an account has: Enterprise (an active order), pay as you go, or basic (free and sandbox). */
export function rulesTier(plan: { plan: string }, acct: { sandbox?: unknown; enterprise?: { status: string } | null } | null | undefined): RulesTier {
  if (acct?.enterprise && (acct.enterprise.status === "active" || acct.enterprise.status === "past_due")) return "enterprise";
  if (acct?.sandbox) return "basic";
  return plan.plan === "payg" ? "payg" : "basic";
}
