/**
 * Approval quorum: an action needs `n` distinct people from a named set. It is a check over
 * ordinary approval records (spec 12.10), so no wire format changes. Two records count as two people
 * only when they share no key: not the trusted key, not the signer, not a grant holder in between.
 * So one person with several keys counts once, and so does one key holding grants from several people.
 * It does not make approvers independent of each other; that depends on who is in the set.
 */
import { verifyApproval, type HumanApproval, type ApprovalCheckOptions } from "./approval";

export interface QuorumRule {
  /** Distinct approvers needed, 1 or more and at most `of.length`. */
  n: number;
  /** Key ids trusted to approve (the person's key, or the root of an approver's grant chain). */
  of: string[];
}

export type QuorumResult =
  | { ok: true; approvers: string[] }
  | { ok: false; reason: "quorum_not_met"; have: number; need: number }
  | { ok: false; reason: "quorum_denied"; denied_by: string }
  | { ok: false; reason: "quorum_rule_invalid" | "quorum_too_many_records" | "quorum_target_missing" | "unavailable" };

export const MAX_QUORUM_RECORDS = 64;

/**
 * `expect` pins agent, action, target and trail the same way for every record. Records that fail
 * a check (bad signature, wrong target, expired, untrusted) are ignored, never counted. A trusted
 * approver's valid `denied` record fails the quorum, because a denial is not outvoted; so a record
 * whose key cannot be looked up fails it too (`unavailable`), since it may be one.
 * `expect` must name agent, action and target: approvals of different things never add up.
 */
export async function checkApprovalQuorum(records: unknown[], rule: QuorumRule, opts: Omit<ApprovalCheckOptions, "approvers">): Promise<QuorumResult> {
  const of = rule?.of;
  const okRule = Number.isInteger(rule?.n) && rule.n >= 1 && Array.isArray(of) && of.length >= rule.n && of.length <= 64
    && of.every((k) => typeof k === "string" && /^[0-9a-f]{64}$/.test(k)) && new Set(of).size === of.length;
  if (!okRule || !Array.isArray(records)) return { ok: false, reason: "quorum_rule_invalid" };
  if (records.length > MAX_QUORUM_RECORDS) return { ok: false, reason: "quorum_too_many_records" };
  const e = opts.expect;
  if (!e?.agent || !e.action || !e.target) return { ok: false, reason: "quorum_target_missing" };
  const approved: string[][] = [];
  for (const rec of records) {
    // `expect.decision` is left open here: a denial is judged below, not skipped.
    const r = await verifyApproval(rec, { ...opts, approvers: of, expect: { ...opts.expect, decision: undefined } });
    if (!r.ok) { if (r.reason === "unavailable") return { ok: false, reason: "unavailable" }; continue; }
    if (r.decision === "denied") return { ok: false, reason: "quorum_denied", denied_by: r.rootKeyId };
    approved.push([...new Set([r.rootKeyId, ...((rec as HumanApproval).chain ?? []).map((g) => g.subject), r.approver])]);
  }
  // Shortest chain first, so a person's own approval always counts before one made under a grant.
  approved.sort((a, b) => a.length - b.length || (a.join() < b.join() ? -1 : 1));
  const used = new Set<string>(), people: string[] = [];
  for (const keys of approved) {
    if (keys.some((k) => used.has(k))) continue;
    keys.forEach((k) => used.add(k));
    people.push(keys[0]);
  }
  if (people.length < rule.n) return { ok: false, reason: "quorum_not_met", have: people.length, need: rule.n };
  return { ok: true, approvers: people.sort() };
}
