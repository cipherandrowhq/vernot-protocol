/**
 * Track records: how a company's jobs ended, as public counts under its website.
 *
 * Only jobs whose terms name both websites in `track` count, and both companies agree to that before the
 * work starts, so nobody can leave a job out once it went badly. Each side signs one short statement when
 * the job starts and one when it ends. A statement holds the job's hash, the two websites and how it
 * ended: no title, price, step or word of the job. A JobRoom signs and sends them by itself.
 *
 * What the counts can't show: two websites with the same owner can make up jobs with each other. The
 * record says how many different companies there were, how many of those work with anyone else, and how
 * much of it is with one company, so a made up one looks thin.
 */
import { readStatement, signStatement, type JobParty, type JobState, type WitnessProof } from "./jobLog";
import { normalizeOwnerDomain } from "./ownerDomain";
import type { KeyResolver } from "./verifier";
import type { Vernot } from "./sdk";

export const JOB_TRACK_PATH = "/v1/jobs/track";
export type TrackResult = "finished" | "cancelled" | "disputed";
export interface TrackFacts {
  what: "start" | "end"; job: string; by: JobParty;
  buyer: { key_id: string; domain: string }; worker: { key_id: string; domain: string };
  finish_by: string; result?: TrackResult;
}
/** A company's public record. Counts only: it names no partner. */
export interface TrackRecord {
  domain: string;
  /** Month of the first job, YYYY-MM. */
  since: string | null;
  finished: number; disputed: number; cancelled: number;
  /** Past their finish date by two weeks, and the two companies never both said how they ended. */
  not_closed: number;
  open: number;
  /** Different companies among the jobs that ended. */
  companies: number;
  /** How many of those also have jobs with somebody else. */
  companies_with_others: number;
  /** Percent of the ended jobs that were with one and the same company. */
  largest_share: number;
}

/** How this side sees the job's end, or null while it runs. The buyer's silence is not a yes: until it confirms, only the worker calls it finished. */
export function trackResult(s: JobState, role: JobParty): TrackResult | null {
  if (s.status === "disputed" || s.status === "forked") return "disputed";
  if (s.status === "closed") return s.finished ? "finished" : "cancelled";
  if (s.status === "cancelled") return "cancelled";
  return s.status === "confirmed" || (s.status === "done" && role === "worker") ? "finished" : null;
}
/** What this side has to state now, or null when the job is not tracked or not accepted yet. */
export function trackFacts(s: JobState, role: JobParty, what: "start" | "end"): TrackFacts | null {
  const t = s.terms;
  if (!t.track || ["offered", "expired", "declined"].includes(s.status)) return null;
  const result = what === "end" ? trackResult(s, role) : undefined;
  if (result === null) return null;
  return { what, job: s.id, by: role, buyer: { key_id: t.buyer.key_id, domain: t.track.buyer }, worker: { key_id: t.worker.key_id, domain: t.track.worker }, finish_by: t.finish_by, ...(result ? { result } : {}) };
}
export const signTrack = (v: Vernot, f: TrackFacts): Promise<WitnessProof> => signStatement(v, f[f.by === "buyer" ? "worker" : "buyer"].key_id, { vernot_track: 1, ...f });

const HEX64 = /^[0-9a-f]{64}$/;
/** Checks a statement: signed by the side it speaks for, and nothing in it that we do not know. */
export async function readTrack(x: unknown, resolver: KeyResolver, now: () => number): Promise<(TrackFacts & { ts: number }) | null> {
  const w = x as WitnessProof;
  if (!w || typeof w !== "object" || Object.keys(w).sort().join() !== "key,statement") return null;
  const r = await readStatement(w, resolver, now);
  if (!r) return null;
  const b = r.body as unknown as TrackFacts & { vernot_track?: unknown }, end = b.what === "end";
  if (b.vernot_track !== 1 || Object.keys(b).sort().join() !== `buyer,by,finish_by,job,${end ? "result," : ""}vernot_track,what,worker` || (!end && b.what !== "start")) return null;
  const side = (p: unknown) => !!p && typeof p === "object" && Object.keys(p).sort().join() === "domain,key_id" && HEX64.test((p as TrackFacts["buyer"]).key_id) && normalizeOwnerDomain((p as TrackFacts["buyer"]).domain) === (p as TrackFacts["buyer"]).domain;
  if (!side(b.buyer) || !side(b.worker) || typeof b.job !== "string" || !HEX64.test(b.job) || typeof b.finish_by !== "string" || !Number.isFinite(Date.parse(b.finish_by))) return null;
  if (end && !["finished", "cancelled", "disputed"].includes(b.result as string)) return null;
  if ((b.by !== "buyer" && b.by !== "worker") || b[b.by].key_id !== r.key_id) return null;
  return { what: b.what, job: b.job, by: b.by, buyer: b.buyer, worker: b.worker, finish_by: b.finish_by, ...(end ? { result: b.result } : {}), ts: r.ts };
}

/** Whether two websites are plainly one owner's: the same name, or two parts of one. */
export function sameSite(a: string, b: string): boolean {
  const base = (d: string) => { const p = d.split("."), n = p.length > 2 && p[p.length - 1].length === 2 && p[p.length - 2].length <= 3 ? 3 : 2; return p.slice(-n).join("."); };
  return base(a) === base(b);
}

/** A company's public track record. No account needed. Null when it has none. */
export async function fetchTrackRecord(domain: string, o: { apiUrl?: string; fetch?: (url: string, init?: RequestInit) => Promise<Response> } = {}): Promise<TrackRecord | null> {
  const d = normalizeOwnerDomain(domain);
  if (!d) throw new TypeError("track record: domain must look like acme.com");
  const r = await (o.fetch ?? fetch)(`${(o.apiUrl ?? "https://api.vernot.dev").replace(/\/$/, "")}${JOB_TRACK_PATH}/${d}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) { await r.body?.cancel(); return null; }
  if (!r.ok) { await r.body?.cancel(); throw new Error(`track record: HTTP ${r.status}`); }
  return (await r.json()) as TrackRecord;
}
