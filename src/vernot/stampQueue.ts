/**
 * Stamp client with an outage queue. `stamp(wire)` sends a signed wire to
 * POST /v1/stamp. When the service cannot be reached (network error,
 * timeout, 5xx, 429) the wire is queued and the call returns `pending` at once:
 * the signed message is already valid, only its receipt arrives later. Queued
 * stamps are retried with exponential backoff and jitter; `onReceipt` fires when
 * one lands. Refusals (4xx, cap reached) are never retried.
 *
 * Stamping has no replay window, so a late stamp is accepted. A retry of a wire
 * that did land returns the original receipt, billed once (server side dedupe).
 *
 * Blind mode (spec 10.4.1, the default): the wire is turned into a blind request (key_id, mu,
 * signature) before anything is sent or queued, so message content never leaves this process.
 * blind: false sends the full wire; the account must have opted in to full stamps.
 */
import { blindStampRequest } from "./receipts/blind";
import type { AnyEnvelope } from "./sdk";


export interface QueuedStamp {
  /** Local id: hex SHA-256 of the bytes sent (the wire, or its blind request). */
  id: string;
  /** Base64 wire bytes. */
  wire: string;
  queuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError: string;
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

export interface StamperConfig {
  /** API base, e.g. https://api.vernot.dev */
  apiUrl: string;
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
}

/** The signed bytes to stamp: the wire itself, an envelope's base64url `wire`, or the envelope. */
function wireBytes(x: Uint8Array | string | AnyEnvelope | { wire: string }): Uint8Array {
  if (x instanceof Uint8Array) return x;
  const s = typeof x === "string" ? x : (x as { wire?: unknown })?.wire;
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(s)) throw new TypeError("stamp: pass the envelope, its wire (base64url) or the wire bytes; readable signed JSON (SJ1) envelopes have no wire to stamp");
  const t = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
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
  | { kind: "refused"; reason: string; httpStatus: number; next?: string }
  | { kind: "cap"; message?: string };

export class Stamper {
  private readonly cfg: Required<Pick<StamperConfig, "baseDelayMs" | "maxDelayMs" | "timeoutMs" | "maxQueue">> & StamperConfig;
  private readonly store: StampQueueStore;
  private readonly now: () => number;
  private readonly random: () => number;
  private flushing: Promise<number> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(cfg: StamperConfig) {
    this.cfg = { baseDelayMs: 2_000, maxDelayMs: 300_000, timeoutMs: 10_000, maxQueue: 10_000, ...cfg };
    this.store = cfg.store ?? memoryStampStore();
    this.now = cfg.now ?? Date.now;
    this.random = cfg.random ?? Math.random;
  }

  /**
   * Stamps now, or queues and returns `pending` when the service is unreachable.
   * `blind` overrides the configured default for this call; `signerPublicKey` the configured key.
   */
  async stamp(signed: Uint8Array | string | AnyEnvelope | { wire: string }, opts: { blind?: boolean; signerPublicKey?: Uint8Array } = {}): Promise<StampOutcome> {
    const signedWire = wireBytes(signed);
    let wire = signedWire;
    if (opts.blind ?? this.cfg.blind ?? true) {
      const pk = opts.signerPublicKey ?? this.cfg.signerPublicKey;
      if (!pk) throw new Error("stamp: blind stamps (the default) need signerPublicKey; pass blind: false to send the full wire");
      wire = blindStampRequest(signedWire, pk);
    }
    const id = await wireId(wire);
    const r = await this.send(wire);
    if (r.kind === "ok") return { status: "stamped", receipt: r.receipt, stampsThisMonth: r.stampsThisMonth };
    if (r.kind === "refused") return { status: "rejected", reason: r.reason, httpStatus: r.httpStatus, ...(r.next ? { next: r.next } : {}) };
    if (r.kind === "cap") return { status: "cap_reached", message: r.message };
    const items = await this.store.load();
    if (items.some((x) => x.id === id)) return { status: "pending", id, reason: r.reason };
    if (items.length >= this.cfg.maxQueue) return { status: "queue_full", id };
    const t = this.now();
    items.push({ id, wire: b64(wire), queuedAt: t, attempts: 1, nextAttemptAt: t + this.delay(1), lastError: r.reason });
    await this.store.save(items);
    return { status: "pending", id, reason: r.reason };
  }

  /** Stamps still waiting, oldest first. */
  async pending(): Promise<QueuedStamp[]> {
    return [...(await this.store.load())].sort((a, b) => a.queuedAt - b.queuedAt);
  }

  /** Retries every due stamp once. Returns how many are still pending. Concurrent calls share one run. */
  flush(opts: { force?: boolean } = {}): Promise<number> {
    this.flushing ??= this.runFlush(opts.force === true).finally(() => { this.flushing = null; });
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

  private async runFlush(force: boolean): Promise<number> {
    const items = await this.pending();
    const keep: QueuedStamp[] = [];
    let down = false;
    for (const it of items) {
      // After one unreachable answer in this run, push the rest back without calling again.
      if (down || (!force && it.nextAttemptAt > this.now())) { keep.push(it); continue; }
      const r = await this.send(unb64(it.wire));
      if (r.kind === "ok") { this.cfg.onReceipt?.(it.id, r.receipt); continue; }
      if (r.kind === "refused") { this.cfg.onRejected?.(it.id, r.reason); continue; }
      if (r.kind === "cap") { this.cfg.onRejected?.(it.id, "monthly_cap_reached"); continue; }
      const attempts = it.attempts + 1;
      keep.push({ ...it, attempts, nextAttemptAt: this.now() + this.delay(attempts), lastError: r.reason });
      down = true;
    }
    // Stamps queued while this run was sending are kept too.
    const now = await this.store.load();
    const seen = new Set(items.map((x) => x.id));
    await this.store.save([...keep, ...now.filter((x) => !seen.has(x.id))]);
    return keep.length + now.filter((x) => !seen.has(x.id)).length;
  }

  /** Full jitter: a random delay up to base * 2^(attempt-1), capped. */
  private delay(attempt: number): number {
    const ceiling = Math.min(this.cfg.maxDelayMs, this.cfg.baseDelayMs * 2 ** Math.min(attempt - 1, 30));
    return Math.max(this.cfg.baseDelayMs / 2, Math.floor(this.random() * ceiling));
  }

  private async send(wire: Uint8Array): Promise<Sent> {
    const f = this.cfg.fetch ?? fetch;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.cfg.timeoutMs);
    let res: Response;
    try {
      res = await f(`${this.cfg.apiUrl.replace(/\/+$/, "")}/v1/stamp`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-API-Key": this.cfg.apiKey },
        body: wire,
        signal: ctl.signal,
      });
    } catch (e) {
      return { kind: "retry", reason: ctl.signal.aborted ? "timeout" : `network: ${(e as Error).message}` };
    } finally {
      clearTimeout(t);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body?.stamped === true) {
      return { kind: "ok", receipt: body.receipt, stampsThisMonth: body.stamps_this_month as number | undefined };
    }
    if (res.status === 402) return { kind: "cap", message: body?.message as string | undefined };
    if (res.status === 429 || res.status >= 500) return { kind: "retry", reason: `http ${res.status}` };
    const reason = (body?.reject_reason ?? body?.error ?? `http ${res.status}`) as string;
    return { kind: "refused", reason: String(reason), httpStatus: res.status, ...(typeof body?.next === "string" ? { next: body.next } : {}) };
  }
}
