/**
 * A card for a finished job: what both companies agreed to show about it, and nothing else, signed by both.
 * Put its link on an invoice or a delivery note. The job itself stays private.
 *
 *   await room.offerCard(desk, { title: true, amount: true });          // one company
 *   await room.agreeCard(desk, (await room.cards(desk))[0].id);         // the other, after a look at it
 *   const link = await room.shareCard(desk, id, { apiKey });            // either
 *
 * It says that both signed that the job ended like this. It does not carry the proof: whoever needs that asks for
 * the job's own record.
 */
import { jcs } from "./jcs";
import type { Job } from "./job";
import type { JobParty } from "./jobLog";
import { readStatement, sha256Text, signStatement, type WitnessProof } from "./jobLog";
import { normalizeOwnerDomain } from "./ownerDomain";
import type { Vernot } from "./sdk";
import type { KeyResolver } from "./verifier";

/** What to show. The two key ids, how it ended and when are always in it. */
export interface CardShow { names?: boolean; title?: boolean; amount?: boolean; steps?: boolean }
export interface CardFacts {
  job: string;
  buyer: { key_id: string; name?: string; domain?: string };
  worker: { key_id: string; name?: string; domain?: string };
  result: "finished" | "ended_early";
  at: string;
  title?: string;
  amount?: { amount: number; currency: string };
  /** What was done, and how many things beyond the worker's own word back each step. */
  steps?: { title: string; backed_by: number }[];
}
export interface JobCard { id: string; facts: CardFacts; signed: JobParty[]; proofs: WitnessProof[] }

/** The card for a job as it stands, or null while it has not ended well. Both sides build it from their own copy, so neither can slip something in. */
export function cardFacts(job: Job, show: CardShow, domains: Partial<Record<JobParty, string>> = {}): CardFacts | null {
  const s = job.state(), t = s.terms, end = job.log.events().filter((e) => e.event === "confirm" || e.event === "agree_close").pop();
  if (!end || (s.status !== "confirmed" && s.status !== "closed")) return null;
  const side = (p: JobParty) => ({ key_id: t[p].key_id, ...(show.names && t[p].name ? { name: t[p].name } : {}), ...(domains[p] ? { domain: domains[p] } : {}) });
  const owed = s.closed?.amount ?? s.pay?.amount ?? s.reserved;
  return {
    job: s.id, buyer: side("buyer"), worker: side("worker"), result: s.status === "closed" ? "ended_early" : "finished", at: new Date(end.ts).toISOString(),
    ...(show.title ? { title: t.title } : {}), ...(show.amount && t.currency ? { amount: { amount: owed, currency: t.currency } } : {}),
    ...(show.steps ? { steps: t.steps.filter((x) => s.steps[x.id].status === "ok").map((x) => ({ title: x.title ?? x.id, backed_by: s.steps[x.id].confirmedBy?.length ?? 0 })) } : {}),
  };
}
export const signCard = (v: Vernot, f: CardFacts): Promise<WitnessProof> =>
  signStatement(v, (v.config.identity.keyId === f.buyer.key_id ? f.worker : f.buyer).key_id, { vernot_card: 1, ...f });

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const text = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max;
const whole = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
function factsOk(f: Record<string, unknown>): boolean {
  const hex = (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  const side = (p: unknown) => obj(p) && only(p, ["key_id", "name", "domain"]) && hex(p.key_id) && (p.name === undefined || text(p.name, 200)) && (p.domain === undefined || (typeof p.domain === "string" && normalizeOwnerDomain(p.domain) === p.domain));
  return only(f, ["job", "buyer", "worker", "result", "at", "title", "amount", "steps"]) && hex(f.job) && side(f.buyer) && side(f.worker) && (f.buyer as { key_id: string }).key_id !== (f.worker as { key_id: string }).key_id
    && (f.result === "finished" || f.result === "ended_early") && typeof f.at === "string" && Number.isFinite(Date.parse(f.at)) && (f.title === undefined || text(f.title, 200))
    && (f.amount === undefined || (obj(f.amount) && Object.keys(f.amount).sort().join() === "amount,currency" && whole(f.amount.amount) && text(f.amount.currency, 12)))
    && (f.steps === undefined || (Array.isArray(f.steps) && f.steps.length <= 64 && f.steps.every((s) => obj(s) && Object.keys(s).sort().join() === "backed_by,title" && text(s.title, 200) && whole(s.backed_by))));
}

/** The cards among these signed statements, with who signed each. A card counts only once both have. */
export async function readCards(proofs: unknown[], resolver: KeyResolver, now: () => number): Promise<JobCard[]> {
  const out = new Map<string, JobCard>();
  for (const p of proofs.slice(0, 64)) {
    if (!obj(p) || Object.keys(p).sort().join() !== "key,statement") continue;
    const w = p as unknown as WitnessProof, r = await readStatement(w, resolver, now);
    if (!r || r.body.vernot_card !== 1) continue;
    const { vernot_card: _v, ...f } = r.body;
    if (!factsOk(f)) continue;
    const facts = f as unknown as CardFacts, by: JobParty | null = r.key_id === facts.buyer.key_id ? "buyer" : r.key_id === facts.worker.key_id ? "worker" : null;
    if (!by) continue;
    const id = sha256Text(jcs(f)), c = out.get(id) ?? { id, facts, signed: [], proofs: [] };
    if (!c.signed.includes(by)) { c.signed.push(by); c.proofs.push(w); }
    out.set(id, c);
  }
  return [...out.values()];
}
