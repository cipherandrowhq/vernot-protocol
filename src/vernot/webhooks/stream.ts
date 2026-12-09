/**
 * VERNOT signed streams (preview): a body sent in chunks (chunked HTTP, SSE, a long webhook
 * export) signed so the receiver detects a changed, dropped, reordered, spliced or cut-off
 * chunk, without the sender signing every chunk.
 *
 * Hash chain over the chunks, bound to one stream id and to the context the stream belongs to:
 *   h_0 = SHA-256("vernot-stream-v1" 0x00 || u16(len sid) || sid || u32(len binding) || binding)
 *   h_i = SHA-256(h_(i-1) || u64(i) || u32(len d_i) || d_i)            i = 1..n, big endian
 * A mark signs the chain so far:
 *   M = "vernot-stream-v1" || kind (0x01 checkpoint, 0x02 final) || u64(i) || h_i
 *   vn1 = ML-DSA-44(M, ctx "vernot-stream-v1"), optional v2a = Ed25519(M)
 * Checkpoints let a receiver act on a verified prefix of a long stream; the final mark says
 * the stream is complete at n chunks. No final mark means the stream was cut off.
 *
 * Bindings: for a webhook, streamBindingForWebhook(endpoint id, msg id, timestamp); for an API
 * response, streamBindingForRequest(the signed request), so the stream answers that request only.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { b64, concat, unb64, utf8 } from "./encoding";
import { keyValidAt, signRaw, verifyRaw, type SigningKey, type TrustedKey } from "./keys";
import { parseSignature, LABEL_PQ, type HttpMessage } from "./httpsig";

export const STREAM_CONTEXT = utf8("vernot-stream-v1");
export const STREAM_TOKEN_PQ = "vn1";
export const STREAM_TOKEN_ED25519 = "v2a";
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const SID_RE = /^[A-Za-z0-9_\-]{16,64}$/;
const KIND_CHECKPOINT = 1;
const KIND_FINAL = 2;

export interface StreamChunk { seq: number; data: Uint8Array }
/** Signs the chain through chunk seq. final: the stream ends at seq. */
export interface StreamMark { seq: number; final: boolean; signature: string }

const u16 = (n: number) => new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
function u64(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("invalid_message: sequence number");
  const hi = Math.floor(n / 2 ** 32);
  return concat(u32(hi), u32(n >>> 0));
}

export function streamInitialHash(sid: string, binding: Uint8Array): Uint8Array {
  if (!SID_RE.test(sid)) throw new Error("invalid_message: stream id must match [A-Za-z0-9_-]{16,64}");
  if (binding.length > 0xffffffff) throw new Error("invalid_message: binding too long");
  return sha256(concat(STREAM_CONTEXT, new Uint8Array([0]), u16(sid.length), utf8(sid), u32(binding.length), binding));
}

export function streamNextHash(prev: Uint8Array, seq: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_CHUNK_BYTES) throw new Error("invalid_message: chunk larger than 16 MiB");
  return sha256(concat(prev, u64(seq), u32(data.length), data));
}

const markMessage = (kind: number, seq: number, h: Uint8Array): Uint8Array =>
  concat(STREAM_CONTEXT, new Uint8Array([kind]), u64(seq), h);

/** Binding for a streamed webhook delivery: the same ids the webhook-* headers carry. */
export function streamBindingForWebhook(endpointId: string, msgId: string, timestamp: number): Uint8Array {
  return utf8(`webhook ${endpointId}.${msgId}.${timestamp}`);
}

/**
 * Binding for a streamed response to req: the request's vn signature when it was signed
 * (the stream then answers that request only), else its method and target URI.
 */
export function streamBindingForRequest(req: HttpMessage): Uint8Array {
  const h = req.headers;
  const field = typeof (h as Headers).get === "function"
    ? (h as Headers).get("signature")
    : Object.entries(h as Record<string, string>).find(([k]) => k.toLowerCase() === "signature")?.[1] ?? null;
  if (field) {
    const vn = parseSignature(field).get(LABEL_PQ);
    if (vn) return concat(utf8("request-signature "), vn);
  }
  return utf8(`request ${req.method.toUpperCase()} ${req.url}`);
}

export const newStreamId = (): string =>
  b64(crypto.getRandomValues(new Uint8Array(16))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export interface WebhookStreamSignerOptions {
  binding: Uint8Array;
  /** Default: a random 128-bit id. Send it to the receiver before the first chunk. */
  sid?: string;
  /** Emit a checkpoint mark after every N chunks (default 0: final mark only). */
  checkpointEvery?: number;
}

/** Signs one stream. Keys: one or more ml-dsa-44 keys, optional ed25519 keys for hybrid. */
export class WebhookStreamSigner {
  readonly sid: string;
  private h: Uint8Array;
  private seq = 0;
  private done = false;
  private readonly every: number;

  constructor(private readonly keys: SigningKey[], o: WebhookStreamSignerOptions) {
    if (!keys.some((k) => k.alg === "ml-dsa-44")) throw new Error("invalid_keys: at least one ml-dsa-44 key is required");
    this.sid = o.sid ?? newStreamId();
    this.h = streamInitialHash(this.sid, o.binding);
    this.every = o.checkpointEvery ?? 0;
    if (!Number.isSafeInteger(this.every) || this.every < 0) throw new Error("invalid_message: checkpointEvery");
  }

  /** Adds one chunk. Returns the chunk to send and, every checkpointEvery chunks, a mark to send after it. */
  push(data: Uint8Array | string): { chunk: StreamChunk; mark?: StreamMark } {
    if (this.done) throw new Error("invalid_message: stream already finished");
    const bytes = typeof data === "string" ? utf8(data) : data;
    this.seq += 1;
    this.h = streamNextHash(this.h, this.seq, bytes);
    const chunk = { seq: this.seq, data: bytes };
    return this.every > 0 && this.seq % this.every === 0 ? { chunk, mark: this.sign(KIND_CHECKPOINT) } : { chunk };
  }

  /** The final mark. Send it after the last chunk. */
  finish(): StreamMark {
    if (this.done) throw new Error("invalid_message: stream already finished");
    this.done = true;
    return this.sign(KIND_FINAL);
  }

  private sign(kind: number): StreamMark {
    const m = markMessage(kind, this.seq, this.h);
    const tokens = this.keys.map((k) => k.alg === "ml-dsa-44"
      ? `${STREAM_TOKEN_PQ},${b64(signRaw(k, m, STREAM_CONTEXT))}`
      : `${STREAM_TOKEN_ED25519},${b64(signRaw(k, m))}`);
    return { seq: this.seq, final: kind === KIND_FINAL, signature: tokens.join(" ") };
  }
}

/** Text form of a mark, for an SSE event or a trailer: "<seq> <checkpoint|final> <tokens>". */
export const encodeMark = (m: StreamMark): string => `${m.seq} ${m.final ? "final" : "checkpoint"} ${m.signature}`;

export function parseMark(s: string): StreamMark | null {
  const m = /^([0-9]{1,15}) (checkpoint|final) (\S+(?: \S+){0,15})$/.exec(s.trim());
  return m ? { seq: Number(m[1]), final: m[2] === "final", signature: m[3] } : null;
}

export interface WebhookStreamVerifierOptions {
  keys: TrustedKey[];
  binding: Uint8Array;
  sid: string;
  /** "pq" (default): a valid vn1 per mark. "hybrid": vn1 and v2a. */
  policy?: "pq" | "hybrid";
  /** Refuse to hold more than this many chunks past the last verified mark. Default 4096. */
  maxUnverifiedChunks?: number;
  /** Signing time used for key validity windows. Default now. */
  now?: () => number;
}

export type StreamFailure = "invalid_message" | "out_of_order" | "bad_signature" | "hybrid_required" | "after_final" | "too_far_ahead" | "truncated";

export type StreamState =
  | { ok: true; verifiedThrough: number; received: number; complete: boolean }
  | { ok: false; reason: StreamFailure; verifiedThrough: number };

/**
 * Checks one stream, in order. Release chunk data to the application only up to
 * verifiedThrough. Any failure is final: the stream is refused from then on.
 */
export class WebhookStreamVerifier {
  private h: Uint8Array;
  private seq = 0;
  private verified = 0;
  private complete = false;
  private failed: StreamFailure | null = null;

  constructor(private readonly o: WebhookStreamVerifierOptions) {
    this.h = streamInitialHash(o.sid, o.binding);
  }

  get state(): StreamState {
    return this.failed
      ? { ok: false, reason: this.failed, verifiedThrough: this.verified }
      : { ok: true, verifiedThrough: this.verified, received: this.seq, complete: this.complete };
  }

  private fail(reason: StreamFailure): StreamState { this.failed ??= reason; return this.state; }

  chunk(c: StreamChunk): StreamState {
    if (this.failed) return this.state;
    if (this.complete) return this.fail("after_final");
    if (!(c.data instanceof Uint8Array) || c.data.length > MAX_CHUNK_BYTES) return this.fail("invalid_message");
    if (c.seq !== this.seq + 1) return this.fail("out_of_order");
    if (this.seq - this.verified >= (this.o.maxUnverifiedChunks ?? 4096)) return this.fail("too_far_ahead");
    this.seq = c.seq;
    this.h = streamNextHash(this.h, this.seq, c.data);
    return this.state;
  }

  mark(m: StreamMark): StreamState {
    if (this.failed) return this.state;
    if (this.complete) return this.fail("after_final");
    if (m.seq !== this.seq) return this.fail("out_of_order");
    const msg = markMessage(m.final ? KIND_FINAL : KIND_CHECKPOINT, m.seq, this.h);
    const tokens = m.signature.trim().split(/\s+/);
    if (tokens.length > 16) return this.fail("invalid_message");
    const at = (this.o.now ?? Date.now)();
    let pq = false;
    let ed = false;
    for (const t of tokens) {
      const i = t.indexOf(",");
      const kind = t.slice(0, i);
      const sig = unb64(t.slice(i + 1));
      if (i < 0 || !sig) continue;
      for (const k of this.o.keys) {
        if (!keyValidAt(k, at)) continue;
        if (kind === STREAM_TOKEN_PQ && k.alg === "ml-dsa-44" && verifyRaw(k, sig, msg, STREAM_CONTEXT)) pq = true;
        if (kind === STREAM_TOKEN_ED25519 && k.alg === "ed25519" && verifyRaw(k, sig, msg)) ed = true;
      }
    }
    if (!pq) return this.fail("bad_signature");
    if ((this.o.policy ?? "pq") === "hybrid" && !ed) return this.fail("hybrid_required");
    this.verified = this.seq;
    if (m.final) this.complete = true;
    return this.state;
  }

  /** Call when the transport ends. A stream without a verified final mark was cut off. */
  end(): StreamState {
    if (this.failed) return this.state;
    return this.complete ? this.state : this.fail("truncated");
  }
}
