/**
 * Gateway stamping: sends every envelope the gateway signs to a VERNOT stamp service
 * (POST /v1/stamp) and keeps the receipt it gets back, keyed by the wire's SHA-256.
 *
 * best_effort (default): the message goes out at once; stamping runs beside it, with retries
 * on 503. A stamp that still fails because the service is down or busy is queued and retried
 * later with backoff (15 s doubling, capped at 15 min) until it is stamped or refused; a refusal
 * (422 rejected, 402 cap reached, 401/403/400) is never retried, as in the Python Stamper.
 * The queue survives a restart when it is file-backed (VERNOT_GATEWAY_RECEIPT_DIR in the server).
 * required: the gateway waits for the receipt and refuses to send what it could not stamp;
 * nothing is queued, because the message was never sent.
 *
 * blind (spec 10.4.1, the default): send key_id, mu and the signature instead of the wire, so no
 * message content leaves the gateway. The receipt then proves who signed which digest, and when.
 * blind: false sends the full wire; the account must have opted in to full stamps.
 */
import type { Receipt } from "../receipts/attestation";
import { checkWitnessPolicy, handOffCheckpoint, type WitnessPolicy } from "../receipts/witnessPolicy";
import { fromB64url } from "../mcpEnvelope";
import { bytesToHex } from "../codebook";
import { blindDigestHex, blindStampRequest, parseBlindRequest } from "../receipts/blind";
import { fullStampIdempotencyKey, STAMP_LABEL_RE } from "../receipts/idempotency";
import { Connection, isTimeout } from "../freshConnection";
import { fromElsewhere } from "../stampQueue";

export type StampMode = "best_effort" | "required";

export interface StampRecord {
  /** hex SHA-256 of the wire. The lookup key (GET /v1/receipts/<it>), for full and blind stamps. */
  message_sha256: string;
  /** Sent as a blind request: the receipt's attestation holds SHA-256 of mu instead. */
  blind?: true;
  /** queued: best effort, the service was unreachable or busy; a later retry will finish it. */
  status: "stamped" | "rejected" | "failed" | "queued";
  receipt?: Receipt;
  /** Why a stamp was rejected or failed: the service's reject_reason or error code. */
  reason?: string;
  at: string;
}

export interface ReceiptStore {
  put(rec: StampRecord): void | Promise<void>;
  get(messageSha256: string): StampRecord | undefined | Promise<StampRecord | undefined>;
}

/**
 * A stamp waiting for a retry: the exact request body (the blind request, or the wire for a full
 * stamp) and what the receipt must attest. A blind request holds only key_id, mu and the
 * signature, never message content.
 */
export interface QueuedStamp {
  message_sha256: string;
  blind?: true;
  /** base64url of the request body to POST again. */
  body: string;
  /** hex the receipt's attestation.message_sha256 must equal. */
  expect: string;
  /** base64url of the signed wire, only when blind and a `wireSink` is set (the body is then just the digest). */
  wire?: string;
  /** Idempotency-Key sent with every attempt, so a retry after a lost answer is not billed twice. */
  idempotency_key?: string;
  /** Route name sent as the `vernot-route` label (never message content). */
  route?: string;
  attempts: number;
  /** ms since the epoch. */
  next_attempt_at: number;
  last_error: string;
  queued_at: string;
}

/** Where queued stamps wait. A file-backed queue survives a restart. */
export interface StampQueue {
  /** False when the queue is full: the stamp is then recorded as failed (queue_full). */
  put(q: QueuedStamp): boolean | Promise<boolean>;
  remove(messageSha256: string): void | Promise<void>;
  list(): QueuedStamp[] | Promise<QueuedStamp[]>;
  /** True when queued stamps are lost on restart (memory), false when they survive it (file). */
  readonly volatile?: boolean;
}

/** In-memory queue, newest `max` kept: lost on restart. */
export function memoryStampQueue(max = 10_000): StampQueue {
  const m = new Map<string, QueuedStamp>();
  return {
    volatile: true,
    put: (q) => { if (!m.has(q.message_sha256) && m.size >= max) return false; m.set(q.message_sha256, { ...q }); return true; },
    remove: (sha) => { m.delete(sha); },
    list: () => [...m.values()].map((q) => ({ ...q })),
  };
}

/** Retry delay after `attempt` failed retries: 15 s, doubling, capped at 15 min. */
export const RETRY_BASE_MS = 15_000;
export const RETRY_MAX_MS = 15 * 60_000;
/** The same curve from another base: the cap stays 60 times the base (stamp.retryBaseMs, pilot checks). */
export const scaledRetryDelayMs = (attempt: number, baseMs: number) =>
  Math.min(baseMs * (RETRY_MAX_MS / RETRY_BASE_MS), baseMs * 2 ** Math.max(0, Math.min(attempt - 1, 20)));
export const retryDelayMs = (attempt: number) => scaledRetryDelayMs(attempt, RETRY_BASE_MS);

/** What the gateway does with the checkpoint inside each receipt it gets back (spec 10.5.1, 15.14). */
export interface CheckpointWatch {
  /** The receipt log's ML-DSA key and origin, as in the trust file. Needed for any option below. */
  logPublicKey: Uint8Array;
  origin: string;
  /** Fail closed: a receipt whose checkpoint lacks the required cosignatures is a failed stamp (`witness_missing`). */
  requireWitness?: WitnessPolicy;
  /** POST each new checkpoint note to this monitor (a free public monitor or your own). Never blocks a stamp. */
  monitorUrl?: string;
  /** A VERNOT Cloud key: with `monitorUrl` set to the account watch route, conflicts alert the account and the dashboard keeps the history. Sent over https only. */
  monitorApiKey?: string;
  /** When the monitor reports two signed views: "alert" (default) calls onEvent; "halt" also refuses further stamps (`split_view_detected`). */
  onConflict?: "alert" | "halt";
  onEvent?: (e: { kind: "split_view" | "witness_missing" | "bad_checkpoint"; note: string }) => void;
}

export interface StampConfig {
  /** Full stamp endpoint, e.g. https://<vernot cloud>/v1/stamp. */
  url: string;
  /**
   * The same endpoint on a second domain and DNS provider (docs/vernot/STANDBY.md). Tried when `url` does not answer
   * (network error, timeout, 502/503/504); a working fallback stays first for 60 s. Same https rule as `url`.
   */
  fallbackUrl?: string;
  /** VERNOT Cloud API key, sent as x-api-key. */
  apiKey: string;
  mode?: StampMode;
  /** Where receipts go. Default: memory, newest 10,000. */
  store?: ReceiptStore;
  /** Per-attempt timeout. Default 10 s. */
  timeoutMs?: number;
  /** Attempts on 503 or network errors. Default 3. */
  attempts?: number;
  /** Send blind requests (spec 10.4.1). Default true; false sends full wires. A route's `blind` overrides it. */
  blind?: boolean;
  /** Called once per stamp with its final record, and again when a queued stamp settles. */
  onResult?: (rec: StampRecord) => void;
  /**
   * Opt in: called with each stamped wire (the full signed bytes, also in blind mode) after its
   * receipt arrives, so the wire can be kept beside the receipt in a local file or a bucket. Off
   * by default: the gateway itself keeps receipts only. A blind receipt proves nothing without
   * the wire it was made for, so keep the wire as long as you keep the receipt. A throwing sink
   * never breaks traffic; see `fileWireSink` for a local append-only file.
   */
  wireSink?: (rec: StampRecord, wire: Uint8Array) => void | Promise<void>;
  /** Where best-effort stamps wait for a retry. Default: memory (lost on restart). */
  queue?: StampQueue;
  /**
   * First retry delay for queued stamps, and how often the retry timer runs. Default 15 s; the
   * delay doubles up to 60 times this (15 min by default). Lower it only to test an outage fast.
   */
  retryBaseMs?: number;
  /** Check, and hand to a monitor, the checkpoint of every receipt. Unset = no change. */
  checkpoints?: CheckpointWatch;
}

/** Bounded in-memory receipt store. */
export function memoryReceiptStore(max = 10_000): ReceiptStore {
  const m = new Map<string, StampRecord>();
  return {
    put: (r) => { m.delete(r.message_sha256); m.set(r.message_sha256, r); while (m.size > max) m.delete(m.keys().next().value!); },
    get: (id) => m.get(id),
  };
}

interface EnvelopeLike { vernot: 1; format: string; key_id: string; wire: string }

const isEnvelope = (x: unknown): x is EnvelopeLike =>
  !!x && typeof x === "object" && (x as EnvelopeLike).vernot === 1 &&
  typeof (x as EnvelopeLike).wire === "string" && typeof (x as EnvelopeLike).key_id === "string" && typeof (x as EnvelopeLike).format === "string";

/** Envelopes signed by `keyId` anywhere inside a JSON value (MCP _meta, A2A metadata, JSON route wires). */
export function ownEnvelopes(value: unknown, keyId: string, out: EnvelopeLike[] = [], depth = 0): EnvelopeLike[] {
  if (depth > 32 || value === null || typeof value !== "object") return out;
  if (isEnvelope(value)) { if (value.key_id === keyId) out.push(value); return out; }
  for (const v of Array.isArray(value) ? value : Object.values(value)) ownEnvelopes(v, keyId, out, depth + 1);
  return out;
}

/** Binary wires only: the stamp service takes NQ, NQ2 to NQ6 and BQE, not the JSON form. */
const STAMPABLE = new Set(["NQ", "NQ2", "NQ3", "NQ4", "NQ5", "NQ6", "BQE"]);
export const stampable = (e: { format: string }) => STAMPABLE.has(e.format);

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Attempt =
  | { kind: "ok"; receipt: Receipt }
  | { kind: "rejected"; reason: string }
  | { kind: "failed"; reason: string }
  | { kind: "retry"; reason: string; retryAfterMs?: number };

const b64urlEncode = (b: Uint8Array) => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export { fullStampIdempotencyKey } from "../receipts/idempotency";

/** The route label sent beside a stamp (`vernot-route`): a config name, never content; invalid names are not sent. */
const routeLabel = (route?: string) => (route !== undefined && STAMP_LABEL_RE.test(route) ? route : undefined);

interface StampAnswer { status: number; headers: Headers; /** Null when it was not JSON. */ body: { stamped?: boolean; receipt?: Receipt; reject_reason?: string; error?: string } | null }
/** Throws when the connection breaks or stalls before the end, so that counts as no answer. */
async function readJson(r: Response): Promise<StampAnswer["body"]> {
  try { return (await r.json()) as StampAnswer["body"]; } catch (e) { if (e instanceof SyntaxError) return null; throw e; }
}

export class GatewayStamper {
  readonly mode: StampMode;
  readonly store: ReceiptStore;
  readonly queue: StampQueue;
  private pending = new Set<Promise<unknown>>();
  private retrying: Promise<number> | null = null;
  private halted = false;
  private lastHandedOff = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private nowMs = () => Date.parse(this.nowIso());

  constructor(private cfg: StampConfig, private doFetch: typeof fetch, private nowIso: () => string, private signerPublicKey: Uint8Array) {
    this.net = new Connection(doFetch);
    let u: URL;
    try { u = new URL(cfg.url); } catch { throw new Error("gateway: stamp.url is not a URL"); }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) {
      throw new Error("gateway: stamp.url must be https (http only for localhost)");
    }
    if (cfg.fallbackUrl) {
      let f: URL;
      try { f = new URL(cfg.fallbackUrl); } catch { throw new Error("gateway: stamp.fallbackUrl is not a URL"); }
      if (f.protocol !== "https:" && !(f.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(f.hostname))) throw new Error("gateway: stamp.fallbackUrl must be https (http only for localhost)");
    }
    if (!cfg.apiKey) throw new Error("gateway: stamp.apiKey is not set");
    if (cfg.mode && cfg.mode !== "best_effort" && cfg.mode !== "required") throw new Error("gateway: stamp.mode must be best_effort or required");
    this.mode = cfg.mode ?? "best_effort";
    this.store = cfg.store ?? memoryReceiptStore();
    this.queue = cfg.queue ?? memoryStampQueue();
    if (cfg.retryBaseMs !== undefined && !(Number.isInteger(cfg.retryBaseMs) && cfg.retryBaseMs >= 10)) throw new Error("gateway: stamp.retryBaseMs must be a whole number >= 10");
    this.retryBase = cfg.retryBaseMs ?? RETRY_BASE_MS;
  }
  private readonly retryBase: number;
  /** The service has given a receipt since the gateway started. */
  private worked = false;

  /** Stamps one wire (base64url) and stores the outcome. Never throws. `route` labels the stamp in the dashboard. */
  stamp(wireB64: string, blind = this.cfg.blind !== false, route?: string): Promise<StampRecord> {
    return this.track(this.run(wireB64, blind, routeLabel(route)));
  }

  /** Counts background work (reading a response copy) as in flight until it settles. */
  track<T>(p: Promise<T>): Promise<T> {
    const q = p as Promise<unknown>;
    this.pending.add(q);
    void q.catch(() => {}).finally(() => this.pending.delete(q));
    return p;
  }

  /** Waits for every stamp in flight (tests, shutdown). */
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  /**
   * Stamps every stampable envelope `keyId` signed inside `value`. required mode: resolves to
   * the first failure, or null when all were stamped. best_effort: starts them and returns null.
   */
  async stampAll(value: unknown, keyId: string, blind?: boolean, route?: string): Promise<StampRecord | null> {
    const envs = ownEnvelopes(value, keyId).filter(stampable);
    const runs = envs.map((e) => this.stamp(e.wire, blind ?? this.cfg.blind !== false, route));
    if (this.mode !== "required") return null;
    for (const r of await Promise.all(runs)) if (r.status !== "stamped") return r;
    return null;
  }

  private async run(wireB64: string, blind: boolean, route?: string): Promise<StampRecord> {
    let wire: Uint8Array;
    try { wire = fromB64url(wireB64); } catch { return this.finish({ message_sha256: "", status: "failed", reason: "bad_wire", at: this.nowIso() }); }
    const sha = await sha256Hex(wire);
    const base = { message_sha256: sha, ...(blind ? { blind: true as const } : {}) };
    // Already waiting in the queue: its retry will finish it, so no new call and no second `queued` line.
    if (this.mode !== "required") {
      let prev: StampRecord | undefined;
      try { prev = await this.store.get(sha); } catch { /* look up failed: stamp as usual */ }
      if (prev?.status === "queued") return prev;
    }
    // What the stamp service must have attested: the wire's hash, or SHA-256 of mu when blind.
    let send = wire, expect = sha;
    let idem: string | undefined;
    if (blind) {
      try { send = blindStampRequest(wire, this.signerPublicKey); } catch (e) {
        return this.finish({ ...base, status: "failed", reason: (e as Error).message.split(":")[0], at: this.nowIso() });
      }
      const mu = parseBlindRequest(send).mu;
      expect = blindDigestHex(mu);
      idem = bytesToHex(mu);
    } else {
      idem = await fullStampIdempotencyKey(wire, this.signerPublicKey);
    }
    const attempts = Math.max(1, this.cfg.attempts ?? 3);
    let last: Attempt = { kind: "retry", reason: "unavailable" };
    for (let i = 0; i < attempts; i++) {
      last = await this.attempt(send, expect, idem, route);
      if (last.kind !== "retry") break;
      if (i + 1 < attempts) await sleep(Math.min(5_000, last.retryAfterMs ?? 250 * 2 ** i));
    }
    if (last.kind === "ok") return this.keepWire(await this.finish({ ...base, status: "stamped", receipt: last.receipt, at: this.nowIso() }), wire);
    if (last.kind === "rejected") return this.finish({ ...base, status: "rejected", reason: last.reason, at: this.nowIso() });
    if (last.kind === "failed" || this.mode === "required") return this.finish({ ...base, status: "failed", reason: last.reason, at: this.nowIso() });
    // Best effort and the service is down or busy: keep it and try again later.
    const q: QueuedStamp = {
      ...base, body: b64urlEncode(send), expect, ...(idem ? { idempotency_key: idem } : {}), ...(route ? { route } : {}),
      // A blind body is only the digest: keep the wire too when a wireSink wants it after the retry.
      ...(this.cfg.wireSink && send !== wire ? { wire: b64urlEncode(wire) } : {}),
      attempts: 1, next_attempt_at: this.nowMs() + scaledRetryDelayMs(1, this.retryBase), last_error: last.reason, queued_at: this.nowIso(),
    };
    let ok = false;
    try { ok = await this.queue.put(q); } catch { ok = false; }
    if (!ok) return this.finish({ ...base, status: "failed", reason: "queue_full", at: this.nowIso() });
    return this.finish({ ...base, status: "queued", reason: last.reason, at: this.nowIso() });
  }

  private stickyUntil = 0;
  /** A stamp call that times out moves the next one to a new connection. */
  private readonly net: Connection;

  /** One POST to `url`, then to `fallbackUrl` if the first did not answer. The first failure is what is returned when both fail. */
  private async post(send: Uint8Array, idem?: string, route?: string, late?: string): Promise<StampAnswer> {
    const bases = this.cfg.fallbackUrl ? (this.nowMs() < this.stickyUntil ? [this.cfg.fallbackUrl, this.cfg.url] : [this.cfg.url, this.cfg.fallbackUrl]) : [this.cfg.url];
    let first: { res?: StampAnswer; err?: unknown } | null = null;
    for (const [i, url] of bases.entries()) {
      try {
        const res = await this.net.call<StampAnswer>(async (f) => { const r = await f(url, {
          method: "POST", body: send,
          headers: { "content-type": "application/octet-stream", "x-api-key": this.cfg.apiKey, ...(idem ? { "idempotency-key": idem } : {}), ...(route ? { "vernot-route": route } : {}), ...(late ? { "vernot-late": late } : {}) },
          signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
        }); return { status: r.status, headers: r.headers, body: await readJson(r) }; }, isTimeout);
        if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
          if (url === this.cfg.fallbackUrl && i > 0) this.stickyUntil = this.nowMs() + 60_000;
          else if (url === this.cfg.url) this.stickyUntil = 0;
          return res;
        }
        first ??= { res };
      } catch (err) { first ??= { err }; }
    }
    if (first?.res) return first.res;
    throw first?.err ?? new Error("no address");
  }

  /** "<seconds>;<why>" for the Vernot-Late header (portal/health.ts), so the dashboard can say that receipts came late. */
  private lateness(it: QueuedStamp): string | undefined {
    const s = Math.floor((this.nowMs() - Date.parse(it.queued_at)) / 1000);
    const why = String(it.last_error);
    return s >= 5 ? `${s};${why === "stamp_unreachable" || why.endsWith("_not_from_vernot") ? "network" : why.includes("rate_limited") ? "rate" : "server"}` : undefined;
  }

  /** One POST. "retry" only when the service was not reached or did not say (network error, timeout, 408, 425, 429, 5xx,
   *  someone else's page): anything else is final. `waited`: it was queued before, so the setup is known to be right. */
  private async attempt(send: Uint8Array, expect: string, idem?: string, route?: string, late?: string, waited = false): Promise<Attempt> {
    if (this.halted) return { kind: "failed", reason: "split_view_detected" };
    let res: StampAnswer;
    try {
      res = await this.post(send, idem, route, late);
    } catch { return { kind: "retry", reason: "stamp_unreachable" }; }
    const readable = typeof res.body === "object" && res.body !== null, body = readable ? res.body! : {};
    // A proxy in between may send an object here.
    const said = typeof body.error === "string" ? body.error : undefined;
    if (res.status === 200 && body.stamped === true && body.receipt) {
      // The service must have stamped this wire and no other.
      if (body.receipt.attestation?.message_sha256 !== expect) return { kind: "failed", reason: "receipt_mismatch" };
      const bad = this.watchCheckpoint(body.receipt);
      if (bad) return { kind: "failed", reason: bad };
      this.worked = true;
      return { kind: "ok", receipt: body.receipt };
    }
    // A success we can't read (cut short, or a proxy's own page): the stamp may have landed, and the retry gets its receipt.
    if (res.status >= 200 && res.status < 300 && !readable) return { kind: "retry", reason: "unreadable_answer" };
    if ((this.worked || waited) && fromElsewhere(res.status, readable)) return { kind: "retry", reason: `http_${res.status}_not_from_vernot` };
    if (res.status === 422) return { kind: "rejected", reason: body.reject_reason ?? "rejected" };
    if (res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get("retry-after"));
      return { kind: "retry", reason: said ?? (res.status === 429 ? "rate_limited" : "unavailable"), ...(Number.isFinite(ra) && ra > 0 ? { retryAfterMs: ra * 1000 } : {}) };
    }
    // 401 bad key, 402 cap reached, 403 paused, 409 key reuse, 400 bad request: retrying will not help.
    return { kind: "failed", reason: said ?? `http_${res.status}` };
  }

  /** Hands a new checkpoint to the monitor and applies requireWitness. Returns a failure reason, or null. */
  private watchCheckpoint(receipt: Receipt): string | null {
    const w = this.cfg.checkpoints;
    if (!w) return null;
    const note = typeof receipt.checkpoint === "string" ? receipt.checkpoint : "";
    const event = (kind: "split_view" | "witness_missing" | "bad_checkpoint") => { try { w.onEvent?.({ kind, note }); } catch { /* callbacks never break traffic */ } };
    if (w.monitorUrl && note && note !== this.lastHandedOff) {
      this.lastHandedOff = note;
      this.track((async () => {
        const r = await handOffCheckpoint(note, w.monitorUrl!, "gateway", this.doFetch, w.monitorApiKey);
        if (r.ok && r.status === "equivocation") {
          if (w.onConflict === "halt") this.halted = true;
          event("split_view");
        }
      })().catch(() => {}));
    }
    if (!w.requireWitness) return null;
    const r = note ? checkWitnessPolicy(note, { ...w.requireWitness, logPublicKey: w.logPublicKey, origin: w.origin, nowSeconds: Math.floor(this.nowMs() / 1000) }) : null;
    if (r?.ok) return null;
    const kind = r?.reason === "witness_missing" ? "witness_missing" : "bad_checkpoint";
    event(kind);
    return kind;
  }

  /**
   * Retries every queued stamp that is due (all of them with force). Stops calling the service
   * after the first retryable failure in a run, so an outage costs one request per run.
   * Returns how many are still queued.
   */
  async retryQueued(force = false): Promise<number> {
    if (this.retrying) return this.retrying;
    const run = (async () => {
      let items: QueuedStamp[];
      try { items = await this.queue.list(); } catch { return 0; }
      let down = false, left = 0;
      for (const it of items.sort((a, b) => a.next_attempt_at - b.next_attempt_at)) {
        if (down || (!force && it.next_attempt_at > this.nowMs())) { left++; continue; }
        let send: Uint8Array;
        try { send = fromB64url(it.body); } catch { await this.settle(it, { kind: "failed", reason: "bad_queue_entry" }); continue; }
        const out = await this.attempt(send, it.expect, it.idempotency_key, routeLabel(it.route), this.lateness(it), true);
        if (out.kind === "retry") {
          const n = it.attempts + 1;
          try { await this.queue.put({ ...it, attempts: n, next_attempt_at: this.nowMs() + Math.max(scaledRetryDelayMs(n, this.retryBase), out.retryAfterMs ?? 0), last_error: out.reason }); } catch { /* stays as it was */ }
          left++; down = true; continue;
        }
        await this.settle(it, out);
      }
      return left;
    })();
    this.retrying = this.track(run);
    try { return await run; } finally { this.retrying = null; }
  }

  /** Calls retryQueued every `intervalMs` until stop(). The timer does not keep a process alive. */
  start(intervalMs = this.retryBase): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.retryQueued().catch(() => {}); }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async settle(it: QueuedStamp, out: Exclude<Attempt, { kind: "retry" }>): Promise<void> {
    const base = { message_sha256: it.message_sha256, ...(it.blind ? { blind: true as const } : {}) };
    const rec: StampRecord = out.kind === "ok"
      ? { ...base, status: "stamped", receipt: out.receipt, at: this.nowIso() }
      : { ...base, status: out.kind === "rejected" ? "rejected" : "failed", reason: out.reason, at: this.nowIso() };
    // Record the outcome before dropping the queue entry: a crash in between retries once more,
    // and the Idempotency-Key makes that retry return the same receipt without a second charge.
    await this.finish(rec);
    if (rec.status === "stamped" && this.cfg.wireSink) {
      let wire: Uint8Array | null = null;
      try { wire = fromB64url(it.wire ?? it.body); } catch { /* bad entry: nothing to keep */ }
      if (wire) await this.keepWire(rec, wire);
    }
    try { await this.queue.remove(it.message_sha256); } catch { /* retried next run; idempotent */ }
  }

  /** Hands a stamped wire to the opt-in wireSink. A throwing sink never breaks traffic. */
  private async keepWire(rec: StampRecord, wire: Uint8Array): Promise<StampRecord> {
    if (this.cfg.wireSink) { try { await this.cfg.wireSink(rec, wire); } catch { /* keeping the wire never breaks traffic */ } }
    return rec;
  }

  private async finish(rec: StampRecord): Promise<StampRecord> {
    if (rec.message_sha256) { try { await this.store.put(rec); } catch { /* the stamp result still goes to onResult */ } }
    try { this.cfg.onResult?.(rec); } catch { /* never let a callback break traffic */ }
    return rec;
  }
}
