/**
 * Stamp client with an outage queue. `stamp(wire)` sends a signed wire to
 * POST /v1/stamp. When the service cannot be reached (network error,
 * timeout, 5xx, 429) the wire is queued and the call returns `pending` at once:
 * the signed message is already valid, only its receipt arrives later. Queued
 * stamps are retried with exponential backoff and jitter; `onReceipt` fires when
 * one lands. Refusals (4xx, cap reached) are never retried, with one exception: a 401 for an API key
 * that has already worked. The key may come back (a fault on our side, or a rotation), so the stamp is
 * kept and retried, and onKeyRefused tells the app. A key that never worked is refused at once. A 403, 404 or 407 page
 * from something in between (a firewall, a company proxy) is treated the same way.
 *
 * Stamping has no replay window, so a late stamp is accepted. A retry of a wire
 * that did land returns the original receipt, billed once (server side dedupe).
 *
 * Blind mode (spec 10.4.1, the default): the wire is turned into a blind request (key_id, mu,
 * signature) before anything is sent or queued, so message content never leaves this process.
 * blind: false sends the full wire; the account must have opted in to full stamps.
 *
 * mode "background": stamp() only queues and returns `pending` at once, with no network call,
 * so an agent loop never waits on the service. The queue is sent beside the loop; flush() sends
 * what is due, close() sends everything it can before shutdown. A Node script that ends on its own stays up
 * until each queued stamp has been tried once, or one is turned away (no answer, a server error, a rate limit).
 * Waiting to try again never holds it open, so call close() when receipts matter. A stamp that will never get a
 * receipt (refused, cap reached, queue full) is counted in stats().dropped and passed to onError.
 *
 * A connection can go silent without closing. A call that gets no answer in time counts as failed, and the next try opens
 * a new connection (freshConnection.ts). onConnection says when the service stops and starts answering, once each; without
 * it, a line goes to the console. A receipt that arrives late says so to the service, for the dashboard.
 */
import { blindStampRequest } from "./receipts/blind";
import { stampIdempotencyKey } from "./receipts/idempotency";
import { cleanReference, REFERENCE_RULE } from "./receipts/referenceRule";
import type { AnyEnvelope } from "./sdk";
import { cleanApiKey } from "./apiKey";
import type { StopAnswer } from "./stopState";
import { Connection } from "./freshConnection";

export interface QueuedStamp {
  /** Local id: hex SHA-256 of the bytes sent (the wire, or its blind request). */
  id: string;
  /** Base64 wire bytes. */
  wire: string;
  queuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError: string;
  /** Your own reference for the receipt, such as an order number. */
  reference?: string;
  /** The agent's signed line for the receipt (receipts/summaryLine.ts). */
  summary?: string;
}

/** Per stamp options. */
export interface StampOptions {
  blind?: boolean;
  signerPublicKey?: Uint8Array;
  /**
   * Your own reference for this receipt, such as an order number, so you can find it in the dashboard. 1 to 64 letters,
   * numbers, spaces and . _ : / # -. Kept beside the receipt, never in it. Do not send names or other personal data.
   */
  reference?: string;
  /** A signed line for the receipt, made by Trail from its `summary` option. */
  summary?: string;
  /** Call the service even while it does not answer. For when your agent cannot go on without the receipt: each call can then take `timeoutMs`. */
  evenIfDown?: boolean;
}

/** Where the queue lives. Default in memory; `fileStampStore(folder)` keeps pending stamps through a restart. */
export interface StampQueueStore {
  /**
   * load() gives every waiting stamp and save() gets the list as it should be. If other Stampers use the same place at the
   * same time (processes, or a Worker's many copies), save() must write each stamp on its own, only those that are new or
   * changed since load(), and remove only stamps this Stamper has loaded, as fileStampStore does. Writing the whole list
   * under one key would erase theirs, and writing unchanged stamps would bring back what they have finished.
   * stamp() waits for both, so give a call to a database a time limit and throw when it passes: a stamp goes on after an
   * error, but not while one of these never ends.
   */
  load(): Promise<QueuedStamp[]> | QueuedStamp[];
  save(items: QueuedStamp[]): Promise<void> | void;
  /** It outlives the process: stamp() then saves each stamp before it calls the service, and a new Stamper sends what is left. */
  durable?: boolean;
  /** The last load() could not read all of it. The Stamper looks again after 15 seconds. */
  readonly unread?: boolean;
}

export type StampOutcome =
  | { status: "stamped"; receipt: unknown; stampsThisMonth?: number }
  | { status: "pending"; id: string; reason: string }
  | { status: "rejected"; reason: string; httpStatus: number; /** What to do, from the service (e.g. register the key). */ next?: string }
  | { status: "cap_reached"; message?: string }
  | { status: "queue_full"; id: string };

/** Result of stampMany: every message is stamped (one stamp each), or none is, except after an outage part way. */
export type StampManyOutcome =
  | { status: "stamped"; receipts: Array<{ receipt: unknown; duplicate?: true }>; stampsThisMonth?: number }
  /**
   * Nothing was logged or counted. `failures` names the messages the service refused. With more than 100 messages this
   * speaks of the request that was refused: `stamped` then holds the receipts of the requests before it.
   */
  | { status: "rejected"; reason: string; httpStatus: number; failures: Array<{ index: number; code: string }>; stamped?: Array<{ index: number; receipt: unknown }> }
  /** Not enough of this month's stamps left for all the new messages: nothing was logged or counted. `stamped` as above. */
  | { status: "cap_reached"; message?: string; stamped?: Array<{ index: number; receipt: unknown }> }
  /** The service failed. `stamped` holds the messages already logged (counted); send the same messages again, they come back as duplicates, unbilled. */
  | { status: "unavailable"; reason: string; stamped: Array<{ index: number; receipt: unknown }> };

/** Most messages the service takes in one stamp-many request. */
export const STAMP_MANY_MAX = 100;

/** Whether the service answers. "down": the last stamp call got no answer at all, because it timed out or the network failed. */
export interface ConnectionState {
  state: "up" | "down";
  /** The address that was called. */
  host: string;
  /** down: "timeout" or "network: ...". */
  reason?: string;
  /** down: when the first unanswered call began, in ms. up, from onConnection: how long there was no answer. */
  since?: number;
  downMs?: number;
}

export interface StamperConfig {
  /** API base, e.g. https://api.vernot.dev */
  apiUrl: string;
  /**
   * Second address for the same API, on another domain and DNS provider (docs/vernot/STANDBY.md). Tried when the first
   * does not answer (network error, timeout, 502/503/504). After it answers, it is used first for `fallbackStickyMs`.
   * Unset = one address, as before.
   */
  fallbackUrl?: string;
  /** How long a working fallback stays first. Default 60 s. */
  fallbackStickyMs?: number;
  apiKey: string;
  store?: StampQueueStore;
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  /** First retry delay. Default 2 s. */
  baseDelayMs?: number;
  /** Longest retry delay. Default 5 min. */
  maxDelayMs?: number;
  /** Per request timeout. Default 10 s. */
  timeoutMs?: number;
  /** Most stamps held. Default 10,000. */
  maxQueue?: number;
  onReceipt?: (id: string, receipt: unknown) => void;
  /** Default for stamp(): send a blind request instead of the wire. Default true. false sends the full wire. */
  blind?: boolean;
  /** The signing key's public key, for blind requests (mu binds it). stamp() can also take it per call. */
  signerPublicKey?: Uint8Array;
  onRejected?: (id: string, reason: string) => void;
  /** "inline" (default): stamp() tries the service before it returns. "background": stamp() only queues. */
  mode?: "inline" | "background";
  /** Called once for each stamp that will never get a receipt: refused, cap reached or queue full. */
  onError?: (id: string, reason: string) => void;
  /** Called once when the service starts refusing an API key while stamps are kept for it. Fires again only after the key has worked. */
  onKeyRefused?: (reason: string) => void;
  /**
   * Called once when stamp calls stop getting any answer, and once when they are answered again. The stamps wait in the
   * queue meanwhile. Default: a console warning each time. Pass your own function to replace it.
   */
  onConnection?: (c: ConnectionState) => void;
}

export interface StamperStats {
  /** Receipts received. */
  stamped: number;
  /** Stamps that will never get a receipt (refused, cap reached, queue full). */
  dropped: number;
  /** Stamps waiting in the queue. */
  pending: number;
}

/** The signed bytes to stamp: the wire itself, an envelope's base64url `wire`, or the envelope. */
export function wireBytes(x: Uint8Array | string | AnyEnvelope | { wire: string }): Uint8Array {
  if (x instanceof Uint8Array) return x;
  const s = typeof x === "string" ? x : (x as { wire?: unknown })?.wire;
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(s)) throw new TypeError("stamp: pass the envelope, its wire (base64url) or the wire bytes; readable signed JSON (SJ1) envelopes have no wire to stamp");
  const t = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

/** Stamps and waits for the outcome, whatever the Stamper's mode: a background one goes through submit(). */
export function stampAndWait(s: Stamper, signed: Uint8Array, opts: StampOptions): Promise<StampOutcome> {
  return s.background ? s.submit(signed, opts) : s.stamp(signed, opts);
}

/** The reference to send, or undefined for none. A bad one throws here, before anything is sent. */
export function checkedReference(x: string | undefined): string | undefined {
  if (x === undefined || (typeof x === "string" && !x.trim())) return undefined;
  const ref = cleanReference(x);
  if (ref === null) throw new TypeError(`stamp: ${REFERENCE_RULE}`);
  return ref;
}

export function memoryStampStore(): StampQueueStore {
  let items: QueuedStamp[] = [];
  return { load: () => items.map((x) => ({ ...x })), save: (next) => { items = next.map((x) => ({ ...x })); } };
}

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function wireId(w: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", w));
  return [...h].map((x) => x.toString(16).padStart(2, "0")).join("");
}

type Sent =
  | { kind: "ok"; receipt: unknown; stampsThisMonth?: number }
  | { kind: "retry"; reason: string }
  | { kind: "refused"; reason: string; httpStatus: number; next?: string; /** 401, or an answer from something in between: about the way in, not this stamp. */ key?: true }
  | { kind: "cap"; message?: string };

/** "http 429: Over 600 requests a minute for this API key. Retry in 12 s." The server's words for a rate limit, when it sent any. */
const retryReason = (status: number, body: Record<string, unknown> | null) => `http ${status}${status === 429 && typeof body?.message === "string" && body.message ? `: ${body.message}` : ""}`;
/** Answers worth sending again: a request that timed out (408) or came too early (425), a rate limit, a server error. */
const retried = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;
/** Ends the reason when something in between answered. */
const NOT_OURS = ", not an answer from VERNOT";
/** A receipt this many seconds late or more is reported as late. */
const LATE_S = 5;
/** The kind of trouble behind a stamp's last error, in one word for the Vernot-Late header. */
export function lateReason(error: string): string {
  if (error === "timeout") return "timeout";
  if (error.startsWith("network") || error.endsWith(NOT_OURS)) return "network";
  if (error.startsWith("http 429")) return "rate";
  if (error.startsWith("http ")) return "server";
  return error === "queued" ? "queue" : "key";
}
/** After a call without an answer, stamp() queues at once for this long and leaves trying to the queue, so an outage costs the agent one timeout and not one per stamp. */
const QUIET_MS = 30_000;
/** A store that could not be read is looked at again after this long. */
const UNREAD_MS = 15_000;
type Save = (items: QueuedStamp[]) => Promise<void>;
/** Workers: a queue run saves what it did this often, because its request can end at any time. */
const RUN_MS = 5_000;
function sayConnection(c: ConnectionState, durable: boolean): void {
  console.warn(c.state === "down"
    ? `VERNOT: no answer from ${c.host} (${c.reason}). Signing still works. Stamps wait ${durable ? "on disk" : "in memory"} and are sent again.${durable ? "" : " A restart now would lose them: see fileStampStore to keep them on disk."}`
    : `VERNOT: ${c.host} answers again after ${Math.max(1, Math.round((c.downMs ?? 0) / 1000))} s. Sending the stamps that waited.`);
}
/** Not in a browser: extra headers are not ours to set there. */
function onServer(): boolean {
  const g = globalThis as { process?: { versions?: { node?: string } }; navigator?: { userAgent?: string } };
  return Boolean(g.process?.versions?.node) || onWorkers();
}
const onWorkers = (): boolean => (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === "Cloudflare-Workers";
/** Cloudflare Workers end a request's timers and calls with its answer, unless they are handed over here. Null without the nodejs_compat flag. */
function workersWaitUntil(): ((p: Promise<unknown>) => void) | null {
  const g = globalThis as { process?: { getBuiltinModule?: (id: string) => { waitUntil?: (p: Promise<unknown>) => void } | undefined } };
  try { return g.process?.getBuiltinModule?.("cloudflare:workers")?.waitUntil ?? null; } catch { return null; }
}
/** Workers refuse timers while a module loads. */
const everySecond = (fn: () => void): ReturnType<typeof setInterval> | undefined => { try { return setInterval(fn, 1_000); } catch { return undefined; } };
/** These say nothing about the message when the page is not ours: a firewall, a company proxy or a login page in between sends them too. */
export const fromElsewhere = (status: number, readable: boolean) => !readable && (status === 401 || status === 403 || status === 404 || status === 407);
/** Set by the npm build (npm/build.mjs). */
declare const __VERNOT_VERSION__: string | undefined;
/** Names this package and its version, so the dashboard can say whether Stop holds the agent's next action. Not in a browser: there the header is not ours to set. */
function sdkHeaders(holds: boolean | undefined): Record<string, string> {
  return onServer() && typeof __VERNOT_VERSION__ === "string" ? { "User-Agent": `vernot-js/${__VERNOT_VERSION__}${holds === undefined ? "" : holds ? " stop" : " records"}` } : {};
}

/** One answer from the API; body is null when it was not JSON. */
type Answer = { status: number; ok: boolean; body: Record<string, unknown> | null };

export class Stamper {
  private readonly cfg: Required<Pick<StamperConfig, "baseDelayMs" | "maxDelayMs" | "timeoutMs" | "maxQueue">> & StamperConfig;
  private readonly store: StampQueueStore;
  private readonly now: () => number;
  private readonly random: () => number;
  /** Whether the tool calls recorded so far wait for Cloud's word on Stop. Undefined until the first; one that does not wait settles it. */
  private holds: boolean | undefined;
  /** A Trail says so before it signs each call, so the dashboard never shows "Stop works" for calls that are only recorded. */
  noteCall(held: boolean): void { this.holds = held && this.holds !== false; }
  private flushing: Promise<number> | null = null;
  /** When the current run last moved on to a stamp. */
  private flushAt = 0;
  /** Workers: the queue has something to send, and no run since has emptied it. */
  private wanted = false;
  private kicks = 0;
  private readonly worker = onWorkers();
  private readonly waitUntil = this.worker ? workersWaitUntil() : null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private wake: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = 0;
  private wakeHeld = false;
  /** Lets the Workers request that waits for the timer end. */
  private wakeOver = (): void => {};
  private closed = false;
  private counts = { stamped: 0, dropped: 0 };
  private lastRunDown = false;
  /** The service has accepted this API key since the Stamper was made. */
  private keyWorked = false;
  private keyRefusalTold = false;
  private readonly net: Connection;
  /** While stamp calls get no answer: since when, and why. */
  private outage: { since: number; reason: string } | null = null;
  /** The last one that cost time: after a call that failed at once, the next stamp() may ask for itself. */
  private lastNone = 0;
  private lastAnswer = 0;
  /** The service answers again, but has not taken a stamp yet: it may still be starting up (503). */
  private owed = false;
  /** It has: the next run sends every stamp, due or not. */
  private resend = false;
  /** Saved, and on their first call now: a queue run leaves them alone. */
  private readonly calling = new Map<string, { alive: number }>();
  /** Waiting stamps this Stamper queued itself. Others in a store on disk are another process's, or left by an earlier one. */
  private readonly mine = new Set<string>();
  /** Answered by stamp() itself since the current queue run took its list. */
  private readonly answered = new Set<string>();
  private readonly host: string;
  private readonly dropsTold = new Set<string>();
  /** Why the last stamp call had to be put off, for stamps that waited behind it. */
  private lastWait = "queued";
  /** Stamps sent again only to add their reference: the receipt was counted the first time. */
  private readonly landed = new Set<string>();
  private storeLock: Promise<unknown> = Promise.resolve();
  private turn: { since: number; over: Promise<void> } | null = null;
  /** submit() calls waiting for their stamp's next attempt, by stamp id. */
  private readonly waiting = new Map<string, Array<(o: StampOutcome) => void>>();
  /** What each of them sent, with its reference. */
  private readonly wires = new Map<string, { wire: Uint8Array; reference?: string }>();

  constructor(cfg: StamperConfig) {
    this.cfg = { baseDelayMs: 2_000, maxDelayMs: 300_000, timeoutMs: 10_000, maxQueue: 10_000, ...cfg };
    // Not listed, so logging a Stamper never prints the key.
    Object.defineProperty(this.cfg, "apiKey", { value: cleanApiKey(cfg.apiKey), enumerable: false });
    this.store = cfg.store ?? memoryStampStore();
    this.net = new Connection(cfg.fetch, this.cfg.timeoutMs * 3) /* the longest call: stampMany */;
    let host = cfg.apiUrl;
    try { host = new URL(cfg.apiUrl).host; } catch { /* a path on the page's own site */ }
    this.host = host;
    this.now = cfg.now ?? Date.now;
    this.random = cfg.random ?? Math.random;
    if (this.store.durable) this.kick(0); // what the last process left
  }

  /** True when stamp() sends a blind request unless told otherwise (the default). */
  get blindDefault(): boolean { return this.cfg.blind ?? true; }

  /**
   * Stamps now, or queues and returns `pending` when the service is unreachable. A queued stamp is
   * retried on its own while the process runs; call `close()` before it exits.
   * `blind` overrides the configured default for this call; `signerPublicKey` the configured key.
   */
  async stamp(signed: Uint8Array | string | AnyEnvelope | { wire: string }, opts: StampOptions = {}): Promise<StampOutcome> {
    const reference = checkedReference(opts.reference);
    const wire = this.bytesToSend(signed, opts), id = await wireId(wire);
    // A first call may have ended with its request, and left its stamp in the store.
    let ended = false;
    if (this.worker) for (const id of this.calling.keys()) if (!this.isCalling(id)) { this.calling.delete(id); ended = this.wanted = true; }
    // The run that should send what waits may have ended with its request.
    if (this.wanted && !this.running && (ended || !(this.wake && this.wakeAt > Date.now() - 1_000))) this.kick(0);
    if (this.background) return this.queue(id, wire, reference, undefined, opts.summary);
    const began = this.now();
    if (this.outage && !opts.evenIfDown && !this.closed && began >= this.lastNone && began - this.lastNone < (this.worker && !this.waitUntil ? 0 : QUIET_MS)) return this.putOff(id, wire, this.outage.reason, reference, opts.summary, began);
    // On disk first, so a process that dies during the call loses nothing. It is due again only after the call must have ended.
    const saved = this.store.durable && !this.isCalling(id);
    let r: Sent, prior: QueuedStamp | undefined;
    const call = { alive: began };
    if (saved) this.calling.set(id, call);
    const beat = saved && this.worker ? everySecond(() => { call.alive = this.now(); }) : undefined;
    try {
      // A store that fails here must not stop a stamp the service can take. Without an answer putOff() tries it again, and throws.
      if (saved) await this.enqueue(id, wire, "queued", this.firstCallMs, reference, (was) => { prior = was; }, opts.summary, began).catch(() => {});
      // It may be waiting already, with a reference of its own: the first one given counts, as in the queue.
      const ref = prior?.reference ?? reference;
      r = await this.send(wire, ref, prior?.summary ?? opts.summary);
      if (r.kind === "retry" || (r.kind === "refused" && r.key && (this.keyWorked || prior))) {
        if (r.kind === "refused") this.tellKeyRefused(r.reason);
        return await this.putOff(id, wire, r.reason, reference, opts.summary, began);
      }
      if (saved) {
        // A store that fails now must not cost the caller the answer. What stays in it is sent again later, unbilled.
        await this.withStore(async (save) => {
          const left: QueuedStamp[] = [];
          let more = false, waited = false;
          for (const x of await this.store.load()) {
            if (x.id !== id) left.push(x);
            // It waited before this call, or a second caller queued it meanwhile: that one hears of the outcome from the queue.
            else if ((prior || x.lastError !== "queued") && (r.kind === "ok" ? this.cfg.onReceipt : this.cfg.onRejected)) { waited = true; left.push({ ...x, attempts: 0, nextAttemptAt: this.now() }); }
            // A reference given during the call: sent again to add it.
            else if (r.kind === "ok" && x.reference && !ref) { more = true; left.push({ ...x, attempts: 0, nextAttemptAt: this.now() }); }
          }
          await save(left);
          if (more) this.landed.add(id); else this.landed.delete(id);
          if (more || waited) this.kick(0); else { if (this.running) this.answered.add(id); this.mine.delete(id); }
        }).catch(() => { if (this.running) this.answered.add(id); });
      }
    } finally { clearInterval(beat); if (saved && this.calling.get(id) === call) this.calling.delete(id); }
    if (r.kind === "ok") { this.counts.stamped++; return { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth }; }
    if (r.kind === "refused") { this.drop(id, r.reason); return { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) }; }
    this.drop(id, "monthly_cap_reached");
    return { status: "cap_reached", message: r.message };
  }

  /** stamp() without an answer: queued, and tried again on its own. */
  private async putOff(id: string, wire: Uint8Array, reason: string, reference: string | undefined, summary: string | undefined, began: number): Promise<StampOutcome> {
    const wait = this.delay(1);
    this.landed.delete(id); // this caller hears of the receipt from the queue
    const out = await this.enqueue(id, wire, reason, wait, reference, undefined, summary, began);
    if (out.status === "queue_full") this.drop(id, "queue_full");
    else this.kick(wait);
    return out;
  }

  /** Signing keys Cloud has no answer for, until when agentStopped() does not ask for them, and what it says meanwhile. */
  private noStopAnswer = new Map<string, { until: number; says: "unknown" | null }>();
  /**
   * Whether someone stopped the agent with this signing key in the VERNOT Cloud dashboard. No receipt is made, so the answer
   * comes at once. Null: no answer. "unknown": this Cloud, or a proxy before it, does not know the question.
   * `sure`: always asks, and once more after a passing error.
   */
  async agentStopped(keyId: string, sure = false): Promise<StopAnswer> {
    const none = this.noStopAnswer.get(keyId);
    if (none && !sure && this.now() < none.until) return none.says;
    const init = { method: "POST", headers: { "Content-Type": "application/json", "X-API-Key": this.cfg.apiKey }, body: JSON.stringify({ key: keyId }) };
    for (let last = !sure; ; last = true) {
      // Never the second address: its accounts can be minutes old, and a slow answer here says nothing about receipts.
      const r = await this.fetchApi("/api/vernot/agent/stopped", init, 6_000, [this.primary]).catch(() => null);
      if (r?.ok && typeof r.body?.stopped === "boolean") { this.noStopAnswer.delete(keyId); return r.body.stopped; }
      if (r && r.status >= 400 && r.status < 500 && r.status !== 429) {
        const says = (r.status === 404 || r.status === 405) && r.body?.error !== "key_unknown" ? "unknown" : null;
        this.noStopAnswer.set(keyId, { until: this.now() + 60_000, says });
        return says;
      }
      if (last) return null;
      await new Promise((f) => setTimeout(f, 500));
    }
  }

  /** Whether the last stamp call got an answer. */
  get connection(): ConnectionState {
    return this.outage ? { state: "down", host: this.host, ...this.outage } : { state: "up", host: this.host };
  }

  /** Notes whether a stamp call was answered, and tells the app when that changes. `began`: when the call started. */
  private noteAnswer(none: string | null, began: number): void {
    // A call that began before the latest answer says nothing about now.
    if (none !== null && began < this.lastAnswer && this.lastAnswer <= this.now()) return; // later than now: the clock was put back
    if (none === null) this.lastAnswer = this.now(); else if (none === "timeout" || this.now() - began >= 1_000) this.lastNone = this.now();
    const was = this.outage;
    if (Boolean(was) === (none !== null)) return;
    this.owed = none === null;
    this.resend = false;
    this.outage = none === null ? null : { since: began, reason: none };
    const c = was ? { ...this.connection, downMs: this.now() - was.since } : this.connection;
    try { if (this.cfg.onConnection) void Promise.resolve(this.cfg.onConnection(c)).catch(() => {}); else sayConnection(c, this.store.durable === true); } catch { /* the caller's error must not stop the queue */ }
  }

  /** "<seconds>;<why>" for a stamp that waited in the queue, or undefined when it is on time. */
  private lateness(it: QueuedStamp): string | undefined {
    const s = Math.floor((this.now() - it.queuedAt) / 1000);
    // Sent again only for its reference or for the app's own callback: the receipt itself was on time.
    const error = String(it.lastError);
    if (s < LATE_S || this.landed.has(it.id) || error.startsWith("onReceipt")) return undefined;
    return `${s};${lateReason(error === "queued" ? this.lastWait : error)}`;
  }

  /** True when stamp() only queues and returns `pending` at once. */
  get background(): boolean { return this.cfg.mode === "background"; }

  /**
   * As stamp(), but in background mode it resolves after the queued stamp's first attempt: `stamped` with its
   * receipt, refused, or `pending` when the service cannot be reached (the queue keeps trying). The stamp is
   * queued before the first network call, so close() still sends it.
   */
  async submit(signed: Uint8Array | string | AnyEnvelope | { wire: string }, opts: StampOptions = {}): Promise<StampOutcome> {
    if (!this.background) return this.stamp(signed, opts);
    const reference = checkedReference(opts.reference);
    const wire = this.bytesToSend(signed, opts), id = await wireId(wire);
    const down = this.lastRunDown;
    let settled: Promise<StampOutcome> | undefined;
    // Registered under the queue's lock, so the run that sends this stamp always finds the waiter.
    const queued = await this.queue(id, wire, reference, () => {
      this.wires.set(id, { wire, reference: reference ?? this.wires.get(id)?.reference });
      settled = new Promise((resolve) => { this.waiting.set(id, [...(this.waiting.get(id) ?? []), resolve]); });
    }, opts.summary);
    // Not queued, or the service did not answer last time: do not make the caller wait out another timeout.
    if (!settled) return queued;
    if (down) this.settle(id, queued);
    return settled;
  }

  /** Who is told of a receipt nobody waited for, and those that came before anyone asked: a new Stamper sends what a saved queue holds at once. */
  private lateTo = new Map<unknown, (id: string, receipt: unknown) => void>();
  private late: [string, unknown][] = [];
  /**
   * Calls `fn` with the stamp id and receipt of each receipt that came after its caller stopped waiting, once per `name`.
   * An error from it leaves the stamp queued: sent again, it returns the same receipt. See TrailOptions.onLateReceipt.
   */
  tellLate(name: unknown, fn: (id: string, receipt: unknown) => void): void {
    this.lateTo.set(name, fn);
    for (const [id, r] of this.late.splice(0)) try { fn(id, r); } catch (e) { console.warn(`VERNOT: a receipt that came late could not be kept (${(e as Error)?.message ?? e}).`); }
  }
  private sayLate(id: string, receipt: unknown): void {
    if (!this.lateTo.size) { if (this.late.push([id, receipt]) > 10_000) this.late.shift(); return; }
    for (const fn of this.lateTo.values()) fn(id, receipt);
  }

  /** True if a caller waited for it. */
  private settle(id: string, outcome: StampOutcome): boolean {
    const fns = this.waiting.get(id) ?? [];
    this.waiting.delete(id);
    this.wires.delete(id);
    for (const fn of fns) fn(outcome);
    return fns.length > 0;
  }

  private settleAll(reason: string): void {
    for (const id of [...this.waiting.keys()]) this.settle(id, { status: "pending", id, reason });
  }

  /** Receipts received, stamps dropped and stamps still queued. */
  async stats(): Promise<StamperStats> {
    return { ...this.counts, pending: (await this.waitingStamps()).length };
  }

  /**
   * For shutdown: sends every queued stamp, retrying until the queue is empty or `timeoutMs`
   * (default 10 s) passes, then stops. Returns how many are still pending; a durable store keeps them.
   */
  async close(opts: { timeoutMs?: number } = {}): Promise<number> {
    this.closed = true;
    this.stop();
    if (this.wake) clearTimeout(this.wake);
    this.wake = null;
    this.wakeOver();
    const end = this.now() + (opts.timeoutMs ?? 10_000);
    let left = await this.flush({ force: true });
    while (left > 0 && this.now() < end) {
      await new Promise((r) => setTimeout(r, Math.min(this.cfg.baseDelayMs, Math.max(0, end - this.now()))));
      left = await this.flushOnce(true, true); // one message that always fails cannot hold back the rest
    }
    this.settleAll("stamper_closed");
    return left;
  }

  /** Runs one read-modify-write of the store at a time, so a stamp queued during a flush is never lost. */
  private withStore<T>(fn: (save: Save) => Promise<T>, waiting?: () => void): Promise<T> {
    if (this.worker) return this.withStoreOnWorkers(fn, waiting);
    const run = this.storeLock.catch(() => {}).then(() => fn(async (items) => this.store.save(items)));
    this.storeLock = run;
    return run;
  }

  /** Read in turn too: a store may take a stamp it has handed out, and that the next save() leaves out, for one to remove. */
  private waitingStamps(): Promise<QueuedStamp[]> { return this.withStore(async () => this.store.load()); }

  /** As withStore, but a request that ended in the middle of its turn never gives it up. One that is
   *  alive renews it every second, so only an ended one is taken over. `waiting` is called while the request that waits is alive. */
  private async withStoreOnWorkers<T>(fn: (save: Save) => Promise<T>, waiting?: () => void): Promise<T> {
    while (this.turn && this.now() - this.turn.since < Math.max(this.cfg.timeoutMs, 5_000)) {
      waiting?.();
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.turn.over, new Promise((r) => { try { t = setTimeout(r, 250); } catch { /* as below: no timers yet */ } })]);
      clearTimeout(t);
    }
    let end = (): void => {};
    const turn = { since: this.now(), over: new Promise<void>((r) => { end = r; }) };
    this.turn = turn;
    const beat = everySecond(() => { turn.since = this.now(); });
    let late = false;
    const save: Save = async (items) => {
      // Only slow, not ended, and taken over meanwhile: the list it read is old, so it starts again.
      if (this.turn !== turn) { late = true; throw new Error("the stamp store was too slow"); }
      await this.store.save(items);
    };
    try { return await fn(save); } catch (e) { if (!late) throw e; } finally { clearInterval(beat); if (this.turn === turn) this.turn = null; end(); }
    return this.withStoreOnWorkers(fn, waiting);
  }

  /** The wire, or its blind request (the default). */
  private bytesToSend(signed: Uint8Array | string | AnyEnvelope | { wire: string }, opts: { blind?: boolean; signerPublicKey?: Uint8Array }): Uint8Array {
    const wire = wireBytes(signed);
    if (!(opts.blind ?? this.cfg.blind ?? true)) return wire;
    const pk = opts.signerPublicKey ?? this.cfg.signerPublicKey;
    if (!pk) throw new Error("stamp: blind stamps (the default) need signerPublicKey; pass blind: false to send the full wire");
    return blindStampRequest(wire, pk);
  }

  /** Background mode: queues and wakes the sender. */
  private async queue(id: string, wire: Uint8Array, reference?: string, onQueued?: () => void, summary?: string): Promise<StampOutcome> {
    if (this.closed) { this.drop(id, "stamper_closed"); return { status: "queue_full", id }; }
    const out = await this.enqueue(id, wire, "queued", 0, reference, onQueued, summary);
    if (out.status === "queue_full") this.drop(id, "queue_full");
    else this.kick(this.lastRunDown ? this.cfg.baseDelayMs / 2 : 0, !this.lastRunDown || this.waiting.size > 0);
    return out;
  }

  private enqueue(id: string, wire: Uint8Array, reason: string, wait: number, reference?: string, onQueued?: (was?: QueuedStamp) => void, summary?: string, began?: number): Promise<StampOutcome> {
    return this.withStore(async (save) => {
      const items = [...await this.store.load()], t = this.now();
      const i = items.findIndex((x) => x.id === id), was = items[i];
      if (was) {
        // A copy, so a store can tell what changed since load().
        const queued = items[i] = { ...was }, first = this.isCalling(id); // saved before its first call, which brought no answer
        if (first) Object.assign(queued, { nextAttemptAt: t + wait, lastError: reason });
        if (reference && !queued.reference) queued.reference = reference; else if (!first) { onQueued?.(was); return { status: "pending", id, reason }; }
        await save(items);
        onQueued?.(was);
        return { status: "pending", id, reason };
      }
      if (items.length >= this.cfg.maxQueue) return { status: "queue_full", id };
      items.push({ id, wire: b64(wire), queuedAt: began ?? t, attempts: wait === 0 ? 0 : 1, nextAttemptAt: t + wait, lastError: reason, ...(reference ? { reference } : {}), ...(summary ? { summary } : {}) });
      await save(items);
      this.mine.add(id);
      onQueued?.();
      return { status: "pending", id, reason };
    });
  }

  private tellKeyRefused(reason: string): void {
    if (this.keyRefusalTold) return;
    this.keyRefusalTold = true;
    try { this.cfg.onKeyRefused?.(reason); } catch { /* the caller's error must not stop the queue */ }
  }

  /** `late`: stamp() has returned already, so without a callback nobody would hear of it. Said once per reason. */
  private drop(id: string, reason: string, late = false): void {
    this.counts.dropped++;
    if (late && !this.cfg.onError && !this.cfg.onRejected && !this.dropsTold.has(reason)) {
      this.dropsTold.add(reason);
      console.warn(`VERNOT: a queued stamp will not get a receipt (${reason}). Its signature is still valid. Set onError to handle each one.`);
    }
    try { this.cfg.onError?.(id, reason); } catch { /* the caller's error must not stop the queue */ }
  }

  /** Runs a flush after `ms`, then again when the next queued stamp is due. A sooner time replaces a later one.
   *  `hold` keeps Node running until then: for a stamp not tried yet, or one a submit() is waiting on. */
  private kick(ms: number, hold = false): void {
    if (this.closed) return;
    // A run would end with its request before it could save what it sent, and send that again next time. flush() is the way there.
    if (this.worker && !this.waitUntil && !hold && !this.background) return;
    this.wanted = this.worker;
    this.kicks++;
    const at = Date.now() + ms;
    if (this.wake) {
      // A timer more than a second overdue will never fire (a Worker request that ended), so it is replaced.
      if (this.wakeAt <= at && this.wakeAt > Date.now() - 1_000) {
        if (hold) { this.wakeHeld = true; (this.wake as { ref?: () => void }).ref?.(); }
        return;
      }
      hold ||= this.wakeHeld;
      clearTimeout(this.wake);
      this.wakeOver();
    }
    this.wakeAt = at;
    this.wakeHeld = hold;
    let over = (): void => {};
    // Outside a request there is nothing to keep open.
    if (this.waitUntil) try { this.waitUntil(new Promise<void>((f) => { over = f; })); } catch { /* the next stamp() wakes the queue */ }
    this.wakeOver = over;
    try { this.wake = setTimeout(() => {
      this.wake = null;
      void this.flush().then(async () => {
        const kicks = this.kicks, items = await this.waitingStamps();
        if (items.length === 0 && kicks === this.kicks) this.wanted = false;
        // One on its first call is looked at again a second later at the soonest, in case that call never ends.
        const next = items.reduce((m, x) => Math.min(m, Math.max(this.resend ? 0 : this.waitFor(x), this.isCalling(x.id) ? 1_000 : 0)), Infinity);
        // When the service was unreachable, wait before trying the stamps that run skipped.
        const floor = this.lastRunDown ? this.cfg.baseDelayMs / 2 : 0;
        if (Number.isFinite(next)) this.kick(Math.max(floor, next), this.waiting.size > 0 || (!this.lastRunDown && items.some((x) => x.attempts === 0)));
        else if (this.store.unread) this.kick(Math.min(UNREAD_MS, this.cfg.maxDelayMs));
      }).catch(() => this.kick(this.cfg.maxDelayMs)).finally(() => over()); // the store failed: try again later
    }, ms); } catch { // Workers allow no timer while a module loads: the first stamp() starts the queue
      this.wake = null;
      this.wanted = true;
      over();
      return;
    }
    if (!hold) (this.wake as { unref?: () => void }).unref?.();
  }

  /**
   * Stamps up to 100 messages in one request (POST /api/vernot/stamp-many): the wires of a batch (0x14)
   * or the wires from `streamStampWires`. Each new message is one stamp. The whole request is checked
   * first: one bad wire or too little cap left refuses all of it. Not queued: on `unavailable`, send
   * the same wires again. More than 100 wires go as several requests in order, stopping at the first
   * one that is not `stamped` (earlier requests stay stamped; their receipts are in `stamped`).
   * `references` gives each wire its own reference, in the same order (see StampOptions.reference).
   */
  async stampMany(wires: Uint8Array[], opts: { references?: Array<string | null | undefined> } = {}): Promise<StampManyOutcome> {
    if (wires.length === 0) throw new Error("stampMany: no wires");
    const refs = opts.references?.map((x) => checkedReference(x ?? undefined) ?? null);
    if (refs && refs.length !== wires.length) throw new TypeError("stampMany: references must hold one entry per wire");
    const receipts: Array<{ receipt: unknown; duplicate?: true }> = [];
    let stampsThisMonth: number | undefined;
    for (let i = 0; i < wires.length; i += STAMP_MANY_MAX) {
      const r = await this.sendMany(wires.slice(i, i + STAMP_MANY_MAX), i, refs?.slice(i, i + STAMP_MANY_MAX));
      if (r.status !== "stamped") {
        // What the requests before this one logged is counted: hand over its receipts.
        const stamped = [...receipts.map((x, k) => ({ index: k, receipt: x.receipt })), ...(r.status === "unavailable" ? r.stamped : [])];
        return stamped.length ? { ...r, stamped } : r;
      }
      receipts.push(...r.receipts);
      stampsThisMonth = r.stampsThisMonth;
    }
    return { status: "stamped", receipts, stampsThisMonth };
  }

  private async sendMany(wires: Uint8Array[], offset: number, references?: Array<string | null>): Promise<StampManyOutcome> {
    let res: Answer;
    try {
      res = await this.fetchApi("/api/vernot/stamp-many", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": this.cfg.apiKey },
        body: JSON.stringify({ wires: wires.map(b64), ...(references?.some(Boolean) ? { references } : {}) }),
      }, this.cfg.timeoutMs * 3);
    } catch (e) {
      return { status: "unavailable", reason: (e as Error).name === "TimeoutError" ? "timeout" : `network: ${(e as Error).message}`, stamped: [] };
    }
    const body = res.body;
    if (res.ok && body?.stamped === true) return { status: "stamped", receipts: body.receipts as never, stampsThisMonth: body.stamps_this_month as number | undefined };
    if (res.status === 402) return { status: "cap_reached", message: body?.message as string | undefined };
    if (retried(res.status)) {
      const items = ((body?.stamped_items ?? []) as Array<{ index: number; receipt: unknown }>).map((x) => ({ index: x.index + offset, receipt: x.receipt }));
      return { status: "unavailable", reason: retryReason(res.status, body), stamped: items };
    }
    if (res.ok && body === null) return { status: "unavailable", reason: `http ${res.status}, unreadable answer`, stamped: [] };
    const failures = ((body?.failures ?? []) as Array<{ index: number; code: string }>).map((x) => ({ index: x.index + offset, code: x.code }));
    return { status: "rejected", reason: String(body?.reject_reason ?? body?.error ?? `http ${res.status}`), httpStatus: res.status, failures };
  }

  /** Stamps still waiting, oldest first. */
  async pending(): Promise<QueuedStamp[]> {
    return [...(await this.waitingStamps())].sort((a, b) => a.queuedAt - b.queuedAt);
  }

  /** Retries every due stamp once. Returns how many are still pending. Concurrent calls share one run. */
  flush(opts: { force?: boolean } = {}): Promise<number> {
    return this.flushOnce(opts.force === true);
  }

  /** The queue run in progress. One whose Workers request has ended never finishes, so it must not hold up the next one. */
  private get running(): Promise<number> | null { return this.worker && this.now() - this.flushAt > this.firstCallMs ? null : this.flushing; }

  private flushOnce(force: boolean, leastTriedFirst = false): Promise<number> {
    if (this.running) return this.running;
    this.flushAt = this.now();
    const run: Promise<number> = this.runFlush(force, leastTriedFirst)
      .catch((e) => { this.settleAll(`flush failed: ${(e as Error).message}`); throw e; })
      .finally(() => { if (this.flushing === run) this.flushing = null; });
    return this.flushing = run;
  }

  /** Calls flush on an interval (default 15 s). */
  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.flush().catch(() => {}); }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** On its first call now. A Workers request that ended in the middle of one never says so, hence the limit there. */
  private isCalling(id: string): boolean {
    const call = this.calling.get(id);
    return call !== undefined && !(this.worker && this.now() - call.alive > this.firstCallMs);
  }

  /** By then a stamp's first call must have ended. */
  private get firstCallMs(): number { return this.cfg.timeoutMs * 2 + 5_000; }

  /** Milliseconds until this stamp is due. A wait longer than any we set means the clock was put back: due now. */
  private waitFor(it: QueuedStamp): number {
    const wait = it.nextAttemptAt - this.now();
    return wait > Math.max(this.cfg.maxDelayMs, this.cfg.baseDelayMs, this.firstCallMs) ? 0 : wait;
  }

  private async runFlush(force: boolean, leastTriedFirst: boolean): Promise<number> {
    // Back during this run: the stamps it has passed already go in the next one.
    const all = force || this.resend;
    this.resend = false;
    const items = [...(await this.withStore(async () => { const x = await this.store.load(); this.answered.clear(); return x; }, () => { this.flushAt = this.now(); }))].sort((a, b) => a.queuedAt - b.queuedAt);
    if (leastTriedFirst) items.sort((a, b) => a.attempts - b.attempts);
    /** Sent without an answer, with their next attempt; answered for good; and those whose receipt arrived. */
    const tried = new Map<string, QueuedStamp>(), done = new Set<string>(), sent = new Map<string, QueuedStamp>();
    const again = new Map<string, { wire: Uint8Array; reference?: string }>();
    // Only this run's own results change: stamps queued meanwhile stay, and those another process finished stay gone.
    const save = (): Promise<number> => this.withStore(async (put) => {
      const left: QueuedStamp[] = [];
      for (const x of await this.store.load()) {
        const next = tried.get(x.id), ok = sent.get(x.id);
        if (next) left.push(x.reference ? { ...next, reference: x.reference } : next);
        else if (!done.has(x.id)) left.push(x);
        // A reference given while its message was on its way: sent again to add it.
        else if (x.reference && ok && !ok.reference) { left.push({ ...x, attempts: 0, nextAttemptAt: this.now() }); this.landed.add(x.id); }
      }
      await put(left);
      for (const m of [tried, done, sent]) m.clear();
      again.clear();
      const ids = new Set(left.map((x) => x.id));
      for (const id of this.mine) if (!ids.has(id)) this.mine.delete(id);
      for (const [id, w] of this.wires) if (!ids.has(id)) again.set(id, w);
      return left.length;
    }, () => { this.flushAt = this.now(); });
    let down = false;
    let savedAt = this.now();
    for (const [i, it] of items.entries()) {
      if (this.worker && this.now() - savedAt > RUN_MS) { await save().catch(() => {}); savedAt = this.now(); }
      if (this.isCalling(it.id) || this.answered.has(it.id)) continue;
      // After one unreachable answer in this run, push the rest back without calling again.
      if (down || (!all && !this.resend && this.waitFor(it) > 0)) {
        this.settle(it.id, { status: "pending", id: it.id, reason: it.lastError });
        continue;
      }
      this.flushAt = this.now();
      const late = this.lateness(it);
      const r = await this.send(unb64(it.wire), it.reference, it.summary, late, `${items.length - i - 1};${this.store.durable ? "disk" : "memory"}`);
      const again = (lastError: string) => {
        const attempts = it.attempts + 1;
        tried.set(it.id, { ...it, attempts, nextAttemptAt: this.now() + this.delay(attempts), lastError });
      };
      if (r.kind === "ok") {
        const heard = this.settle(it.id, { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth });
        // Sent only for its reference. One given since then is found below.
        if (this.landed.delete(it.id)) { done.add(it.id); sent.set(it.id, it); continue; }
        // The receipt was not taken, so the stamp stays queued: sending it again returns the same receipt, unbilled.
        try { if (!heard) this.sayLate(it.id, r.receipt); this.cfg.onReceipt?.(it.id, r.receipt); } catch (e) { again(`onReceipt: ${(e as Error)?.message ?? e}`); continue; }
        this.counts.stamped++;
        sent.set(it.id, it);
        done.add(it.id);
        continue;
      }
      // Kept: the key worked before, or this stamp waits out an earlier failure or is another process's.
      const keep = r.kind === "refused" && r.key === true && (this.keyWorked || it.attempts > 0 || (this.store.durable && !this.mine.has(it.id)));
      if (keep) this.tellKeyRefused(r.reason);
      if ((r.kind === "refused" && !keep) || r.kind === "cap") {
        done.add(it.id);
        if (this.landed.delete(it.id)) continue;
        this.settle(it.id, r.kind === "cap" ? { status: "cap_reached", message: r.message }
          : { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) });
        const reason = r.kind === "cap" ? "monthly_cap_reached" : r.reason;
        try { this.cfg.onRejected?.(it.id, reason); } catch { /* the caller's error must not stop the queue */ }
        this.drop(it.id, reason, true);
        continue;
      }
      again(r.reason);
      down = true;
      this.settleAll(r.reason);
    }
    this.lastRunDown = down;
    const kept = await save();
    // Another process sent them, or they came in while this run was finishing them. They are in the log already, so
    // sending them again only fetches the receipt, unbilled. A refused one is refused again, which says why.
    for (const [id, w] of again) {
      const r = down ? null : await this.send(w.wire, w.reference);
      if (r?.kind === "retry") down = true;
      this.settle(id, r?.kind === "ok" ? { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth }
        : r?.kind === "cap" ? { status: "cap_reached", message: r.message }
        : r?.kind === "refused" && !r.key ? { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) }
        : { status: "pending", id, reason: "already_sent" });
    }
    return kept;
  }

  /** Full jitter: a random delay up to base * 2^(attempt-1), capped. */
  private delay(attempt: number): number {
    const ceiling = Math.min(this.cfg.maxDelayMs, this.cfg.baseDelayMs * 2 ** Math.min(attempt - 1, 30));
    return Math.max(this.cfg.baseDelayMs / 2, Math.floor(this.random() * ceiling));
  }

  private stickyUntil = 0;

  /** The address to try first: the fallback while a recent answer from it is still fresh, else the primary. */
  private get primary(): string { return this.cfg.apiUrl.replace(/\/+$/, ""); }

  private bases(): string[] {
    const a = this.primary, b = this.cfg.fallbackUrl?.replace(/\/+$/, "");
    if (!b) return [a];
    return this.now() < this.stickyUntil ? [b, a] : [a, b];
  }

  /**
   * POSTs to the API with the optional fallback address. The second address is tried only when the first did not answer
   * (network error, timeout, 502/503/504); a 4xx, 402 or 429 is the account's answer and is final. When both fail, the first
   * failure is what the caller sees. Throws an Error named TimeoutError when the request timed out.
   * The answer is read here too, so a connection lost or stalled halfway through it counts as no answer.
   */
  private async fetchApi(path: string, init: RequestInit, timeoutMs: number, bases = this.bases()): Promise<Answer> {
    const primary = this.primary, fallback = this.cfg.fallbackUrl?.replace(/\/+$/, "");
    let firstFail: { res?: Answer; err?: Error } | null = null;
    for (const [i, base] of bases.entries()) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await this.net.call<Answer>(async (f) => {
          const r = await f(`${base}${path}`, { ...init, headers: { ...sdkHeaders(this.holds), ...init.headers as Record<string, string> }, signal: ctl.signal });
          const body = (await r.json().catch((e: unknown) => { if (e instanceof SyntaxError) return null; throw e; })) as Answer["body"];
          return { status: r.status, ok: r.ok, body };
        }, () => ctl.signal.aborted);
        const down = res.status === 502 || res.status === 503 || res.status === 504;
        if (!down) {
          // The fallback answered after the first address failed: it stays first for a while. Its own window running out is left alone.
          if (base === fallback && i > 0) this.stickyUntil = this.now() + (this.cfg.fallbackStickyMs ?? 60_000);
          else if (base === primary) this.stickyUntil = 0;
          return res;
        }
        firstFail ??= { res };
      } catch (e) {
        const err = ctl.signal.aborted ? Object.assign(new Error("timeout"), { name: "TimeoutError" }) : (e as Error);
        firstFail ??= { err };
      } finally {
        clearTimeout(t);
      }
    }
    if (firstFail?.res) return firstFail.res;
    throw firstFail?.err ?? new Error("no address");
  }

  /** `behind`: how many more wait in the queue and where, for the Vernot-Waiting header, so the dashboard can say that receipts are missing. */
  private async send(wire: Uint8Array, reference?: string, summary?: string, late?: string, behind?: string): Promise<Sent> {
    const r = await this.sendOnce(wire, reference, summary, late, behind);
    if (r.kind === "retry") this.lastWait = r.reason;
    // Only answers that come after the key check: a proxy or a wrong address can say 403 or 404 to any key.
    if (r.kind === "ok" || r.kind === "cap" || (r.kind === "refused" && r.httpStatus === 422)) {
      this.keyWorked = true;
      this.keyRefusalTold = false;
      if (this.owed) { this.owed = false; this.resend = true; this.kick(0); }
    }
    return r;
  }

  private async sendOnce(wire: Uint8Array, reference?: string, summary?: string, late?: string, behind?: string): Promise<Sent> {
    const idem = await stampIdempotencyKey(wire, this.cfg.signerPublicKey), began = this.now();
    let res: Answer;
    try {
      res = await this.fetchApi("/v1/stamp", {
        method: "POST",
        // Same key on every retry of this message, so a re-signed or retried stamp is billed once.
        headers: { "Content-Type": "application/octet-stream", "X-API-Key": this.cfg.apiKey, ...(idem ? { "Idempotency-Key": idem } : {}), ...(reference ? { "Vernot-Reference": reference } : {}), ...(summary ? { "Vernot-Summary": summary } : {}), ...(late && onServer() ? { "Vernot-Late": late } : {}), ...(behind && onServer() ? { "Vernot-Waiting": behind } : {}) },
        body: wire,
      }, this.cfg.timeoutMs);
    } catch (e) {
      const reason = (e as Error).name === "TimeoutError" ? "timeout" : `network: ${(e as Error).message}`;
      this.noteAnswer(reason, began);
      return { kind: "retry", reason };
    }
    const body = res.body, ours = typeof body === "object" && body !== null;
    if (ours) this.noteAnswer(null, began); // a page from something in between does not mean that the service is back
    if (res.ok && body?.stamped === true) {
      return { kind: "ok", receipt: body.receipt, stampsThisMonth: body.stamps_this_month as number | undefined };
    }
    if (res.status === 402) return { kind: "cap", message: body?.message as string | undefined };
    if (retried(res.status)) return { kind: "retry", reason: retryReason(res.status, body) };
    // A success we can't read (cut short, or a proxy's own page): the stamp may have landed. The retry gets its receipt.
    if (res.ok && body === null) return { kind: "retry", reason: `http ${res.status}, unreadable answer` };
    // Not our answer: treated as a refused key, so a stamp is kept once the service has worked.
    const elsewhere = fromElsewhere(res.status, ours);
    const reason = (body?.reject_reason ?? body?.error ?? `http ${res.status}${elsewhere ? NOT_OURS : ""}`) as string;
    return { kind: "refused", reason: String(reason), httpStatus: res.status, ...(res.status === 401 || elsewhere ? { key: true as const } : {}), ...(typeof body?.next === "string" ? { next: body.next } : {}) };
  }
}
