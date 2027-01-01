/**
 * VERNOT-BQE Binary + ML-DSA Signing + ML-KEM Encryption
 * Patent Pending — Cipher & Row, March 2026
 *
 * Wire format (version 0x08):
 *   [0]       version byte (0x08)
 *   [1]       type byte (uncompressed for routing)
 *   [2-3]     confidence uint16 BE (uncompressed for dispatch)
 *   [4]       algorithm byte (0x01 = ML-DSA-44)
 *   [5]       flags (bit 0 = has sender PK)
 *   [6-37]    key_id (SHA-256 of sender PK, 32B)
 *   [38-1125] ML-KEM-768 ciphertext (1088B)
 *   [1126-1137] AES-GCM nonce (12B)
 *   [+4]      encrypted content length uint32 BE
 *   [+N]      AES-256-GCM encrypted JSON payload
 *   [+16]     AES-GCM auth tag (appended by Web Crypto)
 *   [+2]      ML-DSA signature length uint16 BE
 *   [+2420]   ML-DSA-44 signature over all preceding bytes
 *   [+1312]   sender public key (if flags bit 0)
 *
 * Suite byte [4] is the format version:
 *   0x01 legacy: ML-KEM-768 only, no replay fields (layout above). Decode only
 *        by default; still produced when given a bare ML-KEM-768 recipient key.
 *   0x02 hybrid: X-Wing KEM (X25519 + ML-KEM-768, draft-connolly-cfrg-xwing-kem)
 *        plus a signed 16B message id and uint64 ms timestamp for replay checks:
 *   [0-5]     version, type, confidence, suite 0x02, flags
 *   [6-37]    key_id
 *   [38-53]   message id (16B random)
 *   [54-61]   sent-at timestamp, uint64 ms BE
 *   [62-1181] X-Wing ciphertext (1120B)
 *   then nonce, length, AES-GCM body (AAD = bytes 0..1181), tag, ML-DSA
 *   signature (context "vernot-bqe-v2") over all preceding bytes, sender PK.
 *
 * Uses Web Crypto API for AES-256-GCM (native to CF Workers, no node:crypto).
 * Uses @noble/post-quantum for ML-DSA-44 signing and ML-KEM-768 encapsulation.
 *
 * Sweet spot: Highest security — post-quantum signed + encrypted
 * Overhead: +955% vs JSON (ML-KEM ciphertext + ML-DSA sig + sender PK)
 */

import { VernotJ } from "./core";
import { assertSignable } from "./signable";
import { isIJsonValue } from "./ijson";
import { TYPE_MAP, REVERSE_TYPE, VERSION, concatBufs, bytesToHex } from "./codebook";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { parseStrictJson } from "./strictJson";
import { encodeSuite3, decodeSuite3, verifySuite3Disclosure, innerTimestampOk, type Suite3Hooks } from "./bqeSuite3";
import type { ReplayGuard, ReplayVerdict } from "./replayGuard";
import { xwingDecapsulate } from "./xwingKeys";

const txtEnc = new TextEncoder();

// ─── Constants ──────────────────────────────────────────────────────────────

const ML_KEM768_CT_SIZE = 1088;
const AES_NONCE_SIZE = 12;
const AES_TAG_SIZE = 16;
const KEY_ID_SIZE = 32;
const HKDF_INFO = "vernot-bqe-aes-key";

/** Section 9: the ciphertext length E MUST NOT exceed 1 MiB. */
export const BQE_MAX_E = 1_048_576;
export const BQE_SUITE = { LEGACY_MLKEM768: 0x01, HYBRID_XWING: 0x02, HYBRID_XWING_V3: 0x03, HYBRID_XWING_V4_PREHASH: 0x04, HYBRID_XWING_V5_COMPOSITE: 0x05 } as const;
const XWING_CT_SIZE = 1120;
const XWING_PK_SIZE = 1216;
const ML_KEM768_PK_SIZE = 1184;
const MSG_ID_SIZE = 16;
const ML_DSA44_SIG_SIZE = 2420;
const ML_DSA44_PK_SIZE = 1312;
const V2_HEADER_SIZE = 6 + KEY_ID_SIZE + MSG_ID_SIZE + 8; // 62
const V2_HKDF_INFO = "vernot-bqe-v2-aes-key";
const V2_SIG_CONTEXT = txtEnc.encode("vernot-bqe-v2");

export interface BQEEncodeOptions {
  /** Sent-at time in ms. Defaults to Date.now(). */
  nowMs?: number;
  /** 0x03 (default, current) or 0x02 (for peers that do not support 0x03 yet). */
  suite?: 0x02 | 0x03 | 0x04 | 0x05;
}

export interface BQEDecodeOptions {
  /** When set, a verified message must also be fresh and unseen. */
  replayGuard?: ReplayGuard;
  /** Decode legacy suite 0x01 (archives only). Refused by default. */
  allowLegacy?: boolean;
  /** @deprecated Legacy is refused unless allowLegacy is set; requireHybrid overrides allowLegacy. */
  requireHybrid?: boolean;
}

/** SHA-256 using Web Crypto */
async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

/** Derive AES-256 key from ML-KEM shared secret */
async function deriveAesKey(sharedSecret: Uint8Array, info = HKDF_INFO): Promise<CryptoKey> {
  const combined = concatBufs([sharedSecret, txtEnc.encode(info)]);
  const keyMaterial = await sha256(combined);
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// ─── VERNOT-BQE Encoder ────────────────────────────────────────────────────

export async function encodeVernotBQE(
  msg: VernotJ,
  senderSecretKey: Uint8Array,
  senderPublicKey: Uint8Array,
  recipientPublicKey: Uint8Array, // X-Wing (hybrid) or legacy ML-KEM-768 public key
  opts: BQEEncodeOptions = {}
): Promise<Uint8Array> {
  assertSignable(msg);
  // The plaintext is I-JSON (spec 9.2), and a receiver refuses what is not.
  if (!isIJsonValue(msg.metadata)) throw new Error("invalid_message: metadata holds an integer beyond 2^53 - 1; send it as a string");
  if (recipientPublicKey.length === XWING_PK_SIZE) {
    const suite = opts.suite ?? BQE_SUITE.HYBRID_XWING_V3;
    if (suite === BQE_SUITE.HYBRID_XWING_V3 || suite === BQE_SUITE.HYBRID_XWING_V4_PREHASH || suite === BQE_SUITE.HYBRID_XWING_V5_COMPOSITE) {
      return await encodeSuite3(msg, senderSecretKey, senderPublicKey, recipientPublicKey, opts.nowMs, suite);
    }
    return await encodeHybrid(msg, senderSecretKey, senderPublicKey, recipientPublicKey, opts);
  }
  if (recipientPublicKey.length === ML_KEM768_PK_SIZE) {
    throw new Error("VERNOT-BQE encode: legacy suite 0x01 (ML-KEM-768 recipient key) is decode-only; use an X-Wing key");
  }
  throw new Error(`VERNOT-BQE encode: recipient key must be ${XWING_PK_SIZE}B (X-Wing)`);
}

/**
 * @deprecated Suite 0x01 is decode-only. This exists so archival decoding can be tested.
 */
export async function encodeVernotBQELegacyArchivalOnly(
  msg: VernotJ,
  senderSecretKey: Uint8Array,
  senderPublicKey: Uint8Array,
  recipientPublicKey: Uint8Array
): Promise<Uint8Array> {
  if (recipientPublicKey.length !== ML_KEM768_PK_SIZE) {
    throw new Error(`VERNOT-BQE legacy encode: recipient key must be ${ML_KEM768_PK_SIZE}B (ML-KEM-768)`);
  }
  const typeByte = TYPE_MAP[msg.type];
  if (typeByte === undefined) {
    throw new Error(`VERNOT-BQE encode: unknown type "${msg.type}"`);
  }

  const confUint16 = msg.confidence === null || msg.confidence === undefined
    ? 0xFFFF
    : Math.round(msg.confidence * 10000);

  // Build plaintext payload
  const plaintext = txtEnc.encode(JSON.stringify({
    id: msg.id,
    content: msg.content,
    metadata: msg.metadata,
    timestamp: msg.timestamp,
  }));

  // ML-KEM encapsulation → shared secret
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(recipientPublicKey);

  // Derive AES key
  const aesKey = await deriveAesKey(new Uint8Array(sharedSecret));

  // AES-256-GCM encryption (Web Crypto appends 16B auth tag to ciphertext)
  const nonce = crypto.getRandomValues(new Uint8Array(AES_NONCE_SIZE));
  const encryptedWithTag = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, plaintext)
  );

  // Split: ciphertext and auth tag
  const encrypted = encryptedWithTag.slice(0, encryptedWithTag.length - AES_TAG_SIZE);
  const authTag = encryptedWithTag.slice(encryptedWithTag.length - AES_TAG_SIZE);

  // Build unsigned wire
  const keyId = await sha256(senderPublicKey);

  const header = new Uint8Array(6);
  header[0] = VERSION.BQE;
  header[1] = typeByte;
  new DataView(header.buffer).setUint16(2, confUint16, false);
  header[4] = 0x01; // ML-DSA-44
  header[5] = 0x01; // flags: has sender PK (bit 0)

  const encLenBuf = new Uint8Array(4);
  new DataView(encLenBuf.buffer).setUint32(0, encrypted.length, false);

  const unsignedWire = concatBufs([
    header,                               // 6B
    keyId,                                // 32B
    new Uint8Array(cipherText),           // 1088B (ML-KEM-768)
    nonce,                                // 12B
    encLenBuf,                            // 4B
    encrypted,                            // variable
    authTag,                              // 16B
  ]);

  // Sign the unsigned wire with ML-DSA-44
  const signature = ml_dsa44.sign(unsignedWire, senderSecretKey);

  // Final wire: [unsigned wire][sig length uint16][ML-DSA sig][sender PK]
  const sigLenBuf = new Uint8Array(2);
  new DataView(sigLenBuf.buffer).setUint16(0, signature.length, false);

  return concatBufs([
    unsignedWire,
    sigLenBuf,
    new Uint8Array(signature),
    senderPublicKey,
  ]);
}

// ─── VERNOT-BQE Decoder ────────────────────────────────────────────────────

export async function decodeVernotBQE(
  buf: Uint8Array,
  senderPublicKey: Uint8Array,
  recipientSecretKey: Uint8Array, // X-Wing or ML-KEM-768 secret key, matching the suite
  opts: BQEDecodeOptions = {}
): Promise<BQEDecodeResult> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 0;

  if (buf[o] !== VERSION.BQE) {
    throw new Error(`Not VERNOT-BQE: version byte 0x${buf[o].toString(16)}`);
  }
  if (buf[4] === BQE_SUITE.HYBRID_XWING_V3 || buf[4] === BQE_SUITE.HYBRID_XWING_V4_PREHASH || buf[4] === BQE_SUITE.HYBRID_XWING_V5_COMPOSITE) {
    return await decodeSuite3(buf, senderPublicKey, recipientSecretKey, opts.replayGuard, SUITE3_HOOKS);
  }
  if (buf[4] === BQE_SUITE.HYBRID_XWING) {
    return await decodeHybrid(buf, senderPublicKey, recipientSecretKey, opts);
  }
  if (buf[4] !== BQE_SUITE.LEGACY_MLKEM768) {
    throw new Error(`VERNOT-BQE: unknown suite 0x${buf[4].toString(16)}`);
  }
  if (!opts.allowLegacy || opts.requireHybrid) {
    // Refused before parsing: suite 0x01 bytes are not read at all by default.
    return {
      msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" },
      verified: false, decrypted: false, keyId: buf.length >= 38 ? bytesToHex(buf.slice(6, 38)) : "",
      suite: BQE_SUITE.LEGACY_MLKEM768, hybrid: false, rejectReason: "legacy_suite",
    };
  }
  o++;

  const type = REVERSE_TYPE[buf[o++]] ?? "unknown";
  const confRaw = view.getUint16(o, false); o += 2;
  const confidence = confRaw === 0xFFFF ? null : confRaw / 10000;
  const _algByte = buf[o++]; // 0x01 = ML-DSA-44
  const _flags = buf[o++];

  // key_id
  const keyIdBytes = buf.slice(o, o + KEY_ID_SIZE); o += KEY_ID_SIZE;
  const keyId = bytesToHex(keyIdBytes);

  // ML-KEM ciphertext (1088B for ML-KEM-768)
  const cipherText = buf.slice(o, o + ML_KEM768_CT_SIZE); o += ML_KEM768_CT_SIZE;

  // Nonce (12B)
  const nonce = buf.slice(o, o + AES_NONCE_SIZE); o += AES_NONCE_SIZE;

  // Encrypted content length
  const encLen = view.getUint32(o, false); o += 4;

  // Encrypted content
  const encrypted = buf.slice(o, o + encLen); o += encLen;

  // Auth tag (16B)
  const authTag = buf.slice(o, o + AES_TAG_SIZE); o += AES_TAG_SIZE;

  const unsignedEnd = o;

  // Signature length
  const sigLen = view.getUint16(o, false); o += 2;
  const signature = buf.slice(o, o + sigLen); o += sigLen;
  const carried = buf.subarray(o);

  const emptyMsg = (): VernotJ => ({ id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" });
  const reject = (reason: string): BQEDecodeResult => ({
    msg: emptyMsg(), verified: false, decrypted: false, keyId,
    suite: BQE_SUITE.LEGACY_MLKEM768, hybrid: false, rejectReason: reason,
  });

  if (!opts.allowLegacy || opts.requireHybrid) return reject("legacy_suite");
  if (bytesToHex(await sha256(senderPublicKey)) !== keyId) return reject("key_mismatch");
  // Nothing may trail the signature except, with flags bit 0, the resolved sender key itself.
  if (_flags & 0x01 ? !bytesEqual(carried, senderPublicKey) : carried.length !== 0) return reject("key_mismatch");

  // Verify before touching the ciphertext.
  const unsignedWire = buf.slice(0, unsignedEnd);
  let sigOk = false;
  try {
    sigOk = ml_dsa44.verify(signature, unsignedWire, senderPublicKey);
  } catch {
    sigOk = false;
  }
  if (!sigOk) return reject("bad_signature");
  const fault = headerFault(buf[1], confRaw);
  if (fault) return reject(fault);

  let decoded: VernotJ | "invalid_message";
  try {
    const sharedSecret = ml_kem768.decapsulate(cipherText, recipientSecretKey);
    const aesKey = await deriveAesKey(new Uint8Array(sharedSecret));
    const encryptedWithTag = concatBufs([encrypted, authTag]);
    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, encryptedWithTag)
    );
    decoded = rebuildReceived(plaintext, type, confidence);
  } catch {
    return reject("decrypt_failed");
  }
  if (decoded === "invalid_message") return reject("invalid_message");
  const { id, timestamp } = decoded;

  const result: BQEDecodeResult = {
    msg: decoded,
    verified: true, decrypted: true, keyId, suite: BQE_SUITE.LEGACY_MLKEM768, hybrid: false,
  };
  if (opts.replayGuard) {
    // Legacy has no clear replay fields; the signed, encrypted id + timestamp stand in.
    await applyReplay(result, opts.replayGuard, keyId, id, Date.parse(timestamp));
  }
  if (result.verified) result.freshness = opts.replayGuard ? "checked" : "unchecked";
  return result;
}

// ─── Hybrid suite (0x02) ───────────────────────────────────────────────────

export interface BQEDecodeResult {
  msg: VernotJ;
  /** Signature, key_id and (when a guard is given) freshness all passed. */
  verified: boolean;
  decrypted: boolean;
  keyId: string;
  suite: number;
  hybrid: boolean;
  /** Suite 0x02 only: the signed message id (hex) and sent-at time. */
  messageId?: string;
  sentAtMs?: number;
  replay?: ReplayVerdict;
  rejectReason?: string;
  /** Suites 0x03 and 0x04: the per-message key, for proving the plaintext (verifyBQEDisclosure). */
  disclosureKey?: Uint8Array;
  /**
   * "checked" only when a replay guard ran. Without one the result proves who
   * signed, not that the message is fresh: use verifyVernot to act on it.
   */
  freshness?: "checked" | "unchecked";
}

async function applyReplay(
  result: BQEDecodeResult, guard: ReplayGuard, keyId: string, messageId: string, tsMs: number
): Promise<void> {
  const verdict = await guard.check(keyId, messageId, tsMs, "bqe");
  result.replay = verdict;
  if (!verdict.ok) {
    result.verified = false;
    result.decrypted = false;
    result.rejectReason = verdict.reason;
    result.msg = { ...result.msg, id: "", content: "", metadata: {}, timestamp: "", signature: "" };
  }
}

async function encodeHybrid(
  msg: VernotJ,
  senderSecretKey: Uint8Array,
  senderPublicKey: Uint8Array,
  recipientPublicKey: Uint8Array,
  opts: BQEEncodeOptions
): Promise<Uint8Array> {
  const typeByte = TYPE_MAP[msg.type];
  if (typeByte === undefined) {
    throw new Error(`VERNOT-BQE encode: unknown type "${msg.type}"`);
  }
  const confUint16 = msg.confidence === null || msg.confidence === undefined
    ? 0xFFFF
    : Math.round(msg.confidence * 10000);

  const header = new Uint8Array(V2_HEADER_SIZE);
  const hv = new DataView(header.buffer);
  header[0] = VERSION.BQE;
  header[1] = typeByte;
  hv.setUint16(2, confUint16, false);
  header[4] = BQE_SUITE.HYBRID_XWING;
  header[5] = 0x01; // flags: has sender PK
  header.set(await sha256(senderPublicKey), 6);
  header.set(crypto.getRandomValues(new Uint8Array(MSG_ID_SIZE)), 6 + KEY_ID_SIZE);
  hv.setBigUint64(6 + KEY_ID_SIZE + MSG_ID_SIZE, BigInt(Math.floor(opts.nowMs ?? Date.now())), false);

  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(recipientPublicKey);
  const aad = concatBufs([header, new Uint8Array(cipherText)]);

  const aesKey = await deriveAesKey(new Uint8Array(sharedSecret), V2_HKDF_INFO);
  const nonce = crypto.getRandomValues(new Uint8Array(AES_NONCE_SIZE));
  const plaintext = txtEnc.encode(JSON.stringify({
    id: msg.id, content: msg.content, metadata: msg.metadata, timestamp: msg.timestamp,
  }));
  const encryptedWithTag = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128, additionalData: aad }, aesKey, plaintext
    )
  );
  if (encryptedWithTag.length - AES_TAG_SIZE > BQE_MAX_E) {
    throw new Error(`invalid_message: plaintext over ${BQE_MAX_E} bytes for BQE`);
  }
  const encLenBuf = new Uint8Array(4);
  new DataView(encLenBuf.buffer).setUint32(0, encryptedWithTag.length - AES_TAG_SIZE, false);

  const unsignedWire = concatBufs([aad, nonce, encLenBuf, encryptedWithTag]);
  const signature = ml_dsa44.sign(unsignedWire, senderSecretKey, { context: V2_SIG_CONTEXT });
  const sigLenBuf = new Uint8Array(2);
  new DataView(sigLenBuf.buffer).setUint16(0, signature.length, false);

  return concatBufs([unsignedWire, sigLenBuf, new Uint8Array(signature), senderPublicKey]);
}


const T_MEMBERS = ["content", "id", "metadata", "timestamp"];

/** §9.3 step 7: T is strict I-JSON with exactly four members, and the rebuilt message passes Section 4. */
function rebuildReceived(
  plaintext: Uint8Array, type: string, confidence: number | null
): VernotJ | "invalid_message" {
  try {
    const t = parseStrictJson(plaintext);
    if (!t || typeof t !== "object" || Array.isArray(t)) return "invalid_message";
    const keys = Object.keys(t).sort();
    if (keys.length !== 4 || keys.some((k, i) => k !== T_MEMBERS[i])) return "invalid_message";
    const { id, content, metadata, timestamp } = t as Record<string, unknown>;
    const msg = { id, type, content, confidence, metadata, timestamp, signature: "" } as VernotJ;
    assertSignable(msg);
    return msg;
  } catch {
    return "invalid_message";
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Cleartext header fields a verified wire must still get right. */
function headerFault(typeByte: number, confRaw: number): string | null {
  if (REVERSE_TYPE[typeByte] === undefined) return "unknown_type";
  if (confRaw !== 0xFFFF && confRaw > 10000) return "invalid_message";
  return null;
}

/** Spec 13 step 4.1: full suite 0x02 framing, before any key lookup. Throws invalid_message / truncated. */
export function frameSuite2(buf: Uint8Array): { carriedPk: Uint8Array | null } {
  if (buf.length < 6) throw new Error("truncated: buffer too short for suite 0x02");
  if (buf[5] & 0xfe) throw new Error(`invalid_message: reserved flag bits set (0x${buf[5].toString(16)})`);
  const minLen = V2_HEADER_SIZE + XWING_CT_SIZE + AES_NONCE_SIZE + 4 + AES_TAG_SIZE + 2;
  if (buf.length < minLen) throw new Error("truncated: buffer too short for suite 0x02");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = V2_HEADER_SIZE + XWING_CT_SIZE + AES_NONCE_SIZE;
  const encLen = view.getUint32(o, false); o += 4;
  if (encLen > BQE_MAX_E) throw new Error(`invalid_message: E ${encLen} exceeds ${BQE_MAX_E}`);
  if (o + encLen + AES_TAG_SIZE + 2 > buf.length) throw new Error("truncated: VERNOT-BQE body");
  o += encLen + AES_TAG_SIZE;
  const sigLen = view.getUint16(o, false); o += 2;
  if (sigLen !== ML_DSA44_SIG_SIZE) throw new Error(`invalid_message: signature length ${sigLen}, expected ${ML_DSA44_SIG_SIZE}`);
  const expected = o + sigLen + (buf[5] & 0x01 ? ML_DSA44_PK_SIZE : 0);
  if (buf.length < expected) throw new Error(`truncated: wire length ${buf.length}, expected ${expected}`);
  if (buf.length > expected) throw new Error(`invalid_message: wire length ${buf.length}, expected ${expected}`);
  return { carriedPk: buf[5] & 0x01 ? buf.slice(o + sigLen) : null };
}

async function decodeHybrid(
  buf: Uint8Array,
  senderPublicKey: Uint8Array,
  recipientSecretKey: Uint8Array,
  opts: BQEDecodeOptions
): Promise<BQEDecodeResult> {
  frameSuite2(buf);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const type = REVERSE_TYPE[buf[1]] ?? "unknown";
  const confRaw = view.getUint16(2, false);
  const confidence = confRaw === 0xFFFF ? null : confRaw / 10000;
  const keyId = bytesToHex(buf.slice(6, 6 + KEY_ID_SIZE));
  const messageId = bytesToHex(buf.slice(6 + KEY_ID_SIZE, 6 + KEY_ID_SIZE + MSG_ID_SIZE));
  const sentAtMs = Number(view.getBigUint64(6 + KEY_ID_SIZE + MSG_ID_SIZE, false));

  let o = V2_HEADER_SIZE;
  const cipherText = buf.slice(o, o + XWING_CT_SIZE); o += XWING_CT_SIZE;
  const aadEnd = o;
  const nonce = buf.slice(o, o + AES_NONCE_SIZE); o += AES_NONCE_SIZE;
  const encLen = view.getUint32(o, false); o += 4;
  if (encLen > BQE_MAX_E) throw new Error(`invalid_message: E ${encLen} exceeds ${BQE_MAX_E}`);
  if (o + encLen + AES_TAG_SIZE + 2 > buf.length) throw new Error("VERNOT-BQE: truncated body");
  const encryptedWithTag = buf.slice(o, o + encLen + AES_TAG_SIZE); o += encLen + AES_TAG_SIZE;
  const unsignedEnd = o;
  const sigLen = view.getUint16(o, false); o += 2;
  const flags = buf[5];
  if (flags & 0xfe) throw new Error(`invalid_message: reserved flag bits set (0x${flags.toString(16)})`);
  if (sigLen !== ML_DSA44_SIG_SIZE) throw new Error(`invalid_message: signature length ${sigLen}, expected ${ML_DSA44_SIG_SIZE}`);
  const expected = o + sigLen + (flags & 0x01 ? ML_DSA44_PK_SIZE : 0);
  if (buf.length < expected) throw new Error(`truncated: wire length ${buf.length}, expected ${expected}`);
  if (buf.length > expected) throw new Error(`invalid_message: wire length ${buf.length}, expected ${expected}`);
  const signature = buf.slice(o, o + sigLen);

  const base = { keyId, suite: BQE_SUITE.HYBRID_XWING, hybrid: true, messageId, sentAtMs };
  const reject = (reason: string, replay?: ReplayVerdict): BQEDecodeResult => ({
    msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" },
    verified: false, decrypted: false, ...base, rejectReason: reason, ...(replay ? { replay } : {}),
  });

  // Order: key_id, signature, replay, then decapsulate and decrypt.
  if (bytesToHex(await sha256(senderPublicKey)) !== keyId) return reject("key_mismatch");
  // The carried key is outside the signature: it must equal the resolved key, so one message has one wire.
  if ((flags & 0x01) && !bytesEqual(buf.subarray(o + sigLen), senderPublicKey)) return reject("key_mismatch");
  let sigOk = false;
  try {
    sigOk = ml_dsa44.verify(signature, buf.slice(0, unsignedEnd), senderPublicKey, { context: V2_SIG_CONTEXT });
  } catch {
    sigOk = false;
  }
  if (!sigOk) return reject("bad_signature");
  const fault = headerFault(buf[1], confRaw);
  if (fault) return reject(fault);

  let replay: ReplayVerdict | undefined;
  if (opts.replayGuard) {
    replay = await opts.replayGuard.check(keyId, messageId, sentAtMs, "bqe");
    if (!replay.ok) return reject(replay.reason, replay);
  }

  let decoded: VernotJ | "invalid_message";
  try {
    const sharedSecret = xwingDecapsulate(cipherText, recipientSecretKey);
    const aesKey = await deriveAesKey(new Uint8Array(sharedSecret), V2_HKDF_INFO);
    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonce, tagLength: 128, additionalData: buf.slice(0, aadEnd) },
        aesKey, encryptedWithTag
      )
    );
    decoded = rebuildReceived(plaintext, type, confidence);
  } catch {
    return reject("decrypt_failed", replay);
  }
  if (decoded === "invalid_message" || !innerTimestampOk(decoded.timestamp, sentAtMs)) return reject("invalid_message", replay);

  return { msg: decoded, verified: true, decrypted: true, ...base, freshness: replay ? "checked" : "unchecked", ...(replay ? { replay } : {}) };
}

// ─── Key Generation Helpers ────────────────────────────────────────────────

/** Recipient key pair for the hybrid suite (X-Wing: X25519 + ML-KEM-768). */
export function generateBQERecipientKeyPair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
} {
  return ml_kem768_x25519.keygen();
}

/** @deprecated Legacy ML-KEM-only recipient keys produce suite 0x01 messages. */
export function generateMLKEM768KeyPair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
} {
  return ml_kem768.keygen();
}

const SUITE3_HOOKS: Suite3Hooks = {
  headerFault,
  rebuild: rebuildReceived,
  typeName: (b) => REVERSE_TYPE[b] ?? "unknown",
};

/** Suite 0x03: check a recipient's disclosed message key against the signed wire (spec 15.5). */
export async function verifyBQEDisclosure(wire: Uint8Array, senderPublicKey: Uint8Array, disclosureKey: Uint8Array) {
  if (wire[0] !== VERSION.BQE || (wire[4] !== BQE_SUITE.HYBRID_XWING_V3 && wire[4] !== BQE_SUITE.HYBRID_XWING_V4_PREHASH && wire[4] !== BQE_SUITE.HYBRID_XWING_V5_COMPOSITE)) {
    return { verified: false, msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" } as VernotJ, rejectReason: "unknown_suite" };
  }
  return verifySuite3Disclosure(wire, senderPublicKey, disclosureKey, SUITE3_HOOKS);
}
