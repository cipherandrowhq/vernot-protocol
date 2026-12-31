/**
 * The record of one job between two companies, and the rules both sides apply to it.
 *
 * Each side signs its own chain of events (offer, accept, start, result, done ...). An event names
 * the author's previous event and the newest event of the other side it had seen, so both sides,
 * and anyone checking later, reach the same state whatever order the events arrive in, online or
 * not. An event is judged against what its author could know, never against arrival order.
 * job.ts is the part an agent uses.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "./codebook";
import { jcs } from "./jcs";
import { checkCaveat, type Caveat } from "./delegation";
import { actionTarget, signApproval, verifyApproval, type HumanApproval } from "./approval";
import { checkAcceptance } from "./acceptance";
import { fromEnvelope } from "./mcpEnvelope";
import { inspectWire } from "./receipts/attestation";
import { isSignedJ, verifySignedJ } from "./signedJ";
import { verifyVernot, type KeyRecord, type KeyResolver } from "./verifier";
import { keyRecordFromJson, keyRecordToJson, publicRecord, type AnyEnvelope, type Vernot, type VernotIdentity } from "./sdk";
import type { VernotJ } from "./core";
import { normalizeOwnerDomain } from "./ownerDomain";
import { privateOfferProblem, privateYesOk, type PrivateOffer, type PrivateYes } from "./jobPrivate";

export type JobParty = "buyer" | "worker";
export type JobEventKind =
  | "offer" | "accept" | "decline" | "start" | "result" | "change" | "agree" | "refuse_change"
  | "check" | "done" | "confirm" | "paid" | "received" | "cancel" | "dispute" | "settle" | "note"
  | "close" | "agree_close" | "refuse_close" | "funded";

/** One step of a job. A step with no `max_amount` may not spend anything. */
export interface JobStep {
  id: string;
  /** What kind of step, with its version: `delivery.pickup@1`. Both companies must know it. */
  kind: string;
  by: JobParty;
  title?: string;
  /** Steps that must have worked first. Each must come earlier in the list. */
  after?: string[];
  /** What the buyer gives the step: an address, a text to agree to. */
  input?: unknown;
  /** Limits on `/args/...` and `/amount` (judged before the step runs) and `/out/...` (judged on its result). */
  rules?: Caveat[];
  /** Most this step may spend per try, in the smallest unit of the currency (cents). Worker steps only. */
  max_amount?: number;
  optional?: boolean;
  /** What must back a result before the step counts. Agreed by both companies with the rest of the terms. */
  proof?: ProofNeeds;
  /** For `subjob@1`: the kinds of step the smaller job may use, at any depth. */
  kinds?: string[];
}
/**
 * What must back a step's result. None of it proves the step happened in the world. Each item says who
 * or what confirmed it, and all of them have to be there.
 */
export interface ProofNeeds {
  /** Files the result must name, by label: "photo", "location". The record holds their hashes; the companies keep the files. */
  files?: string[];
  /** codeHash() of a one time code found at the place, such as a tag on the door. Shows that somebody had the code, not who or when they got it. */
  code?: string;
  /** Keys that must each sign what they saw: a camera, a lock, an inspector. Neither company's own key. */
  witness?: { key_id: string; name: string }[];
  /** The other company must sign that it checked the result: got the parcel, found the booking. */
  other_side?: boolean;
}
export interface ProofFile { label: string; sha256: string; size: number }
/** The proof a result carries. Make it with fileProof(), the code itself, and witnessStep(). */
export interface StepProof { files?: ProofFile[]; code?: string; witness?: WitnessProof[] }
export interface WitnessProof { key: unknown; statement: AnyEnvelope }

/** Rules for every step of one kind, in this job and in any job made under it. */
export interface JobLimit { kind: string; rules: Caveat[] }

/**
 * What was checked about a company when the job was accepted, signed by the side that accepted: a website it had shown is
 * its own, or a work email there. `by` is who looked. It is the signer's word: ask `by` before you rely on it.
 */
export interface JobCheck { what: "website" | "work_email"; of: JobParty; value: string; by: string; at: string }
const SITE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const checkOk = (c: unknown): c is JobCheck => obj(c) && !only(c, ["what", "of", "value", "by", "at"]) && (c.what === "website" || c.what === "work_email") && (c.of === "buyer" || c.of === "worker")
  && typeof c.value === "string" && SITE.test(c.value) && textOk(c.by, 200) && timeOk(c.at);
export interface JobTerms {
  title: string;
  buyer: { key_id: string; name?: string };
  /**
   * `invite`: an open offer, for whoever holds its invite. In the offer `key_id` is the invite's own key id. The first
   * entry signed with the invite names the key that has the job from then on, and that key takes its place here.
   * `code`: the invite also needs a code that the buyer passes on another way.
   */
  worker: { key_id: string; name?: string; invite?: string; code?: true; /** Whoever accepts first confirms a work email at this website. */ work_email?: string };
  /** Most the job may spend in total, in the smallest unit of the currency (cents). */
  max_total: number;
  currency?: string;
  accept_by: string;
  finish_by: string;
  steps: JobStep[];
  limits?: JobLimit[];
  /** The larger job, and its step, that this job is part of. */
  parent?: { job: string; step: string };
  /**
   * When the buyer owes the money: "confirmed" is once the buyer confirmed the job. "proof" is once the job is
   * finished and every step that costs something has a code, a separate key or the buyer's own check behind it.
   * VERNOT never moves money: Job.pay() tells the buyer's own payment system.
   *
   * `silence_hours`: a buyer who has not answered a result, or a finished job, for this long counts as having no
   * complaint. After that a no changes nothing. It can still dispute until it has paid.
   * `funds_first`: no worker step starts before the buyer has signed that its budget holds the job's total. That is the
   * buyer's word, not a guarantee.
   * `dispute_days`: how long in total one side's disputes can hold money for work the buyer had said yes to. Work it has
   * not said yes to stays held until both agree.
   * `by_step`: when the job stops half way (cancelled, or the finish time passed), each step the buyer had approved is owed.
   */
  pay?: { when: "confirmed" | "proof"; silence_hours?: number; funds_first?: true; dispute_days?: number; by_step?: true };
  /** People whose own yes is needed, beyond the agent's key. */
  people?: JobPersonRule[];
  /** The two companies' websites, when both agree that how this job ends counts in their public track records (jobTrack.ts). */
  track?: { buyer: string; worker: string };
  /** Extra private: what is written once both signed is locked with a key only the two companies can make (jobPrivate.ts). */
  private?: PrivateOffer;
}
/** What our own tools offer: 14 days without an answer count as a yes, disputes hold work the buyer said yes to for 14 days in all, and approved steps are owed when it stops half way. */
export const STANDARD_PAY = { when: "proof", silence_hours: 336, dispute_days: 14, by_step: true } as const satisfies JobTerms["pay"];
const hoursText = (h: number) => (h % 24 ? `${h} hours` : h === 24 ? "1 day" : `${h / 24} days`);
/** When the money is owed under these terms, in plain sentences for both companies. It also says what is not agreed. */
export function payRules(pay: JobTerms["pay"]): string[] {
  if (!pay) return ["The terms don't say when the money is owed."];
  return [
    pay.when === "proof" ? "Owed once the work is finished and each paid step has the proof it needs." : "Owed once the buyer confirms the work.",
    pay.silence_hours ? `If the buyer gives no answer for ${hoursText(pay.silence_hours)}, work handed in on time counts as approved.` : pay.when === "proof" ? "If the buyer never answers, work that needs its own check is not owed." : "If the buyer never answers, nothing is owed.",
    pay.dispute_days ? `A dispute can hold the money for ${hoursText(pay.dispute_days * 24)} in all once the work is approved, and with no time limit before that.` : "A dispute can hold the money with no time limit.",
    ...(pay.by_step ? ["If it stops half way, the steps the buyer approved are owed."] : pay.when === "proof" ? ["If it stops half way, nothing is owed until both agree on an amount."] : []),
    ...(pay.funds_first ? ["No work starts before the buyer signs that its budget holds the money."] : []),
  ];
}
/** Moves of a company a person can say yes to. */
export const APPROVABLE = ["offer", "accept", "change", "agree", "start", "confirm", "paid", "close", "agree_close"] as const;
export type ApprovableEvent = (typeof APPROVABLE)[number];
/** A person whose own signed yes one company must have for these moves. Both companies hold each other to it. */
export interface JobPersonRule { by: JobParty; key_id: string; name: string; for: ApprovableEvent[]; /** For "start": only these steps. Default all of that company's. */ steps?: string[] }
/** A person's yes, with the key that signed it, so it can be checked anywhere. Make it with approveMove(). */
export interface JobApproval { key: unknown; approval: HumanApproval }
/** What a person is asked to approve. `target` covers every other member, so a yes cannot be used for anything else. */
export interface ApprovalAsk {
  event: ApprovableEvent; action: string; agent: string; target: string;
  /** null for an offer, which has no id yet. */
  job: string | null;
  /** What exactly: the terms, the step with its arguments and amount, or the amount to pay. */
  what: Record<string, unknown>;
  /** The people the terms name for this move. Empty when your own rules asked. */
  needs: JobPersonRule[];
}
/** An approval once its signature holds. `name` is from the agreed terms; without it, `says` is only who the approval claims to be from. */
export interface Approved { key_id: string; action: string; agent: string; target: string; at: string; expires?: string; says?: string; method?: string }

/** Where the money of a job stands. `amount` is what the steps that worked cost, or what both agreed when they ended it early. */
export interface JobPay { status: "not_yet" | "okay" | "held" | "sent" | "received"; amount: number; why?: string; ref?: string; /** Sent, and by the record more was owed: how much in all. */ owed?: number; /** Okay to pay, and the buyer already signed that it paid this much on an offer to end it that no longer counted. */ stray?: number }

/** What a `subjob@1` step says about the smaller job it starts. */
export interface SubjobArgs {
  job: string; worker: string; max_total: number; currency?: string; finish_by: string; kinds: string[]; limits: JobLimit[];
}

export type JobStatus =
  | "offered" | "expired" | "declined" | "working" | "late" | "done" | "confirmed" | "closed" | "cancelled" | "disputed" | "forked";

export interface StepState {
  /** "to_check": it worked, and the other company still has to check it. */
  status: "waiting" | "started" | "to_check" | "ok" | "failed";
  tries: number;
  spent: number;
  args?: unknown;
  out?: unknown;
  proof?: StepProof;
  /** Who or what confirmed the last try, beyond the word of whoever did it. */
  confirmedBy?: ConfirmedBy[];
  /** Files the company that did the step named with it. They are its own word: a photo confirms nothing by itself. */
  files?: { label: string; sha256: string }[];
  /** It counts because the other company did not answer in the time both agreed on. */
  unanswered?: true;
  /** Why the other company said no. */
  refusedCheck?: string;
}
export type ConfirmedBy =
  | { what: "code" }
  | { what: "witness"; key_id: string; name: string; says: string; at: string }
  | { what: "other_company"; how?: string; at: string };
export interface JobState {
  id: string;
  status: JobStatus;
  terms: JobTerms;
  steps: Record<string, StepState>;
  /** Spent, plus what started steps may still spend. */
  reserved: number;
  /** The part of `reserved` from steps started after a cancel was signed but before it arrived. */
  reservedAfterCancel: number;
  /** An open offer that was taken up: how, and by whom, in their own words. The name the buyer had in mind is `meant`. */
  invited?: { by: "person" | "agent"; name?: string; meant?: string; code?: true };
  /** What the side that accepted says was checked then. */
  checks?: JobCheck[];
  /** Extra private: when the acceptance was signed. Entries after it are locked, so a reader without the companies' key does not have them all. */
  private_since?: string;
  /** Changed terms the worker has not answered. */
  change?: JobTerms;
  /** One side offers to end the job here for this amount. The other has not answered. */
  closing?: { by: JobParty; amount: number; reason?: string };
  /** Both agreed to end the job for this amount. */
  closed?: { amount: number };
  /** The buyer signed that its budget holds this much for the job. Its word, not a guarantee. */
  funded?: { amount: number; ref?: string };
  /** When the worker signed that the job is finished, by its own clock, and whether that is past the agreed time. */
  finished?: { at: string; late: boolean };
  /** The company whose key signed two different entries for one place in its chain. */
  forkedBy?: JobParty;
  /** Who has a dispute open. */
  disputes: JobParty[];
  /** While the buyer's dispute is open: work it never answered whose time ran out meanwhile, so that settling the dispute approves it. */
  settling?: { steps: string[]; amount: number };
  cancelledBy: JobParty[];
  /** Only when the terms say when to pay. */
  pay?: JobPay;
}

export const JOB_SKEW_MS = 30_000;
export const MAX_JOB_STEPS = 64;
/** Events one side may sign in one job. The last 100 are kept for ending it. */
export const MAX_JOB_EVENTS = 500;
export const SUBJOB_KIND = "subjob@1";
export const AGREEMENT_KIND = "agreement@1";
const MAX_VALUE_BYTES = 16_384;
const MAX_CONTENT_BYTES = 60_000;

const HEX64 = /^[0-9a-f]{64}$/;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const KIND_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*@[1-9]\d{0,3}$/;
const RULE_FIELD = /^\/(args|out)(\/.*)?$|^\/amount$/;
const RULE_KEYS: Record<string, string> = { max: "field,type,value", min: "field,type,value", eq: "field,type,value", in: "field,type,values" };

const te = new TextEncoder();
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).find((k) => !keys.includes(k));
const amountOk = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const timeOk = (x: unknown): x is string => typeof x === "string" && TS.test(x) && Number.isFinite(Date.parse(x));
const textOk = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max;
export const sha256Text = (s: string): string => bytesToHex(sha256(te.encode(s)));
export const valueOk = (x: unknown): boolean => { try { return te.encode(jcs(x)).length <= MAX_VALUE_BYTES; } catch { return false; } };

function rulesProblem(rules: unknown): string | null {
  if (!Array.isArray(rules) || rules.length > 32) return "bad rules";
  for (const r of rules) {
    if (!obj(r) || typeof r.type !== "string" || !Object.prototype.hasOwnProperty.call(RULE_KEYS, r.type)) return "a rule of a type this version does not know";
    // Exact members: an extra one could mean something to its writer that we would ignore.
    if (Object.keys(r).sort().join() !== RULE_KEYS[r.type]) return "a rule with missing or extra members";
    if (typeof r.field !== "string" || !RULE_FIELD.test(r.field)) return "a rule on something other than /args, /amount or /out";
    if (checkCaveat(r as Caveat, { action: "job:step", args: {} }) === "unknown") return "a rule that is not well formed";
  }
  return null;
}

const PROOF_KEYS = ["files", "code", "witness", "other_side"];
/** What a file of a step may be called in the terms. */
export const FILE_LABEL = /^[a-z0-9][a-z0-9_ -]{0,39}$/;
/** What to put in `proof.code`. Use a long random code: a short one could be guessed from its hash. */
export const codeHash = (code: string): string => sha256Text(`vernot-job-code:v1:${code}`);
/** 256 random bits: enough that no computer, quantum or not, finds it from its hash. */
export const newStepCode = (): string => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
export const fileProof = (label: string, bytes: Uint8Array): ProofFile => ({ label, sha256: bytesToHex(sha256(bytes)), size: bytes.length });

function needsProblem(p: unknown, parties: string[]): string | null {
  if (!obj(p) || !Object.keys(p).length || only(p, PROOF_KEYS)) return "bad proof";
  if (p.files !== undefined && (!Array.isArray(p.files) || !p.files.length || p.files.length > 16 || new Set(p.files).size !== p.files.length || !p.files.every((l) => typeof l === "string" && FILE_LABEL.test(l)))) return "bad proof files";
  if (p.code !== undefined && (typeof p.code !== "string" || !HEX64.test(p.code))) return "proof code must be a codeHash()";
  if (p.other_side !== undefined && p.other_side !== true) return "proof other_side must be true or left out";
  if (p.witness !== undefined) {
    if (!Array.isArray(p.witness) || !p.witness.length || p.witness.length > 3) return "a step has 1 to 3 witnesses";
    const seen = new Set<string>();
    for (const w of p.witness) {
      if (!obj(w) || only(w, ["key_id", "name"]) || typeof w.key_id !== "string" || !HEX64.test(w.key_id) || !textOk(w.name, 200) || seen.has(w.key_id)) return "bad witness";
      if (parties.includes(w.key_id)) return "a witness cannot be one of the two companies";
      seen.add(w.key_id);
    }
  }
  return null;
}
function proofShapeOk(p: unknown): p is StepProof {
  if (!obj(p) || only(p, ["files", "code", "witness"])) return false;
  if (p.files !== undefined && (!Array.isArray(p.files) || p.files.length > 32 || !p.files.every((f) => obj(f) && Object.keys(f).sort().join() === "label,sha256,size" && typeof f.label === "string" && FILE_LABEL.test(f.label) && typeof f.sha256 === "string" && HEX64.test(f.sha256) && amountOk(f.size)))) return false;
  if (p.code !== undefined && !textOk(p.code, 200)) return false;
  return p.witness === undefined || (Array.isArray(p.witness) && p.witness.length <= 3 && p.witness.every((w) => obj(w) && Object.keys(w).sort().join() === "key,statement"));
}

/** What a witness signed, once its signature holds. */
export interface Witnessed { key_id: string; job: string; start: string; step: string; says: string; ts: number }
/**
 * A witness signs what it saw of one step: a camera, a lock, an inspector. `start` comes from the step
 * that is running, so a statement cannot be used for another job, another step or a second try.
 */
export async function witnessStep(v: Vernot, to: string, s: { job: string; start: string; step: string; says: string }): Promise<WitnessProof> {
  if (!textOk(s.says, 1000)) throw new TypeError("witnessStep: says must be 1 to 1000 characters");
  return signStatement(v, to, { vernot_witness: 1, job: s.job, start: s.start, step: s.step, says: s.says });
}
/** A signed statement that travels with its key, so anyone can check it. */
export async function signStatement(v: Vernot, to: string, content: Record<string, unknown>): Promise<WitnessProof> {
  const now = (v.config.now ?? Date.now)();
  const statement = await v.sign({ id: `wit_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`, type: "document_verification", content: jcs(content), confidence: null, metadata: {}, timestamp: new Date(now).toISOString(), signature: "" }, to);
  return { key: keyRecordToJson({ ...publicRecord(v.config.identity), registered_at: "1970-01-01T00:00:00.000Z" }), statement };
}
/** Checks a statement's signature and gives what it says, or null. A key id is the hash of the key; `resolver` can still say the key was revoked. */
export async function readStatement(w: WitnessProof, resolver: KeyResolver, now: () => number): Promise<{ key_id: string; ts: number; body: Record<string, unknown> } | null> {
  try {
    const rec = keyRecordFromJson(w.key);
    if (bytesToHex(sha256(rec.public_key)) !== rec.key_id) return null;
    const own = { key_id: rec.key_id, public_key: rec.public_key, algorithm: rec.algorithm, agent_id: "", owner: "", registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null };
    const r = await verifyAny(w.statement, { resolve: async (id: string) => (id === rec.key_id ? (await resolver.resolve(id)) ?? own : null) }, now);
    if (!r || r.signer !== rec.key_id || r.msg.type !== "document_verification" || !TS.test(r.msg.timestamp)) return null;
    const b = JSON.parse(r.msg.content) as unknown;
    return obj(b) && jcs(b) === r.msg.content ? { key_id: rec.key_id, ts: Date.parse(r.msg.timestamp), body: b } : null;
  } catch { return null; }
}
/** What an approval must cover: the move, the exact earlier message it answers, and everything in it. */
export const approvalTarget = (event: ApprovableEvent, job: string | null, about: string | null, what: Record<string, unknown>): string => actionTarget(`job:${event}`, { job, about, ...what });
/** What a person sees and signs of an event. A payment reference is only known afterwards. */
export const approvedPart = (body: Record<string, unknown>, ev: ApprovableEvent): Record<string, unknown> =>
  Object.fromEntries((ev === "paid" ? ["amount"] : BODY[ev].filter((k) => k !== "approved" && k !== "invite")).filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
/** Signs a person's yes to one move, with the person's own key. */
export async function approveMove(person: VernotIdentity, ask: Pick<ApprovalAsk, "action" | "agent" | "target">, o: { name?: string; method?: string; ttlMs?: number; now?: () => number } = {}): Promise<JobApproval> {
  const approval = await signApproval(person, { agent: ask.agent, action: ask.action, target: ask.target, ...(o.name ? { principal: o.name } : {}), ...(o.method ? { method: o.method } : {}), ...(o.ttlMs ? { ttlMs: o.ttlMs } : {}), ...(o.now ? { now: o.now } : {}) });
  return { key: keyRecordToJson({ ...publicRecord(person), registered_at: "1970-01-01T00:00:00.000Z" }), approval };
}
/** Checks a yes on its own. Whether it fits the event is judged with the rest of the job's rules. */
export async function readApproval(x: unknown, resolver: KeyResolver, at: number, actionAt: number): Promise<Approved | null> {
  try {
    const { key, approval: a } = x as JobApproval, rec = keyRecordFromJson(key);
    // Grants under an approval would need keys this record does not carry.
    if (bytesToHex(sha256(rec.public_key)) !== rec.key_id || a.chain) return null;
    const own: KeyRecord = { key_id: rec.key_id, public_key: rec.public_key, algorithm: rec.algorithm, agent_id: "", owner: "", registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null };
    const r = await verifyApproval(a, { resolver: { resolve: async (id: string) => (id === rec.key_id ? (await resolver.resolve(id)) ?? own : null) }, approvers: [rec.key_id], at, actionAt });
    if (!r.ok || r.decision !== "approved") return null;
    return { key_id: rec.key_id, action: a.action, agent: a.agent, target: a.target, at: a.signed_at, ...(a.expires_at ? { expires: a.expires_at } : {}), ...(a.principal ? { says: a.principal } : {}), ...(a.method ? { method: a.method } : {}) };
  } catch { return null; }
}
/** Ending a job early settles what these settle, so whoever must approve one must approve it too. */
const COVERS: Partial<Record<JobEventKind, ApprovableEvent[]>> = { close: ["confirm", "change", "agree", "agree_close"], agree_close: ["agree", "confirm", "change", "close"] };
const needsPerson = (t: JobTerms, by: JobParty, event: JobEventKind, step?: unknown) =>
  (t.people ?? []).filter((p) => p.by === by && ((p.for as string[]).includes(event) || (COVERS[event] ?? []).some((x) => p.for.includes(x))) && (event !== "start" || !p.steps || p.steps.includes(step as string)));
/** Why the approvals on an event do not fit it, or null. */
function approvalProblem(t: JobTerms, e: { by: JobParty; event: JobEventKind; body: Record<string, unknown>; ts: number; signer?: string }, got: Approved[], job: string | null, about: string | null): string | null {
  const ev = e.event as ApprovableEvent;
  if (!APPROVABLE.includes(ev)) return null;
  const target = got.length ? approvalTarget(ev, job, about, approvedPart(e.body, ev)) : "";
  if (got.some((a) => a.agent !== (e.by === "worker" && isOpen(t) ? e.signer : t[e.by].key_id) || a.action !== `job:${ev}` || a.target !== target || Date.parse(a.at) > e.ts + JOB_SKEW_MS)) return "an approval is for something else";
  const lacks = needsPerson(t, e.by, ev, e.body.step).find((p) => !got.some((a) => a.key_id === p.key_id));
  return lacks ? `needs a yes from ${lacks.name}` : null;
}
/** Whoever used an open offer's invite, once the invite's signature holds. `name` and `by` are its own words. */
export interface Invited { invite: string; job: string; worker: string; name?: string; by: "person" | "agent" }
/** Signs with an open offer's invite that `worker` takes the job. Holding the link, and the code if there is one, is what it shows. */
export const signInvite = (invite: Vernot, buyer: string, i: Omit<Invited, "invite">): Promise<WitnessProof> => signStatement(invite, buyer, JSON.parse(JSON.stringify({ vernot_invite: 1, ...i })) as Record<string, unknown>);
async function readInvite(x: unknown, resolver: KeyResolver, now: () => number): Promise<Invited | null> {
  if (!obj(x) || Object.keys(x).sort().join() !== "key,statement") return null;
  const r = await readStatement(x as unknown as WitnessProof, resolver, now), b = r?.body;
  if (!r || !b || only(b, ["vernot_invite", "job", "worker", "name", "by"]) || b.vernot_invite !== 1 || ![b.job, b.worker].every((h) => typeof h === "string" && HEX64.test(h))) return null;
  if ((b.by !== "person" && b.by !== "agent") || (b.name !== undefined && !textOk(b.name, 200))) return null;
  return { invite: r.key_id, job: b.job as string, worker: b.worker as string, by: b.by, ...(b.name ? { name: b.name as string } : {}) };
}
/** Nobody has used this offer's invite yet. */
export const isOpen = (t: Pick<JobTerms, "worker">): boolean => t.worker.invite !== undefined && t.worker.invite === t.worker.key_id;
async function readWitness(w: WitnessProof, resolver: KeyResolver, now: () => number): Promise<Witnessed | null> {
  const r = await readStatement(w, resolver, now), b = r?.body;
  if (!r || !b || Object.keys(b).sort().join() !== "job,says,start,step,vernot_witness" || b.vernot_witness !== 1 || !textOk(b.says, 1000)) return null;
  if (![b.job, b.start, b.step].every((x) => typeof x === "string")) return null;
  return { key_id: r.key_id, job: b.job as string, start: b.start as string, step: b.step as string, says: b.says as string, ts: r.ts };
}
async function verifyAny(env: AnyEnvelope, resolver: KeyResolver, now: () => number, trustedTime?: string | number): Promise<{ msg: VernotJ; signer: string; to: string } | { reason: string } & { signer?: undefined; msg?: undefined } | null> {
  // Who it is addressed to is signed; JobLog checks that it is the job's other party.
  const to = isSignedJ(env) ? env.to : inspectWire(fromEnvelope(env)).recipientKeyId;
  if (to === null) return { reason: "no_recipient" };
  const vo = { mode: "archive" as const, resolver, recipientKeyIds: [to], now, ...(trustedTime !== undefined ? { trustedTime } : {}) };
  const r = isSignedJ(env) ? await verifySignedJ(env, vo) : await verifyVernot(fromEnvelope(env), vo);
  return r.verified ? { msg: r.msg, signer: r.keyId, to } : { reason: r.rejectReason ?? "not_verified" };
}

function limitsProblem(limits: unknown): string | null {
  if (!Array.isArray(limits) || limits.length > 64) return "bad limits";
  for (const l of limits) {
    if (!obj(l) || only(l, ["kind", "rules"]) || typeof l.kind !== "string" || !KIND_RE.test(l.kind)) return "bad limit";
    const p = rulesProblem(l.rules);
    if (p) return p;
  }
  return null;
}

/** Why these terms cannot be a job, or null. Unknown members are refused, never ignored. */
export function termsProblem(t: unknown): string | null {
  if (!obj(t)) return "terms are not an object";
  const x = only(t, ["title", "buyer", "worker", "max_total", "currency", "accept_by", "finish_by", "steps", "limits", "parent", "pay", "people", "track", "private"]);
  if (x) return `unknown member ${x}`;
  if (!textOk(t.title, 200)) return "bad title";
  for (const who of ["buyer", "worker"] as const) {
    const p = t[who];
    if (!obj(p) || only(p, who === "worker" ? ["key_id", "name", "invite", "code", "work_email"] : ["key_id", "name"]) || typeof p.key_id !== "string" || !HEX64.test(p.key_id) || (p.name !== undefined && !textOk(p.name, 200))) return `bad ${who}`;
  }
  if ((t.buyer as { key_id: string }).key_id === (t.worker as { key_id: string }).key_id) return "buyer and worker are the same key";
  const w = t.worker as Record<string, unknown>;
  if (w.invite !== undefined ? typeof w.invite !== "string" || !HEX64.test(w.invite) || (w.code !== undefined && w.code !== true) : w.code !== undefined) return "bad invite";
  if (w.work_email !== undefined && (typeof w.work_email !== "string" || !SITE.test(w.work_email))) return "bad work_email: a website like acme.com";
  // Nobody knows yet which key or website that will be.
  if (w.invite !== undefined && (t.track !== undefined || (Array.isArray(t.people) && t.people.some((p) => obj(p) && p.by === "worker")))) return "an open offer can't name the other company's people or website";
  if (!amountOk(t.max_total)) return "max_total must be a whole number, in the smallest unit (cents)";
  if (t.currency !== undefined && (typeof t.currency !== "string" || !/^[A-Z0-9]{3,12}$/.test(t.currency))) return "bad currency";
  if (t.max_total > 0 && t.currency === undefined) return "max_total needs a currency";
  if (!timeOk(t.accept_by) || !timeOk(t.finish_by)) return "bad accept_by or finish_by";
  if (Date.parse(t.finish_by) < Date.parse(t.accept_by)) return "finish_by is before accept_by";
  if (t.limits !== undefined) { const p = limitsProblem(t.limits); if (p) return p; }
  if (t.private !== undefined) { const p = privateOfferProblem(t.private); if (p) return p; }
  if (t.parent !== undefined && (!obj(t.parent) || only(t.parent, ["job", "step"]) || typeof t.parent.job !== "string" || !HEX64.test(t.parent.job) || typeof t.parent.step !== "string" || !ID.test(t.parent.step))) return "bad parent";
  if (t.pay !== undefined) {
    const p = t.pay;
    if (!obj(p) || only(p, ["when", "silence_hours", "funds_first", "dispute_days", "by_step"]) || (p.when !== "confirmed" && p.when !== "proof")) return "pay when must be confirmed or proof";
    if (p.silence_hours !== undefined && (!Number.isInteger(p.silence_hours) || (p.silence_hours as number) < 1 || (p.silence_hours as number) > 8760)) return "pay silence_hours is 1 to 8760 whole hours";
    if (p.dispute_days !== undefined && (!Number.isInteger(p.dispute_days) || (p.dispute_days as number) < 1 || (p.dispute_days as number) > 365)) return "pay dispute_days is 1 to 365 whole days";
    if (p.by_step !== undefined && (p.by_step !== true || p.when !== "proof")) return "pay by_step must be true, on a job that pays on proof";
    if (p.funds_first !== undefined && (p.funds_first !== true || !t.max_total)) return "pay funds_first must be true, on a job with a total";
  }
  if (t.people !== undefined) {
    if (!Array.isArray(t.people) || !t.people.length || t.people.length > 16) return "people must be a list of 1 to 16";
    for (const p of t.people) {
      if (!obj(p) || only(p, ["by", "key_id", "name", "for", "steps"]) || (p.by !== "buyer" && p.by !== "worker") || typeof p.key_id !== "string" || !HEX64.test(p.key_id) || !textOk(p.name, 200)) return "bad person";
      if ([(t.buyer as { key_id: string }).key_id, (t.worker as { key_id: string }).key_id].includes(p.key_id)) return "a person needs a key of their own, not the agent's";
      const may = p.by === "buyer" ? ["offer", "change", "start", "confirm", "paid", "close"] : ["accept", "agree", "start", "agree_close"];
      if (!Array.isArray(p.for) || !p.for.length || !p.for.every((x) => may.includes(x as string))) return `a person on the ${p.by}'s side can approve ${may.join(", ")}`;
      if (p.steps !== undefined && (!p.for.includes("start") || !Array.isArray(p.steps) || !p.steps.length || !p.steps.every((x) => Array.isArray(t.steps) && t.steps.some((s) => obj(s) && s.id === x && s.by === p.by)))) return "a person's steps must name steps of their own company";
    }
  }
  if (t.track !== undefined) {
    const k = t.track;
    if (!obj(k) || Object.keys(k).sort().join() !== "buyer,worker" || [k.buyer, k.worker].some((d) => typeof d !== "string" || normalizeOwnerDomain(d) !== d)) return "track needs both companies' websites, like acme.com";
    if (k.buyer === k.worker) return "track needs two different companies";
  }
  if (!Array.isArray(t.steps) || t.steps.length < 1 || t.steps.length > MAX_JOB_STEPS) return `a job has 1 to ${MAX_JOB_STEPS} steps`;
  const ids = new Set<string>();
  for (const s of t.steps) {
    if (!obj(s)) return "bad step";
    const at = `step ${String(s.id)}: `;
    const u = only(s, ["id", "kind", "by", "title", "after", "input", "rules", "max_amount", "optional", "proof", "kinds"]);
    if (u) return `${at}unknown member ${u}`;
    if (typeof s.id !== "string" || !ID.test(s.id)) return `${at}bad id`;
    if (ids.has(s.id)) return `${at}used twice`;
    if (typeof s.kind !== "string" || !KIND_RE.test(s.kind)) return `${at}kind must look like delivery.pickup@1`;
    if (s.by !== "buyer" && s.by !== "worker") return `${at}by must be buyer or worker`;
    if (s.title !== undefined && !textOk(s.title, 200)) return `${at}bad title`;
    if (s.after !== undefined && (!Array.isArray(s.after) || !s.after.every((a) => typeof a === "string" && ids.has(a)))) return `${at}after must name earlier steps`;
    if (s.input !== undefined && !valueOk(s.input)) return `${at}input is too big or not JSON`;
    if (s.rules !== undefined) { const p = rulesProblem(s.rules); if (p) return at + p; }
    if (s.max_amount !== undefined && (!amountOk(s.max_amount) || s.by !== "worker")) return `${at}max_amount must be a whole number, on a worker step`;
    if (s.optional !== undefined && typeof s.optional !== "boolean") return `${at}bad optional`;
    if (s.proof !== undefined) {
      if (s.kind === SUBJOB_KIND || s.kind === AGREEMENT_KIND) return `${at}proof is for steps that do something themselves`;
      const p = needsProblem(s.proof, [(t.buyer as { key_id: string }).key_id, (t.worker as { key_id: string }).key_id]);
      if (p) return at + p;
    }
    if (obj(t.pay) && t.pay.when === "proof" && s.max_amount) {
      const n = s.proof as ProofNeeds | undefined;
      if (!n?.code && !n?.witness && !n?.other_side) return `${at}to pay on proof it needs a code, a witness or other_side: a file alone is the worker's own word`;
    }
    if (s.kind === SUBJOB_KIND) {
      if (s.by !== "worker") return `${at}only the worker can hand part of a job on`;
      if (!Array.isArray(s.kinds) || !s.kinds.length || !s.kinds.every((k) => typeof k === "string" && KIND_RE.test(k))) return `${at}kinds must list what the smaller job may do`;
    } else if (s.kinds !== undefined) return `${at}kinds is for ${SUBJOB_KIND}`;
    if (s.kind === AGREEMENT_KIND && (!obj(s.input) || Object.keys(s.input).join() !== "text" || typeof s.input.text !== "string" || !s.input.text)) return `${at}an agreement needs input { text }`;
    ids.add(s.id);
  }
  return null;
}

/** Every kind of step the terms allow, counting what a smaller job under them may use. */
export const kindsOf = (t: JobTerms): string[] => [...new Set(t.steps.flatMap((s) => [s.kind, ...(s.kinds ?? [])]))].sort();

/** Why a smaller job would go outside the step that starts it, or null. */
export function subjobProblem(parent: JobTerms, step: JobStep, a: unknown): string | null {
  if (!obj(a) || only(a, ["job", "worker", "max_total", "currency", "finish_by", "kinds", "limits"])) return "bad subjob";
  if (typeof a.job !== "string" || !HEX64.test(a.job) || typeof a.worker !== "string" || !HEX64.test(a.worker)) return "bad subjob";
  if (!amountOk(a.max_total) || !timeOk(a.finish_by) || !Array.isArray(a.kinds) || limitsProblem(a.limits)) return "bad subjob";
  if (a.max_total > (step.max_amount ?? 0)) return "the smaller job may spend more than its step";
  if (a.max_total > 0 && a.currency !== parent.currency) return "the smaller job uses another currency";
  if (Date.parse(a.finish_by) > Date.parse(parent.finish_by)) return "the smaller job ends after the larger one";
  const extra = a.kinds.find((k) => !step.kinds!.includes(k as string));
  if (extra !== undefined) return `the smaller job uses ${String(extra)}, which its step does not allow`;
  const has = new Set((a.limits as JobLimit[]).map((l) => jcs(l)));
  if ((parent.limits ?? []).some((l) => !has.has(jcs(l)))) return "the smaller job drops a limit of the larger one";
  return null;
}

export interface JobEvent {
  hash: string;
  by: JobParty;
  n: number;
  prev: string | null;
  seen: string | null;
  event: JobEventKind;
  body: Record<string, unknown>;
  ts: number;
  msg: VernotJ;
  envelope: AnyEnvelope;
  /** A result's witness statements, their signatures checked. */
  witnessed: Witnessed[];
  /** The people who said yes to this event, their signatures checked. */
  approvals: Approved[];
  /** Set on the first entry of whoever used an open offer's invite. */
  invited?: Invited;
}

const BODY: Record<JobEventKind, string[]> = {
  offer: ["terms", "approved"], accept: ["approved", "invite", "checks", "private"], decline: ["reason", "invite"], start: ["step", "args", "amount", "approved"], result: ["start", "ok", "spent", "out", "proof", "reason"],
  check: ["start", "ok", "how", "reason"], change: ["terms", "approved"], agree: ["approved"], refuse_change: ["reason"], done: [], confirm: ["approved"], paid: ["amount", "ref", "approved"], received: [], cancel: ["reason"], dispute: ["reason"], settle: [], note: ["text", "invite"],
  close: ["amount", "reason", "approved"], agree_close: ["approved"], refuse_close: ["reason"], funded: ["amount", "ref"],
};
/** The message type each event travels as (spec 5.1). */
export const JOB_MESSAGE_TYPE: Record<JobEventKind, string> = {
  offer: "deal_proposal", change: "deal_counter", accept: "deal_accept", agree: "deal_accept", decline: "deal_reject", refuse_change: "deal_reject",
  start: "task_update", result: "task_result", check: "task_update", done: "task_result", confirm: "task_update", paid: "task_update", received: "task_update", cancel: "task_update", dispute: "task_update", settle: "task_update", note: "agent_message",
  close: "deal_counter", agree_close: "deal_accept", refuse_close: "deal_reject", funded: "task_update",
};
/** Events that are signed acceptances (spec 12.12) of an exact earlier message. */
export const ANSWERS: Partial<Record<JobEventKind, "accepted" | "rejected">> = {
  accept: "accepted", decline: "rejected", agree: "accepted", refuse_change: "rejected", confirm: "accepted", agree_close: "accepted", refuse_close: "rejected",
};

interface Start { hash: string; step: string; by: JobParty; args: unknown; amount: number; ts: number; /** The rules in force when it started. */ rules: Caveat[]; needs?: ProofNeeds; result?: { hash: string; ok: boolean; spent: number; out?: unknown; proof?: StepProof; witnessed: Witnessed[]; ts: number }; check?: { ok: boolean; how?: string; reason?: string; ts: number } }
interface Fold {
  terms: JobTerms; offer: JobEvent; accepted: boolean; declined: boolean; starts: Start[];
  change: JobEvent | null; done: JobEvent | null; confirmed: boolean; paid?: { amount: number; ref?: string }; /** By the times the mailbox gave, it was not yet okay to pay this. */ short?: true; received: boolean; cancelled: Set<JobParty>; cancelTs: number; lastTs: number;
  /** Who has a dispute open, and the place in its chain where it opened it. */
  disputes: Map<JobParty, number>;
  /** Every time a side had a dispute open. */
  pauses: { by: JobParty; from: JobEvent; to?: JobEvent }[];
  /** Every time the buyer had an offer to end it open. */
  asks: { from: JobEvent; to?: JobEvent }[];
  /** The place of the worker's newest entry the buyer had seen when it cancelled. */
  cancelSaw: number; cancel?: JobEvent;
  /** What the buyer says it paid on an offer to end it that the worker had taken back. It doesn't settle the job. */
  stray: number;
  /** The buyer's yes to an offer that the worker had taken back by going on, by the entries that did so. It ends nothing. */
  crossed: Map<string, JobEvent>;
  /** The buyer's own yes that disputes count from. */
  yes: JobEvent | null;
  /** The worker refused a change asked for when everything was approved. */
  saidNo?: true;
  /** Every offer to end it, open or not, and each entry's place: an answer is to the offer its author had seen. */
  ends: JobEvent[]; places: Map<string, number>;
  invited?: JobState["invited"];
  checks?: JobCheck[];
  close: JobEvent | null; closed: { amount: number } | null; funded: { amount: number; ref?: string } | null;
  /** When entries arrived, by hash. Only for what we show and pay. */
  arrived?: ReadonlyMap<string, number>;
  /** The mailbox's times alone, for the few rules that ask what came first. Both sides have the same ones. Where neither entry went through a mailbox, those rules go by what is signed. */
  order: ReadonlyMap<string, number>;
}

/**
 * What a try takes from the job's total. When the terms say how the buyer pays, only a step that worked is owed, so a
 * failed try gives its amount back. Without that, amounts may be real spending, and spent money stays counted.
 */
const costOf = (f: Fold, s: Start) => (!s.result ? s.amount : f.terms.pay && stood(s) === "failed" ? 0 : s.result.spent);
const reservedOf = (f: Fold) => f.starts.reduce((n, s) => n + costOf(f, s), 0);
const stood = (s: Start): StepState["status"] => (!s.result ? "started" : !s.result.ok ? "failed" : !s.needs?.other_side || s.check?.ok ? "ok" : s.check ? "failed" : "to_check");
/** The time an entry counts from when silence is measured: its signer's clock can be set back, its arrival can't. */
const heard = (f: Fold, e: { hash: string; ts: number }) => Math.max(e.ts, f.arrived?.get(e.hash) ?? 0);
const heardAt = heard, signedAt = (_: Fold, e: { ts: number }) => e.ts, cloudAt = (f: Fold, e: { hash: string; ts: number }) => Math.max(e.ts, f.order.get(e.hash) ?? 0);
/** Whether the mailbox had `a` first, or null where neither went through it. One that never did came after one that did. */
const cameBefore = (arrived: Fold["order"], a: { hash: string }, b: { hash: string }): boolean | null => { const x = arrived.get(a.hash), y = arrived.get(b.hash); return x === undefined && y === undefined ? null : (x ?? Infinity) <= (y ?? Infinity); };
/** A no to work handed in on time that its 14 days of silence had already approved. A dispute is what is left then. */
function tooLate(f: Fold, s: Start, no: JobEvent): boolean {
  if (!s.result || stood(s) !== "to_check") return false;
  const by = cameBefore(f.order, s.result, no) === null ? signedAt : cloudAt;
  return by(f, s.result) <= Date.parse(f.terms.finish_by) && by(f, no) >= lapse(f, s, by);
}
/** A result the buyer left unanswered for as long as both agreed on. A dispute or an offer to end it is an answer. */
const silent = (f: Fold, s: Start, at: number) => stood(s) === "to_check" && at >= lapse(f, s);
/** When the buyer's silence about a result became a yes, or Infinity. What it says after that doesn't take the yes back. `settled`: as if its open dispute ended then. */
function lapse(f: Fold, s: Start, heard = heardAt, settled = Infinity): number {
  const hours = f.terms.pay?.silence_hours;
  if (!hours || !s.result?.ok || s.by !== "worker" || !counts(f, s)) return Infinity;
  // Until its yes to end it came in, the buyer took the job for ended.
  const yes = f.crossed.get(s.hash);
  const wait = hours * 3_600_000, came = heard(f, s.result);
  let t = came + wait;
  if (yes && heard(f, yes) < t) t = Math.max(came, heard(f, yes)) + wait;
  const open = [...f.pauses.filter((p) => p.by === "buyer").map((p) => ({ ...p, end: settled })), ...f.asks.map((p) => ({ ...p, end: Infinity }))].map((p) => [heard(f, p.from), p.to ? heard(f, p.to) : p.end]).sort((a, b) => a[0] - b[0]);
  for (const [from, to] of open) if (from < t && t < to) t = to;
  return t;
}
/** Silence is no yes to a step that started after the buyer cancelled. What the buyer says it had seen is only its word, so the mailbox's order counts too. */
const counts = (f: Fold, s: Start) => (f.places.get(s.hash) ?? 0) <= f.cancelSaw || cameBefore(f.order, s, f.cancel!) === true;
const okSteps = (f: Fold, at: number) => new Set(f.starts.filter((s) => stood(s) === "ok" || silent(f, s, at)).map((s) => s.step));

/** The proof a good result still lacks, or null. `witnessed` is null before the event is signed; add() then judges it in full. */
function proofProblem(s: Start, job: string, proof: StepProof | undefined, witnessed: Witnessed[] | null, ts: number): string | null {
  const need = s.needs;
  if (!need) return null;
  const label = need.files?.find((l) => !proof?.files?.some((f) => f.label === l));
  if (label) return `file ${label}`;
  if (need.code && (!proof?.code || codeHash(proof.code) !== need.code)) return "the code from the place";
  const w = witnessed && need.witness?.find((x) => !witnessed.some((y) => y.key_id === x.key_id && y.job === job && y.start === s.hash && y.step === s.step && y.ts >= s.ts - JOB_SKEW_MS && y.ts <= ts + JOB_SKEW_MS));
  return w ? `witness ${w.name}` : null;
}
function confirmedBy(s: Start): ConfirmedBy[] {
  if (!s.result?.ok) return [];
  return [
    // Only what the terms asked for counts: anything else is just the worker's word.
    ...(s.needs?.code ? [{ what: "code" as const }] : []),
    ...(s.needs?.witness ?? []).map((w) => { const x = s.result!.witnessed.find((y) => y.key_id === w.key_id && y.start === s.hash)!; return { what: "witness" as const, key_id: w.key_id, name: w.name, says: x.says, at: new Date(x.ts).toISOString() }; }),
    ...(s.check?.ok ? [{ what: "other_company" as const, ...(s.check.how ? { how: s.check.how } : {}), at: new Date(s.check.ts).toISOString() }] : []),
  ];
}

/** A step that did not work costs the buyer nothing, whatever it used up. */
const owedOf = (f: Fold, at: number) => f.starts.reduce((n, s) => n + (stood(s) === "ok" || silent(f, s, at) ? s.result!.spent : 0), 0);
/** Everything owed so far has the buyer's own yes behind it, not only a proof or its silence. */
const saidYes = (f: Fold): boolean => !!f.yes && (!!f.closed || f.confirmed || f.starts.every((s) => stood(s) !== "ok" || !s.result!.spent || !!s.check?.ok));
/** A new yes, unless an older one already covers everything owed: its disputes count from that one. */
const sayYes = (f: Fold, e: JobEvent): void => { if (!saidYes(f)) f.yes = e; };
/** When the buyer approved what is owed, by its own word or its silence, or null while some of it has only a proof. The oldest counts. */
function yesAt(f: Fold, at: number): number | null {
  if (!f.closed && !f.confirmed && f.starts.some((s) => stood(s) === "ok" && s.result!.spent && !s.check?.ok)) return null;
  const by = Date.parse(f.terms.finish_by), still = f.starts.filter((s) => s.result?.ok && (stood(s) === "to_check" || s.check?.ok) && heard(f, s.result) <= by).map((s) => lapse(f, s)).filter((t) => t <= at);
  const all = [...(f.yes ? [heard(f, f.yes)] : []), ...still];
  return all.length ? Math.min(...all) : null;
}
/** When the open disputes stop holding what the buyer had approved: those of one side count together, from that yes on. Null: never. */
function pauseEnds(f: Fold, at: number): number | null {
  const days = f.terms.pay?.dispute_days, open = f.pauses.filter((p) => !p.to), yes = yesAt(f, at);
  if (!days || !open.length || yes === null) return null;
  const from = (p: Fold["pauses"][number]) => Math.max(yes, heard(f, p.from));
  return Math.max(...open.map((o) => from(o) + days * 86_400_000 - f.pauses.reduce((n, p) => n + (p.to && p.by === o.by ? Math.max(0, heard(f, p.to) - from(p)) : 0), 0)));
}
/** An open dispute still holds the money. */
function holds(f: Fold, at: number): boolean { const ends = f.disputes.size ? pauseEnds(f, at) : -Infinity; return ends === null || at < ends; }
function payOf(f: Fold, at: number): JobPay | undefined {
  const p = payFor(f, at), stray = `the buyer also signed that it paid ${f.stray} on an offer to end it that was no longer open`;
  return p && f.stray ? { ...p, why: p.why ? `${p.why}, and ${stray}` : stray, ...(p.status === "okay" ? { stray: f.stray } : {}) } : p;
}
function payFor(f: Fold, at: number): JobPay | undefined {
  const terms = f.terms.pay;
  if (!terms) return undefined;
  const amount = f.paid?.amount ?? f.closed?.amount ?? owedOf(f, at);
  if (f.paid || f.received) {
    const due = f.paid && !f.closed && !f.confirmed && (f.cancelled.size || at >= Date.parse(f.terms.finish_by)) ? stoppedPay(f, at) : null;
    const missed = f.paid && !f.closed && f.starts.some((s) => s.by === "worker" && stood(s) === "to_check" && !counts(f, s));
    // What would be okay to pay had it not paid: work that came too late is not owed, whatever it cost.
    const rest = f.paid && f.short ? payFor({ ...f, paid: undefined, received: false }, at) : undefined;
    return { status: f.received ? "received" : "sent", amount, ...f.paid, ...(missed ? { why: "the worker also handed in work that the buyer had not seen when it cancelled, and never answered" } : {}), ...(due?.status === "okay" && due.amount > f.paid!.amount ? { owed: due.amount, why: "the buyer paid for the steps it had approved, and more was owed: its silence counts for the rest" } : !missed && rest?.status === "okay" && rest.amount > f.paid!.amount ? { owed: rest.amount, why: "the buyer paid by answers of its own that reached the mailbox late, so more than this may be owed" } : {}) };
  }
  if (holds(f, at)) return { status: "held", amount, why: "a dispute is open" };
  const p = dueOf(f, terms, amount, at);
  if (p.status !== "okay") return f.close?.by === "buyer" ? { ...p, status: "held", why: "the buyer offered to end it for another amount" } : p;
  return f.disputes.size ? { ...p, why: `it was approved, and a dispute has held it for the ${terms.dispute_days} days both agreed on` } : p;
}
/** What is owed when nobody objects. */
function dueOf(f: Fold, terms: NonNullable<JobTerms["pay"]>, amount: number, at: number): JobPay {
  if (f.closed) return { status: "okay", amount, why: "both agreed to end it for this amount" };
  if (f.declined || f.cancelled.size) return (!f.declined && stoppedPay(f, at)) || { status: "held", amount, why: f.declined ? "the offer was declined" : "the job was cancelled" };
  // Not "do not pay": a robot that was offline may have finished in time and still has to say so.
  // With every step done and checked there is nothing left to say, so nobody has to wait for the word "finished".
  const all = terms.when === "proof" && !f.change && f.starts.every((s) => s.result) && ((ok) => f.terms.steps.every((s) => ok.has(s.id)))(okSteps(f, at));
  const over = at >= Date.parse(f.terms.finish_by), part = over && !f.confirmed ? stoppedPay(f, at) : null;
  if (!f.done && !all) return part ?? (over ? { status: "held", amount, why: "the finish time passed and the job is not finished" } : { status: "not_yet", amount, why: "the job is not finished" });
  const ok = okSteps(f, at), no = f.terms.steps.find((s) => !s.optional && !ok.has(s.id));
  if (no && !f.confirmed) return part ?? (f.starts.some((s) => s.step === no.id && stood(s) === "to_check") ? { status: "not_yet", amount, why: `the buyer has not answered step ${no.id} yet` } : { status: "held", amount, why: `the buyer said no to step ${no.id}` });
  if (f.confirmed) return { status: "okay", amount };
  // Late work may be worth nothing to the buyer any more, so its silence is no yes: it has to say so.
  // Where only its silence would pay, the time the work arrived counts too: the worker's own clock can be set back.
  const by = Date.parse(f.terms.finish_by), late = f.starts.find((s) => s.by === "worker" && s.result?.ok && !s.check?.ok && (stood(s) === "to_check" ? heard(f, s.result) : s.result.ts) > by);
  if (late) return part ?? { status: "held", amount, why: `step ${late.step} came after the agreed time and the buyer has not said yes to it` };
  if (terms.when === "proof") return { status: "okay", amount };
  if (!f.done) return { status: "okay", amount };
  if (heard(f, f.done) > by) return part ?? { status: "held", amount, why: "the job was finished after the agreed time and the buyer has not confirmed it" };
  if (terms.silence_hours && at >= heard(f, f.done) + terms.silence_hours * 3_600_000) return { status: "okay", amount, why: `the buyer did not answer for ${terms.silence_hours} hours` };
  return { status: "not_yet", amount, why: "the buyer has not confirmed the job" };
}

/** When a job that stopped half way stopped, and how long a step that was running then is waited for. */
const stopAt = (f: Fold) => Math.min(f.cancelled.size ? f.cancelTs : Infinity, Date.parse(f.terms.finish_by));
const RUNNING_MS = (f: Fold) => (f.terms.pay?.silence_hours ?? STANDARD_PAY.silence_hours) * 3_600_000;
/** What the buyer had approved of a job that stopped, by what is signed alone. */
const approvedOf = (f: Fold, at: number) => (!f.terms.pay?.by_step || f.closed || f.confirmed || at < stopAt(f) ? 0 : f.starts.reduce((n, s) => n + (s.by === "worker" && s.result?.ok && stood(s) === "ok" && (s.check?.ok || s.result.ts <= Date.parse(f.terms.finish_by)) ? s.result.spent : 0), 0));
/** A job that stopped half way, under terms that pay by step: what the buyer had approved is owed, and work it still has to answer comes first. */
function stoppedPay(f: Fold, at: number): JobPay | null {
  if (!f.terms.pay?.by_step) return null;
  const by = Date.parse(f.terms.finish_by), mine = f.starts.filter((s) => s.by === "worker" && s.result?.ok && s.result.spent);
  // Late work counts only with the buyer's own yes, also when it waits for an answer.
  const due = mine.filter((s) => s.check?.ok || (s.result!.ts <= by && (stood(s) === "ok" || (stood(s) === "to_check" && counts(f, s))))), amount = due.reduce((n, s) => n + (stood(s) === "ok" || (silent(f, s, at) && heard(f, s.result!) <= by) ? s.result!.spent : 0), 0);
  const open = due.find((s) => stood(s) === "to_check" && !silent(f, s, at));
  // Paying ends the job, so a step the buyer saw start is waited for, but no longer than for an answer.
  const running = f.starts.find((s) => s.by === "worker" && !s.result && s.amount && counts(f, s) && at < stopAt(f) + RUNNING_MS(f));
  if (running) return { status: "not_yet", amount, why: `step ${running.step} was started, and the worker has not said yet how it ended` };
  if (open && f.terms.pay.silence_hours && !f.disputes.has("buyer")) return { status: "not_yet", amount, why: `the buyer has not answered step ${open.step} yet` };
  return amount ? { status: "okay", amount, why: `it stopped before it was finished, and ${amount === f.starts.reduce((n, s) => n + (stood(s) === "ok" && s.check?.ok ? s.result!.spent : 0), 0) ? "the buyer had approved this much" : "this much was done as agreed"}` } : null;
}

/** Every step is done with its proof and money is owed for it, by what is signed alone. The word "finished" adds nothing then, so the buyer can't take the work back before it. */
function allOwed(f: Fold): boolean {
  const ok = okSteps(f, -Infinity);
  return f.accepted && f.terms.pay?.when === "proof" && !f.closed && !f.cancelled.size && f.starts.every((s) => s.result) && f.terms.steps.every((s) => ok.has(s.id)) && owedOf(f, -Infinity) > 0;
}

/** Terms a change may bring: same parties, nothing already started altered, room for what is spent. */
function changeProblem(f: Fold, t: JobTerms): string | null {
  const o = f.terms;
  if (t.buyer.key_id !== o.buyer.key_id || t.worker.key_id !== o.worker.key_id) return "a change cannot swap a company";
  if (jcs(t.track ?? null) !== jcs(o.track ?? null) || jcs(t.pay ?? null) !== jcs(o.pay ?? null)) return "a change cannot alter track or pay";
  if (jcs(t.private ?? null) !== jcs(o.private ?? null)) return "a change cannot alter what keeps it private";
  if (jcs(t.people ?? null) !== jcs(o.people ?? null)) return "a change cannot alter who has to approve";
  if (t.currency !== o.currency || jcs(t.parent ?? null) !== jcs(o.parent ?? null)) return "a change cannot alter the currency or the larger job";
  if (t.max_total < reservedOf(f)) return "the new total is below what is already spent";
  for (const id of new Set(f.starts.map((s) => s.step))) {
    const a = o.steps.find((s) => s.id === id), b = t.steps.find((s) => s.id === id);
    if (!b || jcs(a) !== jcs(b)) return `step ${id} has already started and cannot change`;
  }
  return null;
}

const rulesFor = (t: JobTerms, s: JobStep) => [...(s.rules ?? []), ...(t.limits ?? []).filter((l) => l.kind === s.kind).flatMap((l) => l.rules)];
const broken = (rules: Caveat[], out: boolean, doc: unknown) =>
  rules.find((r) => /^\/out/.test((r as { field: string }).field) === out && checkCaveat(r, { action: "job:step", args: doc }) !== "ok");
const ruleText = (r: Caveat) => { const c = r as { type: string; field: string; value?: unknown; values?: unknown }; return `${c.field} breaks ${c.type} ${JSON.stringify(c.value ?? c.values)}`; };

function outProblem(s: Start, out: unknown): string | null {
  const r = broken(s.rules, true, { args: s.args, amount: s.amount, out });
  return r ? ruleText(r) : null;
}

/** Whether `e` may follow what its author had seen. Uses only signed facts, so both sides agree. */
function check(f: Fold, e: Pick<JobEvent, "by" | "event" | "body" | "ts" | "n"> & { signer?: string; witnessed?: Witnessed[]; approvals?: Approved[] }): string | null {
  if (e.ts < f.lastTs - JOB_SKEW_MS) return "time_goes_back";
  if (e.n >= MAX_JOB_EVENTS - (["start", "note", "dispute", "change"].includes(e.event) ? 100 : 0)) return "too_many_events";
  const bad = moveProblem(f, e);
  // Without `approvals` the event is still being made: the people are asked once everything else fits.
  return bad ?? (e.approvals ? approvalProblem(f.terms, e, e.approvals, f.offer.hash, targetOf(e.event, f)?.hash ?? null) : null);
}
function moveProblem(f: Fold, e: Pick<JobEvent, "by" | "event" | "body" | "ts" | "n"> & { witnessed?: Witnessed[] }): string | null {
  const b = e.body, cancelled = f.cancelled.size > 0;
  const role = (r: JobParty) => (e.by === r ? null : `only the ${r} can do this`);
  const live = () => (!f.accepted ? "not_accepted" : f.closed ? "closed" : cancelled ? "cancelled" : f.done ? "already_done" : null);
  switch (e.event) {
    case "offer": return "a job has one offer";
    case "accept": case "decline":
      if (f.accepted || f.declined) return "already_answered";
      if (cancelled) return "cancelled";
      if (e.event === "accept" && f.terms.worker.work_email && !(b.checks as JobCheck[] | undefined)?.some((c) => c.what === "work_email" && c.of === "worker" && c.value === f.terms.worker.work_email)) return role("worker") ?? `needs a work email at ${f.terms.worker.work_email}`;
      // Without its half of the key the rest would go on under the link alone, and nobody would have said so.
      if (e.event === "accept" && !f.terms.private !== !b.private) return role("worker") ?? (b.private ? "this offer is not Extra private" : "this offer is Extra private, and the yes to it has no key. Update the package");
      return role("worker") ?? (e.event === "accept" && e.ts > Date.parse(f.terms.accept_by) ? "offer_expired" : null);
    case "start": {
      const bad = live();
      if (bad) return bad;
      const s = f.terms.steps.find((x) => x.id === b.step);
      if (!s) return "unknown_step";
      if (s.by !== e.by) return `this step belongs to the ${s.by}`;
      if (e.by === "buyer" && f.change) return "change_waiting";
      if (e.by === "buyer" && f.close?.by === "buyer") return "close_waiting";
      if (e.by === "worker" && f.terms.pay?.funds_first && (f.funded?.amount ?? 0) < f.terms.max_total) return "the buyer has not said its budget holds the total";
      if (e.ts >= Date.parse(f.terms.finish_by)) return "too_late";
      if (okSteps(f, e.ts).has(s.id)) return "step_already_ok";
      if (f.starts.some((x) => x.step === s.id && !x.result)) return "step_already_started";
      if (f.starts.some((x) => x.step === s.id && stood(x) === "to_check")) return "the other company has not checked this step yet";
      const ok = okSteps(f, e.ts), need = (s.after ?? []).find((a) => !ok.has(a));
      if (need) return `step ${need} comes first`;
      if ((b.amount as number) > (s.max_amount ?? 0)) return "over_step_limit";
      if (reservedOf(f) + (b.amount as number) > f.terms.max_total) return "over_job_limit";
      if (s.kind === AGREEMENT_KIND && jcs(b.args) !== jcs({ text_sha256: sha256Text((s.input as { text: string }).text) })) return "a different text was agreed";
      if (s.kind === SUBJOB_KIND) {
        const p = subjobProblem(f.terms, s, b.args);
        if (p) return p;
        if ((b.args as SubjobArgs).max_total !== b.amount) return "the smaller job must be counted in full";
      }
      const r = broken(rulesFor(f.terms, s), false, { args: b.args, amount: b.amount });
      return r ? `rule: ${ruleText(r)}` : null;
    }
    case "result": {
      const s = f.starts.find((x) => x.hash === b.start);
      if (!s || s.by !== e.by) return "no such start";
      if (s.result) return "already has a result";
      if ((b.spent as number) > s.amount) return "spent more than the step reserved";
      const p = b.ok ? outProblem(s, b.out) : null;
      if (p) return `rule: ${p}`;
      const lacks = b.ok ? proofProblem(s, f.offer.hash, b.proof as StepProof | undefined, e.witnessed ?? null, e.ts) : null;
      return lacks ? `missing_proof: ${lacks}` : null;
    }
    case "check": {
      const s = f.starts.find((x) => x.hash === b.start);
      if (!s || !s.result) return "no such result";
      if (s.by === e.by) return "nobody checks their own step";
      if (f.paid || f.received || f.closed) return f.closed ? "closed" : "already_paid";
      return !s.needs?.other_side || !s.result.ok ? "nothing to check" : s.check ? "already checked" : null;
    }
    // Work added once the money went could be neither checked nor paid here. More work is a new agreement.
    // Once all of it is approved a waiting change holds back money that is owed, so after one no the buyer can't ask again.
    case "change": return role("buyer") ?? live() ?? (f.paid || f.received ? "already_paid" : f.saidNo && allOwed(f) ? "already_owed" : f.change ? "change_waiting" : f.close?.by === "buyer" ? "close_waiting" : changeProblem(f, b.terms as JobTerms));
    case "agree": return role("worker") ?? live() ?? (f.change && (f.paid || f.received) ? "already_paid" : f.change ? changeProblem(f, f.change.body.terms as JobTerms) : "no change to answer");
    case "refuse_change": return role("worker") ?? (f.change ? null : "no change to answer");
    case "done": {
      const bad = role("worker") ?? live();
      if (bad) return bad;
      if (f.change) return "change_waiting";
      if (f.starts.some((s) => !s.result)) return "a step has no result yet";
      const ok = okSteps(f, e.ts), left = f.terms.steps.find((s) => !s.optional && !ok.has(s.id));
      return left ? `step ${left.id} is not finished` : null;
    }
    case "close": {
      const bad = !f.accepted ? "not_accepted" : f.closed ? "closed" : f.paid || f.received ? "already_paid" : f.close ? "close_waiting" : f.change ? "change_waiting" : null;
      if (bad) return bad;
      if ((b.amount as number) > f.terms.max_total) return "over_job_limit";
      return f.starts.some((s) => s.by === e.by && !s.result) ? "a step has no result yet" : null;
    }
    case "agree_close": case "refuse_close":
      if (!f.close) return "no offer to end it";
      if (f.close.by === e.by) return "the other company answers this";
      return e.event === "agree_close" && f.starts.some((s) => s.by === e.by && !s.result) ? "a step has no result yet" : null;
    case "funded": {
      const bad = role("buyer") ?? (!f.terms.pay ? "these terms do not say when to pay" : f.declined ? "declined" : cancelled ? "cancelled" : f.closed ? "closed" : f.done ? "already_done" : null);
      return bad ?? ((b.amount as number) < f.terms.max_total ? "less than the job's total" : (f.funded?.amount ?? 0) >= (b.amount as number) ? "already said" : null);
    }
    case "confirm": return role("buyer") ?? (f.closed ? "closed" : f.close?.by === "buyer" ? "close_waiting" : !f.done ? "not_done" : f.confirmed ? "already_confirmed" : null);
    case "paid": {
      const bad = role("buyer"), p = payOf(f, e.ts);
      if (bad) return bad;
      if (!p) return "these terms do not say when to pay";
      // A step that reached the buyer too late is not owed for its silence, and only the buyer can say when it came.
      return p.status === "okay" ? (b.amount === p.amount || (b.amount && approvedOf(f, e.ts) && (b.amount as number) >= approvedOf(f, e.ts) && (b.amount as number) < p.amount) ? null : `the job costs ${p.amount}`) : f.paid || f.received ? "already_paid" : `not okay to pay: ${p.why}`;
    }
    // It speaks against itself, so it need not wait for the buyer to say it paid. It does need something owed, by what is signed alone.
    case "received": return role("worker") ?? (f.received ? "already said" : f.paid || (f.terms.pay && (f.closed?.amount ?? owedOf(f, -Infinity)) > 0) ? null : "not_paid");
    case "cancel":
      if (f.declined) return "declined";
      if (f.closed) return "closed";
      if (!f.accepted && e.by === "worker") return "not_accepted";
      if (f.done) return "already_done";
      if (e.by === "buyer" && allOwed(f)) return "already_owed";
      return f.cancelled.has(e.by) ? "cancelled" : null;
    case "dispute": return !f.accepted ? "not_accepted" : f.disputes.has(e.by) ? "already open" : null;
    case "settle": return f.disputes.has(e.by) ? null : "only whoever opened a dispute can close it";
    case "note": return null;
  }
}

/** Whether what an entry speaks of is there, so that it can be read. */
function stands(f: Fold, e: JobEvent): boolean {
  if (e.event === "start") return f.terms.steps.some((s) => s.id === e.body.step);
  if (e.event === "result" || e.event === "check") { const s = f.starts.find((x) => x.hash === e.body.start); return !!s && (e.event === "result" || !!s.result); }
  return !ANSWERS[e.event] || targetOf(e.event, f) !== null;
}
/** The message an answer (accept, agree, confirm ...) has to bind. */
const targetOf = (event: JobEventKind, f: Fold): JobEvent | null =>
  event === "accept" || event === "decline" ? f.offer : event === "confirm" ? f.done : event === "agree" || event === "refuse_change" ? f.change : event === "agree_close" || event === "refuse_close" ? f.close : null;
const stepOf = (f: Fold, id: unknown) => f.terms.steps.find((s) => s.id === id)!;

function undispute(f: Fold, who: JobParty, e: JobEvent): void {
  f.disputes.delete(who);
  const p = f.pauses.find((x) => x.by === who && !x.to);
  if (p) p.to = e;
}
function apply(f: Fold, e: JobEvent): void {
  f.lastTs = Math.max(f.lastTs, e.ts);
  f.places.set(e.hash, e.n);
  const b = e.body;
  // Work that goes on after the worker offered to end it takes that offer back, so an old low offer can't be taken up later.
  if (f.close?.by === "worker" && ((e.by === "worker" && ["start", "result", "done"].includes(e.event)) || (e.by === "buyer" && (e.event === "confirm" || (e.event === "check" && b.ok))))) f.close = null;
  if (e.invited) {
    const { worker: w } = f.terms, name = e.invited.name ?? w.name;
    f.invited = { by: e.invited.by, ...(e.invited.name ? { name: e.invited.name } : {}), ...(w.name ? { meant: w.name } : {}), ...(w.code ? { code: true as const } : {}) };
    f.terms = { ...f.terms, worker: { ...w, key_id: e.invited.worker, ...(name ? { name } : {}) } };
  }
  switch (e.event) {
    case "accept": f.accepted = true; if (b.checks) f.checks = b.checks as JobCheck[]; break;
    case "decline": f.declined = true; break;
    case "start": f.starts.push({ hash: e.hash, step: b.step as string, by: e.by, args: b.args, amount: b.amount as number, ts: e.ts, rules: rulesFor(f.terms, stepOf(f, b.step)), needs: stepOf(f, b.step).proof }); break;
    case "result": f.starts.find((s) => s.hash === b.start)!.result = { hash: e.hash, ok: b.ok as boolean, spent: b.spent as number, witnessed: e.witnessed, ts: e.ts, ...("out" in b ? { out: b.out } : {}), ...(b.proof ? { proof: b.proof as StepProof } : {}) }; break;
    case "check": if (!b.ok && tooLate(f, f.starts.find((s) => s.hash === b.start)!, e)) break; if (b.ok && e.by === "buyer") sayYes(f, e); f.starts.find((s) => s.hash === b.start)!.check = { ok: b.ok as boolean, ts: e.ts, ...(b.how ? { how: b.how as string } : {}), ...(b.reason ? { reason: b.reason as string } : {}) }; break;
    case "change": f.change = e; break;
    case "agree": f.terms = f.change!.body.terms as JobTerms; f.change = null; break;
    case "refuse_change": f.change = null; if (allOwed(f)) f.saidNo = true; break;
    case "done": f.done = e; break;
    case "confirm": sayYes(f, e); f.confirmed = true; break;
    case "paid": { if (moveProblem(f, e)) f.short = true; f.paid = { amount: b.amount as number, ...(b.ref ? { ref: b.ref as string } : {}) }; break; }
    case "received": f.received = true; break;
    case "cancel": if (e.by === "buyer" && !f.cancelled.has("buyer")) f.cancel = e, f.cancelSaw = e.seen === null ? -1 : f.places.get(e.seen) ?? -1; f.cancelled.add(e.by); f.cancelTs = Math.min(f.cancelTs, e.ts); break;
    case "dispute": if (!f.disputes.has(e.by)) { f.disputes.set(e.by, e.n); f.pauses.push({ by: e.by, from: e }); } break;
    case "settle": undispute(f, e.by, e); break;
    // Two that cross: the later one in the order both read stays open.
    case "close": f.close = e; f.ends.push(e); break;
    case "agree_close": {
      const seen = e.seen === null ? -1 : f.places.get(e.seen) ?? -1, to = [...f.ends].reverse().find((x) => x.by !== e.by && x.n <= seen);
      if (!to || f.closed) break;
      sayYes(f, e.by === "buyer" ? e : to);
      f.closed = { amount: to.body.amount as number };
      // Ends the dispute of whoever agrees, and one the other side had opened before it made this offer.
      undispute(f, e.by, e);
      if ((f.disputes.get(to.by) ?? Infinity) < to.n) undispute(f, to.by, e);
      f.close = null; break;
    }
    case "refuse_close": f.close = null; break;
    case "funded": f.funded = { amount: b.amount as number, ...(b.ref ? { ref: b.ref as string } : {}) }; break;
  }
}

/** A verified event, before a job's log has said which side signed it. */
export type ReadEvent = JobEvent & { signer: string; to: string };

export type IntakeResult = { status: "added" | "duplicate"; event: JobEvent } | { status: "waiting" } | { status: "refused"; reason: string; event?: JobEvent };

/**
 * Verifies one envelope's signature and shape. Keys are judged now, or at `trustedTime` (a checked stamp). `kept`: one of
 * our own saved entries, which was in time when it came in, whatever our clock says today.
 */
export async function readJobEvent(envelope: unknown, resolver: KeyResolver, o: { now: () => number; trustedTime?: string | number; kept?: boolean }): Promise<ReadEvent | { reason: string }> {
  let msg: VernotJ, signer: string, env: AnyEnvelope, to: string;
  try {
    // A copy, so later edits to the caller's object cannot change what was checked.
    env = JSON.parse(JSON.stringify(envelope)) as AnyEnvelope;
    const r = await verifyAny(env, resolver, o.now, o.trustedTime);
    if (!r?.msg) return { reason: r?.reason ?? "not_verified" };
    ({ msg, signer, to } = r);
  } catch { return { reason: "invalid_message" }; }
  let body: unknown;
  try { body = JSON.parse(msg.content); } catch { return { reason: "not_a_job_event" }; }
  if (!obj(body) || body.vernot_job !== 1) return { reason: "not_a_job_event" };
  const bad = { reason: "bad_event" };
  if (msg.content.length > MAX_CONTENT_BYTES || jcs(body) !== msg.content) return bad;
  const ev = body.event as JobEventKind;
  if (typeof ev !== "string" || !Object.prototype.hasOwnProperty.call(BODY, ev)) return { reason: "unknown_event" };
  if (JOB_MESSAGE_TYPE[ev] !== msg.type || !TS.test(msg.timestamp)) return bad;
  if (only(body, ["vernot_job", "event", "job", "n", "prev", "seen", ...BODY[ev]])) return bad;
  const hashOrNull = (x: unknown) => x === null || (typeof x === "string" && HEX64.test(x));
  if (!Number.isSafeInteger(body.n) || (body.n as number) < 0 || !hashOrNull(body.prev) || !hashOrNull(body.seen)) return bad;
  if (ev === "offer" ? body.job !== undefined || body.n !== 0 || body.prev !== null || body.seen !== null : typeof body.job !== "string" || !HEX64.test(body.job)) return bad;
  if ((body.n === 0) !== (body.prev === null)) return bad;
  if (body.reason !== undefined && !textOk(body.reason, 2000)) return bad;
  if (body.checks !== undefined && (!Array.isArray(body.checks) || !body.checks.length || body.checks.length > 8 || !body.checks.every(checkOk))) return bad;
  if (body.private !== undefined && !privateYesOk(body.private)) return bad;
  if (ev === "note" && !textOk(body.text, 4000)) return bad;
  if (ev === "start" && (typeof body.step !== "string" || !amountOk(body.amount) || !("args" in body) || !valueOk(body.args))) return bad;
  if (ev === "result" && (typeof body.start !== "string" || typeof body.ok !== "boolean" || !amountOk(body.spent) || ("out" in body && !valueOk(body.out)) || (body.proof !== undefined && !proofShapeOk(body.proof)))) return bad;
  if (["close", "funded"].includes(ev) && !amountOk(body.amount)) return bad;
  if ((ev === "paid" || ev === "funded") && (!amountOk(body.amount) || (body.ref !== undefined && !textOk(body.ref, 200)))) return bad;
  if (ev === "check" && (typeof body.start !== "string" || typeof body.ok !== "boolean" || (body.how !== undefined && !textOk(body.how, 300)) || (body.ok && body.reason !== undefined))) return bad;
  const witnessed: Witnessed[] = [];
  if (ev === "result") for (const w of (body.proof as StepProof | undefined)?.witness ?? []) {
    const x = await readWitness(w, resolver, o.now);
    if (!x) return { reason: "bad_witness" };
    witnessed.push(x);
  }
  if (ev === "offer" || ev === "change") { const p = termsProblem(body.terms); if (p) return { reason: `bad_terms: ${p}` }; }
  const approvals: Approved[] = [], ts = Date.parse(msg.timestamp);
  if (body.approved !== undefined) {
    if (!Array.isArray(body.approved) || !body.approved.length || body.approved.length > 4) return bad;
    for (const x of body.approved) {
      const a = obj(x) && Object.keys(x).sort().join() === "approval,key" ? await readApproval(x, resolver, o.trustedTime !== undefined ? new Date(o.trustedTime).getTime() : o.kept ? Math.max(o.now(), ts) : o.now(), ts) : null;
      if (!a) return { reason: "bad_approval" };
      approvals.push(a);
    }
  }
  if (ev === "offer") { const w = (body.terms as JobTerms).worker; if (w.invite !== undefined && w.invite !== w.key_id) return { reason: "bad_terms: bad invite" }; }
  let invited: Invited | null = null;
  if (body.invite !== undefined) {
    if (body.n !== 0) return bad;
    invited = await readInvite(body.invite, resolver, o.now);
    if (!invited || invited.job !== body.job || invited.worker !== signer) return { reason: "bad_invite" };
  }
  if (ev === "offer") { const p = approvalProblem(body.terms as JobTerms, { by: "buyer", event: ev, body, ts }, approvals, null, null); if (p) return { reason: p }; }
  // Over the signed content, not the wire: a re-encoded copy of the same event is the same event.
  const { signature: _s, ...signed } = msg;
  const hash = sha256Text(jcs({ signer, ...signed }));
  return { hash, signer, to, by: "buyer", n: body.n as number, prev: body.prev as string | null, seen: body.seen as string | null, event: ev, body, ts, msg, envelope: env, witnessed, approvals, ...(invited ? { invited } : {}) };
}

/** What the honest side may still sign once the other told two stories. */
const AFTER_FORK: JobEventKind[] = ["dispute", "settle", "note", "received"];
/**
 * The buyer's yes to an offer to end it, signed as if it had not seen that the worker had gone on with the work, which
 * takes that offer back. Such a yes ends nothing. Without a mailbox to say which came first, it does once the buyer paid on it.
 */
function takenBack(all: JobEvent[], arrived: Fold["order"]): Map<JobEvent, string[]> {
  const out = new Map<JobEvent, string[]>(), place = new Map(all.map((e) => [e.hash, e.n])), saw = (e: JobEvent) => (e.seen === null ? -1 : place.get(e.seen) ?? -1);
  const worker = all.filter((e) => e.by === "worker");
  for (const a of all) {
    if (a.by !== "buyer" || a.event !== "agree_close") continue;
    const offer = worker.filter((e) => e.event === "close" && e.n <= saw(a)).at(-1);
    const on = offer ? worker.filter((e) => ["start", "result", "done"].includes(e.event) && e.n > saw(a) && saw(e) < a.n) : [];
    const order = on.map((e) => cameBefore(arrived, e, a));
    // The mailbox knows which came first, whatever either says it had seen.
    if (on.length && !order.includes(null)) { if (order.includes(true)) out.set(a, on.map((e) => e.hash)); continue; }
    if (on.length && !all.some((p) => p.by === "buyer" && p.event === "paid" && p.n > a.n && saw(p) < on[0].n)) out.set(a, on.map((e) => e.hash));
  }
  return out;
}
/** The events of one job. add() judges each one; state() says where the job stands. */
export class JobLog {
  private readonly own: Record<JobParty, JobEvent[]>;
  private readonly at = new Map<string, JobEvent>();
  /** Two different events one side signed for the same place in its chain: proof that it told two stories. */
  fork: [AnyEnvelope, AnyEnvelope] | null = null;
  forkedBy: JobParty | null = null;
  /** When entries reached us, or the mailbox in the case of our own, by hash. */
  readonly arrived = new Map<string, number>();
  /** When a mailbox first had an entry, by its own clock and by hash. Both sides read the same ones there. */
  readonly posted = new Map<string, number>();
  /** The mailbox had this entry at `at`. Anybody with the link can put it in again, so the first time stands. */
  hadAt(hash: string, at: number): void { const t = Math.min(at, this.posted.get(hash) ?? Infinity); this.posted.set(hash, t); this.arrived.set(hash, t); }
  readonly id: string;
  readonly keys: Record<JobParty, string>;

  constructor(offer: ReadEvent) {
    const t = offer.body.terms as JobTerms;
    if (offer.event !== "offer" || offer.signer !== t.buyer.key_id || offer.to !== t.worker.key_id) throw new TypeError("JobLog: not an offer signed by its buyer, to its worker");
    this.id = offer.hash;
    this.keys = { buyer: t.buyer.key_id, worker: t.worker.key_id };
    this.own = { buyer: [offer], worker: [] };
    this.at.set(offer.hash, offer);
  }

  /** An open offer nobody has taken up yet. */
  get open(): boolean { return isOpen(this.offer.body.terms as JobTerms) && !this.own.worker.length; }
  get offer(): JobEvent { return this.own.buyer[0]; }
  /**
   * Extra private, once both signed: the worker's half of the key and who signed it. `open`: whether an entry stays readable with
   * the link, because the acceptance can't be read without it.
   */
  get private(): { offer: PrivateOffer; yes: PrivateYes; worker: string; at: string; open: (e: Pick<JobEvent, "by" | "n">) => boolean } | null {
    const offer = (this.offer.body.terms as JobTerms).private, a = this.own.worker.find((e) => e.event === "accept");
    if (!offer || !a) return null;
    const seen = this.own.buyer.find((e) => e.hash === a.seen)?.n ?? 0;
    return { offer, yes: a.body.private as PrivateYes, worker: this.keys.worker, at: new Date(a.ts).toISOString(), open: (e) => e.n <= (e.by === "worker" ? a.n : seen) };
  }
  last(p: JobParty): JobEvent | undefined { return this.own[p][this.own[p].length - 1]; }
  has(hash: string): boolean { return this.at.has(hash); }
  /** Both chains, in one order every reader gets: an event comes after all its author had seen. */
  events(upTo: Record<JobParty, number> = { buyer: this.own.buyer.length, worker: this.own.worker.length }): JobEvent[] {
    const out: JobEvent[] = [], i: Record<JobParty, number> = { buyer: 0, worker: 0 };
    const ready = (p: JobParty) => {
      const e = i[p] < upTo[p] ? this.own[p][i[p]] : undefined;
      return e && (e.seen === null || this.at.get(e.seen)!.n < i[p === "buyer" ? "worker" : "buyer"]);
    };
    for (;;) {
      const p = ready("buyer") ? "buyer" : ready("worker") ? "worker" : null;
      if (!p) return out;
      out.push(this.own[p][i[p]++]);
    }
  }
  /** Every entry, and after them the second story if one side told two, so whoever reads the record finds out. */
  record(): AnyEnvelope[] { return [...this.events().map((e) => e.envelope), ...(this.fork ? [this.fork[1]] : [])]; }

  private fold(upTo?: Record<JobParty, number>, order: Fold["order"] = this.posted): Fold {
    const f: Fold = { terms: this.offer.body.terms as JobTerms, offer: this.offer, accepted: false, declined: false, starts: [], change: null, done: null, confirmed: false, received: false, cancelled: new Set(), cancelTs: Infinity, disputes: new Map(), pauses: [], asks: [], cancelSaw: Infinity, stray: 0, crossed: new Map(), yes: null, ends: [], places: new Map([[this.offer.hash, this.offer.n]]), order, close: null, closed: null, funded: null, lastTs: this.offer.ts };
    const all = this.events(upTo).slice(1), crossed = takenBack(all, order);
    // Paid as if the job had ended, by a buyer that had not seen what took the offer back.
    const last = Math.max(-1, ...[...crossed.values()].map((on) => this.at.get(on[0])!.n)), blind = (e: JobEvent) => e.event === "paid" && crossed.size > 0 && (e.seen === null ? -1 : this.at.get(e.seen)!.n) < last;
    for (const e of all) if (blind(e)) { f.stray += e.body.amount as number; f.places.set(e.hash, e.n); f.lastTs = Math.max(f.lastTs, e.ts); } else if (crossed.has(e)) { for (const h of crossed.get(e)!) if (!f.crossed.has(h)) f.crossed.set(h, e); f.places.set(e.hash, e.n); f.lastTs = Math.max(f.lastTs, e.ts); } else {
      apply(f, e);
      // An offer of the buyer to end it is open until it is answered or replaced.
      const ask = f.asks[f.asks.length - 1];
      if (ask && !ask.to && f.close !== ask.from) ask.to = e;
      if (f.close?.by === "buyer" && f.close === e) f.asks.push({ from: e });
    }
    return f;
  }
  /** What a new event from `by` would be refused for, given all that is here now. */
  wouldRefuse(by: JobParty, event: JobEventKind, body: Record<string, unknown>, ts: number): string | null {
    if (this.open && by === "worker" && !["accept", "decline", "note"].includes(event)) return "not_accepted";
    if (this.fork && (by === this.forkedBy || !AFTER_FORK.includes(event))) return "forked";
    const e = { by, event, body, ts, n: this.own[by].length }, bad = check(this.fold(), e);
    return bad && event === "paid" && check(this.byMailbox(this.fold()), e) === null ? null : bad;
  }
  target(event: JobEventKind, f: Fold = this.fold()): JobEvent | null { return targetOf(event, f); }
  /** What to show a person who has to say yes to this event, as things stand. */
  ask(by: JobParty, event: ApprovableEvent, body: Record<string, unknown>, agent = this.keys[by]): ApprovalAsk {
    const f = this.fold(), what = approvedPart(body, event);
    return { event, action: `job:${event}`, agent, job: this.id, what, target: approvalTarget(event, this.id, targetOf(event, f)?.hash ?? null, what), needs: needsPerson(f.terms, by, event, body.step) };
  }

  /** Entries kept here that were right when they came in, and that the mailbox's times speak against now. The other company may refuse them. */
  readonly odd: { event: JobEventKind; by: JobParty; why: string }[] = [];
  /**
   * Whether a payment was right by what its buyer knew when it signed. Signed offline, its own earlier entries reach the
   * mailbox later than they say, and that must not undo it: what the times add is then still owed. What is shown as okay
   * to pay goes by when entries reached the mailbox, so a payment that fits that counts too.
   */
  private fitted(e: JobEvent, upTo: Record<JobParty, number>): boolean {
    if (e.event !== "paid") return false;
    const late = (all: boolean) => new Map([...this.posted].filter(([h, t]) => this.at.get(h)?.by !== e.by || (!all && t <= e.ts)));
    return check(this.byMailbox(this.fold(upTo)), e) === null || [false, true].some((all) => check(this.fold(upTo, late(all)), e) === null);
  }
  /** Measured by the mailbox's times, which every reader has, and not by when this copy got an entry. */
  private byMailbox(f: Fold): Fold { f.arrived = this.posted; return f; }

  /** `kept`: from our own saved copy, where every entry was judged when it came in. */
  async add(e: ReadEvent, now: number, kept = false): Promise<IntakeResult> {
    if (e.event === "offer" ? e.hash !== this.id : e.body.job !== this.id) return { status: "refused", reason: "another_job" };
    const { terms } = this.offer.body as { terms: JobTerms }, first = terms.worker.key_id;
    if (e.invited && (!isOpen(terms) || e.invited.invite !== first)) return { status: "refused", reason: "bad_invite" };
    // The first to use the invite has the job. Its key can't already have another part in it.
    const takes = this.open && !!e.invited && e.signer !== this.keys.buyer;
    if (takes && ((terms.people ?? []).some((p) => p.key_id === e.signer) || terms.steps.some((s) => s.proof?.witness?.some((w) => w.key_id === e.signer)))) return { status: "refused", reason: "this key already has another part in the job" };
    const by: JobParty | null = e.signer === this.keys.buyer ? "buyer" : e.signer === this.keys.worker || takes ? "worker" : null;
    if (!by) return { status: "refused", reason: e.invited ? "someone_else_took_it" : "not_a_party" };
    // What the buyer signed before it knew who took an open offer is addressed to the invite.
    if (e.to !== (by === "worker" ? this.keys.buyer : e.seen === null ? first : this.keys.worker)) return { status: "refused", reason: this.open ? "waiting_for_the_first" : "recipient_mismatch" };
    const have = this.at.get(e.hash);
    if (have) return { status: "duplicate", event: have };
    const ev: JobEvent = { ...e, by }, mine = this.own[by], other = this.own[by === "buyer" ? "worker" : "buyer"];
    if (e.n < mine.length) {
      if (!this.fork) { this.fork = [mine[e.n].envelope, e.envelope]; this.forkedBy = by; }
      return { status: "refused", reason: "forked", event: ev };
    }
    // The other side's word still counts: one company can't end the record by contradicting itself.
    if (this.fork && by === this.forkedBy) return { status: "refused", reason: "forked", event: ev };
    if (e.ts > now + JOB_SKEW_MS) return { status: "refused", reason: "time_in_future", event: ev };
    if (e.n > mine.length) return { status: "waiting" };
    if (e.n > 0 && e.prev !== mine[e.n - 1].hash) return { status: "refused", reason: "does_not_follow", event: ev };
    let seenN = -1;
    if (e.seen !== null) {
      const s = this.at.get(e.seen);
      if (!s) return { status: "waiting" };
      if (s.by === by) return { status: "refused", reason: "bad_event", event: ev };
      seenN = s.n;
    }
    // The worker has at least seen the offer, and nobody can forget what they already said they saw.
    const before = e.n > 0 ? mine[e.n - 1].seen : null;
    if ((by === "worker" && seenN < 0) || (before !== null && seenN < this.at.get(before)!.n)) return { status: "refused", reason: "unsees_an_event", event: ev };
    const upTo = { [by]: e.n, [other === this.own.buyer ? "buyer" : "worker"]: seenN + 1 } as Record<JobParty, number>;
    const f = this.fold(upTo);
    const bad = check(f, ev);
    if (bad && !this.fitted(ev, upTo)) {
      if (!kept || approvalProblem(f.terms, ev, ev.approvals, f.offer.hash, targetOf(ev.event, f)?.hash ?? null) || !stands(f, ev)) return { status: "refused", reason: bad, event: ev };
      this.odd.push({ event: ev.event, by, why: bad });
    }
    const decision = ANSWERS[ev.event];
    if (decision) {
      const t = this.target(ev.event, f)!;
      const r = await checkAcceptance(ev.msg, t.envelope, { signer: this.keys[t.by], decision, responder: e.signer, replySigner: e.signer });
      if (!r.ok) return { status: "refused", reason: r.reason, event: ev };
      // Another add() may have run while we waited.
      if (this.at.has(e.hash)) return { status: "duplicate", event: this.at.get(e.hash)! };
      if (this.own[by].length !== e.n) return this.add(e, now, kept);
    }
    if (takes) { if (!this.open) return this.add(e, now, kept); this.keys.worker = e.signer; }
    mine.push(ev);
    this.at.set(ev.hash, ev);
    return { status: "added", event: ev };
  }

  /** Takes back the newest event of `by`: for a save that failed before anything was sent. */
  dropLast(by: JobParty, hash: string): void {
    if (this.last(by)?.hash === hash) { this.own[by].pop(); this.at.delete(hash); if (this.open) this.keys.worker = (this.offer.body.terms as JobTerms).worker.key_id; }
  }

  /** What a started step's result still lacks, or null. */
  async proofProblem(start: string, proof: StepProof | undefined, resolver: KeyResolver, now: number): Promise<string | null> {
    if (proof !== undefined && !proofShapeOk(proof)) return "proof that is well formed";
    const got = await Promise.all((proof?.witness ?? []).map((w) => readWitness(w, resolver, () => now)));
    return got.includes(null) ? "a witness whose signature holds" : proofProblem(this.fold().starts.find((s) => s.hash === start)!, this.id, proof, got as Witnessed[], now);
  }
  /** Results the other side of `by` still waits for `by` to check. */
  toCheck(by: JobParty): { start: string; step: string; kind: string; args: unknown; amount: number; out: unknown; proof?: StepProof }[] {
    const f = this.fold();
    return f.starts.filter((s) => s.by !== by && stood(s) === "to_check").map((s) => ({ start: s.hash, step: s.step, kind: stepOf(f, s.step).kind, args: s.args, amount: s.amount, out: s.result!.out, ...(s.result!.proof ? { proof: s.result!.proof } : {}) }));
  }
  /** The rule a started step's output breaks, or null. */
  outProblem(start: string, out: unknown): string | null { return outProblem(this.fold().starts.find((s) => s.hash === start)!, out); }
  openStart(step: string): { hash: string; args: unknown; amount: number } | undefined { return this.fold().starts.find((s) => s.step === step && !s.result); }

  /** When a step's last result was signed, by its signer's clock, and when it reached this copy, or the mailbox in the case of our own. */
  resultTimes(step: string): { signed: string; arrived?: string } | null {
    const r = this.fold().starts.filter((s) => s.step === step).pop()?.result, at = r && this.arrived.get(r.hash);
    return r ? { signed: new Date(r.ts).toISOString(), ...(at ? { arrived: new Date(at).toISOString() } : {}) } : null;
  }
  /** The next time after `now` at which state() may change without a new entry, or null. */
  changesAt(now: number): number | null {
    const f = this.fold(), hours = f.terms.pay?.silence_hours, at = [Date.parse(f.terms.accept_by) + 1, Date.parse(f.terms.finish_by)];
    f.arrived = this.arrived;
    if (hours && f.done) at.push(heard(f, f.done) + hours * 3_600_000);
    if (hours) at.push(...f.starts.map((s) => lapse(f, s)).filter(Number.isFinite));
    if (f.terms.pay?.by_step && f.starts.some((s) => !s.result)) at.push(stopAt(f) + RUNNING_MS(f));
    const ends = pauseEnds(f, now);
    if (ends !== null) at.push(ends);
    const next = at.filter((t) => t > now);
    return next.length ? Math.min(...next) : null;
  }
  state(now: number): JobState {
    const f = this.fold(), steps: Record<string, StepState> = {};
    f.arrived = this.arrived;
    // Two stories never help the one who told them: what a buyer owed it still owes, and a worker is not paid on them.
    const pay = payOf(f, now), two = "signed two different entries for the same place in the record";
    const forkedPay = pay && (this.forkedBy === "buyer" ? { ...pay, why: `the buyer ${two}. This is how it stood before${pay.why ? `: ${pay.why}` : ""}` } : f.paid ? pay : { status: "held" as const, amount: pay.amount, why: `the worker ${two}` });
    for (const s of f.terms.steps) {
      const tries = f.starts.filter((x) => x.step === s.id), t = tries[tries.length - 1];
      steps[s.id] = {
        status: t ? (silent(f, t, now) ? "ok" : stood(t)) : "waiting", ...(t && silent(f, t, now) ? { unanswered: true as const } : {}), tries: tries.length,
        spent: tries.reduce((n, x) => n + (x.result ? costOf(f, x) : 0), 0), ...(t ? { args: t.args } : {}), ...(t?.result && "out" in t.result ? { out: t.result.out } : {}),
        ...(t?.result?.proof ? { proof: t.result.proof } : {}), ...(t && confirmedBy(t).length ? { confirmedBy: confirmedBy(t) } : {}),
        ...(t?.result?.proof?.files?.length ? { files: t.result.proof.files.map(({ label, sha256 }) => ({ label, sha256 })) } : {}),
        ...(t?.check && !t.check.ok ? { refusedCheck: t.check.reason ?? "" } : {}),
      };
    }
    // With every step done and checked nothing can be late, also when nobody has said "finished".
    const over = now >= Date.parse(f.terms.finish_by) && f.terms.steps.some((s) => !s.optional && steps[s.id].status !== "ok");
    const status: JobStatus = this.fork ? "forked" : f.declined ? "declined" : f.disputes.size ? "disputed" : f.closed ? "closed" : f.confirmed ? "confirmed" : f.cancelled.size ? "cancelled"
      : f.done ? "done" : !f.accepted ? (now > Date.parse(f.terms.accept_by) ? "expired" : "offered") : over ? "late" : "working";
    const settling = f.disputes.has("buyer") && !this.fork && !f.closed && !f.paid && !f.received ? f.starts.filter((s) => stood(s) === "to_check" && !silent(f, s, now) && now >= lapse(f, s, heardAt, now)) : [];
    return JSON.parse(JSON.stringify({
      id: this.id, status, terms: f.terms, steps, reserved: reservedOf(f),
      reservedAfterCancel: f.starts.filter((s) => s.ts >= f.cancelTs).reduce((n, s) => n + costOf(f, s), 0),
      ...(f.invited ? { invited: f.invited } : {}), ...(f.checks ? { checks: f.checks } : {}), ...((p) => (p ? { private_since: p.at } : {}))(this.private), ...(f.change ? { change: f.change.body.terms } : {}), pay: this.fork ? forkedPay : pay, ...(this.forkedBy ? { forkedBy: this.forkedBy } : {}),
      ...(f.close ? { closing: { by: f.close.by, amount: f.close.body.amount, ...(f.close.body.reason ? { reason: f.close.body.reason } : {}) } } : {}), ...(f.closed ? { closed: f.closed } : {}), ...(f.funded ? { funded: f.funded } : {}),
      ...(f.done ? { finished: { at: new Date(f.done.ts).toISOString(), late: f.done.ts > Date.parse(f.terms.finish_by) } } : {}), disputes: [...f.disputes.keys()].sort(), ...(settling.length ? { settling: { steps: settling.map((s) => s.step), amount: settling.reduce((n, s) => n + s.result!.spent, 0) } } : {}), cancelledBy: [...f.cancelled].sort(),
    })) as JobState;
  }
}
