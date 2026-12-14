/**
 * Checkpoint monitor (spec 15.14): clients hand it signed checkpoints they were shown, including
 * ones never seen in Rekor or the anchors, and it compares them. Two log-signed checkpoints of the
 * same size with different roots prove a split view. Only checkpoints with a valid ML-DSA log line
 * are stored, so an unauthenticated endpoint cannot be filled with junk.
 */
import { b64, fromB64 } from "./witness";
import { verifyConsistency } from "./merkle";
import { verifyCheckpoint } from "./checkpoint";

const MAX_NOTE = 64 * 1024, MAX_PER_ORIGIN = 10_000, MAX_EVIDENCE = 1000;

export interface MonitoredLog { origin: string; logPublicKey: Uint8Array }
export interface SeenCheckpoint { root: string; note: string; firstSeen: string; source?: string }
export interface MonitorEvidence {
  kind: "same_size_different_root" | "consistency_failed";
  origin: string;
  /** Sizes of `first` and `second`; equal for a same-size conflict. */
  sizes: number[];
  /** Base64 roots of `first` and `second`; evidence is kept once per root pair (ML-DSA signatures differ per signing). */
  roots: string[];
  first: string;
  second: string;
  at: string;
}
/**
 * Row-level and synchronous so it fits Durable Object SQLite storage. `put` and `addEvidence` must
 * be durable when they return.
 */
export interface MonitorStore {
  get(origin: string, size: number): SeenCheckpoint | null;
  put(origin: string, size: number, c: SeenCheckpoint): void;
  count(origin: string): number;
  /** Largest stored size below `size` / smallest above it, or null. */
  below(origin: string, size: number): number | null;
  above(origin: string, size: number): number | null;
  evidence(): MonitorEvidence[];
  evidenceCount(): number;
  addEvidence(e: MonitorEvidence): void;
}

export class MemoryMonitorStore implements MonitorStore {
  private seen = new Map<string, Map<number, SeenCheckpoint>>();
  private ev: MonitorEvidence[] = [];
  constructor(exported?: string) {
    if (exported) {
      const j = JSON.parse(exported) as { seen: Record<string, Record<string, SeenCheckpoint>>; evidence: MonitorEvidence[] };
      for (const [o, m] of Object.entries(j.seen)) this.seen.set(o, new Map(Object.entries(m).map(([k, v]) => [Number(k), v])));
      this.ev = j.evidence;
    }
  }
  get(o: string, size: number) { return this.seen.get(o)?.get(size) ?? null; }
  put(o: string, size: number, c: SeenCheckpoint) { (this.seen.get(o) ?? this.seen.set(o, new Map()).get(o)!).set(size, c); }
  count(o: string) { return this.seen.get(o)?.size ?? 0; }
  below(o: string, size: number) { let r: number | null = null; for (const k of this.seen.get(o)?.keys() ?? []) if (k < size && (r === null || k > r)) r = k; return r; }
  above(o: string, size: number) { let r: number | null = null; for (const k of this.seen.get(o)?.keys() ?? []) if (k > size && (r === null || k < r)) r = k; return r; }
  evidence() { return this.ev.map((e) => ({ ...e })); }
  evidenceCount() { return this.ev.length; }
  addEvidence(e: MonitorEvidence) { this.ev.push({ ...e }); }
  export(): string {
    return JSON.stringify({ seen: Object.fromEntries([...this.seen].map(([o, m]) => [o, Object.fromEntries(m)])), evidence: this.ev });
  }
}

export type SubmitResult =
  | { status: "new" | "known" | "unchecked" }
  | { status: "equivocation"; evidence: MonitorEvidence }
  | { status: "rejected"; reason: "too_large" | "unknown_log" | "bad_signature" | "full" };

/** Consistency proof from `from` to `to` for a log (RFC 9162, base64 hashes), or null if unavailable. */
export type ProofSource = (origin: string, from: number, to: number) => Promise<string[] | null>;

export class CheckpointMonitor {
  private readonly logs: Map<string, Uint8Array>;
  constructor(
    logs: MonitoredLog[],
    private readonly store: MonitorStore,
    private readonly opts: { proofSource?: ProofSource; now?: () => Date } = {},
  ) { this.logs = new Map(logs.map((l) => [l.origin, l.logPublicKey])); }

  evidence(): MonitorEvidence[] { return this.store.evidence(); }

  async submit(note: string, source?: string): Promise<SubmitResult> {
    if (note.length > MAX_NOTE) return { status: "rejected", reason: "too_large" };
    const origin = note.slice(0, Math.max(0, note.indexOf("\n")));
    const key = this.logs.get(origin);
    if (!key) return { status: "rejected", reason: "unknown_log" };
    const cp = verifyCheckpoint(note, key, origin);
    if (!cp) return { status: "rejected", reason: "bad_signature" };
    const at = (this.opts.now?.() ?? new Date()).toISOString();
    const root = b64(cp.root);
    const mine: SeenCheckpoint = { root, note, firstSeen: at, ...(source ? { source: source.slice(0, 64) } : {}) };
    const same = (): SubmitResult | null => {
      const prior = this.store.get(origin, cp.size);
      if (!prior) return null;
      if (prior.root === root) return { status: "known" };
      return this.flag({ kind: "same_size_different_root", origin, sizes: [cp.size, cp.size], roots: [prior.root, root], first: prior.note, second: note, at });
    };
    const early = same();
    if (early) return early;
    if (this.store.count(origin) >= MAX_PER_ORIGIN) return { status: "rejected", reason: "full" };
    // Compare with the nearest stored sizes on each side when the log's proofs are available.
    const lo = this.store.below(origin, cp.size), hi = this.store.above(origin, cp.size);
    const hadAny = lo !== null || hi !== null;
    let checked = false, failure: MonitorEvidence | null = null;
    for (const [a, b] of [[lo, cp.size], [cp.size, hi]] as const) {
      if (a === null || b === null || !this.opts.proofSource) continue;
      const proof = await this.opts.proofSource(origin, a, b);
      if (!proof) continue;
      const other = (n: number) => (n === cp.size ? mine : this.store.get(origin, n));
      const x = other(a), y = other(b);
      if (!x || !y) continue;
      let ok = false;
      try { ok = verifyConsistency(a, b, fromB64(x.root), fromB64(y.root), proof.map(fromB64)); } catch { ok = false; }
      if (!ok) { failure = { kind: "consistency_failed", origin, sizes: [a, b], roots: [x.root, y.root], first: x.note, second: y.note, at }; break; }
      checked = true;
    }
    // The proof lookups can interleave with another submit: look again before writing.
    const late = same();
    if (late) return late;
    this.store.put(origin, cp.size, mine);
    if (failure) return this.flag(failure);
    return { status: checked || !hadAny ? "new" : "unchecked" };
  }

  private flag(ev: MonitorEvidence): SubmitResult {
    const dup = this.store.evidence().some((x) => x.kind === ev.kind && x.origin === ev.origin && x.sizes.join() === ev.sizes.join() && x.roots.join() === ev.roots.join());
    if (!dup && this.store.evidenceCount() < MAX_EVIDENCE) this.store.addEvidence(ev);
    return { status: "equivocation", evidence: ev };
  }
}

/** POST /v1/monitor/checkpoint: body is one signed note (text/plain); the reply is JSON. */
export async function handleMonitorRequest(req: Request, monitor: { submit(note: string, source?: string): Promise<SubmitResult> }): Promise<Response> {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_NOTE) return json({ error: "too_large" }, 413);
  const text = await req.text();
  const r = await monitor.submit(text, req.headers.get("vernot-source") ?? undefined);
  if (r.status === "rejected") return json({ error: r.reason }, r.reason === "too_large" ? 413 : r.reason === "full" ? 507 : 422);
  return json(r.status === "equivocation" ? { status: r.status, kind: r.evidence.kind } : { status: r.status });
}


/** Name of the one monitor Durable Object instance. Kept here so code that only needs the name does not import the Durable Object. */
export const MONITOR_NAME = "monitor-v1";
