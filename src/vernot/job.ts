/**
 * A signed job between two companies' agents (or a robot, or a person's tool): offer, accept, do
 * the steps, finish, confirm. Both sides end up holding the same signed record.
 *
 *   const store = jobDesk({ vernot: storeVernot, steps: [pickup, deliver] });
 *   const job = await store.offer({ to: courierKeyId, title: "Deliver order 1042", maxTotal: 8000, currency: "USD",
 *     finishBy: "...", steps: [{ id: "pickup", kind: "delivery.pickup@1", by: "worker" }, ...] });
 *   // send job.record() any way you like; the courier's desk:
 *   const { job } = await courier.receive(envelopes);
 *   await job.accept();
 *   await job.do("pickup", { order: "1042" });   // refused, and nothing runs, if it breaks a limit
 *   await job.finish();                          // the store then calls job.confirm()
 *
 * Steps plug in and out: defineStep() wraps any tool, desk.add() and desk.remove() change what this
 * agent can do, and job.change() swaps steps in a running job once the worker agrees.
 * Nothing here moves money. Amounts are limits both sides hold each other to.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "./codebook";
import { jcs } from "./jcs";
import { acceptanceMessage } from "./acceptance";
import { privateKey, privateOffer, privateYes, type PrivateKey } from "./jobPrivate";
import { ARCHIVE_LEDGER, MemoryGrantLedger, checkMessageDelegation, type Caveat, type DelegationPolicy, type GrantLedger } from "./delegation";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { freshId, vernot, type AnyEnvelope, type Vernot, type VernotIdentity } from "./sdk";
import type { VernotJ } from "./core";
import {
  AGREEMENT_KIND, ANSWERS, APPROVABLE, JOB_MESSAGE_TYPE, JobLog, KIND_RE, SUBJOB_KIND, approvalTarget, isOpen, kindsOf, readApproval, readJobEvent, sha256Text, signInvite, subjobProblem, termsProblem, valueOk,
  type ApprovableEvent, type ApprovalAsk, type JobApproval, type JobCheck, type JobEvent, type JobEventKind, type JobLimit, type JobParty, type JobPay, type JobState, type JobStatus, type JobStep, type JobTerms, type ReadEvent, type StepProof, type StepState, type SubjobArgs, type WitnessProof,
} from "./jobLog";

/** Thrown before anything ran or was signed. `code` says why. */
export class JobRefusedError extends Error {
  constructor(readonly code: string, /** For a person whose yes is needed first. */ readonly approvalLink?: string) {
    super(`${code}. Nothing ran and nothing was signed.`);
    this.name = "JobRefusedError";
  }
}

export interface StepContext {
  job: string; step: string;
  /** The hash of the signed start. A witness signs it, see witnessStep(). Empty while `check` runs. */
  start: string;
  input: unknown; args: unknown; amount: number;
  /** True once a cancel from the other company has arrived. A long step should look at it. */
  cancelled(): boolean;
}
export interface StepKind {
  kind: string;
  /** Your own extra check, before the step runs. Return why not, or null. It binds only your side; put shared limits in `rules`. */
  check?(c: Omit<StepContext, "cancelled">): string | null | Promise<string | null>;
  /** The tool. What it returns is signed and sent to the other company. */
  run?(c: StepContext): unknown;
  /**
   * Your own check of the other company's result, for steps whose `proof` asks for `other_side`: look the
   * booking up, scan the parcel. Return how you checked it, or false. checkResults() runs it.
   */
  verify?(c: { job: string; step: string; input: unknown; args: unknown; amount: number; out: unknown; proof?: StepProof }): string | false | Promise<string | false>;
}

/** A kind of step this agent knows: any function, given a versioned name. */
export function defineStep(k: StepKind): StepKind {
  if (!KIND_RE.test(k.kind)) throw new TypeError("defineStep: kind must look like delivery.pickup@1");
  if (k.kind === SUBJOB_KIND) throw new TypeError(`defineStep: ${SUBJOB_KIND} is built in; use job.subcontract()`);
  return k;
}

class Outcome { constructor(readonly out: unknown, readonly spent: number | undefined, readonly proof: StepProof | undefined) {} }
/** Return this from a step that spent less than it reserved, or that has proof to show. */
export const outcome = (out: unknown, o: { spent?: number; proof?: StepProof }): unknown => new Outcome(out, o.spent, o.proof);

/** Both sides agreeing to a text, as a step: `{ id: "terms", kind: "agreement@1", by: "worker", input: { text } }`. */
const agreement: StepKind = { kind: AGREEMENT_KIND, run: ({ args }) => args };

export interface JobDeskOptions {
  vernot: Vernot;
  steps?: StepKind[];
  /** Whose agents may offer you jobs, or answer yours, and on whose say so (spec 12.8). Without it, any key your `peers` know. */
  authority?: DelegationPolicy;
  /** Asked before anything is signed for a job: why nothing may be. */
  halted?: (jobId: string) => string | undefined;
  /** Most all the jobs you offer may add up to, whoever does them. Counted here, at the source. Cancelled jobs do not give it back. */
  budget?: { limit: number; currency: string; ledger?: GrantLedger; id?: string };
  /**
   * Asks your people before this agent offers, accepts, changes, starts a step, confirms or pays. Return their yeses,
   * made with approveMove(), nothing when nobody has to be asked, or false to stop. Moves the job's terms say a
   * person must approve are refused without that yes. Nothing is signed, run or paid while it waits.
   */
  approve?(ask: ApprovalAsk): JobApproval[] | JobApproval | false | void | Promise<JobApproval[] | JobApproval | false | void>;
  /** Keep the record, and the other company's key once known: load() needs it back, by trust() or `peers`. `arrived` is when each entry came in, and `posted` when the mailbox had it: give both back to load() too, or agreed silence counts from the restart. Called before anything is sent and before a step runs; if it throws, the event is dropped. */
  save?(jobId: string, record: AnyEnvelope[], partner?: KeyRecord, arrived?: Record<string, number>, posted?: Record<string, number>): void | Promise<void>;
  /** Send one event to the other company. A failure is not an error: send job.record() again when you are back online. */
  send?(envelope: AnyEnvelope, toKeyId: string, jobId: string): void | Promise<void>;
}

/** What fits in one signed entry. */
export const MAX_TERMS_CHARS = 58_000;

export interface OfferOptions {
  to: string;
  /** An open offer: `to` is the key id of an invite made for this offer alone, and whoever uses that invite first has the job. `code`: the invite also needs a code you pass on another way. */
  open?: { code?: boolean };
  /** Whoever accepts first confirms a work email at this website ("acme.com"). VERNOT Cloud sends the code, so the job needs a mailbox made with the same `workEmail`. */
  workEmail?: string;
  title: string;
  steps: JobStep[];
  finishBy: string;
  /** Default: finishBy. */
  acceptBy?: string;
  /** Whole number, in the smallest unit of the currency (cents). Default 0: the job may not spend. */
  maxTotal?: number;
  currency?: string;
  limits?: JobLimit[];
  buyerName?: string;
  workerName?: string;
  /** When the money is owed, see JobTerms.pay. */
  pay?: JobTerms["pay"];
  /** People whose own yes one of the companies needs, see JobTerms.people. */
  people?: JobTerms["people"];
  /** Both websites, to count this job in both companies' public track records, however it ends. */
  track?: JobTerms["track"];
  /** Extra private: once both signed, a mailbox locks every entry with a key only the two signing keys can make. */
  private?: boolean;
}
const PAID_ASIDE = "your own company already signed that it paid, on an offer to end it that no longer counted. A person compares that with what is owed, pays only what is missing, then signs paid";
/** What your payment system needs to pay for a finished job. */
export interface OkayToPay {
  job: string; title: string; amount: number; currency: string;
  /** Part of the amount: what you already signed as paid, on an offer to end it that no longer counted. */ paid_before?: number;
  to: { key_id: string; name?: string };
  /** The same for every try of this job. Give it to your payment provider, so a second try can never pay twice. */
  idempotencyKey: string;
}
type StepFailure = "failed" | "bad_result" | "over_amount" | "missing_proof";
export type StepOutcome = { ok: true; out: unknown } | { ok: false; reason: StepFailure; error?: unknown };
export interface ReceiveReport { added: number; waiting: number; refused: { reason: string; job?: string; envelope: unknown }[]; jobs: Job[]; job?: Job }

/** Runs one thing at a time, in order. */
class Lock {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.tail;
    let free!: () => void;
    this.tail = new Promise((r) => { free = r; });
    await before;
    // Awaited here, so a refusal never looks unhandled to a Worker.
    try { return await fn(); } finally { free(); }
  }
}

export class JobDesk {
  readonly jobs = new Map<string, Job>();
  private readonly kinds = new Map<string, StepKind>();
  private readonly ledger: GrantLedger;
  /** Our own key, then `peers`, then the keys we were told to trust(). `peers` comes first, so a registry's word that a key was stolen counts. */
  readonly resolver: KeyResolver;
  private readonly trusted = new Map<string, KeyRecord>();
  /** Invites to open offers this desk holds, by key id. */
  private readonly invites = new Map<string, { vernot: Vernot; name?: string; by: "person" | "agent" }>();

  constructor(readonly options: JobDeskOptions) {
    const v = options.vernot, id = v.config.identity;
    this.trusted.set(id.keyId, { key_id: id.keyId, public_key: id.publicKey, algorithm: id.alg, agent_id: "", owner: "", registered_at: "", expires_at: null, revoked_at: null });
    this.resolver = { resolve: async (k: string) => (k === id.keyId ? null : await v.resolver.resolve(k)) ?? this.trusted.get(k) ?? null };
    this.kinds.set(AGREEMENT_KIND, agreement);
    for (const k of options.steps ?? []) this.add(k);
    this.ledger = options.budget?.ledger ?? new MemoryGrantLedger(() => this.now());
  }

  get keyId(): string { return this.options.vernot.config.identity.keyId; }
  now(): number { return (this.options.vernot.config.now ?? Date.now)(); }

  /**
   * Accept jobs and answers signed with this key, next to `peers`. Look at who it is first: room.people() says
   * whether their website lists it.
   */
  trust(record: KeyRecord): this {
    if (bytesToHex(sha256(record.public_key)) !== record.key_id) throw new TypeError("trust: that key does not belong to that key id");
    if (record.key_id !== this.keyId) this.trusted.set(record.key_id, record);
    return this;
  }

  /** Lets this desk take up the open offer this invite belongs to. `name` and `by` go into the record as your own words. */
  invited(invite: VernotIdentity, o: { name?: string; by: "person" | "agent" }): this {
    this.invites.set(invite.keyId, { vernot: vernot({ identity: invite, peers: [], now: () => this.now() }), ...o });
    return this;
  }
  /** @internal What our first entry in an open job has to carry. */
  async useInvite(job: Job): Promise<{ invite?: WitnessProof }> {
    if (!job.log.open || job.role !== "worker") return {};
    const i = this.invites.get(job.log.keys.worker);
    if (!i) throw new JobRefusedError("this open offer needs its invite");
    return { invite: await signInvite(i.vernot, job.log.keys.buyer, { job: job.id, worker: this.keyId, by: i.by, ...(i.name ? { name: i.name } : {}) }) };
  }

  /** Plugs a kind of step in. To swap one, remove it first. */
  add(k: StepKind): this {
    defineStep(k);
    if (this.kinds.has(k.kind)) throw new TypeError(`${k.kind} is already here; remove it first`);
    this.kinds.set(k.kind, k);
    return this;
  }
  /** Takes a kind of step out. A running job that still needs it will refuse that step. */
  remove(kind: string): boolean { return this.kinds.delete(kind); }
  kind(kind: string): StepKind | undefined { return this.kinds.get(kind); }
  /** Kinds in these terms this agent does not know. A job with one cannot be offered or accepted. */
  unknownKinds(t: JobTerms): string[] { return t.steps.map((s) => s.kind).filter((k) => k !== SUBJOB_KIND && !this.kinds.has(k)); }

  /** Signs an offer. Give the other company job.record(). */
  async offer(o: OfferOptions): Promise<Job> { return this.release(await this.draft(o)); }

  /** @internal */
  async saveJob(job: Job): Promise<void> {
    if (this.options.save) await this.options.save(job.id, job.record(), (await this.kept.resolve(job.partner)) ?? undefined, Object.fromEntries(job.log.arrived), Object.fromEntries(job.log.posted));
  }
  /** @internal What is wrong with a key is said as a refusal, before anything is signed. */
  ownPrivate<T>(make: () => T): T { try { return make(); } catch (e) { throw e instanceof TypeError ? new JobRefusedError(e.message) : e; } }
  /** @internal An offer signed but not saved, sent or listed yet. */
  async draft(o: OfferOptions, parent?: JobTerms["parent"]): Promise<Job> {
    if (typeof o.to !== "string" || !/^[0-9a-f]{64}$/.test(o.to)) throw new TypeError("offer: `to` is the other company's key id, 64 letters and numbers. Their program prints it");
    const terms: JobTerms = JSON.parse(JSON.stringify({
      title: o.title, buyer: { key_id: this.keyId, name: o.buyerName }, worker: { key_id: o.to, name: o.workerName, ...(o.open ? { invite: o.to, ...(o.open.code ? { code: true } : {}) } : {}), work_email: o.workEmail },
      max_total: o.maxTotal ?? 0, currency: o.currency, accept_by: o.acceptBy ?? o.finishBy, finish_by: o.finishBy, steps: o.steps, limits: o.limits, parent, pay: o.pay, people: o.people, track: o.track, ...(o.private ? { private: this.ownPrivate(() => privateOffer(this.options.vernot.config.identity)) } : {}),
    }));
    const p = termsProblem(terms);
    if (p) throw new JobRefusedError(`bad_terms: ${p}`);
    const unknown = this.unknownKinds(terms);
    if (unknown.length) throw new JobRefusedError(`unknown_step: ${unknown.join(", ")}`);
    if (Date.parse(terms.accept_by) <= this.now()) throw new JobRefusedError("offer_expired");
    const approved = await this.ask({ event: "offer", action: "job:offer", agent: this.keyId, job: null, what: { terms }, target: approvalTarget("offer", null, null, { terms }), needs: (terms.people ?? []).filter((x) => x.by === "buyer" && x.for.includes("offer")) });
    if (jcs(terms).length > MAX_TERMS_CHARS) throw new JobRefusedError(`the terms are too long: ${jcs(terms).length} characters, at most ${MAX_TERMS_CHARS}`);
    await this.reserve(terms.max_total, terms.currency);
    const env = await this.sign({ event: "offer", n: 0, prev: null, seen: null, terms, ...approved }, o.to, null);
    return new Job(this, new JobLog(await this.read(env)));
  }
  /** @internal */
  async release(job: Job): Promise<Job> {
    await this.saveJob(job);
    this.jobs.set(job.id, job);
    await job.deliver(job.log.offer.envelope);
    return job;
  }

  /** @internal Gets the people's yes for one move, as members of its event. */
  async ask(a: ApprovalAsk): Promise<{ approved?: JobApproval[] }> {
    const r = await this.options.approve?.(structuredClone(a));
    if (r === false) throw new JobRefusedError("not_approved");
    const got = r ? (Array.isArray(r) ? r : [r]) : [], read = await Promise.all(got.map((x) => readApproval(x, this.resolver, this.now(), this.now())));
    if (read.some((x) => !x || x.target !== a.target || x.action !== a.action || x.agent !== a.agent)) throw new JobRefusedError("bad_approval");
    const lacks = a.needs.find((p) => !read.some((x) => x!.key_id === p.key_id));
    if (lacks) throw new JobRefusedError(`needs a yes from ${lacks.name}`);
    return got.length ? { approved: JSON.parse(JSON.stringify(got)) as JobApproval[] } : {};
  }

  /** @internal Counts new spending against `budget`. */
  async reserve(amount: number, currency?: string): Promise<void> {
    const b = this.options.budget;
    if (!b || amount === 0) return;
    if (currency !== b.currency) throw new JobRefusedError("budget_currency");
    const r = await Promise.resolve(this.ledger.reserve([{ key: b.id ?? `jobs:${this.keyId}:${b.currency}`, kind: "budget", limit: b.limit, amount, expiresAt: Number.MAX_SAFE_INTEGER }])).catch(() => "unavailable" as const);
    if (r !== "ok") throw new JobRefusedError(r === "exhausted" ? "over_budget" : "budget_unavailable");
  }

  /** @internal */
  async read(env: unknown): Promise<ReadEvent> {
    const e = await readJobEvent(env, this.resolver, { now: () => this.now() });
    if ("reason" in e) throw new JobRefusedError(e.reason);
    return e;
  }
  /** @internal */
  async sign(body: Record<string, unknown> & { event: JobEventKind }, to: string, binds: JobEvent | null, ts = this.now()): Promise<AnyEnvelope> {
    const content = jcs({ vernot_job: 1, ...body }), type = JOB_MESSAGE_TYPE[body.event], decision = ANSWERS[body.event];
    const msg: VernotJ = decision && binds
      ? await acceptanceMessage({ envelope: binds.envelope, msg: binds.msg, keyId: to }, decision, { type, content, now: () => ts })
      : { id: freshId("job"), type, content, confidence: null, metadata: {}, timestamp: new Date(ts).toISOString(), signature: "" };
    return this.options.vernot.sign(msg, to);
  }

  /**
   * Takes events from the other company: one, or a whole record. Safe to call twice with the same
   * ones, in any order. Every event is checked; a refused one changes nothing.
   *
   * `ours`: also take back entries this key signed itself that are not here, for a program that lost what it saved.
   * Signing on without them would contradict them. `arrived`: when a mailbox had each entry, by hash.
   */
  async receive(x: unknown, o: { ours?: boolean; arrived?: Record<string, number> } = {}): Promise<ReceiveReport> { return this.intake(x, false, o.ours, {}, o.arrived); }
  /** Puts back jobs you saved, after a restart. `kept`: every entry was judged here when it came in, so one the mailbox's times speak against since still loads (JobLog.odd). */
  async load(record: unknown[], arrived: Record<string, number> = {}, posted: Record<string, number> = {}, o: { kept?: boolean } = {}): Promise<ReceiveReport> { return this.intake(record, true, true, arrived, posted, o.kept); }
  /** For a record we kept: every entry was checked when it came in, so a key reported stolen since does not undo it. */
  private readonly kept: KeyResolver = { resolve: async (id) => { const r = await Promise.resolve().then(() => this.resolver.resolve(id)).catch(() => this.trusted.get(id) ?? null); return r && { ...r, revoked_at: null, expires_at: null }; } };

  private async intake(x: unknown, own: boolean, ours = false, arrived: Record<string, number> = {}, posted: Record<string, number> = {}, kept = false): Promise<ReceiveReport> {
    const rep: ReceiveReport = { added: 0, waiting: 0, refused: [], jobs: [] };
    const touched = new Set<Job>();
    let todo: ReadEvent[] = [];
    for (const envelope of Array.isArray(x) ? x : [x]) {
      const e = await readJobEvent(envelope, own ? this.kept : this.resolver, { now: () => this.now(), kept: own });
      if ("reason" in e) rep.refused.push({ reason: e.reason, envelope }); else todo.push(e);
    }
    const read = todo;
    for (let moved = true; moved && todo.length;) {
      moved = false;
      const later: ReadEvent[] = [];
      for (const e of todo) {
        const signed = ours && e.event === "offer" && read.some((x) => x.signer === this.keyId && x.body.job === e.hash), r = await this.takeOne(e, own, ours, { arrived: arrived[e.hash], posted: posted[e.hash], ...(kept ? { kept } : {}) }, signed);
        if (r.status === "waiting") { later.push(e); continue; }
        moved = true;
        if (r.job) touched.add(r.job);
        if (r.status === "added") rep.added++;
        if (r.status === "refused") rep.refused.push({ reason: r.reason!, ...(r.job ? { job: r.job.id } : {}), envelope: e.envelope });
      }
      todo = later;
    }
    rep.waiting = todo.length;
    rep.jobs = [...touched];
    if (rep.jobs.length === 1) rep.job = rep.jobs[0];
    if (!own) for (const j of rep.jobs) await this.cancelUnder(j);
    return rep;
  }

  private async takeOne(e: ReadEvent, own: boolean, ours: boolean, at: EntryTimes, signed = false): Promise<{ status: string; reason?: string; job?: Job }> {
    if (e.event === "offer" && !this.jobs.has(e.hash)) {
      const t = e.body.terms as JobTerms;
      if (t.buyer.key_id !== e.signer || t.worker.key_id !== e.to) return { status: "refused", reason: "not_a_party" };
      // An open offer is for whoever holds its invite, or already signed in it.
      const open = isOpen(t) && (signed || this.invites.has(e.to));
      if (!open && (ours ? ![e.signer, e.to].includes(this.keyId) : e.to !== this.keyId)) return { status: "refused", reason: "not_for_us" };
      if (!own && e.ts > this.now() + 30_000) return { status: "refused", reason: "time_in_future" };
      const job = new Job(this, new JobLog(e)), mine = e.signer === this.keyId;
      note(job.log, e.hash, at, mine ? undefined : this.now());
      if (!own) {
        const bad = mine ? null : await job.authorityProblem(e, ARCHIVE_LEDGER);
        if (bad) return { status: "refused", reason: bad };
        await this.saveJob(job);
        // A second copy may have come in while we checked.
        if (this.jobs.has(job.id)) return { status: "duplicate", job: this.jobs.get(job.id) };
      }
      if (mine && !this.options.budget?.ledger) await this.reserve(t.max_total, t.currency).catch(() => {});
      this.jobs.set(job.id, job);
      return { status: "added", job };
    }
    const job = this.jobs.get(e.event === "offer" ? e.hash : (e.body.job as string));
    if (!job) return { status: "waiting" };
    return { ...(await job.take(e, own, ours, at)), job };
  }

  /** A cancelled job takes the smaller jobs under it with it. */
  private async cancelUnder(j: Job): Promise<void> {
    if (!j.state().cancelledBy.length) return;
    for (const c of this.jobs.values()) {
      if (c.log.offer.body.terms && (c.log.offer.body.terms as JobTerms).parent?.job === j.id && c.role === "buyer") await c.cancel("The larger job was cancelled.").catch(() => {});
    }
  }
  /** @internal */
  async afterCancel(j: Job): Promise<void> { await this.cancelUnder(j); }
}

/** Moves that go further with the other company, so not with a key that was reported stolen. */
const NEW_GROUND: JobEventKind[] = ["accept", "start", "change", "agree", "confirm", "paid", "close", "agree_close", "funded"];

/** What time it is for judging whether an entry after the offer comes from the future: ours, or the mailbox's when it had the entry, whichever is later. A device that is behind still hears so at the offer. */
const clock = (now: number, at: EntryTimes) => Math.max(now, at.posted ?? 0);

export function jobDesk(o: JobDeskOptions): JobDesk { return new JobDesk(o); }

export class Job {
  private readonly lock = new Lock();
  readonly role: JobParty;
  /** The last error from `send`, until one goes through. */
  sendError: unknown;

  /** @internal */
  constructor(readonly desk: JobDesk, readonly log: JobLog) { this.role = log.keys.buyer === desk.keyId ? "buyer" : "worker"; }

  get id(): string { return this.log.id; }
  /** True once no more work can be done: confirmed, ended early, declined, cancelled, expired, or two versions exist. Money may still be on its way. */
  get ended(): boolean { return ["confirmed", "closed", "declined", "cancelled", "expired", "forked"].includes(this.state().status); }
  get partner(): string { return this.log.keys[this.role === "buyer" ? "worker" : "buyer"]; }
  state(): JobState {
    const s = this.log.state(this.desk.now());
    // The money may have gone already, so nothing is okay to pay here until a person has compared the two. The worker still reads what is owed.
    return this.role === "buyer" && s.pay?.status === "okay" && s.pay.stray ? { ...s, pay: { ...s.pay, status: "held", why: PAID_ASIDE } } : s;
  }
  private made?: { of: string; key: PrivateKey | null };
  /**
   * Extra private: the key both companies hold once both signed. Undefined: there is none, or not yet. Null: the acceptance
   * doesn't fit the offer, so the two sides can't read each other's entries.
   */
  privateKey(): PrivateKey | null | undefined {
    const p = this.log.private;
    if (!p) return undefined;
    const of = `${p.worker}|${p.yes.kem}|${p.yes.check}`;
    if (this.made?.of !== of) this.made = { of, key: privateKey(this.desk.options.vernot.config.identity, this.role, this.id, p.offer, p.yes, p.worker) };
    return this.made.key;
  }
  /** Every signed event, both sides, in order. Send it, save it, or give it to anyone to check with verifyJob(). */
  record(): AnyEnvelope[] { return this.log.record(); }

  /** Worker: signs that you take the job. Refused if any step is one you do not know. */
  /** `checks`: what was checked about either company, for the record. */
  async accept(o: { checks?: JobCheck[] } = {}): Promise<void> {
    const half = this.log.offer.body.terms as JobTerms, mine = half.private ? { private: this.desk.ownPrivate(() => privateYes(this.desk.options.vernot.config.identity, this.id, half.private!)) } : {};
    await this.put("accept", { ...(o.checks?.length ? { checks: o.checks } : {}), ...mine }, async () => this.knows(this.state().terms) ?? this.authorityProblem(this.log.offer, this.desk.options.authority?.ledger));
  }
  async decline(reason?: string): Promise<void> { await this.put("decline", { reason }); }

  /**
   * Runs one step. Limits are checked and the start is signed and saved first, so a crash leaves a
   * step that shows as started, never one that ran unseen. Throws JobRefusedError if it may not run.
   */
  async do(step: string, args: unknown = {}, o: { amount?: number; run?: StepKind["run"] } = {}): Promise<StepOutcome> {
    const run = o.run ?? this.desk.kind(this.step(step).kind)?.run;
    if (!run && this.step(step).kind !== SUBJOB_KIND) throw new JobRefusedError(`unknown_step: ${this.step(step).kind}`);
    const { start, amount, ctx } = await this.open(step, args, o.amount);
    let r: unknown;
    try { r = await run!({ ...ctx(start.hash), cancelled: () => this.state().cancelledBy.length > 0 }); } catch (e) { return this.shut(start.hash, amount, null, { failed: e }); }
    return this.shut(start.hash, amount, r);
  }
  /**
   * The first half of do(), for work that happens outside this program: checks the limits and signs that the step
   * started. Do the work only after it returns, then sign how it went with end().
   */
  async begin(step: string, args: unknown = {}, o: { amount?: number } = {}): Promise<void> { await this.open(step, args, o.amount); }
  /** Signs how a step you began went. `result` is what do() would get from the tool: a value, or outcome(). It may come after a restart. */
  async end(step: string, result: unknown): Promise<StepOutcome> {
    const s = this.log.openStart(step);
    if (!s) throw new JobRefusedError("step_not_started");
    return this.shut(s.hash, s.amount, result, { mayRetry: true });
  }

  private async open(step: string, args: unknown, given: number | undefined) {
    const s = this.step(step), amount = given ?? 0;
    if (s.kind === SUBJOB_KIND) throw new JobRefusedError("use job.subcontract() for this step");
    // Left out, the step would count as free, and nobody would notice until the bill.
    if (given === undefined && s.max_amount) throw new JobRefusedError(`say what step ${step} costs: { amount }, up to ${s.max_amount}, or 0`);
    const kind = this.desk.kind(s.kind);
    if (!kind) throw new JobRefusedError(`unknown_step: ${s.kind}`);
    const signedArgs = s.kind === AGREEMENT_KIND ? { text_sha256: sha256Text((s.input as { text: string }).text) } : args;
    if (!valueOk(signedArgs)) throw new JobRefusedError("args are too big or not JSON");
    const fixed = JSON.parse(jcs(signedArgs)) as unknown;
    // The tool gets its own copy of exactly what was signed.
    const ctx = (start = "") => ({ job: this.id, step, start, input: structuredClone(s.input), args: structuredClone(fixed), amount });
    const start = await this.put("start", { step, args: fixed, amount }, async () => (await kind.check?.(ctx())) ?? null);
    return { start, amount, ctx };
  }
  /** `mayRetry`: a result that lacks something is refused unsigned, so it can be given again whole. */
  private async shut(start: string, amount: number, r: unknown, o: { failed?: unknown; mayRetry?: boolean } = {}): Promise<StepOutcome> {
    let out: unknown = null, used = amount, reason: StepFailure | null = null, error: unknown, proof: StepProof | undefined;
    if ("failed" in o) { reason = "failed"; error = o.failed; } else {
      out = (r instanceof Outcome ? r.out : r) ?? null;
      if (r instanceof Outcome) { used = r.spent ?? amount; proof = r.proof && (JSON.parse(JSON.stringify(r.proof)) as StepProof); }
    }
    if (!Number.isSafeInteger(used) || used < 0 || used > amount) { reason = "over_amount"; error = new Error(`the step says it spent ${used} of ${amount}`); used = amount; }
    const plain = valueOk(out), broken = !reason && (plain ? this.log.outProblem(start, out) : "the result is too big or not JSON");
    if (broken) { reason = "bad_result"; if (o.mayRetry) error = new Error(broken); }
    if (!reason) {
      const lacks = await this.log.proofProblem(start, proof, this.desk.resolver, this.desk.now());
      if (lacks) { reason = "missing_proof"; error = new Error(`the step still needs ${lacks}`); }
    }
    if (reason && o.mayRetry) throw new JobRefusedError(`${reason}: ${(error as Error).message}`);
    // The tool's own error text stays here: it may hold things the other company should not read.
    await this.put("result", { start, ok: !reason, spent: reason ? amount : used, ...(plain && reason !== "failed" ? { out: JSON.parse(jcs(out)) } : {}), ...(proof && !reason ? { proof } : {}), ...(reason ? { reason } : {}) });
    return reason ? { ok: false, reason, ...(error !== undefined ? { error } : {}) } : { ok: true, out };
  }

  /** Closes a step that started but whose result is not known, for example after a crash. What it reserved stays counted as spent. */
  async abandon(step: string, reason = "The result is not known."): Promise<void> {
    const s = this.log.openStart(step);
    if (!s) throw new JobRefusedError("step_not_started");
    await this.put("result", { start: s.hash, ok: false, spent: s.amount, reason });
  }

  /** Results the other company waits for you to check. */
  toCheck(): ReturnType<JobLog["toCheck"]> { return this.log.toCheck(this.role); }
  /** Signs that you checked a step of the other company: it is as they say (`how` says how you know), or it is not. A no means the step did not work and may be tried again. */
  async check(step: string, c: { ok: true; how?: string } | { ok: false; reason: string }): Promise<void> {
    const r = this.toCheck().find((x) => x.step === step);
    if (!r) throw new JobRefusedError(`nothing to check: ${step}`);
    if (!c.ok && this.state().steps[step].unanswered) throw new JobRefusedError(`the agreed time to answer ${step} ran out, so it counts as approved. If it is wrong, open a dispute and say why`);
    await this.put("check", { start: r.start, ...c });
  }
  /** Runs your own `verify` on every result that waits for you, and signs what it found. A no that comes after the agreed silence is only told to you: open a dispute. A step without one stays for you to check() yourself. A check that throws signs nothing. */
  async checkResults(): Promise<{ step: string; ok: boolean }[]> {
    const done: { step: string; ok: boolean }[] = [];
    for (const { start, kind, ...r } of this.toCheck()) {
      const verify = this.desk.kind(kind)?.verify;
      if (!verify) continue;
      const how = await verify({ job: this.id, input: structuredClone(this.step(r.step).input), ...structuredClone(r) });
      if (how !== false || !this.state().steps[r.step].unanswered) await this.put("check", { start, ...(how === false ? { ok: false, reason: "Our own check did not find it." } : { ok: true, how }) });
      done.push({ step: r.step, ok: how !== false });
    }
    return done;
  }

  /** Worker: says every step is done. The buyer still has to confirm; silence is never taken as a yes. */
  async finish(): Promise<void> { await this.put("done", {}); }
  /** Buyer: signs that the work arrived as agreed. */
  async confirm(): Promise<void> { await this.put("confirm", {}); }
  /**
   * Buyer: once the terms say the money is owed, calls your payment system and signs that you did. VERNOT
   * never touches the money. Safe to call again: nothing happens after it worked, and if your system fails
   * or the agent stops half way, the next call sends the same idempotencyKey. `send` may return its reference.
   * `settled`: a person compared an earlier payment (JobPay.stray) with what is owed, and only the rest is still to pay.
   */
  pay(send: (p: OkayToPay) => string | void | Promise<string | void>, o: { settled?: boolean } = {}): Promise<JobPay> {
    this.paying ??= (async () => {
      const now = () => (o.settled ? this.log.state(this.desk.now()) : this.state()), s = now(), p = s.pay;
      if (this.role !== "buyer") throw new JobRefusedError("only the buyer can do this");
      if (!p) throw new JobRefusedError("these terms do not say when to pay");
      if (p.status === "sent" || p.status === "received") return p;
      if (p.status !== "okay") throw new JobRefusedError(`not okay to pay: ${p.why}`);
      // Before any money: the same people, the same checks as the signed entry that follows.
      const early = this.log.wouldRefuse("buyer", "paid", { amount: p.amount }, this.desk.now());
      if (early) throw new JobRefusedError(early);
      const yes = await this.desk.ask(this.log.ask("buyer", "paid", { amount: p.amount }));
      const again = now().pay;
      if (again?.status !== "okay" || again.amount !== p.amount) throw new JobRefusedError(`not okay to pay: ${again?.why ?? "it changed while you were asked"}`);
      const ref = p.amount ? await send({ job: this.id, title: s.terms.title, amount: p.amount, ...(p.stray ? { paid_before: p.stray } : {}), currency: s.terms.currency!, to: s.terms.worker, idempotencyKey: `vernot-job-${this.id}` }) : undefined;
      await this.put("paid", { amount: p.amount, ...(ref ? { ref: Array.from(ref).slice(0, 200).join("") } : {}), ...yes });
      return this.state().pay!;
    })().finally(() => { this.paying = undefined; });
    return this.paying;
  }
  private paying?: Promise<JobPay>;
  /**
   * Buyer: asks your own budget, ERP or card system to set the job's total aside, then signs that it did. With
   * `pay.funds_first` no worker step starts before this. `check` returns its reference, or false for no.
   */
  async setAside(check: (p: { job: string; title: string; amount: number; currency: string; idempotencyKey: string }) => string | void | false | Promise<string | void | false>): Promise<void> {
    const t = this.state().terms, amount = t.max_total, early = this.log.wouldRefuse(this.role, "funded", { amount }, this.desk.now());
    if (early) throw new JobRefusedError(early);
    const ref = await check({ job: this.id, title: t.title, amount, currency: t.currency!, idempotencyKey: `vernot-job-${this.id}-budget-${amount}` });
    if (ref === false) throw new JobRefusedError("your budget system said no");
    await this.put("funded", { amount, ...(ref ? { ref: Array.from(ref).slice(0, 200).join("") } : {}) });
  }
  /** Buyer: offers to end the job here for this amount: part of the work, a job that was cancelled, or a dispute. Nothing changes until the worker agrees. */
  async close(o: { amount: number; reason?: string }): Promise<void> { await this.put("close", { amount: o.amount, reason: o.reason }); }
  /** Worker: agrees to end the job for the amount the buyer offered. */
  async agreeClose(): Promise<void> { await this.put("agree_close", {}); }
  async refuseClose(reason?: string): Promise<void> { await this.put("refuse_close", { reason }); }
  /** Worker: signs that the money arrived. */
  async received(): Promise<void> { await this.put("received", {}); }
  async cancel(reason?: string): Promise<void> { await this.put("cancel", { reason }); await this.desk.afterCancel(this); }
  async dispute(reason: string): Promise<void> { await this.put("dispute", { reason }); }
  /** Closes a dispute you opened. */
  async settle(): Promise<void> { await this.put("settle", {}); }
  /** Words, signed into the record. They change nothing. */
  async note(text: string): Promise<void> { await this.put("note", { text }); }

  /** Buyer: offers new terms for a running job: add, swap or drop steps, move the date, change the total. Nothing changes until the worker agrees. */
  async change(p: { steps?: JobStep[]; maxTotal?: number; finishBy?: string; limits?: JobLimit[]; title?: string }): Promise<void> {
    const t = this.state().terms;
    const terms: JobTerms = JSON.parse(JSON.stringify({ ...t, steps: p.steps ?? t.steps, max_total: p.maxTotal ?? t.max_total, finish_by: p.finishBy ?? t.finish_by, limits: p.limits ?? t.limits, title: p.title ?? t.title }));
    // accept_by is history by now; it only has to stay before finish_by.
    if (Date.parse(terms.finish_by) < Date.parse(terms.accept_by)) terms.accept_by = terms.finish_by;
    const bad = termsProblem(terms);
    if (bad) throw new JobRefusedError(`bad_terms: ${bad}`);
    await this.put("change", { terms }, async () => {
      const p1 = this.knows(terms) ?? this.outsideParent(terms);
      if (p1) return p1;
      const refused = this.log.wouldRefuse(this.role, "change", { terms }, this.desk.now());
      if (refused) return refused;
      if (terms.max_total > t.max_total) await this.desk.reserve(terms.max_total - t.max_total, terms.currency);
      return null;
    });
  }
  async agree(): Promise<void> {
    await this.put("agree", {}, async () => {
      const c = this.log.target("agree");
      return !c ? "no change to answer" : this.knows(c.body.terms as JobTerms) ?? this.authorityProblem(c, this.desk.options.authority?.ledger);
    });
  }
  async refuseChange(reason?: string): Promise<void> { await this.put("refuse_change", { reason }); }

  /**
   * Hands a `subjob@1` step to another company as a job of its own. It cannot spend more, run
   * longer, use other kinds of step or drop a limit of this job. Its total counts here in full
   * until closeSubjob().
   */
  async subcontract(step: string, o: Omit<OfferOptions, "currency">): Promise<Job> {
    const s = this.step(step), t = this.state().terms;
    if (s.kind !== SUBJOB_KIND) throw new JobRefusedError(`step ${step} is not a ${SUBJOB_KIND}`);
    const mine = t.limits ?? [], extra = (o.limits ?? []).filter((l) => !mine.some((m) => jcs(m) === jcs(l)));
    const limits = [...mine, ...extra], amount = o.maxTotal ?? 0;
    const probe: SubjobArgs = { job: "0".repeat(64), worker: o.to, max_total: amount, ...(amount ? { currency: t.currency } : {}), finish_by: o.finishBy, kinds: kindsOf({ ...t, steps: o.steps }), limits };
    const early = subjobProblem(t, s, probe) ?? this.log.wouldRefuse(this.role, "start", { step, args: probe, amount }, this.desk.now());
    if (early) throw new JobRefusedError(early);
    const child = await this.desk.draft({ ...o, limits, ...(amount ? { currency: t.currency } : {}) }, { job: this.id, step });
    // This job records the smaller one before anyone outside can see it.
    await this.put("start", { step, args: { ...probe, job: child.id }, amount });
    return this.desk.release(child);
  }
  /** Writes how the smaller job ended into this one. It worked only if you confirmed it. */
  async closeSubjob(step: string): Promise<void> {
    const s = this.log.openStart(step), child = s && this.desk.jobs.get((s.args as SubjobArgs).job);
    if (!s || !child) throw new JobRefusedError("no smaller job is open for this step");
    const c = child.state(), over: JobStatus[] = ["confirmed", "closed", "cancelled", "declined", "expired", "forked"];
    if (!over.includes(c.status)) throw new JobRefusedError(`the smaller job is still ${c.status}`);
    const ok = c.status === "confirmed";
    // An offer that lapsed can still have an acceptance on its way, so its total stays counted.
    await this.put("result", { start: s.hash, ok, spent: c.closed ? c.closed.amount : ok || c.status === "declined" ? c.reserved : s.amount, out: { status: c.status }, ...(ok ? {} : { reason: "failed" }) });
  }

  private step(id: string): JobStep {
    const s = this.state().terms.steps.find((x) => x.id === id);
    if (!s) throw new JobRefusedError(`unknown_step: ${id}`);
    return s;
  }
  private knows(t: JobTerms): string | null { const u = this.desk.unknownKinds(t); return u.length ? `unknown_step: ${u.join(", ")}` : null; }
  /** A smaller job's new terms must stay inside what the larger job recorded for it. */
  private outsideParent(t: JobTerms): string | null {
    if (!t.parent) return null;
    const p = this.desk.jobs.get(t.parent.job), a = p?.log.openStart(t.parent.step)?.args as SubjobArgs | undefined;
    if (!p || !a || a.job !== this.id) return "the larger job is not open here";
    return withinSubjob(t, a);
  }

  /** @internal Whether the signer of an offer, change or accept was allowed to make it (spec 12.8). */
  async authorityProblem(e: ReadEvent | JobEvent, ledger?: GrantLedger): Promise<string | null> {
    const a = this.desk.options.authority;
    if (!a || !["offer", "change", "accept"].includes(e.event)) return null;
    const t = (e.body.terms as JobTerms | undefined) ?? this.state().terms;
    const r = await checkMessageDelegation(e.msg, "signer" in e ? e.signer : this.log.keys[e.by], {
      action: `job:${e.event}`, recipient: this.desk.keyId,
      args: { max_total: t.max_total, currency: t.currency ?? null, finish_by: t.finish_by, kinds: kindsOf(t) },
    }, { resolver: this.desk.resolver, trustedRoots: a.trustedRoots, required: a.required ?? true, grantStatus: a.grantStatus, ledger, at: this.desk.now() });
    return r.ok ? null : r.reason;
  }

  /** @internal An event from outside. */
  take(e: ReadEvent, own: boolean, ours = own, at: EntryTimes = {}): Promise<{ status: string; reason?: string }> {
    return this.lock.run(async () => {
      const mine = e.signer === this.desk.keyId;
      if (!ours && mine && !this.log.has(e.hash)) return { status: "refused", reason: "ours_but_not_here: load your saved record first" };
      if (!own && !mine && e.event === "accept" && !this.log.has(e.hash)) { const bad = await this.authorityProblem(e, this.desk.options.authority?.ledger); if (bad) return { status: "refused", reason: bad }; }
      const whole = !this.log.fork, r = await this.log.add(e, own ? Infinity : clock(this.desk.now(), at), at.kept);
      if (r.status === "added") note(this.log, e.hash, at, mine ? undefined : this.desk.now());
      // The proof of two stories has to outlive this program.
      if (whole && this.log.fork && !own) await this.desk.saveJob(this).catch(() => undefined);
      if (r.status === "added" && !own) {
        try { await this.desk.saveJob(this); } catch { this.log.dropLast(r.event.by, r.event.hash); return { status: "refused", reason: "save_failed" }; }
      }
      return r;
    });
  }

  /**
   * @internal Takes back our newest entries from place `n` on, which nobody has seen: another program with our key signed
   * that place first. Nothing happens unless `unseen` says so of every one of them.
   */
  takeBack(n: number, unseen: (hash: string) => boolean): Promise<JobEventKind[]> {
    return this.lock.run(async () => {
      const last = this.log.events().filter((e) => e.by === this.role && e.n >= n);
      if (!last.every((e) => unseen(e.hash))) return [];
      for (const e of [...last].reverse()) this.log.dropLast(this.role, e.hash);
      return last.map((e) => e.event);
    });
  }

  /** Judges, signs, saves, then sends one event of ours. */
  private async put(event: JobEventKind, fields: Record<string, unknown>, also?: () => Promise<string | null>): Promise<JobEvent> {
    const halted = this.desk.options.halted?.(this.id);
    if (halted) throw new JobRefusedError(halted);
    // Work already done keeps its results. Offline we can't know, and go on.
    if (NEW_GROUND.includes(event) && (await Promise.resolve().then(() => this.desk.resolver.resolve(this.partner)).catch(() => null))?.revoked_at) throw new JobRefusedError("the other company's key was reported stolen");
    if ((APPROVABLE as readonly string[]).includes(event) && !("approved" in fields)) {
      const ask = this.log.ask(this.role, event as ApprovableEvent, JSON.parse(JSON.stringify(fields)) as Record<string, unknown>, this.desk.keyId);
      if (this.desk.options.approve || ask.needs.length) {
        // A person can take hours, so nothing waits on them: ask first, then judge everything again.
        const early = this.log.wouldRefuse(this.role, event, ask.what, this.desk.now());
        if (early) throw new JobRefusedError(early);
        fields = { ...fields, ...(await this.desk.ask(ask)) };
      }
    }
    return this.lock.run(async () => {
      const body = JSON.parse(JSON.stringify(fields)) as Record<string, unknown>;
      // Never earlier than what we have already seen, if the other clock runs ahead.
      const ts = Math.max(this.desk.now(), ...[this.log.last("buyer")?.ts ?? 0, this.log.last("worker")?.ts ?? 0]);
      const bad = this.log.wouldRefuse(this.role, event, body, ts) ?? (await also?.()) ?? null;
      if (bad) throw new JobRefusedError(bad);
      const last = this.log.last(this.role), seen = this.log.last(this.role === "buyer" ? "worker" : "buyer");
      const binds = this.log.target(event);
      const env = await this.desk.sign({ ...body, ...(await this.desk.useInvite(this)), event, job: this.id, n: last ? last.n + 1 : 0, prev: last?.hash ?? null, seen: seen?.hash ?? null }, this.partner, binds, ts);
      const r = await this.log.add(await this.desk.read(env), ts);
      if (r.status !== "added") throw new JobRefusedError(r.status === "refused" ? r.reason : r.status);
      try { await this.desk.saveJob(this); } catch (e) { this.log.dropLast(this.role, r.event.hash); throw e; }
      await this.deliver(env);
      return r.event;
    });
  }
  /** @internal */
  async deliver(env: AnyEnvelope): Promise<void> {
    if (!this.desk.options.send) return;
    try { await this.desk.options.send(env, this.partner, this.id); this.sendError = undefined; } catch (e) { this.sendError = e; }
  }
}

interface EntryTimes { arrived?: number; posted?: number; /** From our own saved copy. */ kept?: boolean }
/** Keeps when an entry came in, and when the mailbox had it if it did. `now` is for one of the other side's that came another way. */
function note(log: JobLog, hash: string, at: EntryTimes, now?: number): void {
  const came = at.arrived ?? now;
  if (came !== undefined) log.arrived.set(hash, came);
  if (at.posted !== undefined) log.hadAt(hash, at.posted);
}

function withinSubjob(t: JobTerms, a: SubjobArgs): string | null {
  if (t.max_total > a.max_total || (t.max_total > 0 && t.currency !== a.currency)) return "the smaller job may spend more than its step";
  if (Date.parse(t.finish_by) > Date.parse(a.finish_by)) return "the smaller job ends later than its step says";
  if (kindsOf(t).some((k) => !a.kinds.includes(k))) return "the smaller job uses a step its larger job did not allow";
  const has = new Set((t.limits ?? []).map((l) => jcs(l)));
  return a.limits.some((l) => !has.has(jcs(l))) ? "the smaller job drops a limit of the larger one" : null;
}

export interface VerifyJobOptions {
  now?: () => number;
  /** A time you trust each event existed by, for example from its checked stamp. Lets a record outlive a revoked key. */
  trustedTime?(envelope: AnyEnvelope): string | number | undefined;
  /** When the mailbox had each entry, by hash, in milliseconds. It decides what came first where the two companies crossed, and when silence ran out. It is the word of whoever gives it to you. */
  posted?: Record<string, number>;
}
export interface JobReport {
  ok: boolean; problems: string[]; state?: JobState;
  /** The events that count, in the one order every reader gets. */
  events?: JobEvent[];
}

/** Checks a job's record with only the two companies' public keys. Works offline. */
export async function verifyJob(record: unknown, peers: KeyRecord[] | KeyResolver, o: VerifyJobOptions = {}): Promise<JobReport> {
  const resolver = Array.isArray(peers) ? new StaticKeyResolver(peers) : peers, now = o.now ?? Date.now, problems: string[] = [];
  if (!Array.isArray(record) || !record.length || record.length > 1100) return { ok: false, problems: ["not a job record"] };
  const events: ReadEvent[] = [];
  for (const [i, env] of record.entries()) {
    const e = await readJobEvent(env, resolver, { now, trustedTime: o.trustedTime?.(env as AnyEnvelope) });
    if ("reason" in e) problems.push(`event ${i}: ${e.reason}`); else events.push(e);
  }
  const offer = events.find((e) => e.event === "offer");
  if (!offer) return { ok: false, problems: [...problems, "no offer"] };
  let log: JobLog;
  try { log = new JobLog(offer); } catch { return { ok: false, problems: [...problems, "the offer is not signed by its buyer"] }; }
  const had = Object.entries(o.posted ?? {}).filter(([h, t]) => Number.isFinite(t) && events.some((e) => e.hash === h));
  for (const [h, t] of had) log.hadAt(h, t);
  let todo = events;
  for (let moved = true; moved && todo.length;) {
    moved = false;
    const later: ReadEvent[] = [];
    for (const e of todo) {
      const r = await log.add(e, now());
      if (r.status === "waiting") later.push(e); else moved = true;
      if (r.status === "refused") problems.push(`${e.event} (${e.hash.slice(0, 8)}): ${r.reason}`);
    }
    todo = later;
  }
  if (todo.length) problems.push(`${todo.length} events refer to others that are missing`);
  return { ok: problems.length === 0, problems, state: log.state(now()), events: log.events() };
}

/** Checks that a smaller job is the one a larger job's step names, and stayed inside it. Verify both records first. */
export function checkSubjob(parent: JobState, step: string, child: JobState): string | null {
  const a = parent.steps[step]?.args as SubjobArgs | undefined;
  if (!a || a.job !== child.id) return "not the job this step names";
  if (child.terms.parent?.job !== parent.id || child.terms.parent.step !== step) return "the smaller job names another parent";
  if ((child.terms.worker.invite ?? child.terms.worker.key_id) !== a.worker || child.terms.buyer.key_id !== parent.terms.worker.key_id) return "the smaller job is between other companies";
  return withinSubjob(child.terms, a);
}

export type { JobEventKind, JobLimit, JobParty, JobPay, JobState, JobStatus, JobStep, JobTerms, StepProof, StepState, SubjobArgs, Caveat };
export { approveMove, codeHash, fileProof, newStepCode, witnessStep } from "./jobLog";
export type { ApprovableEvent, ApprovalAsk, Approved, ConfirmedBy, JobApproval, JobPersonRule, ProofFile, ProofNeeds, WitnessProof } from "./jobLog";
