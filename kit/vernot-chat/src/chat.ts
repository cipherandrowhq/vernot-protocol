// SPDX-License-Identifier: Apache-2.0
import { sha256 } from "@noble/hashes/sha2.js";
import { Trail, verifyTrail, modelProvenance, encodeProvenance, promptHash, MODEL_META_KEY, publicRecord, type VernotIdentity, type Stamper, type TrailRecord, type TrailReport, type KeyRecord } from "@vernotprotocol/sdk";

export type InputKind = "user_message" | "document" | "web_page" | "tool_result" | "other";
const KINDS: readonly InputKind[] = ["user_message", "document", "web_page", "tool_result", "other"];
/** Kinds whose hash is salted: what a person typed or a tool returned can be short and guessable. Documents and pages keep a plain hash so a receipt identifies them. */
const PRIVATE: ReadonlySet<InputKind> = new Set(["user_message", "tool_result", "other"]);
const ROLES = ["customer", "human_agent", "system"] as const;
export type MessageRole = (typeof ROLES)[number];

/** One thing the agent was given before it answered. */
export interface ChatInput {
  kind: InputKind;
  /** Where it came from: a document id or URL, a tool name, "customer". Visible wherever the turn's record is shown: keep secrets out of it. */
  source?: string;
  /** The content. Always hashed; kept beside the record only for the kinds in `keepText`. */
  text: string;
  /** Anything else worth signing (a chunk number, a retrieval score). Strings only. Visible with the turn's record. */
  meta?: Record<string, string>;
  /** Parts of this message that are not text (images, files). Counted, not signed. Set by the AI SDK middleware. */
  nonText?: number;
  /** Salt this input's hash even if it is a document or page. */
  private?: boolean;
}

export interface ChatLimits {
  /** Inputs in one model call. Default 1000. */
  maxInputs?: number;
  /** Largest input whose text may be kept; a bigger one is hashed and its text dropped. Default 1 MiB. */
  maxInputBytes?: number;
  /** Total characters hashed for one model call. Default 64 Mi. */
  maxTurnBytes?: number;
  /** Model calls in one conversation. Default 100000. */
  maxTurns?: number;
  /** One customer, agent or system message. Default 256 KiB. */
  maxMessageBytes?: number;
  /** Largest answer whose text is kept; a bigger one keeps its hash and size only. Default 1 MiB. */
  maxAnswerBytes?: number;
}
const LIMITS: Required<ChatLimits> = { maxInputs: 1000, maxInputBytes: 1 << 20, maxTurnBytes: 64 << 20, maxTurns: 100_000, maxMessageBytes: 256 << 10, maxAnswerBytes: 1 << 20 };

export class ChatLimitError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); this.name = "ChatLimitError"; }
}

export interface ChatOptions {
  /** Signs every record. */
  agent: VernotIdentity;
  conversationId: string;
  /** The model that answers. Signed in the clear on every record, with the hash of what it was given. */
  model: { provider: string; model: string; version?: string };
  /** Hosted receipts (Vernot Cloud). Omit to sign without stamping. */
  stamper?: Stamper;
  /** "ends" (default) stamps the first and closing record: two receipts cover the conversation. */
  stamp?: "best_effort" | "required" | "ends";
  /** Sign digests and keep the text beside each record, so a copy without text still verifies. Default true. */
  redactable?: boolean;
  /**
   * Input kinds whose text stays in the record. The others keep source, SHA-256 and size only: the
   * receipt then proves which document or page the agent saw without carrying it.
   * Default: user_message and tool_result.
   */
  keepText?: InputKind[];
  /** Salt the system prompt hash too (use it when the prompt holds customer data). Default false: a plain hash lets you check which prompt version ran. */
  saltSystem?: boolean;
  limits?: ChatLimits;
  /** Called with each record once final, so you can save it. */
  onRecord?: (rec: TrailRecord) => void | Promise<void>;
}

/** Text kept beside a record, one entry per input. Not signed itself: verifyConversation checks each against the hash the record signs. */
export interface KeptInput { i: number; text?: string; salt?: string }
type WithKept = TrailRecord & { kept_inputs?: KeptInput[] };

const te = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(s: string): Promise<string> { return hex(await crypto.subtle.digest("SHA-256", te.encode(s))); }
const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const SALT = /^[0-9a-f]{32}$/;

/** Lone surrogates have no UTF-8 form: encoding them silently turns them into U+FFFD, so two different texts would share a hash. Make that explicit. */
function wellFormed(s: string): { text: string; ill: boolean } {
  const f = s as string & { isWellFormed?: () => boolean; toWellFormed?: () => string };
  if (typeof f.isWellFormed === "function") return f.isWellFormed() ? { text: s, ill: false } : { text: f.toWellFormed!(), ill: true };
  const t = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
  return { text: t, ill: t !== s };
}

const config = (o: ChatOptions) => ({ identity: o.agent, peers: [publicRecord(o.agent)] });
const trailOptions = (o: ChatOptions, onRecord: (r: TrailRecord) => Promise<void>, trailId?: string) => ({ redactable: o.redactable ?? true, stamper: o.stamper, stamp: o.stamp ?? "ends", onRecord, ...(trailId ? { trailId } : {}) } as const);

/** The trail id carries a short hash of the conversation id in the clear, so a copy with every text removed still shows which conversation it belongs to. */
const convPrefix = (conversationId: string) => `trail_${hex(sha256(te.encode(`vernot-chat-conversation:${conversationId}`))).slice(0, 16)}`;
const newTrailId = (conversationId: string) => `${convPrefix(conversationId)}${newSalt()}`;

/** A prompt as hashed: binary parts, URLs, dates and cycles become small stable values, so hashing cannot hang or fail on them. */
export async function canonPrompt(v: unknown): Promise<unknown> {
  const seen = new WeakSet<object>();
  let budget = 200_000;
  const go = async (x: unknown, depth: number): Promise<unknown> => {
    if (--budget < 0) throw new ChatLimitError("prompt_too_large", "prompt has too many parts to hash");
    if (x === null || typeof x === "boolean" || typeof x === "string") return x;
    if (typeof x === "number") return Number.isFinite(x) ? (Number.isInteger(x) && !Number.isSafeInteger(x) ? String(x) : x) : String(x);
    if (typeof x === "bigint") return x.toString();
    if (x === undefined || typeof x === "function" || typeof x === "symbol") return null;
    if (depth > 64) return "[too deep]";
    if (x instanceof Uint8Array || x instanceof ArrayBuffer || ArrayBuffer.isView(x)) {
      const u = x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array((x as ArrayBufferView).buffer, (x as ArrayBufferView).byteOffset, (x as ArrayBufferView).byteLength);
      return { bytes_sha256: hex(await crypto.subtle.digest("SHA-256", u as unknown as ArrayBuffer)), length: u.byteLength };
    }
    if (x instanceof URL) return { url: x.href };
    if (x instanceof Date) return { date: Number.isNaN(x.getTime()) ? "invalid" : x.toISOString() };
    const o = x as object;
    if (seen.has(o)) return "[cycle]";
    seen.add(o);
    let out: unknown;
    if (Array.isArray(o)) { out = []; for (const e of o) (out as unknown[]).push(await go(e, depth + 1)); }
    else if (o instanceof Map || o instanceof Set) out = await go([...o], depth + 1);
    else { const r: Record<string, unknown> = {}; for (const k of Object.keys(o)) { const val = (o as Record<string, unknown>)[k]; if (val !== undefined && typeof val !== "function") Object.defineProperty(r, k, { value: await go(val, depth + 1), enumerable: true, writable: true, configurable: true }); } out = r; }
    seen.delete(o);
    return out;
  };
  return go(v, 0);
}

/** The prompt hash a record signs: salted per turn, so a copy with the salt removed cannot confirm a guessed message. Recompute it with the original prompt and the salt kept beside the record. */
export async function chatPromptHash(prompt: unknown, salt?: string): Promise<string> {
  const c = await canonPrompt(prompt);
  return promptHash(salt ? { vernot_chat_prompt: 1, salt, prompt: c } : c);
}

interface Described { desc: Record<string, unknown>; kept?: KeptInput; hashed: number }
async function describe(i: ChatInput, keep: Set<InputKind>, lim: Required<ChatLimits>, redactable: boolean): Promise<Described> {
  if (!i || !KINDS.includes(i.kind)) throw new TypeError(`chat_input_invalid: unknown kind ${String((i as { kind?: unknown })?.kind)}`);
  if (typeof i.text !== "string") throw new TypeError("chat_input_invalid: text must be a string");
  if (i.source !== undefined && typeof i.source !== "string") throw new TypeError("chat_input_invalid: source must be a string");
  if (i.meta !== undefined) {
    if (!i.meta || typeof i.meta !== "object" || Array.isArray(i.meta)) throw new TypeError("chat_input_invalid: meta must be an object of strings");
    for (const v of Object.values(i.meta)) if (typeof v !== "string") throw new TypeError("chat_input_invalid: meta values must be strings");
  }
  const { text, ill } = wellFormed(i.text);
  const bytes = te.encode(text).length;
  const d: Record<string, unknown> = { kind: i.kind, bytes };
  if (i.source !== undefined) d.source = i.source;
  if (ill) d.ill_formed = true;
  if (i.nonText) d.non_text_parts = i.nonText;
  if (i.meta && Object.keys(i.meta).length) d.meta = { ...i.meta };
  const keepIt = keep.has(i.kind) && bytes <= lim.maxInputBytes;
  if (keep.has(i.kind) && !keepIt) d.text_dropped = "too_large";
  if (!redactable) {
    d.sha256 = await sha256Hex(text);
    if (keepIt) d.text = text;
    return { desc: d, hashed: bytes };
  }
  let kept: KeptInput | undefined;
  if (i.private || PRIVATE.has(i.kind)) {
    const salt = newSalt();
    d.commit = await sha256Hex(`${salt}:${text}`);
    kept = { i: 0, salt, ...(keepIt ? { text } : {}) };
  } else {
    d.sha256 = await sha256Hex(text);
    if (keepIt) kept = { i: 0, text };
  }
  return { desc: d, kept, hashed: bytes };
}

const safeCount = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : undefined);
function cleanUsage(u: unknown): Record<string, number> | undefined {
  if (!u || typeof u !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(u as Record<string, unknown>).slice(0, 16)) { const n = safeCount(v); if (n !== undefined) out[k.slice(0, 40)] = n; }
  return Object.keys(out).length ? out : undefined;
}

export interface ReplyExtra { finishReason?: string; usage?: unknown; incomplete?: boolean; error?: string }

/** One model call: the inputs the model was given, then the answer it signed. */
export class ChatTurn {
  private done = false;
  private n = 0;
  private inflight = new Set<Promise<unknown>>();
  /** @internal */
  constructor(private readonly chat: ChatRecorder, readonly turn: number, private readonly key: string) {}

  /** Whether this turn already has its answer. */
  get answered(): boolean { return this.done; }

  /**
   * Signs a thing that reaches the agent after the turn started (a tool result inside the model loop).
   * Each is its own record, chained between the turn's start and its reply. A reply waits for inputs still being signed.
   */
  async input(i: ChatInput): Promise<TrailRecord> {
    if (this.done) throw new Error("chat_turn_closed: this turn already has its reply");
    const p = this.sign(i);
    this.inflight.add(p);
    try { return await p; } finally { this.inflight.delete(p); }
  }
  private async sign(i: ChatInput): Promise<TrailRecord> {
    const lim = this.chat.limits;
    const x = await describe(i, this.chat.keep, lim, this.chat.redactable);
    const k = `${this.key}:in:${this.n++}`;
    const args: Record<string, unknown> = { conversation_id: this.chat.conversationId, turn: this.turn, k, ...x.desc };
    const rec = await this.chat.signCall(k, "chat.input", args, x.kept ? [x.kept] : undefined);
    await this.chat.trail.result(k, { received: true });
    return rec;
  }

  /** Signs the agent's answer, paired with the record of what it was given. `incomplete` marks one that was cut short (an aborted stream). */
  async reply(text: string, extra: ReplyExtra = {}): Promise<TrailRecord> {
    if (this.done) throw new Error("chat_turn_closed: this turn already has its reply");
    this.done = true;
    this.chat.openTurns.delete(this);
    await Promise.allSettled([...this.inflight]);
    const w = wellFormed(String(text ?? ""));
    const bytes = te.encode(w.text).length;
    const out: Record<string, unknown> = { role: "assistant", ts: new Date(this.chat.now()).toISOString() };
    if (bytes > this.chat.limits.maxAnswerBytes) Object.assign(out, { text: "", text_dropped: "too_large", bytes, sha256: await sha256Hex(w.text) });
    else out.text = w.text;
    if (w.ill) out.ill_formed = true;
    if (extra.finishReason) out.finish_reason = String(extra.finishReason).slice(0, 64);
    const u = cleanUsage(extra.usage);
    if (u) out.usage = u;
    if (extra.incomplete) out.incomplete = true;
    if (extra.error) out.error = String(extra.error).slice(0, 500);
    return this.chat.trail.result(this.key, out);
  }

  /** The turn failed (model error, timeout): signs that instead of an answer. */
  async fail(error: unknown): Promise<TrailRecord> {
    if (this.done) throw new Error("chat_turn_closed: this turn already has its reply");
    this.done = true;
    this.chat.openTurns.delete(this);
    await Promise.allSettled([...this.inflight]);
    return this.chat.trail.result(this.key, `${(error as Error)?.name ?? "Error"}: ${(error as Error)?.message ?? String(error)}`, true);
  }
}

/**
 * One signed, hash-chained trail per conversation. Per model call it signs what the agent was given
 * (customer message, system prompt hash, retrieved documents, pages, tool results) BEFORE the answer
 * exists, then the answer. Messages from people (the customer, a human agent) are signed as they arrive.
 */
export class ChatRecorder {
  readonly trail: Trail;
  readonly conversationId: string;
  readonly keep: Set<InputKind>;
  readonly limits: Required<ChatLimits>;
  readonly redactable: boolean;
  /** @internal */ readonly openTurns = new Set<ChatTurn>();
  private turns = 0;
  private ended = false;
  private pending: ChatInput[] = [];
  private side: Map<string, KeptInput[]>;
  now = () => Date.now();

  constructor(private readonly o: ChatOptions, trail?: Trail, turns = 0, side = new Map<string, KeptInput[]>()) {
    if (typeof o.conversationId !== "string" || !o.conversationId || o.conversationId.length > 512) throw new TypeError("chat_invalid: conversationId must be a non-empty string of at most 512 characters");
    this.conversationId = o.conversationId;
    this.keep = new Set(o.keepText ?? ["user_message", "tool_result"]);
    this.limits = { ...LIMITS, ...(o.limits ?? {}) };
    this.redactable = o.redactable ?? true;
    this.side = side;
    this.trail = trail ?? new Trail(config(o), trailOptions(o, ChatRecorder.attachKept(side, o.onRecord), newTrailId(o.conversationId)));
    this.turns = turns;
  }

  /** Puts the text kept beside a record on it before the caller's onRecord sees it. */
  private static attachKept(side: Map<string, KeptInput[]>, user?: ChatOptions["onRecord"]) {
    return async (rec: TrailRecord) => {
      const k = (rec.values as { arguments?: { k?: unknown } } | undefined)?.arguments?.k;
      if (typeof k === "string") { const s = side.get(k); if (s) { (rec as WithKept).kept_inputs = s; side.delete(k); } }
      await user?.(rec);
    };
  }

  /** Continues a conversation saved earlier (its records, as passed to onRecord). One writer at a time. */
  static async resume(o: ChatOptions, records: TrailRecord[]): Promise<ChatRecorder> {
    const side = new Map<string, KeptInput[]>();
    const trail = await Trail.resume(config(o), records, trailOptions(o, ChatRecorder.attachKept(side, o.onRecord)));
    return new ChatRecorder(o, trail, records.filter((r) => r.kind === "tool_call" && (r.values as { arguments?: { inputs?: unknown } } | undefined)?.arguments?.inputs !== undefined).length || records.filter((r) => r.kind === "tool_call").length, side);
  }

  get peers(): KeyRecord[] { return [publicRecord(this.o.agent)]; }

  /** Queue something for the NEXT turn (retrieval runs before the model call, so it cannot wait for it). */
  attach(i: ChatInput): void {
    if (this.pending.length >= this.limits.maxInputs) throw new ChatLimitError("too_many_inputs", `more than ${this.limits.maxInputs} inputs queued`);
    this.pending.push(i);
  }

  /** @internal Signs a chat.input call and remembers the text kept beside it. */
  async signCall(k: string, name: string, args: Record<string, unknown>, kept: KeptInput[] | undefined, meta: Record<string, unknown> = {}): Promise<TrailRecord> {
    if (this.ended) throw new Error("trail_sealed: this conversation was ended");
    if (kept) this.side.set(k, kept);
    try { return await this.trail.call(k, name, args, meta); } catch (e) { this.side.delete(k); throw e; }
  }

  /**
   * Signs what the agent is given for one model call, before it answers. Anything queued with attach()
   * goes in. `system` is hashed only: the prompt text is never signed. `prompt` is the full model input
   * (the message list), hashed into the signed model record. `promptText` (the text the model actually
   * receives) lets the kit flag inputs that are not in it.
   */
  async begin(inputs: ChatInput[], opts: { system?: unknown; prompt?: unknown; promptText?: string } = {}): Promise<ChatTurn> {
    if (this.ended) throw new Error("trail_sealed: this conversation was ended");
    const lim = this.limits;
    if (this.turns >= lim.maxTurns) throw new ChatLimitError("too_many_turns", `conversation has ${lim.maxTurns} model calls`);
    const all = [...this.pending, ...inputs];
    if (all.length > lim.maxInputs) { this.pending = []; throw new ChatLimitError("too_many_inputs", `${all.length} inputs in one call (limit ${lim.maxInputs})`); }
    let chars = 0;
    for (const i of all) chars += typeof i?.text === "string" ? i.text.length : 0;
    if (chars > lim.maxTurnBytes) { this.pending = []; throw new ChatLimitError("turn_too_large", `${chars} characters in one call (limit ${lim.maxTurnBytes})`); }
    this.pending = [];
    const turn = this.turns++;
    const key = `turn:${turn}`;
    try {
      const done = await Promise.all(all.map((i) => describe(i, this.keep, lim, this.redactable)));
      done.forEach((x, n) => {
        if (x.kept) x.kept.i = n;
        if (opts.promptText !== undefined) { const t = all[n].text; x.desc.in_prompt = t === "" || opts.promptText.includes(wellFormed(t).text); }
      });
      const salt = this.redactable ? newSalt() : undefined;
      const prompt = opts.prompt !== undefined ? await chatPromptHash(opts.prompt, salt) : undefined;
      const system = opts.system !== undefined ? await chatPromptHash(opts.system, this.o.saltSystem ? salt : undefined) : undefined;
      const prov = await modelProvenance({ ...this.o.model, ...(prompt ? { promptSha256: prompt } : {}), ...(system ? { systemPromptSha256: system } : {}) });
      const args: Record<string, unknown> = { conversation_id: this.conversationId, turn, k: key, ts: new Date(this.now()).toISOString(), inputs: done.map((x) => x.desc) };
      if (salt && (prompt || this.o.saltSystem)) args.prompt_salt = salt;
      if (prov.system_prompt_sha256) args.system_prompt_sha256 = prov.system_prompt_sha256;
      const kept = done.map((x) => x.kept).filter((x): x is KeptInput => !!x);
      const t = new ChatTurn(this, turn, key);
      this.openTurns.add(t);
      try { await this.signCall(key, "chat.turn", args, kept.length ? kept : undefined, { [MODEL_META_KEY]: encodeProvenance(prov) }); }
      catch (e) { this.openTurns.delete(t); throw e; }
      return t;
    } catch (e) { this.turns--; throw e; }
  }

  /** Signs a message from a person or system outside the model loop: the customer, a human agent, "handed to a human". */
  async message(role: MessageRole, text: string, opts: { id?: string; ts?: string } = {}): Promise<TrailRecord> {
    if (!ROLES.includes(role)) throw new TypeError(`chat_message_invalid: role must be one of ${ROLES.join(", ")}`);
    if (typeof text !== "string") throw new TypeError("chat_message_invalid: text must be a string");
    if (opts.id !== undefined && (typeof opts.id !== "string" || opts.id.length > 512)) throw new TypeError("chat_message_invalid: bad id");
    const w = wellFormed(text);
    const bytes = te.encode(w.text).length;
    if (bytes > this.limits.maxMessageBytes) throw new ChatLimitError("message_too_large", `message is ${bytes} bytes (limit ${this.limits.maxMessageBytes})`);
    const out: Record<string, unknown> = { conversation_id: this.conversationId, role, text: w.text, ts: opts.ts ?? new Date(this.now()).toISOString() };
    if (w.ill) out.ill_formed = true;
    if (opts.id) out.message_id = opts.id;
    return this.trail.output(out, role);
  }

  handoff(from: string, to: string): Promise<TrailRecord> { return this.trail.handoff(from, to); }

  /** Signs the closing record and waits for the stamps. A model call still open is first signed as incomplete. After this nothing can be added. */
  async end(): Promise<{ report: TrailReport; records: TrailRecord[]; head: string }> {
    for (const t of [...this.openTurns]) await t.reply("", { incomplete: true, finishReason: "no_answer" }).catch(() => {});
    this.ended = true;
    await this.trail.seal();
    await this.trail.flush();
    const report = await verifyConversation(this.trail.records, this.peers, { requireSealed: true, conversationId: this.conversationId });
    return { report, records: this.trail.records, head: report.head };
  }
}

export interface VerifyConversationOptions {
  requireSealed?: boolean;
  head?: string;
  /** The conversation these records must belong to. The trail id of a record made by this kit carries the binding. */
  conversationId?: string;
}

/** Checks a conversation's records: signatures, chain, call/answer pairing, the closing record, and that kept text matches the hashes the records sign. */
export async function verifyConversation(records: TrailRecord[], peers: KeyRecord[], opts: VerifyConversationOptions = {}): Promise<TrailReport> {
  const rep = await verifyTrail(records, peers, { requireSealed: opts.requireSealed ?? true, head: opts.head });
  const bad = (m: string) => { rep.problems.push(m); rep.ok = false; };
  if (opts.conversationId !== undefined) {
    const p = convPrefix(opts.conversationId);
    if (!records.length || records.some((r) => typeof r.trail !== "string" || !r.trail.startsWith(p))) bad("records do not belong to this conversation");
  }
  let conv: unknown;
  for (const r of records) {
    const a = (r.values as { arguments?: Record<string, unknown> } | undefined)?.arguments;
    if (a && typeof a === "object" && "conversation_id" in a) { conv ??= a.conversation_id; if (a.conversation_id !== conv) bad(`record ${r.seq}: names another conversation`); if (opts.conversationId !== undefined && a.conversation_id !== opts.conversationId) bad(`record ${r.seq}: names another conversation`); }
    const kept = (r as WithKept).kept_inputs;
    if (kept === undefined) continue;
    const where = `record ${r.seq}`;
    if (!a || !Array.isArray(kept)) { bad(`${where}: kept inputs with nothing signed to check them against`); continue; }
    const descs = Array.isArray(a.inputs) ? (a.inputs as Record<string, unknown>[]) : [a];
    for (const e of kept) {
      const d = descs[e?.i];
      if (!d || typeof d !== "object") { bad(`${where}: kept input ${e?.i} has no signed description`); continue; }
      if (e.text === undefined) { if (e.salt !== undefined && !SALT.test(e.salt)) bad(`${where}: bad salt`); continue; }
      if (typeof e.text !== "string") { bad(`${where}: kept input ${e.i} is not text`); continue; }
      const w = wellFormed(e.text);
      if (d.bytes !== te.encode(w.text).length) { bad(`${where}: kept input ${e.i} has the wrong size`); continue; }
      const ok = typeof d.commit === "string" ? typeof e.salt === "string" && SALT.test(e.salt) && d.commit === (await sha256Hex(`${e.salt}:${w.text}`)) : d.sha256 === (await sha256Hex(w.text));
      if (!ok) bad(`${where}: kept input ${e.i} does not match its signed hash`);
    }
  }
  return rep;
}

/** A copy with every text removed. It still verifies, and still shows who spoke, when, which model, and the kind and size of every input. */
export function redactConversation(records: TrailRecord[]): TrailRecord[] {
  return records.map((r) => { const { values: _v, salts: _s, kept_inputs: _k, ...rest } = r as WithKept & { salts?: unknown }; return rest as TrailRecord; });
}

/** Keeps the text only of the records you name (by seq): one turn can be shown to a third party without the rest. Still verifies. */
export function discloseTurns(records: TrailRecord[], seqs: number[]): TrailRecord[] {
  const show = new Set(seqs);
  return records.map((r) => {
    if (show.has(r.seq)) return r;
    const { values: _v, salts: _s, kept_inputs: _k, ...rest } = r as WithKept & { salts?: unknown };
    return rest as TrailRecord;
  });
}

/**
 * Shows chosen inputs of one model call, and nothing else of what it was given: the call's record
 * (kinds, sizes, hashes) with the text of the inputs at `indices`. `alsoShow` names more records to
 * show whole (the answer). Everything else is redacted. Still verifies.
 */
export function discloseInputs(records: TrailRecord[], seq: number, indices: number[], alsoShow: number[] = []): TrailRecord[] {
  const idx = new Set(indices), show = new Set(alsoShow);
  return records.map((r) => {
    if (r.seq === seq) {
      const w = r as WithKept;
      return { ...r, kept_inputs: (w.kept_inputs ?? []).filter((e) => idx.has(e.i)) } as TrailRecord;
    }
    if (show.has(r.seq)) return r;
    const { values: _v, salts: _s, kept_inputs: _k, ...rest } = r as WithKept & { salts?: unknown };
    return rest as TrailRecord;
  });
}

/** Inputs the kit was given but could not find in the prompt the model received (set by the AI SDK middleware). A flag, not a verdict: an app may reformat a document. */
export function unseenInputs(records: TrailRecord[]): { seq: number; turn: number; index: number; kind: string; source?: string }[] {
  const out: { seq: number; turn: number; index: number; kind: string; source?: string }[] = [];
  for (const r of records) {
    const a = (r.values as { arguments?: { turn?: number; inputs?: { kind: string; source?: string; in_prompt?: boolean }[] } } | undefined)?.arguments;
    a?.inputs?.forEach((d, index) => { if (d.in_prompt === false) out.push({ seq: r.seq, turn: a.turn ?? -1, index, kind: d.kind, ...(d.source !== undefined ? { source: d.source } : {}) }); });
  }
  return out;
}

export interface Line { seq: number; at: string; role: string; text?: string; turn?: number; model?: string; incomplete?: boolean; inputs?: { kind: string; source?: string; sha256?: string; commit?: string; bytes: number; text?: string; in_prompt?: boolean }[] }

/** A readable transcript from records that still hold their text (or the parts that do). Text is only as good as the verify result: run verifyConversation first. */
export function transcript(records: TrailRecord[]): Line[] {
  const out: Line[] = [];
  for (const r of [...records].sort((a, b) => a.seq - b.seq)) {
    const v = r.values ?? {};
    if (r.kind === "agent_output") {
      const o = v.output as { role?: string; text?: string } | undefined;
      out.push({ seq: r.seq, at: r.signed_at, role: o?.role ?? "unknown", text: o?.text });
    } else if (r.kind === "tool_result" && v.output && typeof v.output === "object" && (v.output as { role?: string }).role === "assistant") {
      const o = v.output as { text?: string; incomplete?: boolean };
      out.push({ seq: r.seq, at: r.signed_at, role: "assistant", text: o.text, ...(o.incomplete ? { incomplete: true } : {}) });
    } else if (r.kind === "tool_call" && v.arguments && typeof v.arguments === "object" && "inputs" in (v.arguments as object)) {
      const a = v.arguments as { turn: number; inputs: NonNullable<Line["inputs"]> };
      const kept = new Map<number, string | undefined>(((r as WithKept).kept_inputs ?? []).map((e): [number, string | undefined] => [e.i, e.text]));
      out.push({ seq: r.seq, at: r.signed_at, role: "context", turn: a.turn, inputs: a.inputs.map((d, i) => { const { text: _t, ...rest } = d as typeof d; const t = kept.get(i) ?? (d as { text?: string }).text; return t !== undefined ? { ...rest, text: t } : rest; }) });
    }
  }
  return out;
}
