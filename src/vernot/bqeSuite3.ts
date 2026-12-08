/**
 * VERNOT-BQE suite 0x03 (spec 9.5).
 *
 * header (126) = 0x08 | type | conf u16 | 0x03 | flags | sender key_id 32 |
 *                recipient key_id 32 | message nonce 16 | sent_at u64 | key commitment 32
 * A    = header || X-Wing ct (1120)
 * k    = HKDF-SHA256(ikm = ss, salt = empty, info = "vernot-bqe-v3" 0x03 sender_kid recipient_kid nonce)
 * kc   = SHA256("vernot-bqe-v3-commit" 0x00 || k)
 * P    = u32(len T) || T || zero padding to a multiple of 256
 * U    = A || AES nonce 12 || u32(E) || C || tag ;  sig = ML-DSA-44(U, ctx "vernot-bqe-v3")
 * wire = U || u16(2420) || sig || [sender pk]
 *
 * Suite 0x04 (spec 9.7) is the same with labels "vernot-bqe-v4" and HashML-DSA-44
 * (SHA-256 pre-hash) for the signature.
 * Suite 0x05 (spec 9.8) is the same with labels "vernot-bqe-v5" and the composite
 * ML-DSA-44 + Ed25519 signature of RFC 10073: S = 2484, carried key 1344 bytes.
 */
import type { VernotJ } from "./core";
import { TYPE_MAP, VERSION, concatBufs, bytesToHex } from "./codebook";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { hashMlDsa44Sha256 as mlDsaPrehash, type MlDsaSigner as Signer } from "./hashMlDsa";
import type { ReplayGuard, ReplayVerdict } from "./replayGuard";
import { xwingKeyId, xwingDecapsulate } from "./xwingKeys";
import { compositeSign, compositeVerify, COMPOSITE_SIG_SIZE, COMPOSITE_PK_SIZE } from "./composite";

export const SUITE3 = 0x03;
export const SUITE4 = 0x04;
export const SUITE5 = 0x05;
const te = new TextEncoder();

/** Per-suite labels and signature mode. Suite 0x04 signs with HashML-DSA-44 (SHA-256). */
interface Profile { suite: number; ctx: Uint8Array; commit: Uint8Array; signer: Signer; sig: number; pk: number }
const compositeSigner = {
  sign: (m: Uint8Array, sk: Uint8Array, o?: { context?: Uint8Array }) => compositeSign(m, sk, o?.context),
  verify: (sig: Uint8Array, m: Uint8Array, pk: Uint8Array, o?: { context?: Uint8Array }) => compositeVerify(sig, m, pk, o?.context),
} as unknown as Signer;
const PROFILES: Record<number, Profile> = {
  [SUITE3]: { suite: SUITE3, ctx: te.encode("vernot-bqe-v3"), commit: concatBufs([te.encode("vernot-bqe-v3-commit"), new Uint8Array([0])]), signer: ml_dsa44, sig: 2420, pk: 1312 },
  [SUITE4]: { suite: SUITE4, ctx: te.encode("vernot-bqe-v4"), commit: concatBufs([te.encode("vernot-bqe-v4-commit"), new Uint8Array([0])]), signer: mlDsaPrehash, sig: 2420, pk: 1312 },
  [SUITE5]: { suite: SUITE5, ctx: te.encode("vernot-bqe-v5"), commit: concatBufs([te.encode("vernot-bqe-v5-commit"), new Uint8Array([0])]), signer: compositeSigner, sig: COMPOSITE_SIG_SIZE, pk: COMPOSITE_PK_SIZE },
};
function profileOf(suite: number): Profile {
  const pr = PROFILES[suite];
  if (!pr) throw new Error(`unknown_suite: 0x${suite.toString(16)}`);
  return pr;
}
const HEADER = 126;
const XWING_CT = 1120;
const A_LEN = HEADER + XWING_CT; // 1246
const AES_NONCE = 12;
const TAG = 16;
const BUCKET = 256;
const MAX_E = 1_048_576;

export interface Suite3Result {
  msg: VernotJ;
  verified: boolean;
  decrypted: boolean;
  keyId: string;
  suite: number;
  hybrid: boolean;
  messageId?: string;
  sentAtMs?: number;
  replay?: ReplayVerdict;
  rejectReason?: string;
  /** Per-message AES key. Revealing it (with the wire) proves the plaintext to a third party. */
  disclosureKey?: Uint8Array;
  /**
   * "checked" only when a replay guard ran. Without one the result proves who
   * signed, not that the message is fresh: use verifyVernot to act on it.
   */
  freshness?: "checked" | "unchecked";
}

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", b));
}

async function hkdf(ss: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", ss, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info }, base, 256);
  return new Uint8Array(bits);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export async function encodeSuite3(
  msg: VernotJ, senderSk: Uint8Array, senderPk: Uint8Array, recipientPk: Uint8Array, nowMs = Date.now(), suite: number = SUITE3
): Promise<Uint8Array> {
  const pr = profileOf(suite);
  const typeByte = TYPE_MAP[msg.type];
  if (typeByte === undefined) throw new Error(`unknown_type: "${msg.type}"`);
  const conf = msg.confidence === null || msg.confidence === undefined ? 0xffff : Math.round(msg.confidence * 10000);
  const senderKid = await sha256(senderPk);
  const recipientKid = await sha256(recipientPk);
  const nonce16 = crypto.getRandomValues(new Uint8Array(16));

  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(recipientPk);
  const info = concatBufs([pr.ctx, new Uint8Array([pr.suite]), senderKid, recipientKid, nonce16]);
  const k = await hkdf(new Uint8Array(sharedSecret), info);
  const kc = await sha256(concatBufs([pr.commit, k]));

  const header = new Uint8Array(HEADER);
  const hv = new DataView(header.buffer);
  header[0] = VERSION.BQE;
  header[1] = typeByte;
  hv.setUint16(2, conf, false);
  header[4] = pr.suite;
  header[5] = 0x01;
  header.set(senderKid, 6);
  header.set(recipientKid, 38);
  header.set(nonce16, 70);
  hv.setBigUint64(86, BigInt(Math.floor(nowMs)), false);
  header.set(kc, 94);
  const A = concatBufs([header, new Uint8Array(cipherText)]);

  const t = te.encode(JSON.stringify({ id: msg.id, content: msg.content, metadata: msg.metadata, timestamp: msg.timestamp }));
  const padded = Math.ceil((4 + t.length) / BUCKET) * BUCKET;
  if (padded > MAX_E) throw new Error("invalid_message: message too large for BQE");
  const P = new Uint8Array(padded);
  new DataView(P.buffer).setUint32(0, t.length, false);
  P.set(t, 4);

  const aesNonce = crypto.getRandomValues(new Uint8Array(AES_NONCE));
  const key = await crypto.subtle.importKey("raw", k, { name: "AES-GCM" }, false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: aesNonce, tagLength: 128, additionalData: A }, key, P));
  const eLen = new Uint8Array(4);
  new DataView(eLen.buffer).setUint32(0, ct.length - TAG, false);
  const U = concatBufs([A, aesNonce, eLen, ct]);
  const sig = pr.signer.sign(U, senderSk, { context: pr.ctx });
  if (sig.length !== pr.sig || senderPk.length !== pr.pk) throw new Error("invalid_message: sender key does not fit the suite");
  const sLen = new Uint8Array([pr.sig >> 8, pr.sig & 0xff]);
  return concatBufs([U, sLen, new Uint8Array(sig), senderPk]);
}

interface Parsed {
  keyId: string; recipientKid: Uint8Array; nonce16: Uint8Array; sentAtMs: number; messageId: string;
  kc: Uint8Array; ct: Uint8Array; A: Uint8Array; aesNonce: Uint8Array; sealed: Uint8Array; U: Uint8Array; sig: Uint8Array;
  /** Sender public key carried after the signature (flags bit 0), or null. */
  carriedPk: Uint8Array | null;
}

/** Exact framing; throws invalid_message / truncated. */
function parse(buf: Uint8Array): Parsed {
  const pr = profileOf(buf[4]);
  const SIG = pr.sig;
  const SENDER_PK = pr.pk;
  // Spec 13 step 4.1: the flags first, then the lengths.
  if (buf.length < 6) throw new Error("truncated: buffer too short for suite 0x03");
  if (buf[5] & 0xfe) throw new Error("invalid_message: reserved flag bits set");
  if (buf.length < A_LEN + AES_NONCE + 4 + TAG + 2) throw new Error("truncated: buffer too short for suite 0x03");
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const E = v.getUint32(A_LEN + AES_NONCE, false);
  if (E < BUCKET || E > MAX_E || E % BUCKET !== 0) throw new Error("invalid_message: bad ciphertext length");
  const uEnd = A_LEN + AES_NONCE + 4 + E + TAG;
  if (buf.length < uEnd + 2) throw new Error("truncated");
  const S = v.getUint16(uEnd, false);
  if (S !== SIG) throw new Error(`invalid_message: signature length ${S}, expected ${SIG}`);
  const expected = uEnd + 2 + SIG + (buf[5] & 1 ? SENDER_PK : 0);
  if (buf.length < expected) throw new Error(`truncated: wire length ${buf.length}, expected ${expected}`);
  if (buf.length > expected) throw new Error(`invalid_message: wire length ${buf.length}, expected ${expected}`);
  return {
    keyId: bytesToHex(buf.slice(6, 38)),
    recipientKid: buf.slice(38, 70),
    nonce16: buf.slice(70, 86),
    messageId: bytesToHex(buf.slice(70, 86)),
    sentAtMs: Number(v.getBigUint64(86, false)),
    kc: buf.slice(94, 126),
    ct: buf.slice(HEADER, A_LEN),
    A: buf.slice(0, A_LEN),
    aesNonce: buf.slice(A_LEN, A_LEN + AES_NONCE),
    sealed: buf.slice(A_LEN + AES_NONCE + 4, uEnd),
    U: buf.slice(0, uEnd),
    sig: buf.slice(uEnd + 2, uEnd + 2 + SIG),
    carriedPk: buf[5] & 1 ? buf.slice(uEnd + 2 + SIG) : null,
  };
}

/** Spec 13 step 4.1: full suite 0x03 / 0x04 / 0x05 framing, before any key lookup. Throws invalid_message / truncated. */
export function frameSuite3(buf: Uint8Array): { carriedPk: Uint8Array | null } {
  return { carriedPk: parse(buf).carriedPk };
}

async function open(p: Parsed, k: Uint8Array, pr: Profile): Promise<Uint8Array | null> {
  if (!equal(await sha256(concatBufs([pr.commit, k])), p.kc)) return null;
  try {
    const key = await crypto.subtle.importKey("raw", k, { name: "AES-GCM" }, false, ["decrypt"]);
    const P = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: p.aesNonce, tagLength: 128, additionalData: p.A }, key, p.sealed));
    const len = new DataView(P.buffer).getUint32(0, false);
    if (len > P.length - 4) return null;
    for (let i = 4 + len; i < P.length; i++) if (P[i] !== 0) return null;
    return P.slice(4, 4 + len);
  } catch {
    return null;
  }
}

export interface Suite3Hooks {
  headerFault(typeByte: number, confRaw: number): string | null;
  rebuild(plaintext: Uint8Array, type: string, confidence: number | null): VernotJ | "invalid_message";
  typeName(typeByte: number): string;
}

/** Spec 9.5: the inner timestamp lies in [sent_at - 24 h, sent_at + 30 s]. */
export const INNER_TS_MAX_AGE_MS = 24 * 3600_000;
export const INNER_TS_MAX_SKEW_MS = 30_000;
export function innerTimestampOk(timestamp: string, sentAtMs: number): boolean {
  const t = Date.parse(timestamp);
  return Number.isFinite(t) && t <= sentAtMs + INNER_TS_MAX_SKEW_MS && t >= sentAtMs - INNER_TS_MAX_AGE_MS;
}

const empty = (): VernotJ => ({ id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" });

export async function decodeSuite3(
  buf: Uint8Array, senderPk: Uint8Array, recipientSk: Uint8Array, replayGuard: ReplayGuard | undefined, hooks: Suite3Hooks
): Promise<Suite3Result> {
  const pr = profileOf(buf[4]);
  const p = parse(buf);
  const base = { keyId: p.keyId, suite: pr.suite, hybrid: true, messageId: p.messageId, sentAtMs: p.sentAtMs };
  const reject = (reason: string, replay?: ReplayVerdict): Suite3Result =>
    ({ msg: empty(), verified: false, decrypted: false, ...base, rejectReason: reason, ...(replay ? { replay } : {}) });

  // Order: key_id, signature, header, recipient, replay, then decapsulate and decrypt.
  if (bytesToHex(await sha256(senderPk)) !== p.keyId) return reject("key_mismatch");
  // The carried key is outside the signature: it must equal the resolved key, so one message has one wire.
  if (p.carriedPk && !equal(p.carriedPk, senderPk)) return reject("key_mismatch");
  let ok = false;
  try { ok = pr.signer.verify(p.sig, p.U, senderPk, { context: pr.ctx }); } catch { ok = false; }
  if (!ok) return reject("bad_signature");
  const confRaw = (buf[2] << 8) | buf[3];
  const fault = hooks.headerFault(buf[1], confRaw);
  if (fault) return reject(fault);
  const myKid = await xwingKeyId(recipientSk);
  if (!equal(myKid, p.recipientKid)) return reject("recipient_mismatch");

  let replay: ReplayVerdict | undefined;
  if (replayGuard) {
    replay = await replayGuard.check(p.keyId, p.messageId, p.sentAtMs, "bqe");
    if (!replay.ok) return reject(replay.reason, replay);
  }

  let k: Uint8Array;
  try {
    const ss = xwingDecapsulate(p.ct, recipientSk);
    k = await hkdf(new Uint8Array(ss), concatBufs([pr.ctx, new Uint8Array([pr.suite]), buf.slice(6, 38), p.recipientKid, p.nonce16]));
  } catch {
    return reject("decrypt_failed", replay);
  }
  const t = await open(p, k, pr);
  if (!t) return reject("decrypt_failed", replay);
  const confidence = confRaw === 0xffff ? null : confRaw / 10000;
  const msg = hooks.rebuild(t, hooks.typeName(buf[1]), confidence);
  if (msg === "invalid_message" || !innerTimestampOk(msg.timestamp, p.sentAtMs)) return reject("invalid_message", replay);
  return { msg, verified: true, decrypted: true, ...base, disclosureKey: k, freshness: replay ? "checked" : "unchecked", ...(replay ? { replay } : {}) };
}

/** Third-party check of a disclosed message key: signature, key commitment, then decrypt. */
export async function verifySuite3Disclosure(
  buf: Uint8Array, senderPk: Uint8Array, k: Uint8Array, hooks: Suite3Hooks
): Promise<{ verified: boolean; msg: VernotJ; rejectReason?: string }> {
  const fail = (r: string) => ({ verified: false, msg: empty(), rejectReason: r });
  // HKDF always yields 32 bytes; a shorter key (AES-128/192) was never derived from the KEM.
  if (!(k instanceof Uint8Array) || k.length !== 32) return fail("invalid_message");
  let p: Parsed;
  let pr: Profile;
  try { pr = profileOf(buf[4]); p = parse(buf); } catch { return fail("invalid_message"); }
  if (bytesToHex(await sha256(senderPk)) !== p.keyId) return fail("key_mismatch");
  if (p.carriedPk && !equal(p.carriedPk, senderPk)) return fail("key_mismatch");
  let ok = false;
  try { ok = pr.signer.verify(p.sig, p.U, senderPk, { context: pr.ctx }); } catch { ok = false; }
  if (!ok) return fail("bad_signature");
  const confRaw = (buf[2] << 8) | buf[3];
  const fault = hooks.headerFault(buf[1], confRaw);
  if (fault) return fail(fault);
  const t = await open(p, k, pr);
  if (!t) return fail("decrypt_failed");
  const msg = hooks.rebuild(t, hooks.typeName(buf[1]), confRaw === 0xffff ? null : confRaw / 10000);
  return msg === "invalid_message" || !innerTimestampOk(msg.timestamp, p.sentAtMs) ? fail("invalid_message") : { verified: true, msg };
}

/**
 * Third-party check of a suite 0x03 or 0x04 wire without decrypting it: framing, key_id
 * and the signature over U (spec 9.6). Used by an attestation service, which is
 * not the recipient. It proves who sent these bytes, not what they say.
 */
export async function verifySuite3Signature(
  buf: Uint8Array, senderPk: Uint8Array
): Promise<{ verified: boolean; keyId: string; recipientKeyId: string; rejectReason?: string }> {
  let p: Parsed;
  let pr: Profile;
  try { pr = profileOf(buf[4]); p = parse(buf); } catch (e) {
    const m = /^(truncated|unknown_suite)/.exec((e as Error).message)?.[1];
    return { verified: false, keyId: "", recipientKeyId: "", rejectReason: m ?? "invalid_message" };
  }
  const base = { keyId: p.keyId, recipientKeyId: bytesToHex(p.recipientKid) };
  if (bytesToHex(await sha256(senderPk)) !== p.keyId) return { verified: false, ...base, rejectReason: "key_mismatch" };
  // The carried key is unsigned: it must equal the resolved key, so one message has one wire.
  if (p.carriedPk && !equal(p.carriedPk, senderPk)) return { verified: false, ...base, rejectReason: "key_mismatch" };
  let ok = false;
  try { ok = pr.signer.verify(p.sig, p.U, senderPk, { context: pr.ctx }); } catch { ok = false; }
  return ok ? { verified: true, ...base } : { verified: false, ...base, rejectReason: "bad_signature" };
}
