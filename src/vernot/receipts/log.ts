/**
 * The receipt log: an append-only RFC 9162 Merkle log of signed attestations,
 * with ML-DSA-44 signed checkpoints (spec 10.4).
 *
 * attest(wire) asks an Attester (attester.ts) to check and sign the wire for
 * the next log position, checks what comes back (including the wire signature
 * and the time, on its own key resolver and clock), appends it, and returns a
 * receipt that anyone can check offline with verifyReceipt. The log holds only
 * the log secret; the attester secret stays with the attester (PRO-06).
 *
 * Appends are serialised inside one instance; run one instance per log (for
 * example one Durable Object), never several in parallel.
 */
import { b64url } from "../mcpEnvelope";
import { bytesToHex } from "../../lib/hex";
import { sha256 } from "@noble/hashes/sha2.js";
import { MerkleTree, bytesEqual, leafHash, type NodeStore } from "./merkle";
import { signCheckpoint, signCheckpointWith, logIdOf } from "./checkpoint";
import {
  inspectWire, attestationLeaf, batchStatement, batchStatementBytes, batchTree, checkAttestationShape, ATTEST_BATCH_CONTEXT, ATTEST_BATCH_MAX,
  type Attestation, type ExtValue, type Receipt, type SignedAttestation,
} from "./attestation";
import {
  AttestError, checkReturnedAttestation, checkAttestationBinding, logSideSignerCheck, keyCheckFresh, attestedAtFault, isRemoteKey,
  type Attester, type AttestContext, type AttesterTiming, type SigningKey,
} from "./attester";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { fromB64url } from "../mcpEnvelope";
import type { KeyResolver } from "../verifier";

export { AttestError, ATTEST_CLOCK_SKEW_MS, CORE_RULE_SET, LocalAttester, type Attester, type KeyPair, type SigningKey, type RuleCheck } from "./attester";

/** Leaves and log state, beside the Merkle nodes. */
export interface LogStore extends NodeStore {
  /** The leaf's bytes, or null if absent. The log checks them against the tree before use. */
  getLeaf(index: number): Uint8Array | null | Promise<Uint8Array | null>;
  putLeaf(index: number, leaf: Uint8Array): void;
  /** Latest attested_at written, so times never go backwards. */
  getLastTime(): string | null;
  setLastTime(t: string): void;
  /** Runs fn so that all its writes land or none do. Optional for memory stores. */
  transaction?<T>(fn: () => T): T;
  /**
   * For stores that move old tree nodes out (R2 tiles): when a sync read threw because the data
   * is archived, loads it and returns true so the caller retries. False = not a load miss.
   */
  loadMissing?(e: unknown): Promise<boolean>;
}

/** Runs fn and retries after the store loads archived data that a sync tree read was missing. */
export async function withStoreReads<T>(store: LogStore, fn: () => T | Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try { return await fn(); } catch (e) {
      if (tries < 8 && store.loadMissing && await store.loadMissing(e)) continue;
      throw e;
    }
  }
}

export class MemoryLogStore implements LogStore {
  private nodes = new Map<string, Uint8Array>();
  private leaves: Uint8Array[] = [];
  private n = 0;
  private last: string | null = null;
  getNode(level: number, index: number) { return this.nodes.get(`${level}:${index}`) ?? null; }
  putNode(level: number, index: number, h: Uint8Array) {
    const k = `${level}:${index}`;
    if (this.nodes.has(k)) throw new Error("merkle: node already set");
    this.nodes.set(k, h);
  }
  size() { return this.n; }
  setSize(n: number) { this.n = n; }
  getLeaf(i: number) { return this.leaves[i] ?? null; }
  putLeaf(i: number, leaf: Uint8Array) {
    if (this.leaves[i] !== undefined) throw new Error("log: leaf already set");
    this.leaves[i] = leaf;
  }
  getLastTime() { return this.last; }
  setLastTime(t: string) { this.last = t; }
}

/** What a guard may do to the log from inside the append queue (log.ts `replicaHandle`). */
export interface ReplicaHandle {
  size(): number;
  /** Appends leaves another writer already committed. Each must be a well-formed attestation leaf; the tree and last time follow. */
  appendReplayed(leaves: Uint8Array[]): void;
}

/**
 * Standby hook (docs/vernot/STANDBY.md). Runs inside the append queue, so nothing else appends meanwhile.
 * Both methods throw to refuse the stamp: nothing is written locally and the caller sees a 503 "unavailable".
 */
export interface WriteGuard {
  /** Before an append is built: bring the local log level with the shared head (catch up) or refuse. */
  ready(h: ReplicaHandle): Promise<void>;
  /** After the leaves are built, before they are written locally and before any receipt returns: copy them off-site and claim the new head. */
  commit(from: number, leaves: Uint8Array[]): Promise<void>;
}

export interface ReceiptLogOptions {
  store: LogStore;
  /** Optional write guard (leaf mirror and head fence). Unset = the log behaves exactly as before. */
  guard?: WriteGuard;
  /** Checkpoint origin, for example "<host>/vernot/receipts/v1". */
  origin: string;
  /** Checks and signs each wire. Its publicKey is the pinned attester key. */
  attester: Attester;
  /** The log's checkpoint key: here, or in a KMS/HSM. */
  logKey: SigningKey;
  /** Signer keys, resolved by the log itself (R3S-01). Defaults to attester.signerResolver; none = every attest refused. */
  signerResolver?: KeyResolver;
  /**
   * Batched receipts: reads the signer keys of one batch in a single call, when the batch starts,
   * and returns the resolver for that batch. Unset = signerResolver, one read per stamp.
   */
  batchSigners?: (keyIds: string[]) => Promise<KeyResolver>;
  now?: () => number;
  /** checkpoint() returns the latest signed checkpoint if it is younger than this (it may trail the tree by a few entries, like a CT log's merge delay). 0 = sign every time. */
  checkpointReuseMs?: number;
  /** Waits before each further try of a checkpoint signature for stamps already written. Default 150 ms, then 600 ms. */
  checkpointRetryMs?: number[];
  /** No further checkpoint try starts once this long has passed (ms). Default 5,000. */
  checkpointRetryForMs?: number;
  /**
   * Batched receipts (spec 10.4): stamps that arrive within windowMs (or until maxSize) share
   * one attester signature and one checkpoint. Needs attester.attestBatch. Unset = one each.
   */
  batch?: { windowMs: number; maxSize: number };
}

/**
 * How long one batch waited in each phase, in ms. On Cloudflare the clock only moves across
 * I/O, so these show waiting (calls to other objects, signing in a KMS), not CPU.
 */
export interface BatchTiming {
  first_index: number;
  /** Stamps appended. */
  size: number;
  /** Longest wait of a stamp in this batch before the batch started. */
  queue_ms: number;
  /** The log's own signer lookups and signature checks. */
  precheck_ms: number;
  /** The attester call, records and signature included. */
  attest_ms: number;
  write_ms: number;
  checkpoint_ms: number;
  total_ms: number;
  /** The attester's own split of attest_ms, when it reports one. */
  attester?: AttesterTiming;
  /** Stamps of this batch whose key the log checked itself (no batcher check, or one too old). */
  rechecked?: number;
  /** Age of the oldest batcher key check in this batch when the batch started, if any stamp carried one. */
  key_age_ms?: number;
}

/** Batch timings kept for timingAt and recentTimings. */
const TIMINGS_KEPT = 32;

/** Default for checkpointReuseMs: a polled checkpoint costs one ML-DSA signature, in the same queue as stamps. */
export const CHECKPOINT_REUSE_MS = 5_000;

/** Minimum time receipts and the log are kept (John, 3 Dec 2026). The log never deletes entries. */
export const RECEIPT_RETENTION_YEARS = 7;

/**
 * Placeholder checkpoint origin until the real VERNOT domain is set (John, 3 Dec 2026):
 * the real one is "log.<VERNOT domain>/receipts/v1". ".invalid" cannot resolve.
 */
export const RECEIPT_ORIGIN_PLACEHOLDER = "log.vernot.invalid/receipts/v1";

/** Runs inside the write that appends the stamp, so what it records lands with the leaf or not at all. */
export type OnCommitted = (a: Attestation) => void;
export interface AttestOptions { instant?: boolean; signatureChecked?: boolean; keyCheckedAt?: number; ext?: Record<string, ExtValue>; onCommitted?: OnCommitted }
interface Ticket { wire: Uint8Array; at: number; checked: boolean; checkedAt?: number; ext?: Record<string, ExtValue>; onCommitted?: OnCommitted; resolve: (r: Receipt) => void; reject: (e: unknown) => void }
const CHECKPOINT_RETRY_MS = [150, 600];
/** No new try starts this long after the first (ms): the log takes no other stamp meanwhile. */
const CHECKPOINT_RETRY_FOR_MS = 5_000;
// A hook that throws must not undo the append: the tree in memory has already moved.
const noteCommitted = (f: OnCommitted | undefined, a: Attestation) => { if (f) { try { f(a); } catch { /* callers record again once the log has answered */ } } };

/**
 * The stamp is in the log at `logIndex`, but its checkpoint could not be signed, so there is no receipt
 * to hand back yet. It is not a refusal: asking for the receipt of that index later gives it.
 */
export class CommittedError extends Error {
  readonly code = "unavailable";
  constructor(readonly logIndex: number, cause?: unknown) {
    super(`stamp written at ${logIndex}, checkpoint not signed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "CommittedError";
  }
}

export class ReceiptLog {
  private tree: MerkleTree;
  private queue: Promise<unknown> = Promise.resolve();
  private lastCheckpoint: { size: number; text: string; at: number } | null = null;
  /** Appends queued or running right now (for load shedding). */
  pending = 0;
  readonly logId: string;
  readonly attesterKeyId: string;

  constructor(private o: ReceiptLogOptions) {
    if (bytesToHex(sha256(o.attester.publicKey)) === bytesToHex(sha256(o.logKey.publicKey))) {
      throw new Error("receipt log: attester key and log key must differ");
    }
    this.tree = new MerkleTree(o.store);
    this.logId = logIdOf(o.logKey.publicKey);
    this.attesterKeyId = bytesToHex(sha256(o.attester.publicKey));
  }

  private now(): number { return (this.o.now ?? Date.now)(); }

  /** Runs appends one at a time, so log_index and the tree never race. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    // `await fn()` attaches a handler at once, so an early rejection is never reported as unhandled.
    const run = async () => await fn();
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Attests a wire and appends it. Refuses (AttestError) when the attester
   * refuses (unknown, revoked or expired signer, bad signature) or returns an
   * attestation that fails checkReturnedAttestation: nothing is logged then.
   * `instant` skips the batch window: the stamp gets its own signature at once (Enterprise, founding).
   */
  attest(wire: Uint8Array, opts?: AttestOptions): Promise<Receipt> {
    if (this.o.batch && this.o.attester.attestBatch && !opts?.instant) return this.enqueue(wire, opts?.signatureChecked === true, opts?.signatureChecked === true ? opts.keyCheckedAt : undefined, opts?.ext, opts?.onCommitted);
    this.pending++;
    const done = () => { this.pending--; };
    const p = this.serial(async () => {
      try { inspectWire(wire); } catch (e) { throw new AttestError((e as Error).message.split(":")[0]); }
      await this.o.guard?.ready(this.replicaHandle());
      const index = this.tree.size();
      const ctx: AttestContext = { logId: this.logId, logIndex: index, notBefore: this.o.store.getLastTime() };
      const ext = this.o.attester.extFor ? await this.o.attester.extFor(wire, opts?.ext) : opts?.ext;
      const signed = await this.o.attester.attest(wire, ctx, ext);
      const fault = checkReturnedAttestation(signed, wire, ctx, this.o.attester.publicKey, this.o.logKey.publicKey, ext);
      if (fault) throw new AttestError(fault);
      const t = signed.attestation.attested_at;
      const timeFault = attestedAtFault(t, ctx.notBefore, this.now());
      if (timeFault) throw new AttestError(timeFault);
      const sigFault = await logSideSignerCheck(wire, this.o.signerResolver ?? this.o.attester.signerResolver, this.now());
      if (sigFault) throw new AttestError(sigFault);
      const leaf = attestationLeaf(signed);
      await this.o.guard?.commit(index, [leaf]);
      const write = () => {
        this.o.store.putLeaf(index, leaf);
        this.tree.appendLeafHash(leafHash(leaf));
        this.o.store.setLastTime(t);
        noteCommitted(opts?.onCommitted, signed.attestation);
      };
      if (this.o.store.transaction) this.o.store.transaction(write); else write();
      try { return await this.receiptFor(signed, index + 1, t, true); } catch (e) { throw new CommittedError(index, e); }
    });
    p.then(done, done);
    return p;
  }

  /**
   * The log's own checks of a wire, with nothing appended: readable, known and active signer, allowed
   * format, good signature. Returns the reject code or null. Used to refuse a whole bulk request up front.
   */
  async precheck(wire: Uint8Array): Promise<string | null> {
    try { inspectWire(wire); } catch (e) { return (e as Error).message.split(":")[0]; }
    return logSideSignerCheck(wire, this.o.signerResolver ?? this.o.attester.signerResolver, this.now());
  }

  // ─── Batched receipts ─────────────────────────────────────────────────────

  private waiting: Ticket[] = [];
  private timings: BatchTiming[] = [];

  /** Timing of the batch that appended `logIndex`, if it is one of the last few. */
  timingAt(logIndex: number): BatchTiming | undefined {
    return this.timings.find((t) => logIndex >= t.first_index && logIndex < t.first_index + t.size);
  }

  /** The last few batch timings, oldest first. */
  recentTimings(): BatchTiming[] { return [...this.timings]; }
  private timer: ReturnType<typeof setTimeout> | null = null;

  private enqueue(wire: Uint8Array, checked = false, checkedAt?: number, ext?: Record<string, ExtValue>, onCommitted?: OnCommitted): Promise<Receipt> {
    const b = this.o.batch!;
    this.pending++;
    const p = new Promise<Receipt>((resolve, reject) => { this.waiting.push({ wire, at: this.now(), checked, checkedAt, ...(ext ? { ext } : {}), ...(onCommitted ? { onCommitted } : {}), resolve, reject }); });
    const done = () => { this.pending--; };
    p.then(done, done);
    if (this.waiting.length >= Math.min(b.maxSize, ATTEST_BATCH_MAX)) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), b.windowMs);
    return p;
  }

  /** The batch being appended now, and the one flush that waits for it to end. */
  private batchRun: Promise<void> | null = null;
  private afterRun: Promise<void> | null = null;

  /**
   * Sends what is waiting as one batch. Called by the window timer, when a batch fills, and by callers
   * that have queued their stamps (stamp batchers). While a batch is being appended, every flush asked
   * for becomes one flush when it ends, so stamps that arrive meanwhile share the next batch instead of
   * each caller getting a small batch of its own (group commit).
   */
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.batchRun) return this.afterRun ??= this.batchRun.then(() => { this.afterRun = null; return this.flush(); });
    const take = this.waiting.splice(0, Math.min(this.o.batch?.maxSize ?? ATTEST_BATCH_MAX, ATTEST_BATCH_MAX));
    if (this.waiting.length) this.timer = setTimeout(() => this.flush(), 0);
    if (!take.length) return Promise.resolve();
    const run: Promise<void> = this.serial(() => this.appendBatch(take)).catch((e) => { for (const t of take) t.reject(e); })
      .then(() => { if (this.batchRun === run) this.batchRun = null; });
    this.batchRun = run;
    return run;
  }

  private async appendBatch(take: Ticket[]): Promise<void> {
    // A batch with batcher-checked stamps needs a current clock to age those checks. Date.now() here can be
    // the time of an older request's last I/O, so wait one timer tick and never read earlier than the newest arrival.
    if (take.some((t) => t.checked)) await new Promise<void>((r) => setTimeout(r, 0));
    const t0 = Math.max(this.now(), ...take.map((t) => t.at));
    // The log's own checks first (R3S-01); refused wires never reach the attester.
    const live: typeof take = [];
    // A stamp whose key and signature a batcher of this worker checked a moment ago is not checked again
    // (attester.ts KEY_STATUS_FRESH_MS); the rest get one registry read between them.
    const fresh = (t: (typeof take)[number]) => t.checked && keyCheckFresh(t.checkedAt, t0);
    const stale = take.filter((t) => !fresh(t));
    const resolver = stale.length ? await this.batchResolver(stale.map((t) => t.wire)) : undefined;
    const ages = take.filter((t) => t.checked && typeof t.checkedAt === "number").map((t) => Math.max(0, t0 - t.checkedAt!));
    for (const t of take) {
      let fault: string | null;
      try { inspectWire(t.wire); fault = fresh(t) ? null : await logSideSignerCheck(t.wire, resolver, this.now(), t.checked); } catch (e) { fault = (e as Error).message.split(":")[0]; }
      if (fault) t.reject(new AttestError(fault)); else live.push(t);
    }
    if (!live.length) return;
    try { await this.o.guard?.ready(this.replicaHandle()); } catch (e) { for (const t of live) t.reject(e); return; }
    const first = this.tree.size();
    const notBefore = this.o.store.getLastTime();
    const t1 = this.now();
    const attester = this.o.attester;
    const exts = attester.extFor ? await Promise.all(live.map((t) => attester.extFor!(t.wire, t.ext))) : live.map((t) => t.ext);
    const res = await attester.attestBatch!(live.map((t) => t.wire), { logId: this.logId, firstIndex: first, notBefore }, exts);
    const t2 = this.now();
    const attesterTiming = this.o.attester.lastBatchTiming;
    const fail = (code: string) => { for (const t of live) t.reject(new AttestError(code)); };
    if (!res || !Array.isArray(res.items) || res.items.length !== live.length) return fail("attester_bad_attestation");

    // Check every accepted attestation, then the one signature over their root.
    const accepted: { t: (typeof live)[number]; a: Attestation }[] = [];
    for (let i = 0; i < live.length; i++) {
      const it = res.items[i];
      if (!it.ok) { live[i].reject(new AttestError(typeof it.code === "string" ? it.code : "attester_error")); continue; }
      const a = it.attestation;
      const ctx: AttestContext = { logId: this.logId, logIndex: first + accepted.length, notBefore };
      const fault = !checkAttestationShape(a) || a.attester_key_id !== this.attesterKeyId ? "attester_bad_attestation"
        : checkAttestationBinding(a, live[i].wire, ctx, exts[i]) ?? attestedAtFault(a.attested_at, notBefore, this.now());
      if (fault) return fail(fault);
      if (accepted.length && a.attested_at !== accepted[0].a.attested_at) return fail("attester_time");
      accepted.push({ t: live[i], a });
    }
    if (!accepted.length) return;
    const { root, paths } = batchTree(accepted.map((x) => x.a));
    const st = batchStatement(this.attesterKeyId, this.logId, first, accepted.length, root);
    let ok = false;
    try { ok = typeof res.signature === "string" && ml_dsa44.verify(fromB64url(res.signature), batchStatementBytes(st), this.o.attester.publicKey, { context: ATTEST_BATCH_CONTEXT }); } catch { ok = false; }
    if (!ok) return fail("attester_bad_signature");

    const signed: SignedAttestation[] = accepted.map((x, i) => ({
      attestation: x.a, batch: { first_index: first, size: accepted.length, root: b64url(root), path: paths[i].map(b64url), signature: res.signature! },
    }));
    const t = accepted[0].a.attested_at;
    if (this.o.guard) {
      try { await this.o.guard.commit(first, signed.map((sa) => attestationLeaf(sa))); } catch (e) { for (const x of accepted) x.t.reject(e); return; }
    }
    const write = () => {
      signed.forEach((sa, i) => {
        const leaf = attestationLeaf(sa);
        this.o.store.putLeaf(first + i, leaf);
        this.tree.appendLeafHash(leafHash(leaf));
      });
      this.o.store.setLastTime(t);
      signed.forEach((sa, i) => noteCommitted(accepted[i].t.onCommitted, sa.attestation));
    };
    if (this.o.store.transaction) this.o.store.transaction(write); else write();
    // One checkpoint for the whole batch.
    const size = first + accepted.length;
    const t3 = this.now();
    // The stamps are in the log now. A failed signature here must not look like a stamp that never happened.
    let checkpoint: string;
    try { checkpoint = await this.checkpointRetried(size, t); } catch (e) {
      accepted.forEach((x, i) => x.t.reject(new CommittedError(first + i, e)));
      return;
    }
    const t4 = this.now();
    this.timings.push({
      first_index: first, size: accepted.length, queue_ms: t0 - Math.min(...accepted.map((x) => x.t.at)),
      precheck_ms: t1 - t0, attest_ms: t2 - t1, write_ms: t3 - t2, checkpoint_ms: t4 - t3, total_ms: t4 - t0,
      ...(attesterTiming ? { attester: attesterTiming } : {}),
      rechecked: stale.length, ...(ages.length ? { key_age_ms: Math.max(...ages) } : {}),
    });
    if (this.timings.length > TIMINGS_KEPT) this.timings.shift();
    signed.forEach((sa, i) => accepted[i].t.resolve({
      ...sa, inclusion: { tree_size: size, hashes: this.tree.inclusionProof(first + i, size).map(b64url) }, checkpoint,
    }));
  }

  /** The signer resolver for one batch: its keys read once, fresh, when the batch starts (R3S-01). */
  private async batchResolver(wires: Uint8Array[]): Promise<KeyResolver | undefined> {
    if (!this.o.batchSigners) return this.o.signerResolver ?? this.o.attester.signerResolver;
    const ids = new Set<string>();
    for (const w of wires) { try { ids.add(inspectWire(w).signerKeyId); } catch { /* refused below */ } }
    try { return await this.o.batchSigners([...ids]); } catch { return { resolve: () => { throw new Error("unavailable"); } }; }
  }

  /** For a WriteGuard: the log's size and a way to append leaves committed elsewhere. Call only inside the append queue. */
  private replicaHandle(): ReplicaHandle {
    return {
      size: () => this.tree.size(),
      appendReplayed: (leaves) => {
        const first = this.tree.size();
        const times = leaves.map((l) => (JSON.parse(new TextDecoder().decode(l)) as SignedAttestation).attestation.attested_at);
        const write = () => {
          leaves.forEach((leaf, i) => { this.o.store.putLeaf(first + i, leaf); this.tree.appendLeafHash(leafHash(leaf)); });
          this.o.store.setLastTime(times[times.length - 1]);
        };
        if (this.o.store.transaction) this.o.store.transaction(write); else write();
        this.lastCheckpoint = null;
      },
    };
  }

  /** Brings this log level with the guard's shared head (a standby follower calls this on a timer). Needs a guard. */
  catchUp(): Promise<number> {
    const g = this.o.guard;
    if (!g) return Promise.resolve(this.tree.size());
    return this.serial(async () => { await g.ready(this.replicaHandle()); return this.tree.size(); });
  }

  private async receiptFor(signed: SignedAttestation, treeSize: number, time: string, retry = false): Promise<Receipt> {
    const inclusion = { tree_size: treeSize, hashes: this.tree.inclusionProof(signed.attestation.log_index, treeSize).map(b64url) };
    return { ...signed, inclusion, checkpoint: retry ? await this.checkpointRetried(treeSize, time) : await this.checkpointAt(treeSize, time) };
  }

  /** checkpointAt for stamps already written: a signature that fails is tried again after each wait. */
  private async checkpointRetried(size: number, time: string): Promise<string> {
    const waits = this.o.checkpointRetryMs ?? CHECKPOINT_RETRY_MS;
    const until = Date.now() + (this.o.checkpointRetryForMs ?? CHECKPOINT_RETRY_FOR_MS);
    for (let n = 0; ; n++) {
      try { return await this.checkpointAt(size, time); } catch (e) {
        if (n >= waits.length || Date.now() + waits[n] >= until) throw e;
        await new Promise((r) => setTimeout(r, waits[n]));
      }
    }
  }

  private async checkpointAt(size: number, time: string): Promise<string> {
    const cp = { origin: this.o.origin, size, root: this.tree.root(size), time };
    const k = this.o.logKey;
    const text = isRemoteKey(k) ? await signCheckpointWith(cp, k.signer) : signCheckpoint(cp, k.secretKey, k.publicKey);
    if (size === this.tree.size()) this.lastCheckpoint = { size, text, at: this.now() };
    return text;
  }

  /** A signed checkpoint: the latest one if younger than checkpointReuseMs, else a fresh one for the current tree. */
  checkpoint(): Promise<string> {
    const reuse = this.o.checkpointReuseMs ?? CHECKPOINT_REUSE_MS;
    const last = this.lastCheckpoint;
    if (reuse > 0 && last && this.now() - last.at < reuse) {
      return Promise.resolve(last.text);
    }
    return this.serial(async () => {
      const last = this.o.store.getLastTime();
      const t = new Date(Math.max(this.now(), last ? Date.parse(last) : 0)).toISOString();
      return this.checkpointAt(this.tree.size(), t);
    });
  }

  /** A fresh receipt for an existing entry against the current tree. */
  receipt(index: number): Promise<Receipt> {
    return withStoreReads(this.o.store, () => this.receiptOnce(index));
  }

  private async receiptOnce(index: number): Promise<Receipt> {
    const signed = await this.leafOnce(index);
    return this.serial(async () => {
      const last = this.o.store.getLastTime();
      const t = new Date(Math.max(this.now(), last ? Date.parse(last) : 0)).toISOString();
      return this.receiptFor(signed, this.tree.size(), t);
    });
  }

  private async leafOnce(index: number): Promise<SignedAttestation> {
    if (!Number.isInteger(index) || index < 0 || index >= this.tree.size()) throw new AttestError("not_found");
    // Leaves never change, so a slow read (R2) runs outside the append queue.
    const leaf = await this.o.store.getLeaf(index);
    if (!leaf) throw new AttestError("leaf_missing");
    // Tamper check: the stored bytes must hash to the leaf the tree committed to.
    if (!bytesEqual(leafHash(leaf), this.tree.leafHashAt(index))) throw new AttestError("leaf_corrupt");
    return JSON.parse(new TextDecoder().decode(leaf)) as SignedAttestation;
  }

  /** The signed attestation of an entry, without a proof. */
  signedAttestation(index: number): Promise<SignedAttestation> {
    return withStoreReads(this.o.store, () => this.leafOnce(index));
  }

  /** Inclusion proof of an entry in the tree of `treeSize` leaves: for a checkpoint signed earlier. */
  inclusionAt(index: number, treeSize: number): Promise<string[]> {
    if (!Number.isInteger(index) || !Number.isInteger(treeSize) || index < 0 || index >= treeSize || treeSize > this.tree.size()) return Promise.reject(new AttestError("not_found"));
    return withStoreReads(this.o.store, () => this.tree.inclusionProof(index, treeSize).map(b64url));
  }

  /** RFC 9162 consistency proof, for monitors that hold an older checkpoint. */
  consistency(fromSize: number, toSize = this.tree.size()): string[] {
    return this.tree.consistencyProof(fromSize, toSize).map(b64url);
  }

  size(): number { return this.tree.size(); }

  /** Root of the first `size` leaves, base64url. */
  rootAt(size: number): string { return b64url(this.tree.root(size)); }
}
