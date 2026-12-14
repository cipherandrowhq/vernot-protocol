/**
 * Signed VERNOT-J, format "SJ1" (spec 6.6): the message stays readable JSON and the
 * signature travels beside it. The signature covers the JCS form of every member except
 * `sig`, so member order and white space on the wire do not matter.
 *
 * alg "ML-DSA-44": pure ML-DSA-44, ctx "vernot-sj-v1".
 * alg "MLDSA44-Ed25519": composite ML-DSA-44 + Ed25519 (RFC 10073), application ctx "vernot-sj-v1".
 * alg "ML-DSA-65" / "ML-DSA-87": optional higher levels (spec 8.8), ctx "vernot-sj-v1".
 */
import { signWith, type MlDsa44KeySigner } from "./kms/mlDsaSigner";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type { VernotJ } from "./core";
import { assertSignable } from "./signable";
import { jcs } from "./jcs";
import { isIJsonValue, parseIJson } from "./ijson";
import { bytesToHex } from "./codebook";
import { compositeSign, compositeVerify, compositePublicKey, COMPOSITE_PK_SIZE, COMPOSITE_SIG_SIZE } from "./composite";
import { expectedSenders, notActionable, judgeKey, keyAllowsFormat, resolveKey, type VerifyOptions, type VerifyResult } from "./verifier";
import { NQ2_BROADCAST } from "./encoderNQ";
import type { ReplayVerdict } from "./replayGuard";
import { ML_DSA_LEVELS, isHigherMlDsa, type HigherMlDsa } from "./mlDsaLevels";

export const SJ_CONTEXT = new TextEncoder().encode("vernot-sj-v1");
export type SjAlg = "ML-DSA-44" | "MLDSA44-Ed25519" | HigherMlDsa;
export const SJ_ALGS: readonly SjAlg[] = ["ML-DSA-44", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87"];

/** The signed message: Section 4 without `signature` (the digest) and without `attachments`. */
export type SjMessage = Omit<VernotJ, "signature" | "attachments">;

export interface SignedJ {
  vernot: 1;
  format: "SJ1";
  alg: SjAlg;
  /** Signer key_id: SHA-256 of the raw public key (1,312 bytes, or 1,344 for the composite). */
  key_id: string;
  /** Recipient signing key_id; 64 zeros = any recipient. */
  to: string;
  message: SjMessage;
  /** base64url, no padding: 2,420 bytes (ML-DSA-44) or 2,484 bytes (composite). */
  sig: string;
}

const te = new TextEncoder();
const HEX64 = /^[0-9a-f]{64}$/;
const MSG_KEYS = ["confidence", "content", "id", "metadata", "timestamp", "type"];

const b64url = (b: Uint8Array): string => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error("invalid_message: bad base64url");
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

/** The exact bytes an SJ1 signature covers: UTF-8 of JCS(envelope without sig). */
export function sjSigningInput(env: Omit<SignedJ, "sig">): Uint8Array {
  const { vernot, format, alg, key_id, to, message } = env;
  return te.encode(jcs({ vernot, format, alg, key_id, to, message }));
}

export interface SjSigner {
  alg: SjAlg;
  /** ML-DSA-44: 2,560-byte secret key. Composite: 64 bytes (ML-DSA seed || Ed25519 key). Unused with keySigner. */
  secretKey: Uint8Array;
  /** ML-DSA-44 only: sign through this key (KMS/HSM) instead of secretKey. */
  keySigner?: MlDsa44KeySigner;
  /** Needed for ML-DSA-44; derived for the composite. */
  publicKey?: Uint8Array;
}

/** Signs msg as SJ1 for recipient `to` (a key_id, or NQ2_BROADCAST for anyone). */
export async function signJ(msg: VernotJ | SjMessage, signer: SjSigner, to: string): Promise<SignedJ> {
  if (!HEX64.test(to)) throw new Error("invalid_message: to must be 64 lowercase hex");
  const message: SjMessage = {
    id: msg.id, type: msg.type, content: msg.content, confidence: msg.confidence,
    metadata: msg.metadata, timestamp: msg.timestamp,
  };
  assertSignable({ ...message, signature: "" });
  if (!isIJsonValue(message)) throw new Error("invalid_message: message is not I-JSON");
  let pk: Uint8Array;
  if (signer.alg === "MLDSA44-Ed25519") pk = compositePublicKey(signer.secretKey);
  else if (isHigherMlDsa(signer.alg)) {
    if (signer.keySigner) throw new TypeError(`signJ: ${signer.alg} cannot sign through a KMS/HSM key yet`);
    if (!signer.publicKey) throw new TypeError(`signJ: ${signer.alg} needs publicKey`);
    pk = signer.publicKey;
  } else if (signer.alg === "ML-DSA-44") {
    if (signer.keySigner) pk = signer.keySigner.publicKey;
    else if (!signer.publicKey) throw new TypeError("signJ: ML-DSA-44 needs publicKey");
    else pk = signer.publicKey;
  } else throw new TypeError(`signJ: unknown alg ${String(signer.alg)}`);
  const unsigned = { vernot: 1 as const, format: "SJ1" as const, alg: signer.alg, key_id: await sha256Hex(pk), to, message };
  const input = sjSigningInput(unsigned);
  const sig = signer.alg === "MLDSA44-Ed25519"
    ? compositeSign(input, signer.secretKey, SJ_CONTEXT)
    : isHigherMlDsa(signer.alg)
    ? ML_DSA_LEVELS[signer.alg].noble.sign(input, signer.secretKey, { context: SJ_CONTEXT })
    : signer.keySigner
      ? await signWith(signer.keySigner, input, SJ_CONTEXT)
      : ml_dsa44.sign(input, signer.secretKey, { context: SJ_CONTEXT });
  return { ...unsigned, sig: b64url(sig) };
}

const emptyMsg = (): VernotJ => ({ id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" });

/** Parses SJ1 JSON text strictly (I-JSON: no duplicate names, no big integers). */
export function parseSignedJ(text: string): unknown {
  try { return parseIJson(text); } catch (e) { throw new Error(`invalid_message: ${(e as Error).message.replace(/^binding_mismatch: /, "")}`); }
}

/** True when `v` looks like an SJ1 envelope (cheap check before verifySignedJ). */
export const isSignedJ = (v: unknown): v is SignedJ =>
  !!v && typeof v === "object" && (v as { format?: unknown }).format === "SJ1";

/**
 * Conforming SJ1 verifier (spec 6.6, 13): shape, key resolution and status, signature,
 * recipient, Section 4, then (live) Section 11 in the `nq` namespace. Pass the value from
 * parseSignedJ, or an object from an I-JSON parse. Returns no message on any failure.
 */
export async function verifySignedJ(env: unknown, opts: VerifyOptions): Promise<VerifyResult> {
  if (opts.mode === "live" && !(opts as { replayGuard?: unknown }).replayGuard) {
    throw new TypeError("verifySignedJ: live mode needs a replayGuard");
  }
  const now = opts.now ?? Date.now;
  const fail = (reason: string, keyId = "", replay?: ReplayVerdict): VerifyResult => ({
    verified: false, mode: opts.mode, format: "SJ1", keyId, msg: emptyMsg(), actionable: false, rejectReason: reason, ...(replay ? { replay } : {}),
  });
  const e = env as Partial<SignedJ> | null;
  if (!e || typeof e !== "object" || Array.isArray(e) || e.vernot !== 1 || e.format !== "SJ1") return fail("invalid_message");
  if (!isIJsonValue(e)) return fail("invalid_message");
  if (typeof e.alg !== "string" || !SJ_ALGS.includes(e.alg as SjAlg)) return fail("invalid_message");
  if (typeof e.key_id !== "string" || !HEX64.test(e.key_id) || typeof e.to !== "string" || !HEX64.test(e.to) || typeof e.sig !== "string") {
    return fail("invalid_message");
  }
  const m = e.message as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).sort().join() !== MSG_KEYS.join()) return fail("invalid_message", e.key_id);
  let sig: Uint8Array;
  try { sig = fromB64url(e.sig); } catch { return fail("invalid_message", e.key_id); }
  const keyId = e.key_id;
  const alg = e.alg as SjAlg;
  if (sig.length !== (alg === "ML-DSA-44" ? 2420 : isHigherMlDsa(alg) ? ML_DSA_LEVELS[alg].sigSize : COMPOSITE_SIG_SIZE)) return fail("invalid_message", keyId);

  const senders = expectedSenders(opts);
  if (senders && !senders.includes(keyId)) return fail("sender_mismatch", keyId);

  const rec = await resolveKey(opts.resolver, keyId);
  if (rec === "unavailable") return fail("unavailable", keyId);
  if (!rec || rec.key_id !== keyId) return fail("key_unknown", keyId);
  // The algorithm comes from the signer's record, never from the envelope alone (spec 12.1).
  if (rec.algorithm !== alg) return fail("key_mismatch", keyId);
  if (alg === "MLDSA44-Ed25519" && rec.public_key.length !== COMPOSITE_PK_SIZE) return fail("key_mismatch", keyId);
  if ((await sha256Hex(rec.public_key)) !== keyId) return fail("key_mismatch", keyId);
  if (!keyAllowsFormat(rec, "SJ1")) return fail("format_not_allowed", keyId);
  const ks = judgeKey(rec, opts, now);
  if ("reason" in ks) {
    const r = fail(ks.reason, keyId);
    return ks.provable === false ? { ...r, provable: false } : r;
  }

  let input: Uint8Array;
  try { input = sjSigningInput(e as SignedJ); } catch { return fail("invalid_message", keyId); }
  let ok: boolean;
  try {
    ok = alg === "MLDSA44-Ed25519"
      ? compositeVerify(sig, input, rec.public_key, SJ_CONTEXT)
      : isHigherMlDsa(alg)
      ? ML_DSA_LEVELS[alg].noble.verify(sig, input, rec.public_key, { context: SJ_CONTEXT })
      : ml_dsa44.verify(sig, input, rec.public_key, { context: SJ_CONTEXT });
  } catch { ok = false; }
  if (!ok) return fail("bad_signature", keyId);

  const forUs = (opts.recipientKeyIds ?? []).includes(e.to) || (e.to === NQ2_BROADCAST && opts.acceptBroadcast === true);
  if (!forUs) return fail("recipient_mismatch", keyId);

  const msg: VernotJ = { ...(m as unknown as SjMessage), signature: "" };
  try { assertSignable(msg); } catch { return fail("invalid_message", keyId); }

  let replay: ReplayVerdict | undefined;
  if (opts.mode === "live") {
    // Same namespace as NQ: one id per signer key, whatever the format (spec 11.3).
    replay = await opts.replayGuard.check(keyId, msg.id, Date.parse(msg.timestamp), "nq");
    if (!replay.ok) return fail(replay.reason, keyId, replay);
  }
  return {
    verified: true, mode: opts.mode, format: "SJ1", keyId, msg, actionable: opts.mode === "live" && senders !== null, ...notActionable(opts.mode, senders),
    agentId: rec.agent_id, owner: rec.owner, ...(ks.keyCheckedAt ? { keyCheckedAt: ks.keyCheckedAt } : {}), ...(replay ? { replay } : {}),
  };
}
