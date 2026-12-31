/**
 * The rules a person sets for an agent's agreements: which companies it may deal with, and which offers it may accept
 * without asking. Our tools apply them before anything is signed. VERNOT Cloud can't, because it can't read an agreement.
 */
import { SUBJOB_KIND, AGREEMENT_KIND, type JobTerms } from "./jobLog";
import { JOB_TEMPLATES } from "./jobTemplates";
import { normalizeOwnerDomain } from "./ownerDomain";

/** The words you may use for a kind of work. "own_steps": work described in free words, so it can say anything. */
export const WORK_KINDS = [...JOB_TEMPLATES.map((t) => t.id), "own_steps"];
/** The kind of step that holds work in free words. */
export const TASK_KIND = "task@1";
export interface YesRule {
  /** The company: its website, which must be shown to be the sender's, or its key id. Never the name it typed. */
  from: string;
  /** The most one agreement may be worth: "500.00 USD". */
  most: string;
  /** The most from this company in the last 24 hours, 7 days or 30 days, everything this agent accepted from it together. */
  total: string; per: "day" | "week" | "month";
  /** The most agreements from this company in that time. Work for no money has no total to stop it, so it needs this. */
  count?: number;
  /** Left out: any kind of work. */
  kinds?: string[];
}
/** By website or key id. With `only`, a company that is not in `allow` is refused. `block` always wins. */
export interface CompanyRules { only?: boolean; allow?: string[]; block?: string[] }
/** `email`: the website of a work email it confirmed. */
export interface Company { key?: string; site?: string; email?: string }
type Money = (text: string) => { amount: number; currency: string };

const HEX64 = /^[0-9a-f]{64}$/, DAY = 86_400_000;
export const WINDOW_MS = { day: DAY, week: 7 * DAY, month: 30 * DAY } as const;
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
/** A website or a key id, the way it is compared, or null. */
const whoIs = (x: unknown): string | null => (typeof x !== "string" ? null : HEX64.test(x.trim()) ? x.trim() : normalizeOwnerDomain(x.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "").replace(/^www\./i, "")));
const is = (c: Company, who: string) => who === c.key || who === c.site || who === c.email;
/** A block holds for every part of a website: pay.evil.com and www.evil.com are evil.com too. */
const under = (c: Company, who: string) => is(c, who) || [c.site, c.email].some((x) => x?.endsWith(`.${who}`));

/** Reads yes rules somebody wrote. A mistake is an error, never a rule that is left out. */
export function readYesRules(x: unknown, money: Money): YesRule[] {
  if (!Array.isArray(x) || x.length > 200) throw new TypeError("yes rules are a list");
  return x.map((r, i) => {
    const bad = (why: string): never => { throw new TypeError(`yes rule ${i + 1}: ${why}`); };
    if (!obj(r)) return bad("it is not an object");
    const odd = Object.keys(r).find((k) => !["from", "most", "total", "per", "count", "kinds"].includes(k)), from = whoIs(r.from);
    if (odd) bad(`there is no "${odd}"`);
    if (!from) return bad("from is a website like acme.com, or a key id");
    if (typeof r.most !== "string" || typeof r.total !== "string") return bad('most and total are money, like "500.00 USD"');
    if (money(r.most).currency !== money(r.total).currency) bad("most and total need the same currency");
    if (!(typeof r.per === "string" && r.per in WINDOW_MS)) bad("per is day, week or month");
    if (r.count !== undefined && !(Number.isInteger(r.count) && (r.count as number) >= 1 && (r.count as number) <= 100_000)) bad("count is a whole number from 1 to 100000");
    if (r.kinds !== undefined && (!Array.isArray(r.kinds) || !r.kinds.length || r.kinds.some((k) => !WORK_KINDS.includes(k as string)))) bad(`kinds is a list of ${WORK_KINDS.join(", ")}`);
    return { ...(r as unknown as YesRule), from };
  });
}
export function readCompanyRules(x: unknown): CompanyRules {
  if (!obj(x) || Object.keys(x).some((k) => !["only", "allow", "block"].includes(k)) || (x.only !== undefined && typeof x.only !== "boolean")) throw new TypeError("company rules are { only, allow, block }");
  const list = (k: "allow" | "block") => (x[k] === undefined ? [] : !Array.isArray(x[k]) || x[k].length > 5000 ? null : x[k].map(whoIs));
  const allow = list("allow"), block = list("block");
  if (!allow || !block || allow.includes(null) || block.includes(null)) throw new TypeError("company rules: every company is a website like acme.com, or a key id");
  return { only: x.only === true, allow: allow as string[], block: block as string[] };
}

/** Why this company may not be dealt with, or null. */
export function companyProblem(r: CompanyRules | undefined, c: Company): string | null {
  if (r?.block?.some((b) => under(c, b))) return `${c.site ?? "this company"} is on the list of companies this account does not deal with`;
  if (r?.only && !r.allow?.some((a) => is(c, a))) return `${c.site ?? "this company"} is not on the list of companies this account deals with${c.site ? "" : ", and no website confirms who it is"}`;
  return null;
}
/** Do all the steps belong to this kind of work? */
const fits = (t: JobTerms, kind: string): boolean => {
  const of = kind === "own_steps" ? [TASK_KIND] : Object.values(JOB_TEMPLATES.find((x) => x.id === kind)?.kinds ?? {}) as string[];
  return t.steps.every((s) => of.includes(s.kind) && s.kind !== SUBJOB_KIND) && !(kind !== "service_visit" && t.steps.some((s) => s.kind === AGREEMENT_KIND));
};
/**
 * Why no rule says yes to these terms, or null when one does. `sum(ms)` is what this agent took on from the same company
 * in the last `ms`, in the terms' currency, and `count(ms)` how many agreements, both without this one.
 */
export function yesProblem(rules: YesRule[], t: JobTerms, c: Company, sum: (ms: number) => number, count: (ms: number) => number, money: Money): string | null {
  const mine = rules.filter((r) => is(c, r.from));
  if (!mine.length) return c.site ? `no rule covers ${c.site}` : "no rule covers this company, and no website confirms who it is";
  let why = "";
  for (const r of mine) {
    const most = money(r.most), total = money(r.total);
    // Work for no money has no currency to compare.
    if (t.max_total && most.currency !== t.currency) why ||= `the rule is in ${most.currency}`;
    else if (r.kinds && !r.kinds.some((k) => fits(t, k))) why ||= "the rule is for another kind of work";
    else if (t.max_total > most.amount) why ||= `it is over ${r.most}, the most for one agreement`;
    else if (sum(WINDOW_MS[r.per]) + t.max_total > total.amount) why ||= `it would go over ${r.total} a ${r.per} from this company`;
    else if (!t.max_total && !r.count) why ||= "the rule has no count, so it does not cover work for no money";
    else if (r.count && count(WINDOW_MS[r.per]) >= r.count) why ||= `it already took ${r.count} from this company in a ${r.per}`;
    else return null;
  }
  return why;
}
