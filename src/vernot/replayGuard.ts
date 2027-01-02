/**
 * Verifier-side replay window for signed VERNOT messages (NQ, BQE).
 *
 * A message is accepted once per (sender key_id, message id) while its signed
 * timestamp is inside the window. Older messages are refused as stale, so the
 * seen-set only has to remember one window's worth of ids.
 */

export type ReplayVerdict =
  | { ok: true }
  | { ok: false; reason: "stale" | "future" | "replay" | "bad_timestamp" | "unavailable" };

/** Pluggable seen-set so a worker can back it with KV or a Durable Object. */
export interface ReplayStore {
  /**
   * Record key until expiresAtMs. Returns false if it was already recorded, or "full" when the
   * sender key_id (the key's second ":" field) is at its cap of unexpired pairs (spec 11.2).
   */
  addIfAbsent(key: string, expiresAtMs: number, nowMs: number): Promise<boolean | "full"> | boolean | "full";
}

/** Default cap of unexpired pairs one sender key may hold in a store (spec 11.2). */
export const DEFAULT_PER_KEY_CAP = 1_000_000;

/** The sender key_id of a guard key "<namespace>:<key_id>:<id>". */
export const replayKeyId = (key: string) => key.split(":")[1] ?? "";

/**
 * In-memory store. Fine for one isolate; use a shared store across isolates. Expired pairs are
 * swept once a minute, and when a key reaches its cap (at most once a second); a key at its cap
 * gets "full" until its pairs expire, never an eviction of an unexpired pair.
 */
export class MemoryReplayStore implements ReplayStore {
  private seen = new Map<string, number>();
  private perKey = new Map<string, number>();
  private lastSweep = -Infinity;

  constructor(private readonly opts: { perKeyCap?: number; sweepEveryMs?: number } = {}) {}

  get size(): number { return this.seen.size; }

  private sweep(nowMs: number): void {
    this.lastSweep = nowMs;
    for (const [k, exp] of this.seen) {
      if (exp > nowMs) continue;
      this.seen.delete(k);
      const id = replayKeyId(k), n = (this.perKey.get(id) ?? 1) - 1;
      if (n > 0) this.perKey.set(id, n); else this.perKey.delete(id);
    }
  }

  addIfAbsent(key: string, expiresAtMs: number, nowMs: number): boolean | "full" {
    if (nowMs - this.lastSweep >= (this.opts.sweepEveryMs ?? 60_000)) this.sweep(nowMs);
    const exp = this.seen.get(key);
    if (exp !== undefined) {
      if (exp > nowMs) return false;
      this.seen.set(key, expiresAtMs); // expired pair: reuse its slot
      return true;
    }
    const id = replayKeyId(key), cap = this.opts.perKeyCap ?? DEFAULT_PER_KEY_CAP;
    if ((this.perKey.get(id) ?? 0) >= cap) {
      if (nowMs - this.lastSweep >= 1_000) this.sweep(nowMs);
      if ((this.perKey.get(id) ?? 0) >= cap) return "full";
    }
    this.seen.set(key, expiresAtMs);
    this.perKey.set(id, (this.perKey.get(id) ?? 0) + 1);
    return true;
  }
}

/** Senders (key id) whose accepted messages were signed ahead of this clock, and up to when. */
export interface AheadLog {
  loaded?: ReadonlyMap<string, number>;
  /** Return false when it could not be kept: the message still passes, and the next one tries again. */
  save(keyId: string, untilMs: number): void | boolean | Promise<void | boolean>;
}

export interface ReplayGuardOptions {
  /** How old a message may be. Default 5 minutes. Above that, spec 11.2 needs a `store` that survives a restart. */
  windowMs?: number;
  /** How far in the future a timestamp may be (clock skew). Default 30 s. */
  maxSkewMs?: number;
  /** Max clock difference between verifiers sharing the store. Entries are kept this much longer. Default 30 s. */
  verifierSkewMs?: number;
  /**
   * Wmax (spec 11.2 step 5): the largest window of any channel sharing the store, including any
   * value in force since a pair was recorded. Pairs are kept this long. Default 24 hours.
   */
  maxWindowMs?: number;
  /**
   * Set when Wmax was raised (spec 11.2): messages older than atMs - previousMaxWindowMs are stale,
   * since their pairs may already have been dropped.
   */
  windowRaised?: { atMs: number; previousMaxWindowMs: number };
  /**
   * Messages signed before this time are stale. Set it to the process start time when the store
   * is in memory: a restart empties the store, and a message accepted before the restart could
   * otherwise pass again inside its window. The gateway does this for its default guard.
   */
  notBeforeMs?: number;
  /**
   * Goes with notBeforeMs. A message from a sender whose clock runs ahead can carry a time later than
   * the next start, so notBeforeMs alone would let it pass again. `save` is called before such a message
   * is accepted (at most once a second per sender) and must keep the time somewhere that survives a
   * restart. Give what was kept back as `loaded`: that sender's messages from before it are stale.
   * If `save` throws, the message is refused with `unavailable`.
   */
  aheadLog?: AheadLog;
  store?: ReplayStore;
  now?: () => number;
}

const DEFAULT_WINDOW_MS = 5 * 60_000;
/** Spec 15.6: the window W is at most 24 hours. */
export const MAX_WINDOW_MS = 24 * 3600_000;

/** Separate seen-sets per format family, so an NQ id never shadows a BQE nonce. */
export type ReplayNamespace = "nq" | "bqe" | (string & {});

export class ReplayGuard {
  readonly windowMs: number;
  readonly maxSkewMs: number;
  readonly verifierSkewMs: number;
  readonly maxWindowMs: number;
  private staleBeforeMs: number;
  /** Latest time this guard has seen or stored; a clock step back past it by more than K refuses all. */
  private latestMs = -Infinity;
  private store: ReplayStore;
  private aheadLog?: AheadLog;
  private aheadSaved = new Map<string, number>();
  private aheadQueue: Promise<unknown> = Promise.resolve();
  private now: () => number;

  constructor(opts: ReplayGuardOptions = {}) {
    this.windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
    if (this.windowMs > MAX_WINDOW_MS) throw new RangeError("ReplayGuard window may not exceed 24 hours");
    this.maxSkewMs = opts.maxSkewMs ?? 30_000;
    this.verifierSkewMs = opts.verifierSkewMs ?? 30_000;
    if (!(this.verifierSkewMs >= 0)) throw new RangeError("ReplayGuard verifierSkewMs must be >= 0");
    this.maxWindowMs = opts.maxWindowMs ?? MAX_WINDOW_MS;
    if (!(this.maxWindowMs >= this.windowMs) || this.maxWindowMs > MAX_WINDOW_MS) {
      throw new RangeError("ReplayGuard maxWindowMs must be at least windowMs and at most 24 hours");
    }
    const r = opts.windowRaised;
    this.now = opts.now ?? Date.now;
    const notBefore = opts.notBeforeMs ?? -Infinity;
    this.staleBeforeMs = Math.max(r ? r.atMs - r.previousMaxWindowMs : -Infinity, notBefore);
    this.store = opts.store ?? new MemoryReplayStore();
    this.aheadLog = opts.aheadLog;
    if (this.windowMs > DEFAULT_WINDOW_MS && this.store instanceof MemoryReplayStore) {
      console.warn("ReplayGuard: a window above 5 minutes needs a store that survives a restart (VERNOT spec 11.2). This one is in memory, so a restart forgets which messages were accepted.");
    }
  }

  /** Call only after the signature has verified, with signed values. */
  async check(keyId: string, messageId: string, timestampMs: number, namespace: ReplayNamespace = "nq"): Promise<ReplayVerdict> {
    if (!Number.isFinite(timestampMs)) return { ok: false, reason: "bad_timestamp" };
    const now = this.now();
    // Spec 11.2: after the clock steps back by more than K, refuse everything until now passes
    // the latest time stored, or pairs dropped under the later clock could be accepted again.
    if (now < this.latestMs - this.maxSkewMs) return { ok: false, reason: "stale" };
    if (now >= this.latestMs) this.latestMs = now;
    if (timestampMs < now - this.windowMs || timestampMs < this.staleBeforeMs || timestampMs < (this.aheadLog?.loaded?.get(keyId) ?? -Infinity)) return { ok: false, reason: "stale" };
    if (timestampMs > now + this.maxSkewMs) return { ok: false, reason: "future" };
    if (this.aheadLog && timestampMs > now) {
      try { await this.saveAhead(this.aheadLog, keyId, timestampMs, now); } catch { return { ok: false, reason: "unavailable" }; }
    }
    // Keep the pair for Wmax, not this channel's W: a pair dropped after a 5-minute channel's W
    // would otherwise pass again on a 24-hour channel sharing the store. verifierSkewMs covers
    // verifiers whose clocks lag the evicting caller's.
    const expiresAt = timestampMs + this.maxWindowMs + this.verifierSkewMs + 1;
    // Fail closed with a code callers can retry on: a store outage is not a malformed message.
    let added: boolean | "full";
    try { added = await this.store.addIfAbsent(`${namespace}:${keyId}:${messageId}`, expiresAt, now); }
    catch { return { ok: false, reason: "unavailable" }; }
    // Spec 11.2: a key at its cap is refused with replay until its pairs expire.
    if (added === "full") return { ok: false, reason: "replay" };
    const fresh = added;
    if (fresh && timestampMs > this.latestMs) this.latestMs = timestampMs;
    return fresh ? { ok: true } : { ok: false, reason: "replay" };
  }

  /** One save at a time, so a sender's saved time never goes back. */
  private saveAhead(log: AheadLog, keyId: string, timestampMs: number, now: number): Promise<void> {
    const saved = () => timestampMs < (this.aheadSaved.get(keyId) ?? -Infinity);
    if (saved()) return Promise.resolve();
    const run = this.aheadQueue.then(async () => {
      if (saved()) return;
      // The next whole second, always later than the message, so a busy sender costs one save a second.
      const until = (Math.floor(timestampMs / 1000) + 1) * 1000;
      if (await log.save(keyId, until) === false) return;
      if (this.aheadSaved.size >= 1000) for (const [k, t] of this.aheadSaved) if (t <= now) this.aheadSaved.delete(k);
      this.aheadSaved.set(keyId, until);
    });
    this.aheadQueue = run.catch(() => {});
    return run;
  }
}
