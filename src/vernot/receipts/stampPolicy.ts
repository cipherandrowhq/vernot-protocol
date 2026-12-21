/**
 * Signed policy in receipts (stamp rules v2). When an account has stamp rules, the attester signs a
 * fingerprint of them into the attestation's `ext` (spec 10.4), so a reader can see which rules a stamp
 * was accepted under and, holding the rules, re-run the ones that need only the wire and the clock.
 * The fingerprint covers the rules only; it says nothing about what the stamped message means.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { jcs } from "../mcpEnvelope";
import { ATTEST_CLOCK_SKEW_MS } from "./attester";
import type { Attestation, ExtValue, Receipt } from "./attestation";
import { stampRuleRefusal, type StampRules } from "./stampRules";

export const POLICY_HASH_MEMBER = "vernot.policy_sha256";
export const POLICY_VERSION_MEMBER = "vernot.policy_v";
export const POLICY_VERSION = 1;

/** The canonical policy: set rules only, lists sorted, so the same rules always give the same bytes. */
export function policyDocument(rules: StampRules): { v: 1; rules: Record<string, unknown> } {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rules)) {
    if (v === null || v === undefined) continue;
    out[k] = Array.isArray(v) ? [...v].sort() : v;
  }
  return { v: POLICY_VERSION, rules: out };
}

/** Hex SHA-256 of the JCS form of the canonical policy. */
export const policyHash = (rules: StampRules): string => bytesToHex(sha256(new TextEncoder().encode(jcs(policyDocument(rules)))));

const hashCache = new WeakMap<StampRules, Record<string, ExtValue>>();

/** The `ext` members for an account's rules, or undefined when it has none. Cached per rules object. */
export function policyExt(rules: StampRules | null | undefined): Record<string, ExtValue> | undefined {
  if (!rules || Object.keys(policyDocument(rules).rules).length === 0) return undefined;
  let ext = hashCache.get(rules);
  if (!ext) hashCache.set(rules, ext = { [POLICY_HASH_MEMBER]: policyHash(rules), [POLICY_VERSION_MEMBER]: POLICY_VERSION });
  return ext;
}

export type PolicyCheck =
  | { policy: "none" }
  | { policy: "not_supplied"; sha256: string }
  | { policy: "ok"; sha256: string; /** Rules re-run here. per_key_per_minute is never re-run: only the service can count it. */ checked: string[]; unchecked: string[] }
  | { policy: "mismatch"; sha256: string }
  | { policy: "rule_broken"; sha256: string; rule: string; message: string };

/**
 * Judges the policy a receipt carries. Call it after verifyReceipt has accepted the receipt: it trusts the
 * attestation and looks only at `ext`. "none" is an older receipt, or an account with no rules.
 * With the rules in hand it checks their hash, then re-runs every rule that needs only the wire and the
 * attestation time. Hours are checked at attested_at, allowing the attester clock skew.
 */
export function checkReceiptPolicy(receipt: Pick<Receipt, "attestation">, wire: Uint8Array, rules?: StampRules | null): PolicyCheck {
  const a: Attestation = receipt.attestation;
  const h = a.ext?.[POLICY_HASH_MEMBER];
  if (typeof h !== "string") return { policy: "none" };
  if (!rules) return { policy: "not_supplied", sha256: h };
  if (policyHash(rules) !== h) return { policy: "mismatch", sha256: h };
  const t = Date.parse(a.attested_at);
  let refusal = stampRuleRefusal(rules, wire, t).refusal;
  if (refusal?.rule === "hours_utc") {
    // The route checked its own clock, a moment before the attester's.
    if (stampRuleRefusal(rules, wire, t - ATTEST_CLOCK_SKEW_MS).refusal === null || stampRuleRefusal(rules, wire, t + ATTEST_CLOCK_SKEW_MS).refusal === null) refusal = null;
  }
  if (refusal) return { policy: "rule_broken", sha256: h, rule: refusal.rule, message: refusal.message };
  const set = Object.keys(policyDocument(rules).rules).sort();
  return { policy: "ok", sha256: h, checked: set.filter((k) => k !== "per_key_per_minute"), unchecked: set.filter((k) => k === "per_key_per_minute") };
}
