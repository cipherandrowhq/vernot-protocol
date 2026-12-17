/**
 * Section 13 receive procedure: one entry point for any VERNOT bytes.
 *
 * Step 1 is the signature policy. It is set per endpoint, channel or
 * transport-authenticated peer by the caller (`requireSigned`), never read
 * from the message: an attacker who strips a signature picks the type and
 * claimed sender. The default requires a signed encoding.
 */
import type { VernotJ } from "./core";
import { VERSION } from "./codebook";
import { decodeVernotN, encodeVernotN, checkNDigest } from "./encoderN";
import { fromEnvelope, jcs } from "./mcpEnvelope";
import { parseIJson } from "./ijson";
import { verifyVernot, type VerifyOptions, type VerifyResult } from "./verifier";
import { verifySignedJ, isSignedJ } from "./signedJ";

const SIGNED_FIRST_BYTES = new Set<number>([VERSION.NQ7, VERSION.NQ6, VERSION.NQ5, VERSION.NQ4, VERSION.NQ3, VERSION.NQ2, VERSION.NQ, VERSION.BQE]);

export type ReceiveOptions = VerifyOptions & {
  /**
   * Step 1: require a signed encoding on this endpoint, channel or authenticated peer.
   * Default true (spec 13: SHOULD for every message from another party). Set it from
   * where the bytes arrived, never from anything inside them.
   */
  requireSigned?: boolean;
  /** Steps 2 and 3: check the digest of unsigned J and N (spec 6.2) and fail with bad_digest. */
  checkDigest?: boolean;
};

export type ReceiveResult =
  | { result: "verified"; verified: VerifyResult }
  | { result: "unverified"; format: "J" | "N"; msg: VernotJ }
  | { result: "error"; code: string; verified?: VerifyResult };

const error = (code: string, verified?: VerifyResult): ReceiveResult => ({ result: "error", code, ...(verified ? { verified } : {}) });

const J_MEMBERS = new Set(["id", "type", "content", "confidence", "metadata", "timestamp", "signature"]);

/** Section 4 check of a VERNOT-J object, by a strict N round trip (the N decoder applies Section 4). */
async function checkJ(text: string): Promise<VernotJ | null> {
  let o: unknown;
  try { o = parseIJson(text); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const keys = Object.keys(o);
  if (keys.some((k) => !J_MEMBERS.has(k)) || keys.length !== J_MEMBERS.size) return null;
  const m = o as VernotJ;
  try {
    const back = decodeVernotN(await encodeVernotN(m));
    const strip = (x: VernotJ) => jcs({ ...x, signature: "" });
    return strip(back) === strip(m) ? m : null;
  } catch {
    return null;
  }
}

export async function receiveVernot(w: Uint8Array, opts: ReceiveOptions, depth = 0): Promise<ReceiveResult> {
  if (w.length === 0) return error("truncated");
  // Step 1. Policy, from the channel only.
  const signed = SIGNED_FIRST_BYTES.has(w[0]);
  if (opts.requireSigned !== false && !signed && w[0] !== 0x7b) return error("signature_required");

  // Step 2. JSON: the 6.3 envelope, or VERNOT-J.
  if (w[0] === 0x7b) {
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(w); } catch { return error("invalid_message"); }
    let obj: unknown;
    try { obj = parseIJson(text); } catch { return error("invalid_message"); }
    if (obj && typeof obj === "object" && !Array.isArray(obj) && Object.prototype.hasOwnProperty.call(obj, "vernot")) {
      if (depth > 0) return error("invalid_message");
      if (isSignedJ(obj)) {
        // Signed VERNOT-J (spec 6.6): verified from the value parsed above, never a second parse.
        const v = await verifySignedJ(obj, opts);
        return v.verified ? { result: "verified", verified: v } : error(v.rejectReason ?? "bad_signature", v);
      }
      let wire: Uint8Array;
      try { wire = fromEnvelope(obj); } catch (e) {
        const m = (e as Error).message;
        return error(/^(key_mismatch|unknown_version|truncated)/.exec(m)?.[1] ?? "invalid_message");
      }
      return receiveVernot(wire, opts, depth + 1);
    }
    if (opts.requireSigned !== false) return error("signature_required");
    const msg = await checkJ(text);
    if (!msg) return error("invalid_message");
    if (opts.checkDigest && !(await checkNDigest(msg))) return error("bad_digest");
    return { result: "unverified", format: "J", msg };
  }

  // Step 3. Binary.
  if (w[0] === VERSION.N) {
    let msg: VernotJ;
    try { msg = decodeVernotN(w); } catch (e) {
      const m = (e as Error).message;
      return error(/^(truncated|unknown_type|unknown_metadata_key|unknown_metadata_value)/.exec(m)?.[1] ?? "invalid_message");
    }
    if (opts.checkDigest && !(await checkNDigest(msg))) return error("bad_digest");
    return { result: "unverified", format: "N", msg };
  }
  if (!signed) return error("unknown_version");

  // Step 4. Signed encodings, in the numbered order (verifyVernot).
  const v = await verifyVernot(w, opts);
  return v.verified ? { result: "verified", verified: v } : error(v.rejectReason ?? "bad_signature", v);
}
