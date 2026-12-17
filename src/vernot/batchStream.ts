/**
 * Optional batch signing (spec 8.6, 0x14) and stream signing (spec 8.7, 0x15).
 * Single-message NQ2/NQ4 stays the default; these are opt-in for signer and verifier.
 * Actions (tool calls, approvals, accepts, awards) are refused in both: they keep their own signature.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { VernotJ } from "./core";
import { encodeVernotNBody, decodeVernotN } from "./encoderN";
import { compositeSign, compositeVerify, COMPOSITE_SIG_SIZE, MLDSA44_SIG } from "./composite";
import { REVERSE_TYPE, bytesToHex, hexToBytes } from "./codebook";
import { judgeKey, resolveKey, type KeyRecord, type KeyResolver } from "./verifier";
import type { ReplayGuard } from "./replayGuard";

export const NB = 0x14;
export const NS = 0x15;
export const MAX_BATCH = 65_536;
export const STREAM_MAX_PENDING = 256;
export const STREAM_MAX_PENDING_MS = 2_000;
export const STREAM_CHECKPOINT_MS = 1_000;
/** A stream ends with `stale` this long after started_at (spec 8.7), like the longest replay window. */
export const STREAM_MAX_LIFETIME_MS = 24 * 3_600_000;
/** Types that authorize an action: never batched or streamed (spec 8.6). */
export const ACTION_TYPES = new Set(["tool_call", "approval_granted", "approval_denied", "deal_accept", "contract_award"]);

const te = new TextEncoder();
const NB_CTX = te.encode("vernot-nb-v1");
const NS_CTX = te.encode("vernot-ns-v1");
type Alg = "ML-DSA-44" | "MLDSA44-Ed25519";
const ALG_BYTE: Record<Alg, number> = { "ML-DSA-44": 0x01, "MLDSA44-Ed25519": 0x02 };
const BYTE_ALG: Record<number, Alg> = { 0x01: "ML-DSA-44", 0x02: "MLDSA44-Ed25519" };
const sigSize = (a: Alg) => (a === "ML-DSA-44" ? MLDSA44_SIG : COMPOSITE_SIG_SIZE);

export interface BatchSigner { alg: Alg; secretKey: Uint8Array; publicKey: Uint8Array }

const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const u8 = (n: number) => new Uint8Array([n]);
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u64 = (n: number) => cat(u32(Math.floor(n / 2 ** 32)), u32(n >>> 0));
const rd32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const rd64 = (b: Uint8Array, o: number) => rd32(b, o) * 2 ** 32 + rd32(b, o + 4);
const H = (...a: Uint8Array[]) => sha256(cat(...a));
const eq = (a: Uint8Array, b: Uint8Array) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };

function doSign(s: BatchSigner, msg: Uint8Array, ctx: Uint8Array): Uint8Array {
  return s.alg === "ML-DSA-44" ? ml_dsa44.sign(msg, s.secretKey, { context: ctx }) : compositeSign(msg, s.secretKey, ctx);
}
function doVerify(alg: Alg, sig: Uint8Array, msg: Uint8Array, pk: Uint8Array, ctx: Uint8Array): boolean {
  try { return alg === "ML-DSA-44" ? ml_dsa44.verify(sig, msg, pk, { context: ctx }) : compositeVerify(sig, msg, pk, ctx); } catch { return false; }
}
function body(msg: VernotJ, first: number): Uint8Array {
  if (ACTION_TYPES.has(msg.type)) throw new Error(`format_not_allowed: ${msg.type} is never batched or streamed`);
  const p = encodeVernotNBody(msg);
  p[0] = first;
  return p;
}
/** Decodes P (any first byte) with the N decoder; returns the message or the reject code. */
function decodeP(p: Uint8Array): VernotJ | string {
  const n = new Uint8Array(p.length + 32);
  n.set(p);
  n[0] = 0x0e;
  try { return { ...decodeVernotN(n), signature: "" }; } catch (e) {
    return (e as { code?: string }).code ?? /^(\w+)/.exec((e as Error).message)?.[1] ?? "invalid_message";
  }
}

// ─── RFC 9162 Merkle tree ──────────────────────────────────────────────────

const leafHash = (d: Uint8Array) => H(u8(0), d);
const nodeHash = (l: Uint8Array, r: Uint8Array) => H(u8(1), l, r);
const split = (n: number) => { let k = 1; while (k * 2 < n) k *= 2; return k; };
/** Subtree hashes over leaves[lo, lo + n), memoized so all n proofs cost O(n log n). */
function tree(leaves: Uint8Array[]) {
  const memo = new Map<string, Uint8Array>();
  const mth = (lo: number, n: number): Uint8Array => {
    if (n === 1) return leaves[lo];
    const key = `${lo}:${n}`;
    let h = memo.get(key);
    if (!h) { const k = split(n); h = nodeHash(mth(lo, k), mth(lo + k, n - k)); memo.set(key, h); }
    return h;
  };
  const proof = (m: number, lo: number, n: number): Uint8Array[] => {
    if (n === 1) return [];
    const k = split(n);
    return m < k ? [...proof(m, lo, k), mth(lo + k, n - k)] : [...proof(m - k, lo + k, n - k), mth(lo, k)];
  };
  return { root: mth(0, leaves.length), proof: (m: number) => proof(m, 0, leaves.length) };
}
/** The RFC 9162 inclusion proof length for leaf i of n. */
export function proofLength(i: number, n: number): number {
  if (n <= 1) return 0;
  const k = split(n);
  return 1 + (i < k ? proofLength(i, k) : proofLength(i - k, n - k));
}
/** RFC 9162 2.1.3.2: the root a proof leads to, or null. */
function rootFromProof(i: number, n: number, leaf: Uint8Array, path: Uint8Array[]): Uint8Array | null {
  if (i >= n) return null;
  let fn = i, sn = n - 1, r = leaf;
  for (const p of path) {
    if (sn === 0) return null;
    if ((fn & 1) === 1 || fn === sn) {
      r = nodeHash(p, r);
      if ((fn & 1) === 0) while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else r = nodeHash(r, p);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 ? r : null;
}

// ─── Batch ─────────────────────────────────────────────────────────────────

export interface BatchItem { msg: VernotJ; to: string }

/** Signs up to 65,536 messages with one signature. Returns one wire per message, in order. */
export async function signBatch(items: BatchItem[], signer: BatchSigner, opts: { batchId?: Uint8Array; signedAt?: number } = {}): Promise<Uint8Array[]> {
  const n = items.length;
  if (n === 0 || n > MAX_BATCH) throw new Error(`invalid_message: batch of ${n}`);
  const keyId = sha256(signer.publicKey);
  const batchId = opts.batchId ?? crypto.getRandomValues(new Uint8Array(16));
  const signedAt = opts.signedAt ?? Date.now();
  const Ps = items.map((it) => body(it.msg, NB));
  const tos = items.map((it) => hexToBytes(it.to));
  const leaves = Ps.map((P, i) => leafHash(cat(tos[i], P)));
  const t = tree(leaves);
  const root = t.root;
  const alg = u8(ALG_BYTE[signer.alg]);
  const sig = doSign(signer, cat(u8(NB), alg, keyId, batchId, u32(n), u64(signedAt), root), NB_CTX);
  return Ps.map((P, i) => {
    const path = t.proof(i);
    return cat(u8(NB), alg, u8(path.length), u32(i), u32(n), u64(signedAt), batchId, keyId, tos[i], ...path, sig, P.slice(1));
  });
}

export interface BatchVerifyOptions {
  resolver: KeyResolver;
  /** Our own signing key IDs: a message must be addressed to one. */
  recipientKeyIds: string[];
  acceptBroadcast?: boolean;
  /** Policy: accept batch-signed messages at all. Default false (spec 8.6). */
  allowBatch?: boolean;
  mode: "live" | "archive";
  replayGuard?: ReplayGuard;
  trustedTime?: number | string;
  now?: () => number;
  /** Optional cache of verified (key_id, batch_id, root): later messages skip the signature check. */
  cache?: Set<string>;
}

export interface BatchResult { verified: boolean; keyId: string; msg?: VernotJ; rejectReason?: string; batchId?: string; index?: number; size?: number }

const HDR = 99;
const BROADCAST = "0".repeat(64);

/** Spec 8.6: verifies one message of a batch. */
export async function verifyBatchMessage(wire: Uint8Array, opts: BatchVerifyOptions): Promise<BatchResult> {
  const fail = (r: string, keyId = ""): BatchResult => ({ verified: false, keyId, rejectReason: r });
  if (wire.length < 1 || wire[0] !== NB) return fail("unknown_version");
  if (wire.length < HDR) return fail("truncated");
  const alg = BYTE_ALG[wire[1]];
  const k = wire[2], i = rd32(wire, 3), n = rd32(wire, 7);
  if (!alg || n === 0 || n > MAX_BATCH || i >= n || k !== proofLength(i, n)) return fail("invalid_message");
  const S = sigSize(alg);
  if (wire.length < HDR + 32 * k + S + 3) return fail("truncated");
  const signedAt = wire.slice(11, 19), batchId = wire.slice(19, 35), keyIdB = wire.slice(35, 67), to = wire.slice(67, 99);
  const keyId = bytesToHex(keyIdB);
  if (!opts.allowBatch) return fail("format_not_allowed", keyId);

  const rec = await resolveKey(opts.resolver, keyId);
  if (rec === "unavailable") return fail("unavailable", keyId);
  if (!rec || rec.key_id !== keyId) return fail("key_unknown", keyId);
  if (rec.algorithm !== alg) return fail(rec.algorithm === "X-Wing" ? "key_unknown" : "key_mismatch", keyId);
  if (!eq(sha256(rec.public_key), keyIdB)) return fail("key_mismatch", keyId);
  if (!(rec.formats ?? []).includes("NB")) return fail("format_not_allowed", keyId);
  const now = opts.now ?? Date.now;
  const ks = judgeKey(rec, { mode: opts.mode, trustedTime: opts.trustedTime } as never, now);
  if ("reason" in ks) return fail(ks.reason, keyId);

  const path: Uint8Array[] = [];
  for (let j = 0; j < k; j++) path.push(wire.slice(HDR + 32 * j, HDR + 32 * (j + 1)));
  const sig = wire.slice(HDR + 32 * k, HDR + 32 * k + S);
  const P = cat(u8(NB), wire.slice(HDR + 32 * k + S));
  const root = rootFromProof(i, n, leafHash(cat(to, P)), path);
  if (!root) return fail("invalid_message", keyId);
  const cacheKey = `${keyId}:${bytesToHex(batchId)}:${bytesToHex(root)}`;
  if (!opts.cache?.has(cacheKey)) {
    const BH = cat(u8(NB), wire.slice(1, 2), keyIdB, batchId, wire.slice(7, 11), signedAt, root);
    if (!doVerify(alg, sig, BH, rec.public_key, NB_CTX)) return fail("bad_signature", keyId);
    opts.cache?.add(cacheKey);
  }
  const toHex = bytesToHex(to);
  if (!(opts.recipientKeyIds.includes(toHex) || (toHex === BROADCAST && opts.acceptBroadcast))) return fail("recipient_mismatch", keyId);
  const msg = decodeP(P);
  if (typeof msg === "string") return fail(msg, keyId);
  if (ACTION_TYPES.has(msg.type)) return fail("format_not_allowed", keyId);
  if (opts.mode === "live") {
    if (!opts.replayGuard) throw new TypeError("verifyBatchMessage: live mode needs a replayGuard");
    const r = await opts.replayGuard.check(keyId, msg.id, Date.parse(msg.timestamp), "nq");
    if (!r.ok) return fail(r.reason, keyId);
  }
  return { verified: true, keyId, msg, batchId: bytesToHex(batchId), index: i, size: n };
}

// ─── Stream ────────────────────────────────────────────────────────────────

function chainStart(alg: number, keyId: Uint8Array, to: Uint8Array, streamId: Uint8Array, startedAt: number): Uint8Array {
  return H(te.encode("vernot-ns-v1"), u8(0), u8(alg), keyId, to, streamId, u64(startedAt));
}

/** Signs a stream to one recipient. `frame()` returns the frame and, when due, a checkpoint. */
export class StreamSigner {
  readonly streamId: Uint8Array;
  readonly startedAt: number;
  private readonly keyId: Uint8Array;
  private readonly to: Uint8Array;
  private c: Uint8Array;
  private j = 0;
  private pending = 0;
  private pendingSince = 0;
  private ended = false;
  private readonly now: () => number;

  constructor(private readonly signer: BatchSigner, to: string, opts: { streamId?: Uint8Array; startedAt?: number; now?: () => number } = {}) {
    this.keyId = sha256(signer.publicKey);
    this.to = hexToBytes(to);
    this.streamId = opts.streamId ?? crypto.getRandomValues(new Uint8Array(16));
    this.now = opts.now ?? Date.now;
    this.startedAt = opts.startedAt ?? this.now();
    this.c = chainStart(ALG_BYTE[signer.alg], this.keyId, this.to, this.streamId, this.startedAt);
  }

  /** The opening checkpoint (j = 0). Send it first. */
  open(): Uint8Array { return this.checkpointRecord(false); }

  frame(msg: VernotJ): Uint8Array[] {
    if (this.ended) throw new Error("stream ended");
    const P = body(msg, NS);
    this.j++;
    this.c = H(this.c, u32(this.j), sha256(P));
    if (this.pending++ === 0) this.pendingSince = this.now();
    const out: Uint8Array[] = [cat(u8(NS), u8(0x02), this.streamId, u32(this.j), u32(P.length), P)];
    if (this.pending >= STREAM_MAX_PENDING || this.now() - this.pendingSince >= STREAM_CHECKPOINT_MS) out.push(this.checkpointRecord(false));
    return out;
  }

  /** A checkpoint now if frames are pending (call from a timer at least every second). */
  flush(): Uint8Array | null { return this.pending > 0 ? this.checkpointRecord(false) : null; }

  /** The end checkpoint. */
  end(): Uint8Array { const r = this.checkpointRecord(true); this.ended = true; return r; }

  private checkpointRecord(end: boolean): Uint8Array {
    const unsigned = cat(u8(NS), u8(0x03), u8(end ? 1 : 0), u8(ALG_BYTE[this.signer.alg]), this.keyId, this.to,
      this.streamId, u64(this.startedAt), u32(this.j), this.c);
    this.pending = 0;
    return cat(unsigned, doSign(this.signer, unsigned, NS_CTX));
  }
}

export interface StreamVerifyOptions {
  resolver: KeyResolver;
  recipientKeyIds: string[];
  /** Policy: accept streams at all. Default false (spec 8.7). */
  allowStream?: boolean;
  replayGuard: ReplayGuard;
  skewMs?: number;
  now?: () => number;
}

export interface StreamStep { delivered: VernotJ[]; error?: string; ended?: boolean }

/** Receives one stream in order. Frames are handed out only once a checkpoint covers them. */
export class StreamReceiver {
  private rec: KeyRecord | null = null;
  private alg: Alg = "ML-DSA-44";
  private hdr: Uint8Array | null = null; // alg..started_at of the opening checkpoint
  private streamId: Uint8Array | null = null;
  private startedAt = 0;
  private c: Uint8Array = new Uint8Array(0);
  private j = 0;
  private pending: { msg: VernotJ; at: number }[] = [];
  private error: string | undefined;
  private ended = false;
  private readonly now: () => number;
  private readonly skew: number;
  keyId = "";

  constructor(private readonly opts: StreamVerifyOptions) {
    this.now = opts.now ?? Date.now;
    this.skew = opts.skewMs ?? 30_000;
  }

  private fail(code: string): StreamStep { this.error = code; this.pending = []; return { delivered: [], error: code }; }

  /** Checks pending limits; call from a timer too. */
  tick(): StreamStep | null {
    if (this.error || this.pending.length === 0) return null;
    if (this.pending.length > STREAM_MAX_PENDING || this.now() - this.pending[0].at > STREAM_MAX_PENDING_MS) return this.fail("truncated");
    return null;
  }

  async push(record: Uint8Array): Promise<StreamStep> {
    if (this.error) return { delivered: [], error: this.error };
    if (this.ended) return this.fail("invalid_message");
    const t = this.tick();
    if (t) return t;
    if (record.length < 2 || record[0] !== NS) return this.fail("invalid_message");
    if (record[1] === 0x02) return this.onFrame(record);
    if (record[1] === 0x03) return this.onCheckpoint(record);
    return this.fail("invalid_message");
  }

  /** The transport closed. Without a verified end checkpoint the stream is truncated. */
  close(): StreamStep {
    if (this.error) return { delivered: [], error: this.error };
    return this.ended ? { delivered: [], ended: true } : this.fail("truncated");
  }

  private onFrame(r: Uint8Array): StreamStep {
    if (!this.streamId || r.length < 26) return this.fail(this.streamId ? "truncated" : "invalid_message");
    if (!eq(r.slice(2, 18), this.streamId) || rd32(r, 18) !== this.j + 1) return this.fail("invalid_message");
    const len = rd32(r, 22);
    if (r.length !== 26 + len) return this.fail(r.length < 26 + len ? "truncated" : "invalid_message");
    const P = r.slice(26);
    if (P[0] !== NS) return this.fail("invalid_message");
    const msg = decodeP(P);
    if (typeof msg === "string") return this.fail(msg);
    if (ACTION_TYPES.has(msg.type)) return this.fail("format_not_allowed");
    const ts = Date.parse(msg.timestamp);
    if (ts < this.startedAt - this.skew || ts > this.now() + this.skew) return this.fail("invalid_message");
    this.j++;
    this.c = H(this.c, u32(this.j), sha256(P));
    this.pending.push({ msg, at: this.now() });
    if (this.pending.length > STREAM_MAX_PENDING) return this.fail("truncated");
    return { delivered: [] };
  }

  private async onCheckpoint(r: Uint8Array): Promise<StreamStep> {
    if (r.length < 4) return this.fail("truncated");
    const flags = r[2], alg = BYTE_ALG[r[3]];
    if (flags & 0xfe || !alg) return this.fail("invalid_message");
    const fixed = 128;
    if (r.length !== fixed + sigSize(alg)) return this.fail(r.length < fixed + sigSize(alg) ? "truncated" : "invalid_message");
    const unsigned = r.slice(0, fixed), sig = r.slice(fixed);
    const keyIdB = r.slice(4, 36), to = r.slice(36, 68), streamId = r.slice(68, 84);
    const startedAt = rd64(r, 84), j = rd32(r, 92), c = r.slice(96, 128);
    const hdr = r.slice(3, 92);
    if (!this.hdr) {
      if (j !== 0) return this.fail("invalid_message");
      this.keyId = bytesToHex(keyIdB);
      if (!this.opts.allowStream) return this.fail("format_not_allowed");
      const rec = await resolveKey(this.opts.resolver, this.keyId);
      if (rec === "unavailable") return this.fail("unavailable");
      if (!rec || rec.key_id !== this.keyId) return this.fail("key_unknown");
      if (rec.algorithm !== alg) return this.fail(rec.algorithm === "X-Wing" ? "key_unknown" : "key_mismatch");
      if (!eq(sha256(rec.public_key), keyIdB)) return this.fail("key_mismatch");
      if (!(rec.formats ?? []).includes("NS")) return this.fail("format_not_allowed");
      const ks = judgeKey(rec, { mode: "live" } as never, this.now);
      if ("reason" in ks) return this.fail(ks.reason);
      const c0 = chainStart(r[3], keyIdB, to, streamId, startedAt);
      if (!eq(c, c0) || !doVerify(alg, sig, unsigned, rec.public_key, NS_CTX)) return this.fail("bad_signature");
      if (!this.opts.recipientKeyIds.includes(bytesToHex(to))) return this.fail("recipient_mismatch");
      const fr = await this.opts.replayGuard.check(this.keyId, bytesToHex(streamId), startedAt, "ns");
      if (!fr.ok) return this.fail(fr.reason);
      this.rec = rec; this.alg = alg; this.hdr = hdr; this.streamId = streamId; this.startedAt = startedAt; this.c = c0;
      this.ended = (flags & 1) === 1;
      return { delivered: [], ...(this.ended ? { ended: true } : {}) };
    }
    if (!eq(hdr, this.hdr) || j !== this.j) return this.fail("invalid_message");
    if (!eq(c, this.c) || !doVerify(this.alg, sig, unsigned, this.rec!.public_key, NS_CTX)) return this.fail("bad_signature");
    // The key must still be good when a checkpoint releases frames, so revocation or expiry ends an open stream.
    if (this.now() - this.startedAt > STREAM_MAX_LIFETIME_MS) return this.fail("stale");
    const rec = await resolveKey(this.opts.resolver, this.keyId);
    if (rec === "unavailable") return this.fail("unavailable");
    if (!rec || rec.key_id !== this.keyId) return this.fail("key_unknown");
    if (rec.algorithm !== this.alg || !eq(rec.public_key, this.rec!.public_key)) return this.fail("key_mismatch");
    const ks = judgeKey(rec, { mode: "live" } as never, this.now);
    if ("reason" in ks) return this.fail(ks.reason);
    const delivered = this.pending.map((p) => p.msg);
    this.pending = [];
    this.ended = (flags & 1) === 1;
    return { delivered, ...(this.ended ? { ended: true } : {}) };
  }
}

// ─── Stamping one message (hosted stamps) ───────────────────────────────────
// A batch message (0x14) is already a self-contained wire. A stream frame (0x15 0x02) is not: its
// signature is a later checkpoint over a hash chain. A "stream stamp wire" (0x15 0x04) makes one
// frame stand alone: [NS 0x04][checkpoint record][u32 j][32 bytes c(j-1)][u32 len][P][32 bytes per later frame]
// where the later frames' hashes are sha256(P_i) for i = j+1 .. J and J is the checkpoint's index.
// The verifier rebuilds the chain from c(j-1) up to the checkpoint's chain value, so any change to
// the frame, its index, its order or the later hashes breaks the signature check.

export const NS_STAMP = 0x04;
const CP_FIXED = 128;

/** The signed body P of one batch message (spec 8.6), or null when the header does not parse. Does not verify. */
export function batchMessageBody(wire: Uint8Array): Uint8Array | null {
  const alg = BYTE_ALG[wire[1]];
  if (wire[0] !== NB || wire.length < HDR || !alg) return null;
  const start = HDR + 32 * wire[2] + sigSize(alg);
  return wire.length < start + 3 ? null : cat(u8(NB), wire.slice(start));
}

export interface BatchWireFacts { signerKeyId: string; recipientKeyId: string }

/** Key IDs from the clear header of a batch message. Throws like the other wire readers. */
export function inspectBatchWire(wire: Uint8Array): BatchWireFacts {
  if (wire.length < HDR) throw new Error("truncated");
  if (BYTE_ALG[wire[1]] !== "ML-DSA-44") throw new Error("invalid_message");
  return { signerKeyId: bytesToHex(wire.slice(35, 67)), recipientKeyId: bytesToHex(wire.slice(67, 99)) };
}

/** Third-party signature check of one batch message: the proof leads to a root the key signed. Returns a reject code or null. */
export function batchWireSignatureFault(wire: Uint8Array, pk: Uint8Array): string | null {
  if (wire.length < HDR || wire[0] !== NB) return "invalid_message";
  if (BYTE_ALG[wire[1]] !== "ML-DSA-44") return "invalid_message";
  const k = wire[2], i = rd32(wire, 3), n = rd32(wire, 7);
  if (n === 0 || n > MAX_BATCH || i >= n || k !== proofLength(i, n)) return "invalid_message";
  if (wire.length < HDR + 32 * k + MLDSA44_SIG + 3) return "truncated";
  const signedAt = wire.slice(11, 19), batchId = wire.slice(19, 35), keyIdB = wire.slice(35, 67), to = wire.slice(67, 99);
  if (!eq(sha256(pk), keyIdB)) return "key_mismatch";
  const path: Uint8Array[] = [];
  for (let j = 0; j < k; j++) path.push(wire.slice(HDR + 32 * j, HDR + 32 * (j + 1)));
  const sig = wire.slice(HDR + 32 * k, HDR + 32 * k + MLDSA44_SIG);
  const P = cat(u8(NB), wire.slice(HDR + 32 * k + MLDSA44_SIG));
  const root = rootFromProof(i, n, leafHash(cat(to, P)), path);
  if (!root) return "invalid_message";
  const BH = cat(u8(NB), wire.slice(1, 2), keyIdB, batchId, wire.slice(7, 11), signedAt, root);
  if (!doVerify("ML-DSA-44", sig, BH, pk, NB_CTX)) return "bad_signature";
  const msg = decodeP(P);
  if (typeof msg === "string") return msg;
  return ACTION_TYPES.has(msg.type) ? "format_not_allowed" : null;
}

interface StampParts { cp: Uint8Array; j: number; J: number; prev: Uint8Array; P: Uint8Array; later: Uint8Array[]; keyIdB: Uint8Array; to: Uint8Array; streamId: Uint8Array; startedAt: number; c: Uint8Array }

function parseStreamStamp(wire: Uint8Array): StampParts {
  const bad = (m: string) => new Error(m);
  if (wire.length < 2 + CP_FIXED + MLDSA44_SIG + 4 + 32 + 4 || wire[0] !== NS || wire[1] !== NS_STAMP) throw bad("truncated");
  const cpLen = CP_FIXED + MLDSA44_SIG;
  const cp = wire.slice(2, 2 + cpLen);
  if (cp[0] !== NS || cp[1] !== 0x03 || BYTE_ALG[cp[3]] !== "ML-DSA-44" || (cp[2] & 0xfe) !== 0) throw bad("invalid_message");
  const J = rd32(cp, 92);
  let o = 2 + cpLen;
  const j = rd32(wire, o); o += 4;
  if (j < 1 || j > J || J - j > STREAM_MAX_PENDING) throw bad("invalid_message");
  const prev = wire.slice(o, o + 32); o += 32;
  const len = rd32(wire, o); o += 4;
  if (wire.length !== o + len + 32 * (J - j)) throw bad(wire.length < o + len + 32 * (J - j) ? "truncated" : "invalid_message");
  const P = wire.slice(o, o + len); o += len;
  const later: Uint8Array[] = [];
  for (let i = 0; i < J - j; i++) { later.push(wire.slice(o, o + 32)); o += 32; }
  return { cp, j, J, prev, P, later, keyIdB: cp.slice(4, 36), to: cp.slice(36, 68), streamId: cp.slice(68, 84), startedAt: rd64(cp, 84), c: cp.slice(96, 128) };
}

export function inspectStreamStamp(wire: Uint8Array): BatchWireFacts {
  const p = parseStreamStamp(wire);
  return { signerKeyId: bytesToHex(p.keyIdB), recipientKeyId: bytesToHex(p.to) };
}

/** Third-party check of one stream frame: the checkpoint is signed and the chain from the frame reaches it. */
export function streamStampSignatureFault(wire: Uint8Array, pk: Uint8Array): string | null {
  let p: StampParts;
  try { p = parseStreamStamp(wire); } catch (e) { return (e as Error).message; }
  if (!eq(sha256(pk), p.keyIdB)) return "key_mismatch";
  if (!doVerify("ML-DSA-44", p.cp.slice(CP_FIXED), p.cp.slice(0, CP_FIXED), pk, NS_CTX)) return "bad_signature";
  if (p.P[0] !== NS) return "invalid_message";
  let c = H(p.prev, u32(p.j), sha256(p.P));
  for (let i = 0; i < p.later.length; i++) c = H(c, u32(p.j + 1 + i), p.later[i]);
  if (!eq(c, p.c)) return "bad_signature";
  const msg = decodeP(p.P);
  if (typeof msg === "string") return msg;
  if (ACTION_TYPES.has(msg.type)) return "format_not_allowed";
  const ts = Date.parse(msg.timestamp);
  return Number.isFinite(ts) && ts >= p.startedAt - 30_000 ? null : "invalid_message";
}

/**
 * Turns a recorded stream (the records in the order they were sent) into one stamp wire per frame,
 * each under the first checkpoint that covers it. Throws on frames out of order or not covered by a checkpoint.
 */
export function streamStampWires(records: Uint8Array[]): Uint8Array[] {
  const frames: { j: number; P: Uint8Array }[] = [];
  const chain: Uint8Array[] = []; // chain[j] = c(j); chain[0] from the opening checkpoint
  const out: Uint8Array[] = [];
  let covered = 0, streamId: Uint8Array | null = null;
  for (const r of records) {
    if (r[0] !== NS) throw new Error("invalid_message");
    if (r[1] === 0x02) {
      const j = rd32(r, 18);
      if (!streamId || !eq(r.slice(2, 18), streamId) || j !== frames.length + 1) throw new Error("invalid_message");
      const len = rd32(r, 22);
      if (r.length !== 26 + len) throw new Error("invalid_message");
      const P = r.slice(26);
      frames.push({ j, P });
      chain[j] = H(chain[j - 1], u32(j), sha256(P));
    } else if (r[1] === 0x03) {
      const J = rd32(r, 92);
      if (!streamId) { if (J !== 0) throw new Error("invalid_message"); streamId = r.slice(68, 84); chain[0] = r.slice(96, 128); continue; }
      if (J !== frames.length || !eq(r.slice(96, 128), chain[J]) || !eq(r.slice(68, 84), streamId)) throw new Error("invalid_message");
      for (let j = covered + 1; j <= J; j++) {
        if (J - j > STREAM_MAX_PENDING) throw new Error("invalid_message");
        out.push(cat(u8(NS), u8(NS_STAMP), r, u32(j), chain[j - 1], u32(frames[j - 1].P.length), frames[j - 1].P, ...frames.slice(j, J).map((f) => sha256(f.P))));
      }
      covered = J;
    } else throw new Error("invalid_message");
  }
  if (covered !== frames.length) throw new Error("truncated");
  return out;
}
