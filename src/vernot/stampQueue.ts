/**
 * Stamp client with an outage queue. `stamp(wire)` sends a signed wire to
 * POST /v1/stamp. When the service cannot be reached (network error,
 * timeout, 5xx, 429) the wire is queued and the call returns `pending` at once:
 * the signed message is already valid, only its receipt arrives later. Queued
 * stamps are retried with exponential backoff and jitter; `onReceipt` fires when
 * one lands. Refusals (4xx, cap reached) are never retried, with one exception: a 401 for an API key
 * that has already worked. The key may come back (a fault on our side, or a rotation), so the stamp is
 * kept and retried, and onKeyRefused tells the app. A key that never worked is refused at once.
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
 */
import { blindStampRequest } from "./receipts/blind";
import { stampIdempotencyKey } from "./receipts/idempotency";
import { cleanReference, REFERENCE_RULE } from "./receipts/referenceRule";
import type { AnyEnvelope } from "./sdk";
import { cleanApiKey } from "./apiKey";
import type { StopAnswer } from "./stopState";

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
}

/** Where the queue lives. Default in memory; give a durable one so a restart keeps pending stamps. */
export interface StampQueueStore {
  load(): Promise<QueuedStamp[]> | QueuedStamp[];
  save(items: QueuedStamp[]): Promise<void> | void;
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
  | { kind: "refused"; reason: string; httpStatus: number; next?: string; /** 401: the API key itself was refused. */ key?: true }
  | { kind: "cap"; message?: string };

/** "http 429: Over 600 requests a minute for this API key. Retry in 12 s." The server's words for a rate limit, when it sent any. */
const retryReason = (status: number, body: Record<string, unknown> | null) => `http ${status}${status === 429 && typeof body?.message === "string" && body.message ? `: ${body.message}` : ""}`;
/** Answers worth sending again: a request that timed out (408) or came too early (425), a rate limit, a server error. */
const retried = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;
/** Set by the npm build (npm/build.mjs). */
declare const __VERNOT_VERSION__: string | undefined;
/** Names this package and its version, so the dashboard can say whether Stop holds the agent's next action. Not in a browser: there the header is not ours to set. */
function sdkHeaders(holds: boolean | undefined): Record<string, string> {
  const g = globalThis as { process?: { versions?: { node?: string } }; navigator?: { userAgent?: string } };
  const server = Boolean(g.process?.versions?.node) || g.navigator?.userAgent === "Cloudflare-Workers";
  return server && typeof __VERNOT_VERSION__ === "string" ? { "User-Agent": `vernot-js/${__VERNOT_VERSION__}${holds === undefined ? "" : holds ? " stop" : " records"}` } : {};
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
  private timer: ReturnType<typeof setInterval> | null = null;
  private wake: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = 0;
  private wakeHeld = false;
  private closed = false;
  private counts = { stamped: 0, dropped: 0 };
  private lastRunDown = false;
  /** The service has accepted this API key since the Stamper was made. */
  private keyWorked = false;
  private keyRefusalTold = false;
  /** Stamps sent again only to add their reference: the receipt was counted the first time. */
  private readonly landed = new Set<string>();
  private storeLock: Promise<unknown> = Promise.resolve();
  /** submit() calls waiting for their stamp's next attempt, by stamp id. */
  private readonly waiting = new Map<string, Array<(o: StampOutcome) => void>>();
  /** What each of them sent, with its reference. */
  private readonly wires = new Map<string, { wire: Uint8Array; reference?: string }>();

  constructor(cfg: StamperConfig) {
    this.cfg = { baseDelayMs: 2_000, maxDelayMs: 300_000, timeoutMs: 10_000, maxQueue: 10_000, ...cfg };
    // Not listed, so logging a Stamper never prints the key.
    Object.defineProperty(this.cfg, "apiKey", { value: cleanApiKey(cfg.apiKey), enumerable: false });
    this.store = cfg.store ?? memoryStampStore();
    this.now = cfg.now ?? Date.now;
    this.random = cfg.random ?? Math.random;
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
    if (this.background) return this.queue(id, wire, reference, undefined, opts.summary);
    const r = await this.send(wire, reference, opts.summary);
    if (r.kind === "ok") { this.counts.stamped++; return { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth }; }
    if (r.kind === "refused" && !(r.key && this.keyWorked)) { this.drop(id, r.reason); return { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) }; }
    if (r.kind === "cap") { this.drop(id, "monthly_cap_reached"); return { status: "cap_reached", message: r.message }; }
    if (r.kind === "refused") this.tellKeyRefused(r.reason);
    const wait = this.delay(1);
    const out = await this.enqueue(id, wire, r.reason, wait, reference, undefined, opts.summary);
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

  private settle(id: string, outcome: StampOutcome): void {
    const fns = this.waiting.get(id) ?? [];
    this.waiting.delete(id);
    this.wires.delete(id);
    for (const fn of fns) fn(outcome);
  }

  private settleAll(reason: string): void {
    for (const id of [...this.waiting.keys()]) this.settle(id, { status: "pending", id, reason });
  }

  /** Receipts received, stamps dropped and stamps still queued. */
  async stats(): Promise<StamperStats> {
    return { ...this.counts, pending: (await this.store.load()).length };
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
  private withStore<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.storeLock.catch(() => {}).then(fn);
    this.storeLock = run;
    return run;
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

  private enqueue(id: string, wire: Uint8Array, reason: string, wait: number, reference?: string, onQueued?: () => void, summary?: string): Promise<StampOutcome> {
    return this.withStore(async () => {
      const items = await this.store.load();
      const queued = items.find((x) => x.id === id);
      if (queued) {
        if (reference && !queued.reference) { queued.reference = reference; await this.store.save(items); }
        onQueued?.();
        return { status: "pending", id, reason };
      }
      if (items.length >= this.cfg.maxQueue) return { status: "queue_full", id };
      const t = this.now();
      items.push({ id, wire: b64(wire), queuedAt: t, attempts: wait === 0 ? 0 : 1, nextAttemptAt: t + wait, lastError: reason, ...(reference ? { reference } : {}), ...(summary ? { summary } : {}) });
      await this.store.save(items);
      onQueued?.();
      return { status: "pending", id, reason };
    });
  }

  private tellKeyRefused(reason: string): void {
    if (this.keyRefusalTold) return;
    this.keyRefusalTold = true;
    try { this.cfg.onKeyRefused?.(reason); } catch { /* the caller's error must not stop the queue */ }
  }

  private drop(id: string, reason: string): void {
    this.counts.dropped++;
    try { this.cfg.onError?.(id, reason); } catch { /* the caller's error must not stop the queue */ }
  }

  /** Runs a flush after `ms`, then again when the next queued stamp is due. A sooner time replaces a later one.
   *  `hold` keeps Node running until then: for a stamp not tried yet, or one a submit() is waiting on. */
  private kick(ms: number, hold = false): void {
    if (this.closed) return;
    const at = Date.now() + ms;
    if (this.wake) {
      // A timer more than a second overdue will never fire (a Worker request that ended), so it is replaced.
      if (this.wakeAt <= at && this.wakeAt > Date.now() - 1_000) {
        if (hold) { this.wakeHeld = true; (this.wake as { ref?: () => void }).ref?.(); }
        return;
      }
      hold ||= this.wakeHeld;
      clearTimeout(this.wake);
    }
    this.wakeAt = at;
    this.wakeHeld = hold;
    this.wake = setTimeout(() => {
      this.wake = null;
      void this.flush().then(async () => {
        const items = await this.store.load();
        const next = items.reduce((m, x) => Math.min(m, this.waitFor(x)), Infinity);
        // When the service was unreachable, wait before trying the stamps that run skipped.
        const floor = this.lastRunDown ? this.cfg.baseDelayMs / 2 : 0;
        if (Number.isFinite(next)) this.kick(Math.max(floor, next), this.waiting.size > 0 || (!this.lastRunDown && items.some((x) => x.attempts === 0)));
      }).catch(() => this.kick(this.cfg.maxDelayMs)); // the store failed: try again later
    }, ms);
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
    return [...(await this.store.load())].sort((a, b) => a.queuedAt - b.queuedAt);
  }

  /** Retries every due stamp once. Returns how many are still pending. Concurrent calls share one run. */
  flush(opts: { force?: boolean } = {}): Promise<number> {
    return this.flushOnce(opts.force === true);
  }

  private flushOnce(force: boolean, leastTriedFirst = false): Promise<number> {
    this.flushing ??= this.runFlush(force, leastTriedFirst)
      .catch((e) => { this.settleAll(`flush failed: ${(e as Error).message}`); throw e; })
      .finally(() => { this.flushing = null; });
    return this.flushing;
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

  /** Milliseconds until this stamp is due. A wait longer than any we set means the clock was put back: due now. */
  private waitFor(it: QueuedStamp): number {
    const wait = it.nextAttemptAt - this.now();
    return wait > Math.max(this.cfg.maxDelayMs, this.cfg.baseDelayMs) ? 0 : wait;
  }

  private async runFlush(force: boolean, leastTriedFirst: boolean): Promise<number> {
    const items = await this.pending();
    if (leastTriedFirst) items.sort((a, b) => a.attempts - b.attempts);
    /** Sent without an answer, with their next attempt; answered for good; and those whose receipt arrived. */
    const tried = new Map<string, QueuedStamp>(), done = new Set<string>(), sent = new Map<string, QueuedStamp>();
    let down = false;
    for (const it of items) {
      // After one unreachable answer in this run, push the rest back without calling again.
      if (down || (!force && this.waitFor(it) > 0)) {
        this.settle(it.id, { status: "pending", id: it.id, reason: it.lastError });
        continue;
      }
      const r = await this.send(unb64(it.wire), it.reference, it.summary);
      const again = (lastError: string) => {
        const attempts = it.attempts + 1;
        tried.set(it.id, { ...it, attempts, nextAttemptAt: this.now() + this.delay(attempts), lastError });
      };
      if (r.kind === "ok") {
        this.settle(it.id, { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth });
        if (this.landed.delete(it.id)) { done.add(it.id); continue; }
        // The receipt was not taken, so the stamp stays queued: sending it again returns the same receipt, unbilled.
        try { this.cfg.onReceipt?.(it.id, r.receipt); } catch (e) { again(`onReceipt: ${(e as Error)?.message ?? e}`); continue; }
        this.counts.stamped++;
        sent.set(it.id, it);
        done.add(it.id);
        continue;
      }
      // Kept: the key worked before, or this stamp was already waiting out an earlier failure.
      const keep401 = r.kind === "refused" && r.key === true && (this.keyWorked || it.attempts > 0);
      if (keep401) this.tellKeyRefused(r.reason);
      if ((r.kind === "refused" && !keep401) || r.kind === "cap") {
        done.add(it.id);
        if (this.landed.delete(it.id)) continue;
        this.settle(it.id, r.kind === "cap" ? { status: "cap_reached", message: r.message }
          : { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) });
        const reason = r.kind === "cap" ? "monthly_cap_reached" : r.reason;
        try { this.cfg.onRejected?.(it.id, reason); } catch { /* the caller's error must not stop the queue */ }
        this.drop(it.id, reason);
        continue;
      }
      again(r.reason);
      down = true;
      this.settleAll(r.reason);
    }
    this.lastRunDown = down;
    // Only this run's own results change: stamps queued meanwhile stay, and those another process finished stay gone.
    const again = new Map<string, { wire: Uint8Array; reference?: string }>();
    const kept = await this.withStore(async () => {
      const left: QueuedStamp[] = [];
      for (const x of await this.store.load()) {
        const next = tried.get(x.id), ok = sent.get(x.id);
        if (next) left.push(x.reference ? { ...next, reference: x.reference } : next);
        else if (!done.has(x.id)) left.push(x);
        // A reference given while its message was on its way: sent again to add it.
        else if (x.reference && ok && !ok.reference) { left.push({ ...x, attempts: 0, nextAttemptAt: this.now() }); this.landed.add(x.id); }
      }
      await this.store.save(left);
      const ids = new Set(left.map((x) => x.id));
      for (const [id, w] of this.wires) if (!ids.has(id)) again.set(id, w);
      return left.length;
    });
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
    const f = this.cfg.fetch ?? fetch;
    const primary = this.primary, fallback = this.cfg.fallbackUrl?.replace(/\/+$/, "");
    let firstFail: { res?: Answer; err?: Error } | null = null;
    for (const [i, base] of bases.entries()) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const r = await f(`${base}${path}`, { ...init, headers: { ...sdkHeaders(this.holds), ...init.headers as Record<string, string> }, signal: ctl.signal });
        const body = (await r.json().catch((e: unknown) => { if (e instanceof SyntaxError) return null; throw e; })) as Answer["body"];
        const res: Answer = { status: r.status, ok: r.ok, body };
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

  private async send(wire: Uint8Array, reference?: string, summary?: string): Promise<Sent> {
    const r = await this.sendOnce(wire, reference, summary);
    // Only answers that come after the key check: a proxy or a wrong address can say 403 or 404 to any key.
    if (r.kind === "ok" || r.kind === "cap" || (r.kind === "refused" && r.httpStatus === 422)) { this.keyWorked = true; this.keyRefusalTold = false; }
    return r;
  }

  private async sendOnce(wire: Uint8Array, reference?: string, summary?: string): Promise<Sent> {
    const idem = await stampIdempotencyKey(wire, this.cfg.signerPublicKey);
    let res: Answer;
    try {
      res = await this.fetchApi("/v1/stamp", {
        method: "POST",
        // Same key on every retry of this message, so a re-signed or retried stamp is billed once.
        headers: { "Content-Type": "application/octet-stream", "X-API-Key": this.cfg.apiKey, ...(idem ? { "Idempotency-Key": idem } : {}), ...(reference ? { "Vernot-Reference": reference } : {}), ...(summary ? { "Vernot-Summary": summary } : {}) },
        body: wire,
      }, this.cfg.timeoutMs);
    } catch (e) {
      return { kind: "retry", reason: (e as Error).name === "TimeoutError" ? "timeout" : `network: ${(e as Error).message}` };
    }
    const body = res.body;
    if (res.ok && body?.stamped === true) {
      return { kind: "ok", receipt: body.receipt, stampsThisMonth: body.stamps_this_month as number | undefined };
    }
    if (res.status === 402) return { kind: "cap", message: body?.message as string | undefined };
    if (retried(res.status)) return { kind: "retry", reason: retryReason(res.status, body) };
    // A success we can't read (cut short, or a proxy's own page): the stamp may have landed. The retry gets its receipt.
    if (res.ok && body === null) return { kind: "retry", reason: `http ${res.status}, unreadable answer` };
    const reason = (body?.reject_reason ?? body?.error ?? `http ${res.status}`) as string;
    return { kind: "refused", reason: String(reason), httpStatus: res.status, ...(res.status === 401 ? { key: true as const } : {}), ...(typeof body?.next === "string" ? { next: body.next } : {}) };
  }
}
