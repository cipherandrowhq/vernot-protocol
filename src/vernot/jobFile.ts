/**
 * One job as a file that checks itself: for your own archive, a dispute or an auditor. It outlives the
 * job's room on VERNOT Cloud, and needs no account and no network to check.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "./codebook";
import { verifyJob, type Job, type JobReport, type VerifyJobOptions } from "./job";
import { payRules, type ConfirmedBy, type JobPay } from "./jobLog";
import type { Caveat } from "./delegation";
import { keyRecordFromJson, keyRecordToJson, publicRecord, type AnyEnvelope } from "./sdk";
import { StaticKeyResolver, resolveKey, type KeyRecord } from "./verifier";

export interface JobFile { vernot_job_record: 1; events: AnyEnvelope[]; keys: unknown[]; receipts: { of: string; receipt: unknown }[]; /** When the mailbox on VERNOT Cloud had each entry, by hash. Nobody signed these times: they are the word of whoever gives you the file. */ mailbox_times?: Record<string, string> }
/** Which receipts belong in it: room.receipts() gives the ones a room holds. */
export async function jobFile(job: Job, receipts: JobFile["receipts"] = []): Promise<JobFile> {
  const v = job.desk.options.vernot, other = await resolveKey(job.desk.resolver, job.partner);
  if (!other || other === "unavailable") throw new Error("jobFile: the other company's key is not known here");
  const has = new Set(job.log.events().map((e) => e.hash));
  return { vernot_job_record: 1, events: job.record(), keys: [publicRecord(v.config.identity), other].map((r) => keyRecordToJson(bare(r))), receipts: receipts.filter((r) => has.has(r.of)), ...(job.log.posted.size ? { mailbox_times: mailboxTimes(job.log.posted) } : {}) };
}
export const mailboxTimes = (posted: ReadonlyMap<string, number>): Record<string, string> => Object.fromEntries([...posted].map(([h, t]) => [h, new Date(t).toISOString()]));
const timesOf = (x: unknown): Record<string, number> => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([h, t]) => [h, typeof t === "string" ? Date.parse(t) : NaN])) : {});
const bare = (r: { key_id: string; public_key: Uint8Array; algorithm: KeyRecord["algorithm"] }): KeyRecord =>
  ({ key_id: r.key_id, public_key: r.public_key, algorithm: r.algorithm, agent_id: "", owner: "", registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });

/**
 * Checks a file with nothing but the file. The keys in it only say which key signed: compare the two key ids
 * with the ones you know, or pass `peers` to accept no others.
 */
export async function checkJobFile(file: unknown, o: VerifyJobOptions & { peers?: KeyRecord[] } = {}): Promise<JobReport & { keys: { buyer: string; worker: string; algorithms: Record<string, string> } | null }> {
  const f = file as JobFile;
  if (!f || typeof f !== "object" || f.vernot_job_record !== 1 || !Array.isArray(f.keys) || f.keys.length > 16) return { ok: false, problems: ["not a job file"], keys: null };
  const keys: KeyRecord[] = [];
  if (!o.peers) for (const k of f.keys) try { const r = bare(keyRecordFromJson(k)); if (bytesToHex(sha256(r.public_key)) === r.key_id) keys.push(r); } catch { /* a key nothing can be checked with */ }
  const known = o.peers ?? keys, r = await verifyJob(f.events, new StaticKeyResolver(known), { posted: timesOf(f.mailbox_times), ...o }), t = r.state?.terms;
  return { ...r, keys: t ? { buyer: t.buyer.key_id, worker: t.worker.key_id, algorithms: Object.fromEntries(known.filter((k) => k.key_id === t.buyer.key_id || k.key_id === t.worker.key_id).map((k) => [k.key_id, k.algorithm])) } : null };
}

/** One thing an auditor may ask, what this job's record shows about it, and what it does not. */
export interface EvidenceRow { about: string; shows: string[]; not: string; /** Controls it supports evidence for. It does not meet them by itself. */ see: string[] }
let codes: Set<string> | undefined;
/** How many decimals a currency has, or null for one we don't know, such as a token: guessing could be wrong 10,000 times over. */
export function currencyDecimals(currency: string): number | null {
  codes ??= new Set(Intl.supportedValuesOf("currency"));
  return codes.has(currency) ? new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? null : null;
}
/** Whole smallest units as people write them: 1050 USD is 10.50 USD, 1050 JPY is 1050 JPY. An unknown currency stays in its smallest units. */
export function amountText(n: number, currency?: string): string {
  if (!currency) return String(n);
  const d = currencyDecimals(currency);
  if (d === null) return `${n} of the smallest unit of ${currency}`;
  return `${(n / 10 ** d).toFixed(d)} ${currency}`;
}
/** Why the payment stands where it does, with an amount in it as people write it. */
export const payWhy = (p: JobPay, currency?: string): string | undefined => (p.stray ? p.why?.replace(`it paid ${p.stray} on`, `it paid ${amountText(p.stray, currency)} on`).replace("already signed that it paid, on", `already signed that it paid ${amountText(p.stray, currency)}, on`) : p.why);
const said = (c: ConfirmedBy) => (c.what === "code" ? "one time code from the place" : c.what === "witness" ? `${c.name}, key ${c.key_id}` : `the other company${c.how ? `: ${c.how}` : ""}`);

/**
 * A checked job in the order an auditor reads it. The control numbers are from AIUC-1 (release of 15 October
 * 2026) and SOC 2. It supports evidence for them; whether that is enough is the auditor's call.
 */
export function jobEvidence(r: JobReport): EvidenceRow[] {
  const s = r.state, ev = r.events;
  if (!s || !ev) return [];
  const t = s.terms, name = (p: "buyer" | "worker") => t[p].name ?? p, amt = (n: number) => amountText(n, t.currency), rule = (c: Caveat) => { const { type, field, ...rest } = c as Caveat & { field?: string }; return `${field ? `${field.replace(/^\/args\//, "").replace(/\//g, " ")} ` : ""}${type} ${Object.values(rest).map((v) => (Array.isArray(v) ? v.join(" or ") : typeof v === "object" ? JSON.stringify(v) : String(v))).join(" ")}`.trim(); }, iso = (ms: number) => new Date(ms).toISOString();
  const yes = ev.flatMap((e) => e.approvals.map((a) => { const p = t.people?.find((x) => x.key_id === a.key_id); return `${p ? p.name : a.says ?? "a person"} (key ${a.key_id}) approved ${e.event}${e.event === "start" ? ` of ${String(e.body.step)}` : ""} for ${name(e.by)} at ${a.at}${a.method ? `, by ${a.method}` : ""}`; }));
  const money = [
    ...(t.pay ? payRules(t.pay) : []),
    ...(s.funded ? [`${name("buyer")} signed that its budget holds ${amt(s.funded.amount)} for this job. That is its own statement.`] : []),
    ...(s.closed ? [`Both signed to end it early for ${amt(s.closed.amount)}.`] : s.closing ? [`An offer by ${name(s.closing.by)} to end it early for ${amt(s.closing.amount)} is not answered.`] : []),
    ...(s.pay ? [`Payment signal: ${s.pay.status.replace(/_/g, " ")}${s.pay.amount !== undefined ? `, ${amt(s.pay.amount)}` : ""}${s.pay.why ? ` (${payWhy(s.pay, s.terms.currency)})` : ""}.`] : []),
  ];
  return [
    { about: "Who said yes", shows: yes.length ? yes : ["No person's approval is in this record. Each move was signed by the company's agent key."], not: "Who holds a key. Each company keeps that list. A name without an agreed rule for it is the approval's own claim.", see: ["AIUC-1 D003.4", "SOC 2 CC8.1"] },
    { about: "Limits", shows: [`At most ${amt(t.max_total)} in all. ${amt(s.reserved)} used or set aside.`, ...t.steps.map((x) => `${x.id}: ${x.max_amount ? `up to ${amt(x.max_amount)}` : "may not spend"}${x.rules?.length ? `, ${x.rules.map(rule).join(", ")}` : ""}`), ...(t.limits ?? []).map((l) => `Every ${l.kind}: ${l.rules.map(rule).join(", ")}`)], not: "Whether these were the right limits, or anything an agent did outside the job.", see: ["AIUC-1 D003.1", "AIUC-1 D003.2", "SOC 2 CC6.3"] },
    { about: "What was agreed on money", shows: money.length ? money : ["Nothing beyond the limits above."], not: "Whether money moved. The payment system has that record.", see: ["SOC 2 PI1.4"] },
    { about: "What was done", shows: ev.map((e) => `${iso(e.ts)} ${name(e.by)}: ${e.event}${e.event === "start" ? ` ${String(e.body.step)}` : ""} (${e.hash})`), not: "Times are each signer's own clock unless a receipt covers the entry.", see: ["AIUC-1 D003.3", "AIUC-1 E015.1", "AIUC-1 E015.2", "SOC 2 PI1.3"] },
    { about: "What backs each step", shows: t.steps.map((x) => { const c = s.steps[x.id].confirmedBy ?? []; return `${x.id}: ${s.steps[x.id].status}${s.steps[x.id].unanswered ? ", taken as fine after the agreed silence" : ""}${c.length ? `, confirmed by ${c.map(said).join("; ")}` : s.steps[x.id].status === "ok" ? ", on the signer's own word" : ""}${(s.steps[x.id].files ?? []).map((f) => `. ${name(x.by)} named its own file ${f.label} (sha256 ${f.sha256})`).join("")}`; }), not: "What happened where nobody and nothing checked.", see: ["SOC 2 PI1.3"] },
    { about: "Who signed", shows: (["buyer", "worker"] as const).map((p) => `${name(p)}: key ${t[p].key_id}`), not: "That a key belongs to that company. Check its website's key list or the registry.", see: ["AIUC-1 A003.2", "SOC 2 CC6.1"] },
    { about: "Changes to the record", shows: [r.ok ? "Every entry's signature holds and each names the one before it, so a changed, removed or reordered entry shows." : `Problems: ${r.problems.join("; ")}`], not: "A newest entry a company kept back. Compare both companies' files.", see: ["AIUC-1 E015.4", "SOC 2 PI1.5"] },
  ];
}
