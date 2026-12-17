/**
 * VERNOT-NQ Native Compression + ML-DSA Post-Quantum Signature
 * Patent Pending — Cipher & Row, March 2026
 *
 * Wire format (version 0x0F):
 *   [0..]   VERNOT-N payload (version byte changed to 0x0F, no SHA-256 sig)
 *   [+32]   key_id (SHA-256 of sender public key)
 *   [+2420] ML-DSA-44 signature over the N payload
 *
 * Overhead: +2452B vs VERNOT-N (32B key_id + 2420B PQ signature)
 * Sweet spot: Government, defense, high-value deals requiring quantum resistance
 *
 * ML-DSA-44 (FIPS 204) uses hedged/randomized signing for side-channel resistance.
 * Same key+msg → different signatures, all verify correctly.
 */

import { SIG_LEVELS, type HigherSig } from "./mlDsaLevels";
import { VernotJ } from "./core";
import { assertSignable } from "./signable";
import { encodeVernotNBody, decodeVernotN } from "./encoderN";
import { VERSION, concatBufs, bytesToHex, hexToBytes } from "./codebook";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { hashMlDsa44Sha256 as mlDsaPrehash } from "./hashMlDsa";
import { compositeSign, compositeVerify, COMPOSITE_SIG_SIZE } from "./composite";
import type { ReplayGuard, ReplayVerdict } from "./replayGuard";
import { signWith, signPrehashWith, type MlDsa44KeySigner } from "./kms/mlDsaSigner";

// ─── ML-DSA-44 Constants ────────────────────────────────────────────────────

export const ML_DSA44_SIG_SIZE = 2420;
export const ML_DSA44_PK_SIZE = 1312;
export const ML_DSA44_SK_SIZE = 2560;
export const KEY_ID_SIZE = 32;

/** SHA-256 using Web Crypto (native to CF Workers) */
async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

// ─── VERNOT-NQ Encoder ─────────────────────────────────────────────────────

/** @deprecated NQ version 1: no recipient, empty signing context. New code uses encodeVernotNQ2. */
export async function encodeVernotNQ(
  msg: VernotJ,
  secretKey: Uint8Array,
  publicKey: Uint8Array
): Promise<Uint8Array> {
  assertSignable(msg);
  // Encode to VERNOT-N first
  // VERNOT-N without its trailing digest (the signature covers integrity)
  const nPayload = encodeVernotNBody(msg);

  // Change version byte to NQ
  nPayload[0] = VERSION.NQ;

  // Sign the N payload with ML-DSA-44
  const signature = ml_dsa44.sign(nPayload, secretKey);

  // key_id = SHA-256(publicKey)
  const keyId = await sha256(publicKey);

  // Wire: [N payload (no SHA sig)][key_id 32B][ML-DSA sig 2420B]
  return concatBufs([nPayload, keyId, new Uint8Array(signature)]);
}

// ─── VERNOT-NQ Decoder ─────────────────────────────────────────────────────

export async function decodeVernotNQ(
  buf: Uint8Array,
  publicKey: Uint8Array,
  opts: { replayGuard?: ReplayGuard } = {}
): Promise<{ msg: VernotJ; verified: boolean; keyId: string; replay?: ReplayVerdict; rejectReason?: string; freshness?: "checked" | "unchecked" }> {
  if (buf[0] !== VERSION.NQ) {
    throw new Error(`Not VERNOT-NQ: version byte 0x${buf[0].toString(16)}`);
  }

  // The signature is the last 2420 bytes, key_id is 32 bytes before that
  const sigStart = buf.length - ML_DSA44_SIG_SIZE;
  const keyIdStart = sigStart - KEY_ID_SIZE;

  if (keyIdStart < 4) {
    throw new Error("VERNOT-NQ: buffer too short for key_id + signature");
  }

  const nPayload = buf.slice(0, keyIdStart);
  const keyId = bytesToHex(buf.slice(keyIdStart, sigStart));
  const signature = buf.slice(sigStart);
  const reject = (reason: string, replay?: ReplayVerdict) => ({
    msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" } as VernotJ,
    verified: false, keyId, rejectReason: reason, ...(replay ? { replay } : {}),
  });

  // Order: key_id, signature, then decode and replay. Nothing is decoded from unverified bytes.
  if (bytesToHex(await sha256(publicKey)) !== keyId) return reject("key_mismatch");
  let sigOk = false;
  try {
    sigOk = ml_dsa44.verify(signature, nPayload, publicKey);
  } catch {
    sigOk = false;
  }
  if (!sigOk) return reject("bad_signature");

  // Decode the N payload — restore version byte and add dummy SHA sig
  const nBuf = new Uint8Array(nPayload.length + 32);
  nBuf.set(nPayload);
  nBuf[0] = VERSION.N; // restore N version byte
  // Spec 4: a signed encoding carries no digest, so the decoded signature field is empty.
  const decoded = { ...decodeVernotN(nBuf), signature: "" };

  // The signed N payload carries id + timestamp, so the guard can use them directly.
  let replay: ReplayVerdict | undefined;
  if (opts.replayGuard) {
    replay = await opts.replayGuard.check(keyId, decoded.id, Date.parse(decoded.timestamp), "nq");
    if (!replay.ok) return reject(replay.reason, replay);
  }

  return { msg: decoded, verified: true, keyId, freshness: replay ? "checked" : "unchecked", ...(replay ? { replay } : {}) };
}

// ─── VERNOT-NQ version 2 (0x11) ───────────────────────────────────────────
//
// wire = P || to (32) || key_id (32) || sig (2420)
// P    = N body without its digest, P[0] = 0x11
// sig  = ML-DSA-44.Sign(sk, P || to || key_id, ctx = "vernot-nq-v2")

export const NQ2_SIG_CONTEXT = new TextEncoder().encode("vernot-nq-v2");
/** `to` value meaning "any recipient"; verifiers refuse it unless they opt in. */
export const NQ2_BROADCAST = "0".repeat(64);
const HEX64 = /^[0-9a-f]{64}$/;

/** NQ v3 (spec 8.4): NQ v2 layout, version 0x12, HashML-DSA-44 with SHA-256 pre-hash. */
export const NQ3_SIG_CONTEXT = new TextEncoder().encode("vernot-nq-v3");
/** NQ v4: NQ v2 layout, version 0x13, composite ML-DSA-44 + Ed25519 (RFC 10073), 2,484-byte signature. */
export const NQ4_SIG_CONTEXT = new TextEncoder().encode("vernot-nq-v4");
export const NQ4_SIG_SIZE = COMPOSITE_SIG_SIZE;
const compositeSigner = {
  sign: (m: Uint8Array, sk: Uint8Array, o?: { context?: Uint8Array }) => compositeSign(m, sk, o?.context),
  verify: (sig: Uint8Array, m: Uint8Array, pk: Uint8Array, o?: { context?: Uint8Array }) => compositeVerify(sig, m, pk, o?.context),
};
const NQ_MODES: Record<number, { ctx: Uint8Array; signer: { sign: (m: Uint8Array, sk: Uint8Array, o?: { context?: Uint8Array }) => Uint8Array; verify: (sig: Uint8Array, m: Uint8Array, pk: Uint8Array, o?: { context?: Uint8Array }) => boolean }; sigSize: number }> = {
  [VERSION.NQ2]: { ctx: NQ2_SIG_CONTEXT, signer: ml_dsa44 as unknown as typeof compositeSigner, sigSize: ML_DSA44_SIG_SIZE },
  [VERSION.NQ3]: { ctx: NQ3_SIG_CONTEXT, signer: mlDsaPrehash as unknown as typeof compositeSigner, sigSize: ML_DSA44_SIG_SIZE },
  [VERSION.NQ4]: { ctx: NQ4_SIG_CONTEXT, signer: compositeSigner, sigSize: NQ4_SIG_SIZE },
  // Spec 8.8: optional higher ML-DSA levels, same layout as v2.
  ...Object.fromEntries(Object.values(SIG_LEVELS).map((l) => [l.version, { ctx: l.ctx, signer: l.noble as unknown as typeof compositeSigner, sigSize: l.sigSize }])),
};

/** Signature size for an NQ version byte with a recipient (v2, v3, v4). */
export const nqSigSize = (version: number): number => NQ_MODES[version]?.sigSize ?? ML_DSA44_SIG_SIZE;

async function recipientBoundInput(version: number, msg: VernotJ, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  assertSignable(msg);
  if (!HEX64.test(to)) throw new Error("invalid_message: to must be a recipient key_id (64 lowercase hex)");
  const p = encodeVernotNBody(msg);
  p[0] = version;
  return concatBufs([p, hexToBytes(to), await sha256(publicKey)]);
}

async function encodeRecipientBound(version: number, msg: VernotJ, secretKey: Uint8Array, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  const mode = NQ_MODES[version];
  const signed = await recipientBoundInput(version, msg, publicKey, to);
  const signature = mode.signer.sign(signed, secretKey, { context: mode.ctx });
  return concatBufs([signed, new Uint8Array(signature)]);
}

/** NQ2 signed by a key that may be remote (KMS/HSM). Same wire as encodeVernotNQ2. */
export async function encodeVernotNQ2With(msg: VernotJ, signer: MlDsa44KeySigner, to: string): Promise<Uint8Array> {
  const signed = await recipientBoundInput(VERSION.NQ2, msg, signer.publicKey, to);
  return concatBufs([signed, await signWith(signer, signed, NQ2_SIG_CONTEXT)]);
}

/** NQ3 (HashML-DSA, spec 8.4) signed by a key that may be remote. Same wire as encodeVernotNQ3. */
export async function encodeVernotNQ3With(msg: VernotJ, signer: MlDsa44KeySigner, to: string): Promise<Uint8Array> {
  const signed = await recipientBoundInput(VERSION.NQ3, msg, signer.publicKey, to);
  return concatBufs([signed, await signPrehashWith(signer, signed, NQ3_SIG_CONTEXT)]);
}

export function encodeVernotNQ2(msg: VernotJ, secretKey: Uint8Array, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  return encodeRecipientBound(VERSION.NQ2, msg, secretKey, publicKey, to);
}

/** Hybrid form (spec 8.5): composite ML-DSA-44 + Ed25519. secretKey and publicKey are composite keys. */
export function encodeVernotNQ4(msg: VernotJ, secretKey: Uint8Array, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  return encodeRecipientBound(VERSION.NQ4, msg, secretKey, publicKey, to);
}

export function decodeVernotNQ4(buf: Uint8Array, publicKey: Uint8Array, opts: NQ2DecodeOptions): Promise<NQ2Result> {
  return decodeRecipientBound(VERSION.NQ4, buf, publicKey, opts);
}

/** Optional pre-hash form for large messages (spec 8.4). The recipient must accept NQ3. */
export function encodeVernotNQ3(msg: VernotJ, secretKey: Uint8Array, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  return encodeRecipientBound(VERSION.NQ3, msg, secretKey, publicKey, to);
}

/** NQ v5 (ML-DSA-65), v6 (ML-DSA-87) or v7 (SLH-DSA-SHAKE-128f), spec 8.8 and 8.9. Same layout as v2. */
export function encodeVernotNQLevel(alg: HigherSig, msg: VernotJ, secretKey: Uint8Array, publicKey: Uint8Array, to: string): Promise<Uint8Array> {
  return encodeRecipientBound(SIG_LEVELS[alg].version, msg, secretKey, publicKey, to);
}

export function decodeVernotNQLevel(alg: HigherSig, buf: Uint8Array, publicKey: Uint8Array, opts: NQ2DecodeOptions): Promise<NQ2Result> {
  return decodeRecipientBound(SIG_LEVELS[alg].version, buf, publicKey, opts);
}

export interface NQ2DecodeOptions {
  /** The verifier's own key IDs; `to` must be one of them. */
  recipientKeyIds: string[];
  /** Accept `to` = NQ2_BROADCAST. Off by default. */
  acceptBroadcast?: boolean;
  replayGuard?: ReplayGuard;
}

type NQ2Result = { msg: VernotJ; verified: boolean; keyId: string; to: string; replay?: ReplayVerdict; rejectReason?: string; freshness?: "checked" | "unchecked" };

export function decodeVernotNQ2(buf: Uint8Array, publicKey: Uint8Array, opts: NQ2DecodeOptions): Promise<NQ2Result> {
  return decodeRecipientBound(VERSION.NQ2, buf, publicKey, opts);
}

/** NQ v3 (spec 8.4). Verifies only in pre-hash mode; never falls back to pure ML-DSA. */
export function decodeVernotNQ3(buf: Uint8Array, publicKey: Uint8Array, opts: NQ2DecodeOptions): Promise<NQ2Result> {
  return decodeRecipientBound(VERSION.NQ3, buf, publicKey, opts);
}

async function decodeRecipientBound(version: number, buf: Uint8Array, publicKey: Uint8Array, opts: NQ2DecodeOptions): Promise<NQ2Result> {
  if (buf[0] !== version) throw new Error(`unknown_version: 0x${(buf[0] ?? 0).toString(16)}`);
  const mode = NQ_MODES[version];
  const sigStart = buf.length - mode.sigSize;
  const keyIdStart = sigStart - KEY_ID_SIZE;
  const toStart = keyIdStart - KEY_ID_SIZE;
  if (toStart < 4) throw new Error("truncated: buffer too short for VERNOT-NQ v2/v3");

  const signed = buf.slice(0, sigStart);
  const nPayload = buf.slice(0, toStart);
  const to = bytesToHex(buf.slice(toStart, keyIdStart));
  const keyId = bytesToHex(buf.slice(keyIdStart, sigStart));
  const signature = buf.slice(sigStart);
  const reject = (reason: string, replay?: ReplayVerdict) => ({
    msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" } as VernotJ,
    verified: false, keyId, to: "", rejectReason: reason, ...(replay ? { replay } : {}),
  });

  // Order: key_id, signature, recipient, decode, replay.
  if (bytesToHex(await sha256(publicKey)) !== keyId) return reject("key_mismatch");
  let sigOk = false;
  try {
    sigOk = mode.signer.verify(signature, signed, publicKey, { context: mode.ctx });
  } catch {
    sigOk = false;
  }
  if (!sigOk) return reject("bad_signature");
  const forUs = opts.recipientKeyIds.includes(to) || (to === NQ2_BROADCAST && opts.acceptBroadcast === true);
  if (!forUs) return reject("recipient_mismatch");

  const nBuf = new Uint8Array(nPayload.length + 32);
  nBuf.set(nPayload);
  nBuf[0] = VERSION.N;
  let decoded: VernotJ;
  try {
    decoded = { ...decodeVernotN(nBuf), signature: "" };
    assertSignable(decoded);
  } catch (e) {
    const code = /^(truncated|invalid_message|unknown_type|unknown_metadata_key|unknown_metadata_value)/.exec((e as Error).message)?.[1];
    return reject(code ?? "invalid_message");
  }

  let replay: ReplayVerdict | undefined;
  if (opts.replayGuard) {
    replay = await opts.replayGuard.check(keyId, decoded.id, Date.parse(decoded.timestamp), "nq");
    if (!replay.ok) return reject(replay.reason, replay);
  }
  return { msg: decoded, verified: true, keyId, to, freshness: replay ? "checked" : "unchecked", ...(replay ? { replay } : {}) };
}

// ─── Key Generation Helper ─────────────────────────────────────────────────

export async function generateMLDSA44KeyPair(): Promise<{
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  keyId: string;
}> {
  const keys = ml_dsa44.keygen();
  const hash = await sha256(keys.publicKey);
  return {
    publicKey: keys.publicKey,
    secretKey: keys.secretKey,
    keyId: bytesToHex(hash),
  };
}

// ─── Compute key_id from public key ────────────────────────────────────────

export async function computeKeyId(publicKey: Uint8Array): Promise<string> {
  const hash = await sha256(publicKey);
  return bytesToHex(hash);
}
