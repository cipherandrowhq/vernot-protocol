/**
 * A signed, hash-chained record of what an agent did, for the framework drop-ins
 * (wrap/langchain.ts, wrap/openaiAgents.ts). Same records as the Python `vernot.trail`.
 *
 * Each tool call, tool result, handoff and final answer becomes one VERNOT message signed
 * by the agent's key. Every message carries the trail id, its sequence number and the
 * SHA-256 of the previous message's wire, so an edited, dropped or reordered record shows
 * up in verifyTrail. A chain alone cannot show records cut from the END: seal() signs a closing
 * record that names the record count, and verifyTrail({ requireSealed: true }) refuses a trail
 * without it (or pass `head`, the last wire_sha256 you were given). With a Stamper, each wire is
 * also stamped into a receipt log, and verifyTrail({ receipts }) checks those receipts and judges
 * the key at the receipt's trusted time, so a stamped trail still verifies after the key expires.
 */
import { vernot as makeVernot, freshId, type Vernot, type VernotConfig, type AnyEnvelope } from "./sdk";
import { jcs, signedContent, fromEnvelope, type VernotEnvelope } from "./mcpEnvelope";
import { isSignedJ, verifySignedJ } from "./signedJ";
import { verifyVernot, StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { bytesToHex } from "./codebook";
import { checkedReference, stampAndWait, type StampOptions, type Stamper, type StampOutcome } from "./stampQueue";
import { cleanSummary, signSummary, stampDigest } from "./receipts/summaryLine";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions } from "./receipts/attestation";
import { approvalHash, parseApproval, verifyApproval, type ApprovalCheckOptions, type ApprovalDecision, type HumanApproval } from "./approval";
import type { SpendLimit } from "./spendLimit";
import { stopState, type StopAnswer, type StopState } from "./stopState";
import { AgentStoppedError, StopUnknownError, ToolRefusedError } from "./toolRefused";
import { checkProvenance, type ModelProvenance, type ProvenanceExpect } from "./provenance";

export const TRAIL_KEY = "vernot_trail";
/** The trail of an approved call that ran in a later start of the program. The name lets a report find it beside the request. */
export const lateTrailId = (approval: string): string => `approved_${approval}`;
export type StampMode = "best_effort" | "required" | "ends";
/** task_result is used only for the closing record that seal() signs. */
export type TrailKind = "tool_call" | "tool_result" | "handoff" | "agent_output" | "task_result" | "approval_granted" | "approval_denied";

export interface TrailRecord {
  trail: string;
  seq: number;
  kind: TrailKind;
  signed_at: string;
  wire_sha256: string;
  envelope: AnyEnvelope;
  /**
   * Redactable trails only: the values the signed message holds as salted digests, and the
   * salts. Not signed themselves; verifyTrail checks each value against its digest. Drop
   * both to share a trail (redactTrail).
   */
  values?: Record<string, unknown>;
  salts?: Record<string, string>;
  stamp?: { status: string; receipt?: unknown; id?: string; reason?: string };
  /** Approval records only: the person's signed approval (spec 12.10). The record signs its hash. */
  approval?: HumanApproval;
}

export interface TrailOptions {
  /** Who the records are addressed to (an auditor's key_id). Default: the agent's own key_id. */
  to?: string;
  /** Stamp every record. Needs the binary format. */
  stamper?: Stamper;
  /**
   * "best_effort" (default): stamping runs beside the agent. A tool call only waits to hear whether the agent was stopped (`stopCheck`).
   * "required": each record waits for its receipt, and a failed stamp throws
   * `stamp_failed`, so the framework stops before the tool runs.
   * "ends": stamps only the first record and the closing record (seal), beside the agent. The
   * closing record chains to every record before it, so two stamps cover the whole trail.
   */
  stamp?: StampMode;
  /**
   * With a stamper: called with each signed record before its stamp is sent, so it can be saved while the stamp is on its
   * way (onRecord gets it again once it is final). An error from it is ignored. For a file, see TrailFile.
   */
  onSigned?: (rec: TrailRecord) => void | Promise<void>;
  /** Called with each record once it is final (signed, and stamped if a stamper is set). */
  onRecord?: (rec: TrailRecord) => void | Promise<void>;
  /** Called with the stamp id and receipt of a record that was final before its receipt came, also one of an earlier run whose queue was saved. For a file, see TrailFile.late. */
  onLateReceipt?: (stampId: string, receipt: unknown) => void;
  trailId?: string;
  /**
   * Sign SHA-256 digests of arguments and outputs instead of the values, and keep the values
   * beside each record in `values`. Tool names, order and errors stay signed in the clear, so
   * a copy with the values removed still verifies (see redactTrail).
   */
  redactable?: boolean;
  /**
   * Your own reference for this job, such as an order number, sent with each of its receipts so you can find them in the
   * dashboard. Kept beside the receipts, never in them. Do not send names or other personal data. See StampOptions.reference.
   */
  reference?: string;
  /**
   * Readable summaries: one short line for each receipt, such as "Paid Northside Supply $120 for invoice 1042", that your
   * team reads in the dashboard. Return nothing for a step that needs no line. The line is signed with the agent's key and
   * LEAVES THIS COMPUTER: VERNOT Cloud keeps it only when an owner turned on Readable summaries. Leave out passwords, card
   * numbers and personal details. A longer line is cut at 200 characters.
   */
  summary?: (step: TrailStep) => string | null | undefined;
  /**
   * Which person or program asked the agent, such as the signed in user's email, or a function that returns it for each call.
   * Signed beside each tool call in your own record, and not sent to VERNOT. It is what your program says, so take it from your own sign in.
   */
  askedBy?: string | (() => unknown);
  /**
   * A spending limit (spendLimit). A call over it is signed, then a refusal is signed as its result, and `call` throws
   * SpendLimitError, so the framework never runs the tool.
   */
  limit?: SpendLimit;
  /**
   * With a stamper, each tool call first asks VERNOT Cloud whether someone pressed Stop for this agent, and waits for the
   * answer, 2 seconds at most. If so, `call` signs a refusal as the result and throws AgentStoppedError. The receipt is
   * made beside the tool and holds nothing up. When Cloud is slow or down, an agent nobody stopped keeps working. Default
   * true. It runs inside your own program, so it stops an agent that follows its code, not someone who can change that code.
   */
  stopCheck?: boolean;
  /**
   * For risky tools, such as payments: they run only once VERNOT Cloud said that nobody stopped the agent. While Cloud is
   * down, slower than 6 seconds or does not say so for any other reason, the call is refused and `call` throws
   * StopUnknownError. `["pay_invoice"]` names the tools, `true` means every tool. Default: none,
   * so your agent keeps working when Cloud can't be reached. Needs a stamper, and holds where `stopCheck` does.
   */
  blockIfUnsure?: boolean | string[];
}

/** What a `summary` function gets. For a result, `name` and `arguments` are those of the call it answers. */
export interface TrailStep { kind: TrailKind; name?: string; arguments?: unknown; output?: unknown; isError?: boolean }

const te = new TextEncoder();
const sha256Hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

export const SALTED_DIGEST = "sha256-salted-jcs";

/**
 * The digest a redactable trail signs in place of a value: SHA-256 of a random 128-bit salt
 * (hex), ":" and the value's JCS form. The salt stays with the value, so a shared trail
 * without values cannot be checked against guesses (an amount, a path).
 */
export async function valueDigest(x: unknown, salt: string): Promise<{ vernot_digest: typeof SALTED_DIGEST; sha256: string }> {
  return { vernot_digest: SALTED_DIGEST, sha256: await sha256Hex(te.encode(`${salt}:${jcs(x)}`)) };
}

const SALT_HEX = /^[0-9a-f]{32}$/;

/** The verdict for one kept value against the digest a record signs. */
export type ValueDigestVerdict = "ok" | "bad_salt" | "digest_mismatch" | "not_ijson";

/**
 * Checks a kept value and salt against the salted digest a redactable record signs:
 * "bad_salt" unless the salt is 32 lowercase hex characters (128 bits), "not_ijson" when the
 * value has no I-JSON form (for example an integer beyond 2^53 - 1), "digest_mismatch" when the
 * digest differs, else "ok". Same verdicts as the Python SDK's check_value_digest.
 */
export async function checkValueDigest(value: unknown, salt: unknown, signed: unknown): Promise<ValueDigestVerdict> {
  if (typeof salt !== "string" || !SALT_HEX.test(salt)) return "bad_salt";
  let want: Awaited<ReturnType<typeof valueDigest>>;
  try { want = await valueDigest(value, salt); } catch { return "not_ijson"; }
  try { return jcs(signed) === jcs(want) ? "ok" : "digest_mismatch"; } catch { return "digest_mismatch"; }
}

/** A copy of the records with every value and salt removed. It still verifies with verifyTrail. */
export function redactTrail(records: TrailRecord[]): TrailRecord[] {
  return records.map(({ values: _v, salts: _s, ...r }) => r);
}

/** The bytes a record's wire_sha256 covers: the binary wire, or the JCS of an SJ1 envelope. */
export function wireBytes(env: AnyEnvelope): Uint8Array {
  return isSignedJ(env) ? te.encode(jcs(env)) : fromEnvelope(env);
}

/** A JSON value for x: objects with toJSON become their JSON form, everything else plain JSON. */
export function jsonable(x: unknown): unknown {
  if (x === undefined) return null;
  return JSON.parse(JSON.stringify(x, bigintText) ?? "null");
}

const bigintText = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/**
 * jsonable, or the value's text when it has no exact JSON form (an integer beyond 2^53 - 1, a loop, a lone surrogate). A
 * tool has run by the time its output is signed, so its output must never be a reason not to sign.
 */
function signable(x: unknown): unknown {
  try {
    const y = jsonable(x);
    jcs(y);
    return y;
  } catch {
    // Where the value cannot be read (a loop, a toJSON that throws), the text says so and names its fields.
    try { return JSON.stringify(x, bigintText) ?? String(x); } catch (e) {
      const keys = x && typeof x === "object" ? Object.keys(x).join(", ") : "";
      return `[no JSON form: ${(e as Error)?.message ?? "unknown error"}; fields: ${keys || "none"}]`;
    }
  }
}

/** The arguments of a call as they are signed. One with no exact JSON form is signed as its text, the others as they are. */
function signableArguments(x: unknown): Record<string, unknown> {
  const obj = (y: unknown) => (y && typeof y === "object" && !Array.isArray(y) ? y as Record<string, unknown> : { input: y });
  try {
    const y = obj(jsonable(x));
    jcs(y);
    return y;
  } catch { /* below */ }
  try {
    if (!x || typeof x !== "object" || Array.isArray(x)) return { input: signable(x) };
    const y = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, signable(v)]));
    jcs(y);
    return y;
  } catch { return { input: signable(x) }; }
}

export class StampFailedError extends Error {
  readonly code = "stamp_failed";
  constructor(readonly reason: string) { super(`stamp_failed: ${reason}`); }
}

export class Trail {
  readonly v: Vernot;
  readonly to: string;
  readonly trailId: string;
  readonly stampMode: StampMode;
  readonly stamper?: Stamper;
  readonly limit?: SpendLimit;
  /** Undefined without a stamper, or with `stopCheck: false`. */
  private readonly stop?: StopState;
  /** The stamp of each call still in flight, for the stop check. */
  private answers = new WeakMap<TrailRecord, Promise<unknown>>();
  /** The record of each call with no result yet, and of the newest one. Undefined if it could not be signed. */
  private signing = new Map<unknown, Promise<TrailRecord | undefined>>();
  private lastCall?: Promise<TrailRecord | undefined>;
  readonly records: TrailRecord[] = [];
  private ref?: string;
  private seq = 0;
  private prev = "";
  private chain: Promise<unknown> = Promise.resolve();
  private background: Promise<unknown>[] = [];
  private open = new Map<unknown, string>();
  /** Signed id of each call -> its wire_sha256, set once the call record is signed. */
  private callWire = new Map<string, string>();
  /** Calls the limit or a stop refused: their result is already signed. */
  private refused = new Map<unknown, TrailRecord>();
  /** Takes a call's amount back, for a call a person then denies. */
  private takeBack = new Map<unknown, () => void>();
  /** Calls whose amount went back because a person said no. */
  private denied = new Set<unknown>();
  private sealed = false;
  /**
   * @internal Claude's tool uses that are in the chain, by Claude's id: `call` is the call record's own id. `done`: nothing
   * is left to add from what Claude's session reports, always so for a call this program ran itself. Read back by `resume`.
   */
  readonly reported = new Map<string, { call: string; done: boolean }>();
  private noteUse(meta: Record<string, unknown>, vid: string, done: boolean): void {
    const id = meta["vernot.tool_use_id"];
    if (typeof id === "string") this.reported.set(id, { call: vid, done: done || !meta["vernot.reported_by"] });
  }
  /** Calls waiting for a result, for the lines of `summary`. */
  private called = new Map<string, { name: string; arguments: unknown }>();
  /** Background stamp of each record still in flight (best_effort and ends). */
  private settling = new WeakMap<TrailRecord, Promise<unknown>>();

  constructor(v: Vernot | VernotConfig, private readonly opts: TrailOptions = {}) {
    this.v = "sign" in v ? v : makeVernot(v);
    this.to = opts.to ?? this.v.config.identity.keyId;
    this.trailId = opts.trailId ?? freshId("trail");
    this.stampMode = opts.stamp ?? "best_effort";
    this.stamper = opts.stamper;
    if (opts.onLateReceipt) opts.stamper?.tellLate?.(opts.onLateReceipt, opts.onLateReceipt);
    this.reference = opts.reference;
    this.limit = opts.limit;
    if (!["best_effort", "required", "ends"].includes(this.stampMode)) throw new TypeError("stamp must be best_effort, required or ends");
    // Fail closed: "required" promises that nothing goes on unstamped.
    if (this.stampMode === "required" && !opts.stamper) throw new TypeError('stamp: "required" needs a stamper');
    if (opts.stamper && (this.v.config.format ?? "binary") !== "binary") throw new TypeError("stamping needs the binary format");
    if (opts.stamper && opts.stopCheck !== false) this.stop = stopState(opts.stamper, this.v.config.identity.keyId);
    const sure: unknown = opts.blockIfUnsure ?? false;
    if (typeof sure !== "boolean" && !(Array.isArray(sure) && sure.every((x) => typeof x === "string"))) throw new TypeError("blockIfUnsure must be true or a list of tool names");
    if (sure && !this.stop) throw new TypeError("blockIfUnsure needs a stamper, and stopCheck on");
  }

  /** Whether this tool may only run once Cloud said that the agent may work. */
  private mustBeSure(name: string): boolean {
    const b = this.opts.blockIfUnsure;
    return b === true || (Array.isArray(b) && b.includes(name));
  }

  /** Throws if this call may not run: someone stopped the agent, or that is not known and the tool needs it known. */
  private async checkStop(name: string, rec?: TrailRecord, asked = this.askStop(name)): Promise<void> {
    const sure = this.mustBeSure(name);
    const says = this.stop ? await this.stop.wait(rec && this.answers.get(rec), sure, asked) : false;
    if (says === true) throw new AgentStoppedError(name);
    // A receipt can go by a copy of the account from before someone pressed Stop. It is enough only where Cloud can't say more.
    if (sure && says !== false && !(says === "unknown" && rec?.stamp?.status === "stamped")) throw new StopUnknownError(name);
  }

  /** Asks Cloud whether the agent was stopped. A stamper of your own may not know how. */
  private askStop(name: string): Promise<StopAnswer> | undefined {
    const s = this.stamper;
    return typeof s?.agentStopped === "function" ? this.stop?.ask(() => s.agentStopped(this.v.config.identity.keyId, this.mustBeSure(name)), this.mustBeSure(name)) : undefined;
  }

  /** Tools behind `unlessStopped`. */
  private readonly waits = new Set<string>();

  /** True when `call` throws AgentStoppedError for an agent someone stopped. */
  get checksStop(): boolean { return this.stop !== undefined; }

  /** Sent with every receipt of this trail from now on. A bad one throws. */
  get reference(): string | undefined { return this.ref; }
  set reference(x: string | undefined) { this.ref = checkedReference(x); }

  /**
   * Continues a trail written earlier, by this process or another (a restart, a crash, a hook that runs as
   * a short-lived process). `records` are the trail's records, in any order. The chain carries on: same
   * trail id, next sequence number, previous hash. Calls with no result yet stay open under their signed
   * id (`openCalls()`): record the answer with `trail.result(callId, output)`.
   * Rejects with `resume_invalid` if the records do not verify against `v`'s trusted keys (`verify: false`
   * skips the check) and with `trail_sealed` if the trail was sealed. One writer at a time: two processes
   * resuming the same trail fork its chain. The signed format is unchanged.
   */
  static async resume(v: Vernot | VernotConfig, records: TrailRecord[], opts: TrailOptions & { verify?: boolean } = {}): Promise<Trail> {
    const { verify = true, ...topts } = opts;
    const vv = "sign" in v ? v : makeVernot(v);
    if (!records.length) throw new Error("resume_invalid: nothing to resume: no records");
    if (verify) {
      const rep = await verifyTrail(records, vv.resolver, { to: topts.to });
      if (!rep.ok) throw new Error(`resume_invalid: ${rep.problems.slice(0, 3).join("; ")}`);
    }
    const recs = [...records].sort((a, b) => a.seq - b.seq);
    const msgs = await Promise.all(recs.map(async (rec) => {
      const o = { mode: "archive" as const, resolver: vv.resolver, recipientKeyIds: [topts.to ?? (rec.envelope as { key_id?: string }).key_id ?? ""] };
      const r = isSignedJ(rec.envelope) ? await verifySignedJ(rec.envelope, o) : await verifyVernot(fromEnvelope(rec.envelope), o);
      return r.verified ? r.msg : undefined;
    }));
    const last = recs[recs.length - 1];
    if (last.kind === "task_result" && (msgs[msgs.length - 1]?.metadata[TRAIL_KEY] as { end?: unknown } | undefined)?.end === true) {
      throw new Error("trail_sealed: this trail was sealed; start a new one");
    }
    const t = new Trail(vv, { ...topts, trailId: last.trail });
    t.seq = last.seq + 1;
    t.prev = last.wire_sha256;
    t.records.push(...recs);
    const answered = new Set<unknown>();
    recs.forEach((r, i) => { if (r.kind === "tool_result") answered.add(msgs[i]?.metadata.in_reply_to); });
    recs.forEach((r, i) => {
      const m = msgs[i];
      if (r.kind !== "tool_call" || !m) return;
      t.callWire.set(m.id, r.wire_sha256);
      if (!answered.has(m.id)) t.open.set(m.id, m.id);
      t.noteUse(m.metadata, m.id, answered.has(m.id));
    });
    if (t.limit) recs.forEach((r, i) => { if (r.kind === "approval_denied") t.denied.add(msgs[i]?.metadata.in_reply_to); });
    return t;
  }

  /** Signed ids of calls with no result yet (after `resume`, the keys to pass to `result`). */
  openCalls(): string[] { return [...this.open.values()]; }

  /**
   * Records a tool call. `key` is the framework's id for this call, used to pair the result.
   * `meta` is signed into the record's metadata (for example what a proxy checked).
   * `observed`: the call already ran, or can't be held back, so a stopped agent's call is only recorded.
   * `elsewhere`: another service ran it, so the spending limit neither refuses nor counts it.
   */
  async call(key: unknown, name: string, args: unknown, meta: Record<string, unknown> = {}, opts: { observed?: boolean; elsewhere?: boolean } = {}): Promise<TrailRecord> {
    let a: unknown;
    const limit = opts.elsewhere ? undefined : this.limit;
    if (limit?.covers(String(name)) !== undefined) { // a limit has to read the exact amount, so no text form
      a = jsonable(args);
      if (!a || typeof a !== "object" || Array.isArray(a)) a = { input: a };
    } else a = signableArguments(args);
    const vid = freshId("call");
    this.open.set(key, vid);
    if (this.opts.summary) this.called.set(vid, { name: String(name), arguments: a });
    this.refused.delete(key);
    this.takeBack.delete(key);
    this.denied.delete(key);
    this.stamper?.noteCall?.(Boolean(this.stop) && this.stampMode !== "ends" && (!opts.observed || this.waits.has(String(name))));
    const asked = opts.observed ? undefined : this.askStop(String(name));
    const signed = this.append("tool_call", { name: String(name), arguments: a }, ["arguments"], { ...this.asked(), ...meta }, vid);
    this.signing.set(key, this.lastCall = signed.catch(() => undefined));
    let rec: TrailRecord | undefined;
    try {
      try { rec = await signed; } catch (e) {
        // stamp "required": the receipt of a stopped agent is refused, and that is the reason to give.
        if (!(e instanceof StampFailedError) || opts.observed || !(this.stop?.stopped || (this.stop && e.reason === "agent_stopped"))) throw e;
        throw new AgentStoppedError(String(name));
      }
      if (!opts.observed) await this.checkStop(String(name), rec, asked);
      if (limit) this.takeBack.set(key, limit.check(String(name), a));
      return rec;
    } catch (e) {
      if (e instanceof ToolRefusedError) await this.refuse(key, e, meta, rec);
      throw e;
    }
  }

  private asked(): Record<string, string> {
    try { const x = this.opts.askedBy, who = typeof x === "function" ? x() : x, s = who === undefined || who === null ? null : cleanSummary(String(who)); return s ? { asked_by: s } : {}; } catch { return {}; }
  }

  /** @internal The result of a call in `reported`, also when an earlier try to sign it failed. */
  reportedResult(call: string, output: unknown, isError: boolean, meta: Record<string, unknown>): Promise<TrailRecord> {
    const key = [...this.open].find(([, vid]) => vid === call)?.[0] ?? call;
    this.open.set(key, call);
    return this.result(key, output, isError, meta);
  }

  /** Signs a refusal as the call's result. A framework that reports the refusal again adds no second result. */
  private async refuse(key: unknown, e: ToolRefusedError, meta: Record<string, unknown> = {}, rec?: TrailRecord): Promise<void> {
    try { this.refused.set(key, await this.result(key, e.message, true, meta)); } catch (err) {
      const kept = this.records[this.records.length - 1];
      if (!(err instanceof StampFailedError)) {
        const why = `a refused tool call was not fully recorded: ${err instanceof Error ? err.message : String(err)}`;
        if (this.limit) this.limit.tell(`VERNOT spending limit: ${why}`); else console.error(`vernot: ${why}`);
      }
      this.refused.set(key, rec ?? kept);
    }
  }

  /**
   * Your tool's function with the stop check in front, for a framework whose events can't hold a tool back (the OpenAI Agents
   * SDK for JavaScript): `execute: trail.unlessStopped("pay_invoice", payInvoice)`. Elsewhere `call` already does this.
   * A refusal, also one by a spending limit inside `fn`, is signed as the call's result.
   */
  unlessStopped<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => Promise<Awaited<R>> {
    this.waits.add(name);
    return async (...args: A): Promise<Awaited<R>> => {
      // The SDK hands `execute` the call's id last. Without it, the one call still open is this one.
      const ids = args.map((a) => (a as { toolCall?: { callId?: unknown } } | null | undefined)?.toolCall?.callId);
      const key = ids.find((id) => id !== undefined && this.open.has(id)) ?? (this.open.size === 1 ? [...this.open.keys()][0] : undefined);
      try {
        // With several open and no id, the newest one says it. A tool that must be sure needs one that is open.
        await this.checkStop(name, await (this.signing.get(key) ?? (this.open.size || !this.mustBeSure(name) ? this.lastCall : undefined)));
        return await fn(...args);
      } catch (e) {
        if (e instanceof ToolRefusedError && key !== undefined) await this.refuse(key, e);
        throw e;
      }
    };
  }

  /** Records the result of the call recorded under `key`. */
  result(key: unknown, output: unknown, isError = false, meta: Record<string, unknown> = {}): Promise<TrailRecord> {
    const no = this.refused.get(key);
    if (no) { this.refused.delete(key); return Promise.resolve(no); }
    this.takeBack.delete(key);
    this.denied.delete(key);
    const callId = this.open.get(key);
    this.open.delete(key);
    this.signing.delete(key);
    return this.append("tool_result", { output: signable(output), isError }, ["output"], { ...meta, ...(callId ? { in_reply_to: callId } : {}) }, freshId("res"));
  }

  /**
   * Records a person's decision (signApproval) on the call recorded under `key`, before its
   * result. The approval must name this agent, this trail (if it names one) and, as its target,
   * the call record's wire_sha256. Await the call first: its record is the target.
   */
  approval(key: unknown, approval: HumanApproval): Promise<TrailRecord> {
    const callId = this.open.get(key);
    if (!callId) return Promise.reject(new Error("approval_no_call: no open call under this key"));
    const a = parseApproval(approval);
    if (!a) return Promise.reject(new TypeError("approval_invalid: not a well-formed approval"));
    // Its amount is no longer counted, so it may not run after all.
    if (a.decision === "approved" && this.denied.has(key)) return Promise.reject(new Error("approval_mismatch: this call was already denied; make a new call"));
    const kind = a.decision === "approved" ? "approval_granted" : "approval_denied";
    const body = { approval_sha256: approvalHash(a), approval_id: a.id, approver: a.approver, decision: a.decision };
    const signed = this.append(kind, body, null, { in_reply_to: callId }, freshId("apv"), false, () => {
      const wire = this.callWire.get(callId);
      if (a.target !== wire) throw new Error("approval_mismatch: the approval's target is not this call's wire_sha256");
      if (a.agent !== this.v.config.identity.keyId) throw new Error("approval_mismatch: the approval names another agent");
      if (a.trail !== undefined && a.trail !== this.trailId) throw new Error("approval_mismatch: the approval names another trail");
    }, a);
    // A denied call never runs, so its amount goes back.
    return signed.then((rec) => {
      if (a.decision !== "denied") this.takeBack.delete(key); // it may run from now on, so a later denial gives nothing back
      else if (this.giveBack(key)) this.denied.add(key);
      return rec;
    });
  }

  /** @internal Takes the amount of a call that never ran off the spending limit. False if nothing was counted. */
  giveBack(key: unknown): boolean {
    const undo = this.takeBack.get(key);
    this.takeBack.delete(key);
    undo?.();
    return undo !== undefined;
  }

  handoff(fromAgent: string, toAgent: string): Promise<TrailRecord> {
    return this.append("handoff", { from: String(fromAgent), to: String(toAgent) }, null, {}, freshId("handoff"));
  }

  /** Records an agent's final answer. */
  output(output: unknown, agent = ""): Promise<TrailRecord> {
    const body: Record<string, unknown> = { output: signable(output) };
    if (agent) body.agent = agent;
    return this.append("agent_output", body, ["output"], {}, freshId("out"));
  }

  /**
   * Signs the closing record: the trail's last word, naming how many records came before it.
   * After it nothing more can be added, and verifyTrail reports `sealed: true`. Without one, a
   * copy cut short at the end is indistinguishable from a trail that simply stopped there.
   */
  seal(): Promise<TrailRecord> {
    const run = this.append("task_result", { trail_end: true }, null, {}, freshId("end"), true);
    this.sealed = true;
    return run;
  }

  /**
   * Resolves with `rec` once it is final: stamped (or its stamp failed) and kept. With stamp
   * "required" or no stamper that is already true when call() or result() resolves.
   */
  whenSettled(rec: TrailRecord): Promise<TrailRecord> {
    const p = this.settling.get(rec);
    return p ? p.then(() => rec, () => rec) : Promise.resolve(rec);
  }

  /** Waits for every record and background stamp started so far. */
  async flush(): Promise<void> {
    await this.chain.catch(() => {});
    const bg = this.background;
    this.background = [];
    await Promise.allSettled(bg);
  }

  /**
   * Records are signed one at a time, in the order the framework reported them. `secret`
   * names the body fields a redactable trail signs as digests; null means never digest.
   */
  private append(
    kind: TrailKind, body: Record<string, unknown>, secret: string[] | null, meta: Record<string, unknown>, vid: string, end = false,
    check?: () => void, approval?: HumanApproval,
  ): Promise<TrailRecord> {
    if (this.sealed) return Promise.reject(new Error("trail_sealed: this trail was sealed; start a new one"));
    const run = this.chain.catch(() => {}).then(async () => {
      check?.();
      const seq = this.seq, prev = this.prev;
      if (end) body = { ...body, records: seq };
      const signedAt = new Date(this.v.config.now?.() ?? Date.now()).toISOString();
      let content: string, values: Record<string, unknown> | undefined, salts: Record<string, string> | undefined;
      if (this.opts.redactable && secret) {
        const signed = { ...body };
        values = {};
        salts = {};
        for (const k of secret) {
          salts[k] = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
          values[k] = body[k];
          signed[k] = await valueDigest(body[k], salts[k]);
        }
        content = jcs(signed);
      } else {
        content = secret ? await signedContent(jcs(body)) : jcs(body);
      }
      const env = await this.v.sign({
        id: vid, type: kind, content, confidence: null, timestamp: signedAt, signature: "",
        metadata: { ...meta, [TRAIL_KEY]: { id: this.trailId, seq, prev, ...(end ? { end: true } : {}) } },
      }, this.to);
      const wire_sha256 = await sha256Hex(wireBytes(env));
      // While stopped, every call is stamped: only a receipt can say that someone pressed Start. So is one that must be sure.
      const asks = kind === "tool_call" && (Boolean(this.stop?.stopped) || this.mustBeSure(String(body.name)));
      const stampIt = this.stampMode !== "ends" || seq === 0 || end || asks;
      this.seq = seq + 1;
      this.prev = wire_sha256;
      if (kind === "tool_call") { this.callWire.set(vid, wire_sha256); this.noteUse(meta, vid, false); }
      const reported = kind === "tool_result" && meta["vernot.reported_by"] ? this.reported.get(String(meta["vernot.tool_use_id"])) : undefined;
      if (reported) reported.done = true;
      const rec: TrailRecord = {
        trail: this.trailId, seq, kind, signed_at: signedAt, wire_sha256, envelope: env,
        ...(values ? { values, salts } : {}), ...(approval ? { approval } : {}),
      };
      if (this.stamper && this.opts.onSigned) {
        // This copy is what stays if the program is killed now. The stamp may still be made.
        const stamp = { status: "pending", reason: "the stamp was not settled when this copy was saved" };
        try { await this.opts.onSigned(stampIt ? { ...rec, stamp } : { ...rec }); } catch { /* onRecord still gets it */ }
      }
      const said = this.stamper && stampIt ? await this.signedLine(kind, body, vid, meta, wireBytes(env)) : undefined;
      if (this.stamper && this.stampMode === "required") {
        let out: StampOutcome;
        try { out = await this.sendStamp(env, said, true); } catch (e) {
          const reason = (e as Error)?.message ?? String(e);
          rec.stamp = { status: "error", reason }; // keep the record: the chain has moved on
          await this.keep(rec);
          throw new StampFailedError(reason);
        }
        rec.stamp = stampJson(out);
        await this.keep(rec);
        if (out.status !== "stamped") throw new StampFailedError(rec.stamp.reason ?? out.status);
      } else if (this.stamper) {
        // Stamps finish in order, then each record is kept.
        const prevBg = this.background[this.background.length - 1] ?? Promise.resolve();
        const send = async () => {
          try { return stampJson(await this.sendStamp(env, said, asks || seq === 0 || end)); } catch (e) { return { status: "error" as const, reason: (e as Error).message }; }
        };
        // A background Stamper takes each stamp into its queue at once, so one that saves its queue loses none on exit.
        const queued = stampIt && this.stamper.background ? send() : null;
        const bg = prevBg.catch(() => {}).then(async () => { // one failed onRecord must not lose the records after it
          if (stampIt) rec.stamp = await (queued ?? send());
          await this.keep(rec);
        });
        if (kind === "tool_call" && stampIt) this.answers.set(rec, bg);
        this.background.push(bg);
        this.settling.set(rec, bg);
      } else {
        await this.keep(rec);
      }
      return rec;
    });
    this.chain = run;
    return run;
  }

  /** Sends one record's stamp and waits for its outcome, also when the Stamper runs in background mode. `evenIfDown`: something waits for its answer. */
  private async sendStamp(env: AnyEnvelope, summary?: string, evenIfDown = false): Promise<StampOutcome> {
    const n = this.stop?.next() ?? 0, at = Date.now();
    const out = await stampAndWait(this.stamper!, wireBytes(env as VernotEnvelope), { ...this.stampOpts(), ...(summary ? { summary } : {}), ...(evenIfDown ? { evenIfDown } : {}) });
    this.stop?.heardFrom(n, out, Date.now() - at);
    return out;
  }

  /** The signed line for this record's receipt, or undefined. A mistake in the caller's `summary` never stops the record. */
  private async signedLine(kind: TrailKind, body: Record<string, unknown>, vid: string, meta: Record<string, unknown>, wire: Uint8Array): Promise<string | undefined> {
    if (!this.opts.summary) return undefined;
    const answered = typeof meta.in_reply_to === "string" ? meta.in_reply_to : vid;
    const call = this.called.get(answered);
    if (kind === "tool_result") this.called.delete(answered);
    try {
      const line = cleanSummary(this.opts.summary({ ...call, ...body, kind }));
      if (line === null) return undefined;
      const id = this.v.config.identity;
      return await signSummary(id, line, await stampDigest(wire, this.stamper!.blindDefault, id.publicKey), () => this.v.config.now?.() ?? Date.now());
    } catch { return undefined; }
  }

  /** Blind stamps (the default) need the agent's public key; the trail supplies it. */
  private stampOpts(): StampOptions {
    return { signerPublicKey: this.v.config.identity.publicKey, ...(this.ref ? { reference: this.ref } : {}) };
  }

  private async keep(rec: TrailRecord): Promise<void> {
    this.records.push(rec);
    await this.opts.onRecord?.(rec);
  }
}

function stampJson(out: StampOutcome): NonNullable<TrailRecord["stamp"]> {
  switch (out.status) {
    case "stamped": return { status: out.status, receipt: out.receipt };
    case "pending": return { status: out.status, id: out.id, reason: out.reason };
    case "rejected": return { status: out.status, reason: out.reason };
    case "cap_reached": return { status: out.status, reason: out.message ?? "cap_reached" };
    case "queue_full": return { status: out.status, id: out.id };
  }
}

export interface TrailReport {
  ok: boolean;
  records: number;
  problems: string[];
  /** Signed ids of calls with no result. */
  unansweredCalls: string[];
  signer: string;
  /** The last record is the signed closing record (Trail.seal), so nothing was cut from the end. */
  sealed: boolean;
  /** wire_sha256 of the last record. Keep it: a later copy must end at the same head. */
  head: string;
  /** Records whose receipt verified (only with `receipts`). */
  stamped: number;
  /** Each distinct signed model record (spec 12.9) the trail's records carry, in first-seen order. */
  models: ModelProvenance[];
  /** Each approval record (spec 12.10). `verified` is true only when `approvals` was given and it checked out. */
  approvals: { call: string; decision: ApprovalDecision; approver: string; principal?: string; verified: boolean }[];
}

export interface VerifyTrailOptions {
  /** Who the records were addressed to. Default: the signer itself. */
  to?: string;
  /** Refuse a trail that does not end with its signed closing record (records may have been cut from the end). */
  requireSealed?: boolean;
  /** The last wire_sha256 you were given earlier: the trail must end exactly there. */
  head?: string;
  /**
   * Check each record's stamp receipt with these settings (attester resolver and trusted logs),
   * and judge the agent's key at the receipt's trusted time instead of now. A stamped trail then
   * still verifies after the key expires or is rotated (not after a compromise dated before it).
   * A record whose receipt fails is a problem; an unstamped record is judged at now as before.
   */
  receipts?: Omit<ReceiptVerifyOptions, "signerResolver" | "skipSignerCheck">;
  /** Check every record's signed model record (spec 12.9) against this; `required` refuses a record without one. */
  model?: ProvenanceExpect;
  /**
   * Check each approval record (spec 12.10) against these approvers. `require` names the tools
   * that must not run without one: a result for such a call needs a verified `approved`
   * approval before it, signed in time. A result after a `denied` one is always a problem.
   */
  approvals?: Pick<ApprovalCheckOptions, "approvers"> & { require?: string[] | ((tool: string) => boolean) };
  /**
   * With `receipts`: the first record and the closing record must each carry a receipt that
   * verifies, and the trail must be sealed (what stamp "ends" makes).
   */
  requireStampedEnds?: boolean;
}

/** Parses a JSONL trail file's text. */
export function parseTrail(text: string): TrailRecord[] {
  return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as TrailRecord);
}

/**
 * Checks every signature, the chain (sequence and previous hash) and the call/result pairing.
 * Archive mode: no replay window, and the key must be active now, or at a verified receipt's
 * trusted time with `receipts`, so a trail signed by a key that was later revoked no longer verifies.
 * Records cut from the end are caught only with requireSealed (or `head`): see Trail.seal.
 */
export async function verifyTrail(records: TrailRecord[], peers: KeyRecord[] | KeyResolver, opts: VerifyTrailOptions = {}): Promise<TrailReport> {
  const resolver = Array.isArray(peers) ? new StaticKeyResolver(peers) : peers;
  const rep: TrailReport = { ok: false, records: records.length, problems: [], unansweredCalls: [], signer: "", sealed: false, head: "", stamped: 0, models: [], approvals: [] };
  // A trail file is untrusted input: a line that is not a JSON object is a problem, not a crash.
  const notRecord = records.findIndex((r) => !r || typeof r !== "object" || Array.isArray(r) || !Number.isSafeInteger(r.seq));
  if (notRecord >= 0) {
    rep.problems.push(`line ${notRecord + 1}: not a trail record (an object with a whole number seq)`);
    return rep;
  }
  const recs = [...records].sort((a, b) => a.seq - b.seq);
  // Per call: its wire hash, tool name, and the latest decision recorded for it.
  const callInfo = new Map<string, { wire: string; tool: string | null; state: "none" | "approved" | "denied"; expiresAt?: number }>();
  const needsApproval = (tool: string | null) => {
    const r = opts.approvals?.require;
    if (!r) return false;
    if (tool === null) return true; // name not readable (digested content): fail closed
    return Array.isArray(r) ? r.includes(tool) : r(tool);
  };
  const modelSeen = new Set<string>();
  let ended = false;
  const stampedSeqs = new Set<number>();
  let trailId: string | undefined, prev = "", signer = "";
  const seen = new Set<string>();
  const calls = new Map<string, boolean>();
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    const where = `record ${rec.seq}`;
    if (rec.seq !== i) { rep.problems.push(`${where}: expected seq ${i} (record missing or duplicated)`); break; }
    const env = rec.envelope as unknown as { key_id?: string };
    let wireHash: string;
    try { wireHash = await sha256Hex(wireBytes(rec.envelope)); } catch { rep.problems.push(`${where}: unreadable envelope`); break; }
    if (ended) { rep.problems.push(`${where}: comes after the trail's closing record`); break; }
    let trustedTime: string | undefined;
    if (opts.receipts && rec.stamp?.receipt !== undefined) {
      let rv: Awaited<ReturnType<typeof verifyReceipt>>;
      try { rv = await verifyReceipt(rec.stamp.receipt as Receipt, wireBytes(rec.envelope), { ...opts.receipts, signerResolver: resolver }); }
      catch { rv = { ok: false, reason: "invalid_message" }; }
      if (!rv.ok) { rep.problems.push(`${where}: receipt ${rv.reason}`); break; }
      trustedTime = rv.trustedTime;
      rep.stamped++;
      stampedSeqs.add(i);
    }
    const vo = { mode: "archive" as const, resolver, recipientKeyIds: [opts.to ?? env?.key_id ?? ""], ...(trustedTime ? { trustedTime } : {}) };
    const r = isSignedJ(rec.envelope) ? await verifySignedJ(rec.envelope, vo) : await verifyVernot(fromEnvelope(rec.envelope), vo);
    if (!r.verified) { rep.problems.push(`${where}: ${r.rejectReason ?? "not verified"}`); break; }
    const m = r.msg;
    const meta = (m.metadata[TRAIL_KEY] ?? {}) as { id?: string; seq?: number; prev?: string; end?: unknown };
    if (meta.end === true) {
      ended = true;
      let body: { trail_end?: unknown; records?: unknown } = {};
      try { body = JSON.parse(m.content); } catch { /* checked below */ }
      if (m.type !== "task_result" || body.trail_end !== true || body.records !== i) rep.problems.push(`${where}: malformed closing record`);
    }
    trailId ??= meta.id;
    signer ||= r.keyId;
    if (r.keyId !== signer) rep.problems.push(`${where}: signed by a different key`);
    if (m.timestamp !== rec.signed_at || m.type !== rec.kind) rep.problems.push(`${where}: record fields do not match the signed message`);
    if (meta.id !== trailId || meta.id !== rec.trail) rep.problems.push(`${where}: belongs to another trail`);
    if (meta.seq !== i) rep.problems.push(`${where}: signed seq is ${meta.seq}`);
    if (meta.prev !== prev) rep.problems.push(`${where}: does not follow the previous record`);
    if (rec.wire_sha256 !== wireHash) rep.problems.push(`${where}: wire_sha256 does not match the envelope`);
    if (rec.values !== undefined) {
      const bad = await valuesProblem(rec.values, rec.salts, m.content);
      if (bad) rep.problems.push(`${where}: ${bad}`);
    }
    const pv = checkProvenance(m, opts.model);
    if (!pv.ok) rep.problems.push(`${where}: ${pv.reason}${pv.detail ? ` (${pv.detail})` : ""}`);
    else if ("model" in pv && !modelSeen.has(jcs(pv.model))) { modelSeen.add(jcs(pv.model)); rep.models.push(pv.model); }
    if (seen.has(m.id)) rep.problems.push(`${where}: message id used twice`);
    seen.add(m.id);
    if (m.type === "tool_call") {
      calls.set(m.id, false);
      callInfo.set(m.id, { wire: wireHash, tool: toolName(m.content), state: "none" });
    } else if (m.type === "tool_result") {
      const ref = m.metadata.in_reply_to as string;
      if (!calls.has(ref)) rep.problems.push(`${where}: result for a call that is not in the trail`);
      else if (calls.get(ref)) rep.problems.push(`${where}: second result for one call`);
      else {
        calls.set(ref, true);
        const ci = callInfo.get(ref)!;
        if (ci.state === "denied") rep.problems.push(`${where}: the tool ran after a person denied it`);
        else if (needsApproval(ci.tool) && ci.state !== "approved") rep.problems.push(`${where}: the tool ran without a verified human approval`);
        else if (ci.state === "approved" && ci.expiresAt !== undefined && Date.parse(m.timestamp) >= ci.expiresAt) {
          rep.problems.push(`${where}: the tool ran after its approval expired`);
        }
      }
    } else if (m.type === "approval_granted" || m.type === "approval_denied") {
      const bad = await approvalProblem(rec, m, signer, trailId, calls, callInfo, resolver, opts, trustedTime, rep);
      if (bad) rep.problems.push(`${where}: ${bad}`);
    } else if (rec.approval !== undefined) rep.problems.push(`${where}: approval attached to a record that is not an approval`);
    prev = wireHash;
  }
  rep.signer = signer;
  rep.sealed = ended && rep.problems.length === 0;
  rep.head = recs.length ? recs[recs.length - 1].wire_sha256 : "";
  if (opts.requireSealed && !ended) rep.problems.push("trail is not sealed: records may have been cut from the end");
  if (opts.requireStampedEnds) {
    if (!opts.receipts) rep.problems.push("requireStampedEnds needs receipts settings to check the stamps");
    else if (!ended) rep.problems.push("trail is not sealed: its end is not stamped");
    else {
      if (!stampedSeqs.has(0)) rep.problems.push("the first record has no verified receipt");
      if (!stampedSeqs.has(recs.length - 1)) rep.problems.push("the closing record has no verified receipt");
    }
  }
  if (opts.head !== undefined && opts.head !== rep.head) rep.problems.push("trail does not end at the expected head: records were cut from or added to the end");
  rep.unansweredCalls = [...calls].filter(([, done]) => !done).map(([id]) => id);
  rep.ok = rep.problems.length === 0;
  return rep;
}

/** The tool name a call record signs in the clear, or null when its content is a digest. */
function toolName(content: string): string | null {
  try {
    const b = JSON.parse(content) as { name?: unknown; vernot_digest?: unknown };
    return typeof b?.name === "string" && b.vernot_digest === undefined ? b.name : null;
  } catch { return null; }
}

/** Checks one approval record and updates its call's state. Returns a problem or null. */
async function approvalProblem(
  rec: TrailRecord, m: { id: string; type: string; content: string; timestamp: string; metadata: Record<string, unknown> },
  signer: string, trailId: string | undefined, calls: Map<string, boolean>,
  callInfo: Map<string, { wire: string; tool: string | null; state: "none" | "approved" | "denied"; expiresAt?: number }>,
  resolver: KeyResolver, opts: VerifyTrailOptions, trustedTime: string | undefined, rep: TrailReport,
): Promise<string | null> {
  const ref = m.metadata.in_reply_to as string;
  const ci = callInfo.get(ref);
  if (!ci) return "approval for a call that is not in the trail";
  if (calls.get(ref)) return "approval recorded after the call's result";
  const a = parseApproval(rec.approval);
  if (!a) return "approval record has no well-formed approval";
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(m.content); } catch { /* checked below */ }
  if (body.approval_sha256 !== approvalHash(a) || body.approval_id !== a.id || body.approver !== a.approver || body.decision !== a.decision) {
    return "approval does not match the hash the record signs";
  }
  if ((a.decision === "approved") !== (m.type === "approval_granted")) return "approval decision does not match the record type";
  if (a.target !== ci.wire) return "approval target is not the call it answers";
  if (a.agent !== signer) return "approval names another agent";
  if (a.trail !== undefined && a.trail !== trailId) return "approval names another trail";
  let verified = false, principal = a.principal;
  if (opts.approvals) {
    const at = trustedTime ? Date.parse(trustedTime) : Date.now();
    const r = await verifyApproval(a, { resolver, approvers: opts.approvals.approvers, at, actionAt: Date.parse(a.signed_at) });
    if (!r.ok) return `approval ${r.reason}${r.detail ? ` (${r.detail})` : ""}`;
    if (Date.parse(a.signed_at) > Date.parse(m.timestamp) + 30_000) return "approval signed after the agent recorded it";
    verified = true;
    principal = r.principal ?? principal;
  }
  rep.approvals.push({ call: ref, decision: a.decision, approver: a.approver, ...(principal !== undefined ? { principal } : {}), verified });
  // Unverified approvals still record a denial (fail safe), but never count as approval.
  if (a.decision === "denied") ci.state = "denied";
  else if (verified) { ci.state = "approved"; ci.expiresAt = a.expires_at !== undefined ? Date.parse(a.expires_at) : undefined; }
  return null;
}

/** Why a record's kept values do not match the digests its signed content holds, or null. */
async function valuesProblem(values: unknown, salts: unknown, content: string): Promise<string | null> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return "values is not an object";
  const salt = (k: string) => (salts && typeof salts === "object" ? (salts as Record<string, unknown>)[k] : undefined);
  let signed: Record<string, unknown>;
  try { signed = JSON.parse(content) as Record<string, unknown>; } catch { return "values given for a record that signs no digests"; }
  for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
    const d = signed?.[k] as { vernot_digest?: unknown } | undefined;
    if (!d || typeof d !== "object" || d.vernot_digest !== SALTED_DIGEST) return `values.${k} is not signed as a digest`;
    const s = salt(k);
    if (s === undefined) return `values.${k} bad_salt: no salt kept for it`;
    const verdict = await checkValueDigest(v, s, d);
    if (verdict === "bad_salt") return `values.${k} bad_salt: salt is not 32 lowercase hex characters`;
    if (verdict === "not_ijson") return `values.${k} not_ijson: value is not I-JSON (integers must be within 2^53 - 1)`;
    if (verdict === "digest_mismatch") return `values.${k} digest_mismatch: does not match its signed digest`;
  }
  return null;
}
