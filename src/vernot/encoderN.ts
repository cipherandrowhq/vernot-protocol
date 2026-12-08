/**
 * VERNOT-N Native Compression Encoder/Decoder
 * Patent Pending — Cipher & Row, March 2026
 *
 * Wire format (version 0x0E):
 *   [0]     version byte (0x0E)
 *   [1]     type byte
 *   [2-3]   confidence uint16 BE (value * 10000, 0xFFFF = null)
 *   [4-10]  id (prefix byte + 6 hex-packed bytes, or 0x00 + uint16 len + raw)
 *   [+8]    timestamp uint64 BE epoch ms
 *   [+2]    content length uint16 BE
 *   [+N]    content UTF-8
 *   [+...]  metadata binary (codebook-compressed)
 *   [+32]   SHA-256 signature
 *
 * Savings: ~57% smaller than JSON
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { VernotJ } from "./core";
import { assertSignable } from "./signable";
import {
  TYPE_MAP, REVERSE_TYPE,
  KEY_CODEBOOK, REVERSE_KEY,
  VALUE_CODEBOOK, REVERSE_VAL,
  ID_PREFIX, REVERSE_PREFIX,
  KEY_CODEBOOK_V1, VALUE_CODEBOOK_V1, ID_PREFIX_V1,
  VERSION, concatBufs, bytesToHex,
} from "./codebook";
const enc = new TextEncoder();

/** Below this input size a synchronous SHA-256 beats Web Crypto's async round trip. */
const SYNC_HASH_MAX = 4096;

/** digest_v1 (spec 7.3). Same bytes either way; only the speed differs. */
async function digestV1(msg: VernotJ): Promise<Uint8Array> {
  const data = enc.encode(`${msg.id}|${msg.type}|${msg.content}|${msg.timestamp}`);
  if (data.length <= SYNC_HASH_MAX) return sha256(data);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

// ─── Metadata Binary Encoder ────────────────────────────────────────────────

/** JS moves array-index keys ("0", "17") to the front of an object, losing the J text order. */
const isArrayIndexKey = (k: string) => /^(0|[1-9]\d{0,9})$/.test(k) && Number(k) < 4294967295;

export function encodeMetaBinary(obj: Record<string, unknown>): Uint8Array {
  const chunks: Uint8Array[] = [];

  function encVal(val: unknown): Uint8Array {
    if (val === null || val === undefined) return new Uint8Array([0x00]);
    if (typeof val === "number") {
      const buf = new Uint8Array(9);
      buf[0] = 0x01;
      new DataView(buf.buffer).setFloat64(1, val, false);
      return buf;
    }
    if (typeof val === "string") {
      const c = VALUE_CODEBOOK_V1.has(val) ? VALUE_CODEBOOK[val] : undefined;
      if (c !== undefined) return new Uint8Array([0x02, c]);
      const sb = enc.encode(val);
      if (sb.length > 65535) {
        throw new Error(`VERNOT-N encode: metadata string value too long (${sb.length}B > 65535B)`);
      }
      const buf = new Uint8Array(3 + sb.length);
      buf[0] = 0x03;
      new DataView(buf.buffer).setUint16(1, sb.length, false);
      buf.set(sb, 3);
      return buf;
    }
    if (Array.isArray(val)) {
      // Encode arrays as JSON string (type 0x03) to avoid silent data loss
      const arrJson = enc.encode(JSON.stringify(val));
      if (arrJson.length > 65535) {
        throw new Error(`VERNOT-N encode: metadata array too long (${arrJson.length}B > 65535B)`);
      }
      const buf = new Uint8Array(3 + arrJson.length);
      buf[0] = 0x03;
      new DataView(buf.buffer).setUint16(1, arrJson.length, false);
      buf.set(arrJson, 3);
      return buf;
    }
    if (typeof val === "object" && val !== null) {
      const n = encodeMetaBinary(val as Record<string, unknown>);
      const buf = new Uint8Array(1 + n.length);
      buf[0] = 0x05;
      buf.set(n, 1);
      return buf;
    }
    if (typeof val === "boolean") return new Uint8Array([0x06, val ? 1 : 0]);
    return new Uint8Array([0x00]);
  }

  const entries = Object.entries(obj);
  if (entries.length > 65535) throw new Error(`VERNOT-N encode: too many metadata keys (${entries.length} > 65535)`);
  // Section 7.4: entries follow the J text order. A JS object cannot give that
  // order back once it holds an array-index key next to others, so refuse.
  if (entries.length > 1 && entries.some(([k]) => isArrayIndexKey(k))) {
    throw new Error("invalid_message: metadata object mixes an integer-like key with others; its text order is lost");
  }
  const countBuf = new Uint8Array(2);
  new DataView(countBuf.buffer).setUint16(0, entries.length, false);
  chunks.push(countBuf);

  for (const [key, val] of entries) {
    const kc = KEY_CODEBOOK_V1.has(key) ? KEY_CODEBOOK[key] : undefined;
    if (kc !== undefined) {
      chunks.push(new Uint8Array([0x80 | kc]));
    } else {
      const kb = enc.encode(key);
      if (kb.length > 65535) {
        throw new Error(`VERNOT-N encode: metadata key name too long (${kb.length}B > 65535B)`);
      }
      const kbuf = new Uint8Array(3 + kb.length);
      kbuf[0] = 0x00;
      new DataView(kbuf.buffer).setUint16(1, kb.length, false);
      kbuf.set(kb, 3);
      chunks.push(kbuf);
    }
    chunks.push(encVal(val));
  }
  return concatBufs(chunks);
}

// ─── Metadata Binary Decoder ────────────────────────────────────────────────

/** Deepest allowed metadata nesting: the top-level object is depth 0. */
export const MAX_META_DEPTH = 64;
const strictDec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Decode error carrying a spec error code (VERNOT-SPEC Section 14) as its message prefix. */
/** 9999-12-31T23:59:59.999Z, the last time Section 4's timestamp form can write. */
export const MAX_TIMESTAMP_MS = 253402300799999;

export class VernotDecodeError extends Error {
  constructor(readonly code: "truncated" | "invalid_message" | "unknown_type" | "unknown_metadata_key" | "unknown_metadata_value", detail: string) {
    super(`${code}: ${detail}`);
  }
}

function utf8(buf: Uint8Array, from: number, to: number): string {
  try {
    return strictDec.decode(buf.subarray(from, to));
  } catch {
    throw new VernotDecodeError("invalid_message", "invalid UTF-8");
  }
}

function need(o: number, n: number, end: number, what: string): void {
  if (o + n > end) throw new VernotDecodeError("truncated", what);
}

export function decodeMetaBinary(
  buf: Uint8Array,
  start = 0,
  end = buf.length,
  depth = 0
): { obj: Record<string, unknown>; end: number } {
  if (depth > MAX_META_DEPTH) throw new VernotDecodeError("invalid_message", `metadata nesting depth over ${MAX_META_DEPTH}`);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = start;
  need(o, 2, end, "metadata count");
  const count = view.getUint16(o, false);
  o += 2;
  const result: Record<string, unknown> = {};

  for (let i = 0; i < count; i++) {
    need(o, 1, end, "metadata key");
    let key: string;
    const kb = buf[o++];
    if (kb & 0x80) {
      const name = REVERSE_KEY[kb & 0x7F];
      if (name === undefined) throw new VernotDecodeError("unknown_metadata_key", `key code 0x${(kb & 0x7F).toString(16)}`);
      key = name;
    } else if (kb === 0x00) {
      need(o, 2, end, "metadata key length");
      const kl = view.getUint16(o, false);
      o += 2;
      need(o, kl, end, "metadata key");
      key = utf8(buf, o, o + kl);
      o += kl;
      // Section 5.3: a codebook version 1 key MUST be written as its code; later entries may be literal.
      if (KEY_CODEBOOK_V1.has(key)) {
        throw new VernotDecodeError("invalid_message", `metadata key "${key}" written literally but has a code`);
      }
    } else {
      throw new VernotDecodeError("invalid_message", `metadata key byte 0x${kb.toString(16)}`);
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new VernotDecodeError("invalid_message", `duplicate metadata key "${key}"`);
    }
    const [val, no] = decValBin(buf, o, end, depth);
    // defineProperty so a literal "__proto__" key stays an own field.
    Object.defineProperty(result, key, { value: val, enumerable: true, writable: true, configurable: true });
    o = no;
  }
  return { obj: result, end: o };
}

function decValBin(buf: Uint8Array, o: number, end: number, depth: number): [unknown, number] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  need(o, 1, end, "metadata value tag");
  const t = buf[o++];
  switch (t) {
    case 0x00: return [null, o];
    case 0x01: need(o, 8, end, "float64 value"); return [view.getFloat64(o, false), o + 8];
    case 0x02: {
      need(o, 1, end, "value code");
      const v = REVERSE_VAL[buf[o]];
      if (v === undefined) throw new VernotDecodeError("unknown_metadata_value", `value code 0x${buf[o].toString(16)}`);
      return [v, o + 1];
    }
    case 0x03: {
      need(o, 2, end, "string length");
      const l = view.getUint16(o, false); o += 2;
      need(o, l, end, "string value");
      const sv = utf8(buf, o, o + l);
      // Section 5.4: a codebook version 1 value MUST be written as its code; later entries may be literal.
      if (VALUE_CODEBOOK_V1.has(sv)) {
        throw new VernotDecodeError("invalid_message", `metadata value "${sv}" written literally but has a code`);
      }
      return [sv, o + l];
    }
    case 0x05: {
      const { obj, end: e } = decodeMetaBinary(buf, o, end, depth + 1);
      return [obj, e];
    }
    case 0x06: {
      need(o, 1, end, "boolean value");
      if (buf[o] > 1) throw new VernotDecodeError("invalid_message", "boolean byte not 0 or 1");
      return [buf[o] === 1, o + 1];
    }
    default: throw new VernotDecodeError("invalid_message", `reserved value tag 0x${t.toString(16)}`);
  }
}

// ─── VERNOT-N Encoder ───────────────────────────────────────────────────────

export async function encodeVernotN(msg: VernotJ): Promise<Uint8Array> {
  const body = encodeVernotNBody(msg);
  const out = new Uint8Array(body.length + 32);
  out.set(body, 0);
  out.set(await digestV1(msg), body.length);
  return out;
}

/**
 * VERNOT-N bytes without the trailing digest, after every check encodeVernotN makes.
 * The signed formats (NQ) drop the digest, so they call this and skip hashing.
 */
export function encodeVernotNBody(msg: VernotJ): Uint8Array {
  const typeByte = TYPE_MAP[msg.type];
  if (typeByte === undefined) {
    throw new Error(`VERNOT-N encode: unknown type "${msg.type}"`);
  }

  // Validate confidence range (must be 0.0-1.0 or null)
  if (msg.confidence !== null && msg.confidence !== undefined) {
    if (typeof msg.confidence !== "number" || isNaN(msg.confidence)) {
      throw new Error("VERNOT-N encode: confidence must be a number or null");
    }
    if (msg.confidence < 0 || msg.confidence > 1) {
      throw new Error("VERNOT-N encode: confidence must be between 0.0 and 1.0");
    }
  }
  const confUint16 = msg.confidence === null || msg.confidence === undefined
    ? 0xFFFF
    : Math.max(0, Math.min(10000, Math.round(msg.confidence * 10000)));

  // ID: prefix byte + 6 hex-packed bytes
  if (msg.id === undefined || msg.id === null) {
    throw new Error("VERNOT-N encode error: message id is required");
  }
  // Compact form only when it round-trips exactly: <registered prefix>_<12 lowercase hex>.
  const idParts = (msg.id as string).match(/^([a-z]+)_([0-9a-f]{12})$/);
  let idBuf: Uint8Array;
  const idPrefixByte = idParts && ID_PREFIX_V1.has(idParts[1]) ? ID_PREFIX[idParts[1]] : undefined;
  if (idParts && idPrefixByte !== undefined) {
    const hexStr = idParts[2];
    const hexBytes = new Uint8Array(6);
    for (let i = 0; i < 6; i++) hexBytes[i] = parseInt(hexStr.slice(i * 2, i * 2 + 2), 16);
    idBuf = new Uint8Array(7);
    idBuf[0] = idPrefixByte;
    idBuf.set(hexBytes, 1);
  } else {
    const idBytes = enc.encode(msg.id);
    if (idBytes.length > 65535) throw new Error(`VERNOT-N encode: id too long (${idBytes.length}B > 65535B)`);
    idBuf = new Uint8Array(3 + idBytes.length);
    idBuf[0] = 0x00;
    new DataView(idBuf.buffer).setUint16(1, idBytes.length, false);
    idBuf.set(idBytes, 3);
  }

  // Timestamp: uint64 epoch ms
  const tsMs = new Date(msg.timestamp).getTime();
  if (isNaN(tsMs)) throw new Error("VERNOT-N encode: invalid timestamp");
  const tsBuf = new Uint8Array(8);
  const tsView = new DataView(tsBuf.buffer);
  tsView.setUint32(0, Math.floor(tsMs / 0x100000000), false);
  tsView.setUint32(4, tsMs >>> 0, false);

  // Content
  const contentBytes = enc.encode(msg.content);
  if (contentBytes.length > 65535) {
    throw new Error(`VERNOT-N encode: content too long (${contentBytes.length}B > 65535B)`);
  }
  const contentLenBuf = new Uint8Array(2);
  new DataView(contentLenBuf.buffer).setUint16(0, contentBytes.length, false);

  // Metadata binary
  const metaBuf = encodeMetaBinary(msg.metadata ?? {});

  // Section 4 last, after the field-specific checks above.
  assertSignable(msg);

  // Assemble
  const header = new Uint8Array(4);
  header[0] = VERSION.N;
  header[1] = typeByte;
  new DataView(header.buffer).setUint16(2, confUint16, false);

  return concatBufs([header, idBuf, tsBuf, contentLenBuf, contentBytes, metaBuf]);
}

/**
 * Spec 7.3: recompute the digest_v1 of a decoded VERNOT-N message and compare
 * it, in constant time, with the carried one. VERNOT-N is unsigned: a match
 * shows the bytes are intact, not who wrote them.
 */
export async function checkNDigest(msg: VernotJ): Promise<boolean> {
  const want = await digestV1(msg);
  const got = msg.signature;
  if (typeof got !== "string" || got.length !== 64) return false;
  const hex = bytesToHex(want);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

// ─── VERNOT-N Decoder ───────────────────────────────────────────────────────

export function decodeVernotN(buf: Uint8Array): VernotJ {
  if (!buf || buf.length < 4) {
    throw new VernotDecodeError("truncated", "buffer too short (minimum 4 bytes for header)");
  }
  if (buf[0] !== VERSION.N) {
    throw new Error(`Not VERNOT-N: version byte 0x${buf[0].toString(16)}`);
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Everything before the trailing 32-byte digest is the body; reads never cross it.
  const end = buf.length - 32;
  if (end < 4) throw new VernotDecodeError("truncated", "no room for digest");
  let o = 1;

  const typeByte = buf[o++];
  const type = REVERSE_TYPE[typeByte];
  if (type === undefined) throw new VernotDecodeError("unknown_type", `type byte 0x${typeByte.toString(16)}`);

  const confRaw = view.getUint16(o, false); o += 2;
  if (confRaw > 10000 && confRaw !== 0xFFFF) throw new VernotDecodeError("invalid_message", `confidence ${confRaw}`);
  const confidence = confRaw === 0xFFFF ? null : confRaw / 10000;

  need(o, 1, end, "ID");
  let id: string;
  const idFirstByte = buf[o++];
  if (idFirstByte === 0x00) {
    need(o, 2, end, "ID length");
    const idLen = view.getUint16(o, false); o += 2;
    need(o, idLen, end, "ID content");
    id = utf8(buf, o, o + idLen); o += idLen;
    // Canonical form: an id with a compact form MUST use it (Section 7.2).
    const m = /^([a-z]+)_([0-9a-f]{12})$/.exec(id);
    if (m && ID_PREFIX_V1.has(m[1])) {
      throw new VernotDecodeError("invalid_message", "id written literally but has a compact form");
    }
  } else {
    const prefix = REVERSE_PREFIX[idFirstByte];
    if (prefix === undefined) throw new VernotDecodeError("invalid_message", `ID prefix byte 0x${idFirstByte.toString(16)}`);
    need(o, 6, end, "ID hex bytes");
    id = `${prefix}_${bytesToHex(buf.slice(o, o + 6))}`; o += 6;
  }

  need(o, 8, end, "timestamp");
  const tsMs = view.getUint32(o, false) * 0x100000000 + view.getUint32(o + 4, false); o += 8;
  if (tsMs > MAX_TIMESTAMP_MS) throw new VernotDecodeError("invalid_message", "timestamp after 9999-12-31");
  const timestamp = new Date(tsMs).toISOString();

  need(o, 2, end, "content length");
  const contentLen = view.getUint16(o, false); o += 2;
  need(o, contentLen, end, "content");
  const content = utf8(buf, o, o + contentLen); o += contentLen;

  const { obj: metadata, end: metaEnd } = decodeMetaBinary(buf, o, end);
  if (metaEnd !== end) throw new VernotDecodeError("invalid_message", `${end - metaEnd} trailing bytes before digest`);

  const signature = bytesToHex(buf.slice(end));
  const msg: VernotJ = { id, type, content, confidence, metadata, timestamp, signature };
  try {
    assertSignable(msg);
  } catch (e) {
    throw new VernotDecodeError("invalid_message", (e as Error).message.replace(/^invalid_message: /, ""));
  }
  return msg;
}
