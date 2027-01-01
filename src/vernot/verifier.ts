/**
 * Conforming VERNOT verifier (spec §12, §13): resolves key_id through a trusted
 * resolver, enforces key status, then checks the signature and, in live mode, the
 * replay window. The lower-level decodeVernotNQ / decodeVernotBQE take a raw public
 * key and only check the signature; they are not conforming verifiers on their own.
 */
import type { KeyCustody } from "./custody";
import type { VernotJ } from "./core";
import { VERSION, bytesToHex } from "./codebook";
import { decodeVernotNQ, decodeVernotNQ2, decodeVernotNQ3, decodeVernotNQ4, decodeVernotNQLevel, nqSigSize, KEY_ID_SIZE } from "./encoderNQ";
import { SIG_LEVELS, levelForVersion, isHigherSig } from "./mlDsaLevels";
import { decodeVernotBQE, frameSuite2 } from "./encoderBQE";
import { frameSuite3 } from "./bqeSuite3";
import type { ReplayGuard, ReplayVerdict } from "./replayGuard";

export interface KeyRecord {
  key_id: string;
  public_key: Uint8Array;
  algorithm: "ML-DSA-44" | "X-Wing" | "MLDSA44-Ed25519" | "ML-DSA-65" | "ML-DSA-87" | "SLH-DSA-SHAKE-128f";
  agent_id: string;
  owner: string;
  registered_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  /** Signatures from this instant on are not trusted (spec 12.4). Absent = revoked_at. */
  compromised_since?: string | null;
  /**
   * Why the owner revoked it, when they said: "superseded" (rotated or retired) or "compromised".
   * Informational only; verdicts come from revoked_at and compromised_since.
   */
  revocation_reason?: "superseded" | "compromised";
  /** ML-DSA-44 only: signed formats this key may use (spec 12.2). Absent = pure formats only. */
  formats?: string[];
  /** X-Wing only: BQE suites the holder accepts (spec 12.2). Absent = [3]. */
  suites?: number[];
  /** Highest codebook version (spec 5.4) the holder decodes. Absent means 1. */
  codebook_version?: number;
  /** Where the key is held (spec 12.2). Says nothing about the agent; no verdict depends on it. */
  vernot_custody?: KeyCustody;
}

/** Spec 12.2: codebook_version is a whole number from 1 to 255. */
export const isCodebookVersion = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 255;

/** Spec 12.2: an absent `formats` means every pure ML-DSA format; pre-hash formats must be listed. */
const DEFAULT_FORMATS = ["NQ", "NQ2", "BQE2", "BQE3", "SJ1"];
const PREHASH_FORMATS = new Set(["NQ3", "BQE4"]);
/** The formats a composite (MLDSA44-Ed25519) key signs (spec 8.5, 9.8, 12.2). */
export const COMPOSITE_ONLY_FORMATS = ["NQ4", "SJ1", "BQE5"];

/** Spec 8.4: false when `fmt` (NQ, NQ2, NQ3, BQE2, BQE3, BQE4) is a pre-hash format the key does not list. */
export function keyAllowsFormat(rec: { formats?: string[]; algorithm?: string }, fmt: string): boolean {
  // Every signing format needs ML-DSA: a key of any other algorithm (e.g. classic-only Ed25519) signs none.
  if (!SIGNING_ALGS.has(rec.algorithm ?? "ML-DSA-44")) return false;
  // An ML-DSA-65 or -87 key signs only its own NQ version and SJ1; only it signs that version (spec 8.8).
  if (isHigherSig(rec.algorithm)) {
    const own = [SIG_LEVELS[rec.algorithm].format, "SJ1"];
    return own.includes(fmt) && (rec.formats ?? own).includes(fmt);
  }
  if (fmt === "NQ5" || fmt === "NQ6" || fmt === "NQ7") return false;
  // Batch and stream signing are opt-in: the key must list them (spec 8.6, 8.7, 12.2).
  if (fmt === "NB" || fmt === "NS") return rec.algorithm === "ML-DSA-44" && (rec.formats ?? []).includes(fmt);
  // A composite key signs only NQ4 and SJ1, and only a composite key signs NQ4 (spec 8.5, 12.2).
  if (rec.algorithm === "MLDSA44-Ed25519") return COMPOSITE_ONLY_FORMATS.includes(fmt) && (rec.formats ?? COMPOSITE_ONLY_FORMATS).includes(fmt);
  if (COMPOSITE_ONLY_FORMATS.includes(fmt) && fmt !== "SJ1") return false;
  if (fmt === "SJ1") return (rec.formats ?? DEFAULT_FORMATS).includes(fmt);
  return !PREHASH_FORMATS.has(fmt) || (rec.formats ?? DEFAULT_FORMATS).includes(fmt);
}

export interface KeyResolver {
  /** The record for key_id from a source the verifier trusts, or null if unknown. */
  resolve(keyId: string): Promise<KeyRecord | null> | KeyRecord | null;
}

const KEY_ALGS = new Set(["ML-DSA-44", "X-Wing", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f"]);
const SIGNING_ALGS = new Set(["ML-DSA-44", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f"]);
const timeOrNull = (x: unknown) => x === null || (typeof x === "string" && Number.isFinite(Date.parse(x)));

/**
 * What is wrong with a key record, or null if nothing. A pinned record with a missing or bad field
 * is refused when it is pinned (invalid_key_record), rather than failing later with a wrong reason
 * such as key_expired.
 */
export function keyRecordProblem(r: unknown): string | null {
  if (!r || typeof r !== "object") return "not an object";
  const k = r as Record<string, unknown>;
  if (typeof k.key_id !== "string" || k.key_id === "") return "key_id must be a non-empty string";
  if (!(k.public_key instanceof Uint8Array) || k.public_key.length === 0) return "public_key must be bytes (use keyRecordFromJson for JSON)";
  if (typeof k.algorithm !== "string" || !KEY_ALGS.has(k.algorithm)) return `algorithm must be one of ${[...KEY_ALGS].join(", ")}`;
  if (!timeOrNull(k.expires_at)) return "expires_at must be an ISO time or null";
  if (!timeOrNull(k.revoked_at)) return "revoked_at must be an ISO time or null";
  if (k.compromised_since !== undefined && !timeOrNull(k.compromised_since)) return "compromised_since must be an ISO time or null";
  return null;
}

/** Pinned keys, e.g. from the verifier's own configuration. Throws invalid_key_record for a malformed record. */
export class StaticKeyResolver implements KeyResolver {
  private byId = new Map<string, KeyRecord>();
  constructor(records: KeyRecord[]) {
    for (const r of records) {
      const p = keyRecordProblem(r);
      if (p) throw new TypeError(`invalid_key_record: ${(r as { key_id?: unknown })?.key_id ?? "?"}: ${p}`);
      this.byId.set(r.key_id, r);
    }
  }
  resolve(keyId: string): KeyRecord | null {
    return this.byId.get(keyId) ?? null;
  }
}

export type KeyRecordStatus = "active" | "expired" | "revoked";

/** Recomputed on every read; times compared as instants. An unparseable expiry counts as expired. */
export function keyRecordStatus(
  r: { expires_at: string | null; revoked_at: string | null; compromised_since?: string | null }, nowMs = Date.now()
): KeyRecordStatus {
  if (r.revoked_at || r.compromised_since) return "revoked";
  if (r.expires_at !== null) {
    const t = Date.parse(r.expires_at);
    if (!Number.isFinite(t) || t <= nowMs) return "expired";
  }
  return "active";
}

/**
 * A human sentence for a revoked key. The verdict code stays "key_revoked" either way; this only
 * tells a person whether the owner retired the key (a routine rotation) or reported it stolen.
 */
export function revokedKeyMessage(
  r: { revoked_at: string | null; compromised_since?: string | null; revocation_reason?: string | null },
): string {
  const at = r.revoked_at ?? "an unknown time";
  if (r.revocation_reason === "superseded") {
    return `The owner retired this key on ${at} (it was rotated or taken out of service, not reported stolen). Messages it signed before then still verify; anything newer does not.`;
  }
  const since = r.compromised_since ?? r.revoked_at ?? "an unknown time";
  if (r.revocation_reason === "compromised") {
    return `The owner reported this key compromised: signatures made on or after ${since} are not trusted.`;
  }
  return `This key was revoked on ${at}; signatures made on or after ${since} are not trusted.`;
}

/**
 * The instant from which a revoked key's signatures are not trusted: min(compromised_since,
 * revoked_at). Null when neither is set; an unparseable time fails closed (-Infinity).
 */
export function revocationCutoff(r: { revoked_at: string | null; compromised_since?: string | null }): number | null {
  const ts = [r.revoked_at, r.compromised_since].filter((x): x is string => typeof x === "string" && x !== "");
  if (ts.length === 0) return null;
  return Math.min(...ts.map((x) => { const t = Date.parse(x); return Number.isFinite(t) ? t : -Infinity; }));
}

/** Whether a signature made at `atMs` is trusted: before the revocation cutoff and before expiry. */
export function keyTrustedAt(
  r: { expires_at: string | null; revoked_at: string | null; compromised_since?: string | null }, atMs: number,
): "active" | "revoked" | "expired" {
  const cut = revocationCutoff(r);
  if (cut !== null && !(atMs < cut)) return "revoked";
  if (r.expires_at !== null) {
    const e = Date.parse(r.expires_at);
    if (!Number.isFinite(e) || !(atMs < e)) return "expired";
  }
  return "active";
}

/**
 * BQE suite a sender uses for an X-Wing record (spec 15.6b): 0x03 if listed, else 0x04,
 * and 0x02 only when the record lists 2 and neither 3 nor 4. Null when not usable.
 */
export function sendSuiteFor(r: KeyRecord | { algorithm: string; suites?: number[]; expires_at: string | null; revoked_at: string | null }, nowMs = Date.now(), senderAlg = "ML-DSA-44"): 2 | 3 | 4 | 5 | null {
  if (r.algorithm !== "X-Wing" || keyRecordStatus(r, nowMs) !== "active") return null;
  const suites = r.suites ?? [3];
  // A composite signer has one BQE suite, 0x05 (spec 9.8), which the recipient must list.
  if (senderAlg === "MLDSA44-Ed25519") return suites.includes(5) ? 5 : null;
  // ML-DSA-65/87 and SLH-DSA signers have no BQE suite in this draft (spec 8.8, 8.9).
  if (isHigherSig(senderAlg)) return null;
  if (suites.includes(3)) return 3;
  if (suites.includes(4)) return 4;
  return suites.includes(2) ? 2 : null;
}

interface CommonVerifyOptions {
  resolver: KeyResolver;
  /** This verifier's own key IDs: NQ v2 `to` must match one (BQE suite 0x03 checks its own). */
  recipientKeyIds?: string[];
  /** Accept NQ v2 messages addressed to everyone. Off by default. */
  acceptBroadcast?: boolean;
  /** Accept NQ version 1 (no recipient, empty context). Off by default. */
  allowLegacyNQ?: boolean;
  /** Accept BQE suite 0x02 (no recipient binding). Off by default: spec 9.4, downgrade. */
  allowBQESuite2?: boolean;
  recipientSecretKey?: Uint8Array;
  now?: () => number;
  /**
   * The sender key_id (or key_ids) you expect this message from. A message from any other key is
   * refused with sender_mismatch. A live result is actionable only when this is given and matched:
   * a registered key alone says who signed, not that it is someone you act for (spec 11.4).
   */
  from?: string | readonly string[];
}

export type VerifyOptions =
  | (CommonVerifyOptions & { mode: "live"; replayGuard: ReplayGuard })
  | (CommonVerifyOptions & {
      mode: "archive";
      /**
       * A time the caller trusts the message existed by, e.g. trustedTime of a verified receipt
       * for these exact wire bytes (its first checkpoint's time, spec 10.4). The key is judged at this time instead of now (spec 11.4).
       */
      trustedTime?: string | number;
    });

/** A trusted time may be at most this far ahead of the verifier's clock. */
const TRUSTED_TIME_SKEW_MS = 30_000;

export interface VerifyResult {
  verified: boolean;
  /** live: window and replay checked. archive: no window; key status still checked. */
  mode: "live" | "archive";
  format: "NQ" | "NQ2" | "NQ3" | "NQ4" | "NQ5" | "NQ6" | "NQ7" | "BQE" | "SJ1" | null;
  keyId: string;
  msg: VernotJ;
  decrypted?: boolean;
  /**
   * True only for a verified live result from a sender you named in `from`. Archive results, and
   * results checked without `from`, prove authorship but never authorize an action.
   */
  actionable: boolean;
  /**
   * Set on a verified result that is not actionable: "sender_not_named" (live check without `from`)
   * or "archive_mode". A live check still uses up the message's replay slot, so name `from` the first time.
   */
  notActionableReason?: "sender_not_named" | "archive_mode";
  replay?: ReplayVerdict;
  rejectReason?: string;
  agentId?: string;
  owner?: string;
  /**
   * Archive mode only, false when the key is revoked or expired and no trusted time was given:
   * the message can be neither proved nor disproved to predate that, so it is not verified.
   */
  provable?: false;
  /** Archive mode: the trusted time the key status was judged at, when one was given. */
  keyCheckedAt?: string;
}

const emptyMsg = (): VernotJ => ({ id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" });

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

/**
 * Spec 12.4, 11.4: judges a resolved key at the trusted time (archive) or now. Returns the
 * reject reason, or the time the key was judged at when a trusted time was given.
 */
export function judgeKey(
  rec: KeyRecord, opts: VerifyOptions, now: () => number,
): { reason: string; provable?: false } | { keyCheckedAt?: string } {
  const trusted = opts.mode === "archive" ? opts.trustedTime : undefined;
  if (trusted !== undefined) {
    const tt = typeof trusted === "number" ? trusted : typeof trusted === "string" ? Date.parse(trusted) : NaN;
    if (!Number.isFinite(tt) || tt > now() + TRUSTED_TIME_SKEW_MS) return { reason: "bad_trusted_time" };
    const at = keyTrustedAt(rec, tt);
    if (at === "revoked") return { reason: "key_revoked" };
    if (at === "expired") return { reason: "key_expired" };
    return { keyCheckedAt: new Date(tt).toISOString() };
  }
  const status = keyRecordStatus(rec, now());
  if (status !== "active") {
    return { reason: status === "revoked" ? "key_revoked" : "key_expired", ...(opts.mode === "archive" ? { provable: false as const } : {}) };
  }
  return {};
}

/**
 * Resolves a key. A resolver that throws (registry unreachable) gives "unavailable":
 * fail closed but retryable, never key_unknown (spec 11.2, 14).
 */
export async function resolveKey(resolver: KeyResolver, keyId: string): Promise<KeyRecord | null | "unavailable"> {
  try { return await resolver.resolve(keyId); } catch { return "unavailable"; }
}

const HEX64_RE = /^[0-9a-f]{64}$/;

/** The expected senders as a list, or null when the caller named none. Throws on a malformed key_id. */
export function notActionable(mode: "live" | "archive", senders: readonly string[] | null): { notActionableReason?: "sender_not_named" | "archive_mode" } {
  return mode === "archive" ? { notActionableReason: "archive_mode" } : senders === null ? { notActionableReason: "sender_not_named" } : {};
}

export function expectedSenders(opts: { from?: string | readonly string[] }): readonly string[] | null {
  if (opts.from === undefined) return null;
  const list = typeof opts.from === "string" ? [opts.from] : opts.from;
  if (!Array.isArray(list) || list.length === 0 || !list.every((k) => typeof k === "string" && HEX64_RE.test(k))) {
    throw new TypeError("verify: from must be one or more 64 lowercase hex key_ids");
  }
  return list;
}

export async function verifyVernot(wire: Uint8Array, opts: VerifyOptions): Promise<VerifyResult> {
  if (opts.mode === "live" && !(opts as { replayGuard?: ReplayGuard }).replayGuard) {
    throw new TypeError("verifyVernot: live mode needs a replayGuard");
  }
  const now = opts.now ?? Date.now;
  const level = levelForVersion(wire[0]);
  const format = wire[0] === VERSION.NQ2 ? "NQ2" : wire[0] === VERSION.NQ3 ? "NQ3" : wire[0] === VERSION.NQ4 ? "NQ4" : level ? level[1].format : wire[0] === VERSION.NQ ? "NQ" : wire[0] === VERSION.BQE ? "BQE" : null;
  const fail = (reason: string, keyId = "", replay?: ReplayVerdict): VerifyResult => ({
    verified: false, mode: opts.mode, format, keyId, msg: emptyMsg(), actionable: false, rejectReason: reason, ...(replay ? { replay } : {}),
  });
  if (!format) return fail("unknown_version");
  if (format === "NQ" && !opts.allowLegacyNQ) return fail("legacy_version");
  if (format === "BQE" && wire.length < 5) return fail("truncated");
  if (format === "BQE" && ![0x01, 0x02, 0x03, 0x04, 0x05].includes(wire[4])) return fail("unknown_suite");
  if (format === "BQE" && wire[4] === 0x01) return fail("legacy_suite");
  if (format === "BQE" && wire[4] === 0x02 && !opts.allowBQESuite2) return fail("legacy_suite");

  let keyId: string;
  let carriedPk: Uint8Array | null = null;
  if (format !== "BQE") {
    const start = wire.length - nqSigSize(wire[0]) - KEY_ID_SIZE;
    // The header, and the `to` field every version but the first has (spec 8.1).
    if (start < 4 + (format === "NQ" ? 0 : KEY_ID_SIZE)) return fail("truncated");
    keyId = bytesToHex(wire.slice(start, start + KEY_ID_SIZE));
  } else {
    // Spec 13 step 4.1: the whole BQE framing comes before any key lookup.
    let carried: Uint8Array | null;
    try {
      carried = (wire[4] === 0x02 ? frameSuite2(wire) : frameSuite3(wire)).carriedPk;
    } catch (e) {
      return fail(/^truncated/.test((e as Error).message) ? "truncated" : "invalid_message");
    }
    keyId = bytesToHex(wire.slice(6, 38));
    carriedPk = carried;
  }

  const senders = expectedSenders(opts);
  if (senders && !senders.includes(keyId)) return fail("sender_mismatch", keyId);

  const rec = await resolveKey(opts.resolver, keyId);
  if (rec === "unavailable") return fail("unavailable", keyId);
  // NQ4 and BQE suite 0x05 need a composite key; every other NQ and BQE format a pure ML-DSA-44 key (spec 12.1).
  const wantAlg = level ? level[0] : format === "NQ4" || (format === "BQE" && wire[4] === 0x05) ? "MLDSA44-Ed25519" : "ML-DSA-44";
  if (!rec || rec.key_id !== keyId) return fail("key_unknown", keyId);
  if (rec.algorithm !== wantAlg) return fail(rec.algorithm === "X-Wing" ? "key_unknown" : "key_mismatch", keyId);
  if ((await sha256Hex(rec.public_key)) !== keyId) return fail("key_mismatch", keyId);
  if (carriedPk && !sameBytes(carriedPk, rec.public_key)) return fail("key_mismatch", keyId);
  // Pre-hash formats only for keys whose owner listed them (spec 8.4).
  const fmtName = format === "BQE" ? `BQE${wire[4]}` : format;
  if (!keyAllowsFormat(rec, fmtName)) return fail("format_not_allowed", keyId);
  const ks = judgeKey(rec, opts, now);
  if ("reason" in ks) {
    const r = fail(ks.reason, keyId);
    return ks.provable === false ? { ...r, provable: false } : r;
  }
  const keyCheckedAt = ks.keyCheckedAt;

  const replayGuard = opts.mode === "live" ? opts.replayGuard : undefined;
  // No decryption key: this verifier cannot be the recipient. Refuse, never throw (untrusted input; Python agrees).
  if (format === "BQE" && !opts.recipientSecretKey) return fail("recipient_mismatch", keyId);
  try {
    const nq2opts = { replayGuard, recipientKeyIds: opts.recipientKeyIds ?? [], acceptBroadcast: opts.acceptBroadcast };
    const r = format === "NQ2"
      ? await decodeVernotNQ2(wire, rec.public_key, nq2opts)
      : format === "NQ3"
      ? await decodeVernotNQ3(wire, rec.public_key, nq2opts)
      : format === "NQ4"
      ? await decodeVernotNQ4(wire, rec.public_key, nq2opts)
      : level
      ? await decodeVernotNQLevel(level[0], wire, rec.public_key, nq2opts)
      : format === "NQ"
      ? await decodeVernotNQ(wire, rec.public_key, { replayGuard })
      : await decodeVernotBQE(wire, rec.public_key, opts.recipientSecretKey!, { replayGuard });
    if (!r.verified) return fail(r.rejectReason ?? "bad_signature", keyId, r.replay);
    const decrypted = "decrypted" in r ? { decrypted: r.decrypted as boolean } : {};
    return { verified: true, mode: opts.mode, format, keyId, msg: r.msg, ...decrypted, actionable: opts.mode === "live" && senders !== null, ...notActionable(opts.mode, senders), agentId: rec.agent_id, owner: rec.owner, ...(keyCheckedAt ? { keyCheckedAt } : {}), ...(r.replay ? { replay: r.replay } : {}) };
  } catch (e) {
    const m = (e as Error).message;
    return fail(/^(invalid_message|truncated|unknown_suite|unknown_type|unknown_metadata_key|unknown_metadata_value)/.exec(m)?.[1] ?? "invalid_message", keyId);
  }
}
