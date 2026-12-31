/**
 * Approval by amount: which people must say yes before an agent signs an agreement over an amount. The agent makes a
 * link that holds the whole ask, a person signs it in their own browser, and VERNOT Cloud carries the signed yes back.
 * Cloud sees only a hash of the ask. The yes stays on the company's own side: the other company never gets it.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { actionTarget, signApproval, type ApprovalDecision, type HumanApproval } from "./approval";
import { checkApprovalQuorum, type QuorumRule } from "./approvalQuorum";
import { approveMove, sha256Text, type JobApproval } from "./jobLog";
import { b64url, fromB64url } from "./receipts/link";
import type { KeyRecord } from "./verifier";
import { keyRecordFromJson, type VernotIdentity } from "./sdk";

type Money = (text: string) => { amount: number; currency: string };
export interface ApprovalStep {
  /** Agreements worth more than this need the people below. The highest amount passed counts, alone. */
  over: string;
  /** Every set has to agree: `n` different people of `of` (their key ids). Somebody in two sets counts in both. */
  sets: QuorumRule[];
}
/** What a person is asked to say yes to. The signature covers every field. */
export interface AgreementAsk {
  v: 1;
  what: "offer" | "accept" | "change";
  /** The agent's key id. */
  agent: string;
  /** The most it is worth. */
  total: string;
  with: { key?: string; site?: string; email?: string; name?: string };
  /** The agreement, when there is one already. */
  job?: string;
  terms: Record<string, unknown>;
  /** Keeps the hash from being guessed. */
  salt: string;
}
/** A yes is for one agreement, and only for this long. */
export const ASK_MS = 7 * 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/, PART = "agreement-yes=";
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

export function readApprovalSteps(x: unknown, money: Money): ApprovalStep[] {
  const bad = (): never => { throw new TypeError("an owner's approval steps can't be read"); };
  if (!Array.isArray(x) || x.length > 20) return bad();
  for (const s of x) {
    if (!obj(s) || Object.keys(s).sort().join() !== "over,sets" || typeof s.over !== "string" || !Array.isArray(s.sets) || !s.sets.length || s.sets.length > 8) bad();
    money(s.over);
    for (const q of s.sets) if (!obj(q) || Object.keys(q).sort().join() !== "n,of" || !Array.isArray(q.of) || !Number.isInteger(q.n) || (q.n as number) < 1 || (q.n as number) > q.of.length || new Set(q.of).size !== q.of.length || !q.of.every((k) => typeof k === "string" && HEX64.test(k))) bad();
  }
  // Only one step counts, so of two for the same amount one would be left out without a word.
  if (new Set(x.map((s) => { const m = money((s as ApprovalStep).over); return `${m.amount} ${m.currency}`; })).size !== x.length) bad();
  return x as ApprovalStep[];
}
/** The step this amount needs. Throws when it can't be compared. */
export function stepFor(steps: ApprovalStep[], total: number, currency: string | undefined, money: Money): ApprovalStep | undefined {
  if (!total || !steps.length) return undefined;
  const read = steps.map((s) => ({ s, m: money(s.over) })), same = read.filter((x) => x.m.currency === currency);
  if (same.length) return same.filter((x) => total > x.m.amount).sort((a, b) => b.m.amount - a.m.amount)[0]?.s;
  // An amount in a currency nobody wrote a step for can't be judged, so the one that needs the most people counts.
  const people = (s: ApprovalStep) => s.sets.reduce((n, q) => n + q.n, 0);
  return read.sort((a, b) => people(b.s) - people(a.s) || b.m.amount - a.m.amount)[0].s;
}

const act = (a: AgreementAsk) => ({ agent: a.agent, action: `agreement:${a.what}`, target: actionTarget(`agreement:${a.what}`, JSON.parse(JSON.stringify(a))) });
export const askTarget = (a: AgreementAsk): string => act(a).target;
/** Salt only this agent can make, the same each time in one folder, so asking again is the same ask. Another folder can't see which yes was used, so it asks for its own. */
export const askSalt = (id: VernotIdentity, folder: string): string => sha256Text(`vernot agreement ask ${b64url(id.secretKey)} ${id.keyId} ${folder}`);
/** For the person: a page of the dashboard. What is after `#` is not sent to a server. */
export const askLink = (a: AgreementAsk, dash = "https://dash.vernot.dev/"): string => `${dash}#${PART}${b64url(new TextEncoder().encode(JSON.stringify(a)))}`;
export function readAskLink(link: string): AgreementAsk | null {
  try {
    const a = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromB64url(link.slice(link.indexOf(PART) + PART.length)))) as AgreementAsk;
    return link.includes(PART) && obj(a) && a.v === 1 && ["offer", "accept", "change"].includes(a.what) && HEX64.test(a.agent) && HEX64.test(a.salt) && typeof a.total === "string" && obj(a.with) && obj(a.terms) ? a : null;
  } catch { return null; }
}
/** A person's signed yes or no. Show the person every field of the ask first. */
export async function answerAsk(person: VernotIdentity, a: AgreementAsk, o: { decision?: ApprovalDecision; name?: string; method?: string; now?: () => number } = {}): Promise<JobApproval> {
  const x = act(a);
  const yes = await approveMove(person, x, { ...o, ttlMs: ASK_MS });
  return o.decision === "denied" ? { ...yes, approval: await signApproval(person, { ...x, decision: "denied", ttlMs: ASK_MS, ...(o.name ? { principal: o.name } : {}), ...(o.now ? { now: o.now } : {}) }) } : yes;
}

export type Verdict = { ok: true; used: string[] } | { ok: false; denied?: true; missing: number };
/** Whether these answers are enough. `spent`: ids of answers that already stand behind another agreement. */
export async function judge(answers: unknown[], step: ApprovalStep, a: AgreementAsk, spent: Set<string>, now: number): Promise<Verdict> {
  const keys = new Map<string, KeyRecord>(), good: HumanApproval[] = [];
  // More than can be looked at: a no may be among the rest.
  if (answers.length > 64) throw new Error("too many answers");
  for (const x of answers) {
    try {
      const { key, approval } = x as JobApproval, rec = keyRecordFromJson(key);
      // A yes from before the longest time one may stand is old, whatever it says itself.
      if (bytesToHex(sha256(rec.public_key)) !== rec.key_id || approval.chain || approval.approver !== rec.key_id || now - Date.parse(approval.signed_at) > ASK_MS || (spent.has(approval.id) && approval.decision === "approved")) continue;
      keys.set(rec.key_id, { ...rec, registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null }); good.push(approval);
    } catch { /* not an answer */ }
  }
  let missing = 0, denied = false;
  for (const set of step.sets) {
    const mine = good.filter((g) => set.of.includes(g.approver));
    const r = await checkApprovalQuorum(mine, set, { resolver: { resolve: async (id: string) => keys.get(id) ?? null }, at: now, actionAt: now, expect: act(a) });
    if (r.ok) continue;
    if (r.reason === "quorum_denied") denied = true;
    missing += r.reason === "quorum_not_met" ? r.need - r.have : set.n;
  }
  return missing || denied ? { ok: false, missing, ...(denied ? { denied: true as const } : {}) } : { ok: true, used: good.filter((g) => step.sets.some((s) => s.of.includes(g.approver))).map((g) => g.id) };
}
