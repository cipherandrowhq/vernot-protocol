/**
 * Attestation statements (spec 10.4) and the receipts that carry them.
 *
 * An attestation says: this attester saw these exact wire bytes, signed by this
 * key, at this time, and they passed (or failed) these named checks. It holds
 * the message hash, key IDs, results and time, never the message text. Each one
 * is a leaf in the receipt log, so a receipt = signed attestation + inclusion
 * proof + signed checkpoint, checkable offline by anyone with the attester and
 * log public keys.
 */
import { signWith, type MlDsa44KeySigner } from "../kms/mlDsaSigner";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { VERSION } from "../codebook";
import { ML_DSA44_SIG_SIZE, KEY_ID_SIZE, nqSigSize, decodeVernotNQ, decodeVernotNQ2, decodeVernotNQ3, decodeVernotNQ4, decodeVernotNQLevel } from "../encoderNQ";
import { levelForVersion } from "../mlDsaLevels";
import { verifySuite3Signature } from "../bqeSuite3";
import { NB, NS, NS_STAMP, inspectBatchWire, inspectStreamStamp, batchWireSignatureFault, streamStampSignatureFault } from "../batchStream";
import { jcs, b64url, fromB64url } from "../mcpEnvelope";
import { keyAllowsFormat, resolveKey, keyTrustedAt, revocationCutoff, type KeyResolver, type KeyRecord } from "../verifier";
import { leafHash, verifyInclusion, MerkleTree, MemoryNodeStore } from "./merkle";
import { verifyCheckpoint, logIdOf } from "./checkpoint";
import { BLIND_RULE_SET, blindDigestHex, blindSignatureFault, blindRequestOf, isBlindRequest, parseBlindRequest } from "./blind";
import { verifyAnchor, anchoredCheckpoint, ANCHOR_MAX_AGE_MS, DEFAULT_TSA_PINS, type AnchorRecord, type RekorTrust } from "./anchor";

export const ATTEST_CONTEXT = new TextEncoder().encode("vernot-attest-v1");
const HEX64 = /^[0-9a-f]{64}$/;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RULE_SET = /^[a-z0-9][a-z0-9._-]*@[0-9][0-9a-z.]*$/;

export type MessageFormat = "NQ6" | "NQ5" | "NQ4" | "NQ3" | "NQ2" | "NQ" | "BQE" | "NB" | "NS";
export type CheckResult = "pass" | "fail";

export interface Attestation {
  v: 1;
  attester_key_id: string;
  message_sha256: string;
  message_format: MessageFormat;
  signer_key_id: string;
  recipient_key_id: string | null;
  rule_set: string;
  results: Record<string, CheckResult>;
  attested_at: string;
  log_id: string;
  log_index: number;
  /** Optional extension members (spec 10.4). Signed with the rest; a verifier ignores keys it does not know. */
  ext?: Record<string, ExtValue>;
}

/** `ext` values are flat: string, finite number, boolean or null. */
export type ExtValue = string | number | boolean | null;

/**
 * A batch signature (spec 10.4, batched form): the attester signs one statement over the
 * RFC 9162 root of a batch of attestations, so one signature covers many receipts.
 */
export interface AttestationBatchProof {
  /** log_index of the batch's first attestation. This one sits at log_index - first_index. */
  first_index: number;
  size: number;
  /** base64url RFC 9162 root over leafHash(UTF8(JCS(attestation))) of the batch, in log order. */
  root: string;
  /** base64url path from this attestation to root. */
  path: string[];
  /** base64url ML-DSA-44 signature over UTF8(JCS(batchStatement)), context vernot-attest-batch-v1. */
  signature: string;
}

/** Exactly one of `signature` (one attestation) or `batch` is present. */
export interface SignedAttestation {
  attestation: Attestation;
  /** base64url ML-DSA-44 signature over UTF8(JCS(attestation)), context vernot-attest-v1. */
  signature?: string;
  batch?: AttestationBatchProof;
}

export const ATTEST_BATCH_CONTEXT = new TextEncoder().encode("vernot-attest-batch-v1");
/** Largest batch an attester signs or a verifier accepts. */
export const ATTEST_BATCH_MAX = 4096;

/** What a batch signature signs. */
export function batchStatement(attesterKeyId: string, logId: string, firstIndex: number, size: number, root: Uint8Array) {
  return { v: 1, type: "vernot-attest-batch", attester_key_id: attesterKeyId, log_id: logId, first_index: firstIndex, size, root: b64url(root) };
}

export const batchStatementBytes = (st: ReturnType<typeof batchStatement>): Uint8Array => new TextEncoder().encode(jcs(st));

/** The batch-tree leaf hash of one attestation. */
export const batchLeafHash = (a: Attestation): Uint8Array => leafHash(new TextEncoder().encode(jcs(a)));

/** Root and per-item paths over attestations in log order. */
export function batchTree(as: Attestation[]): { root: Uint8Array; paths: Uint8Array[][] } {
  const t = new MerkleTree(new MemoryNodeStore());
  for (const a of as) t.appendLeafHash(batchLeafHash(a));
  return { root: t.root(as.length), paths: as.map((_, i) => t.inclusionProof(i, as.length)) };
}

/**
 * True when `s` carries a valid attester signature for its attestation under `attesterPk`,
 * in either form. Checks nothing about the wire or the log.
 */
export function attestationSignatureOk(s: SignedAttestation, attesterPk: Uint8Array): boolean {
  const a = s?.attestation;
  if (!checkAttestationShape(a)) return false;
  const hasSig = typeof s.signature === "string", b = s.batch;
  if (hasSig === (b !== undefined)) return false;
  try {
    if (hasSig) return ml_dsa44.verify(fromB64url(s.signature!), new TextEncoder().encode(jcs(a)), attesterPk, { context: ATTEST_CONTEXT });
    if (!b || typeof b !== "object" || Object.keys(b).length !== 5 || !Array.isArray(b.path) || typeof b.root !== "string" || typeof b.signature !== "string") return false;
    if (!Number.isSafeInteger(b.first_index) || !Number.isSafeInteger(b.size) || b.first_index < 0 || b.size < 1 || b.size > ATTEST_BATCH_MAX) return false;
    const at = a.log_index - b.first_index;
    const root = fromB64url(b.root);
    if (root.length !== 32 || !verifyInclusion(batchLeafHash(a), at, b.size, b.path.map(fromB64url), root)) return false;
    const st = batchStatement(a.attester_key_id, a.log_id, b.first_index, b.size, root);
    return ml_dsa44.verify(fromB64url(b.signature), batchStatementBytes(st), attesterPk, { context: ATTEST_BATCH_CONTEXT });
  } catch { return false; }
}

export interface Receipt extends SignedAttestation {
  inclusion: { tree_size: number; hashes: string[] };
  /** Signed note (checkpoint.ts) for a tree of inclusion.tree_size leaves. */
  checkpoint: string;
  /** Inclusion proof under a checkpoint the verifier pinned earlier (needed once a key is revoked). */
  pinned_inclusion?: { tree_size: number; hashes: string[] };
}

// ─── Wire inspection ────────────────────────────────────────────────────────

export interface WireFacts {
  format: MessageFormat;
  /** Format name for the key's `formats` list: NQ, NQ2 to NQ6, BQE3, BQE4 or BQE5. */
  formatName: string;
  signerKeyId: string;
  recipientKeyId: string | null;
  sha256: string;
  /** A blind stamp request (spec 10.4.1): sha256 is SHA-256 of mu, and there is no content or recipient. */
  blind?: true;
}

/** Reads format and key IDs from the clear parts of a wire. Does not verify anything. */
export function inspectWire(wire: Uint8Array): WireFacts {
  if (isBlindRequest(wire)) {
    const p = parseBlindRequest(wire);
    return { format: p.format, formatName: p.format, signerKeyId: p.keyId, recipientKeyId: null, sha256: blindDigestHex(p.mu), blind: true };
  }
  const hash = bytesToHex(sha256(wire));
  const RECIPIENT_BOUND: Record<number, MessageFormat> = {
    [VERSION.NQ2]: "NQ2", [VERSION.NQ3]: "NQ3", [VERSION.NQ4]: "NQ4", [VERSION.NQ5]: "NQ5", [VERSION.NQ6]: "NQ6",
  };
  if (RECIPIENT_BOUND[wire[0]]) {
    const format = RECIPIENT_BOUND[wire[0]];
    const sigStart = wire.length - nqSigSize(wire[0]);
    const kid = sigStart - KEY_ID_SIZE, to = kid - KEY_ID_SIZE;
    if (to < 4) throw new Error("truncated");
    return { format, formatName: format, signerKeyId: bytesToHex(wire.slice(kid, sigStart)), recipientKeyId: bytesToHex(wire.slice(to, kid)), sha256: hash };
  }
  if (wire[0] === VERSION.NQ) {
    const kid = wire.length - ML_DSA44_SIG_SIZE - KEY_ID_SIZE;
    if (kid < 4) throw new Error("truncated");
    return { format: "NQ", formatName: "NQ", signerKeyId: bytesToHex(wire.slice(kid, kid + KEY_ID_SIZE)), recipientKeyId: null, sha256: hash };
  }
  if (wire[0] === VERSION.BQE) {
    if (wire.length < 70) throw new Error("truncated");
    if (wire[4] !== 0x03 && wire[4] !== 0x04 && wire[4] !== 0x05) throw new Error(wire[4] === 0x01 || wire[4] === 0x02 ? "legacy_suite" : "unknown_suite");
    return { format: "BQE", formatName: `BQE${wire[4]}`, signerKeyId: bytesToHex(wire.slice(6, 38)), recipientKeyId: bytesToHex(wire.slice(38, 70)), sha256: hash };
  }
  // Batch message and stream frame (spec 8.6, 8.7): one message each, signed by the key behind the batch or checkpoint.
  if (wire[0] === NB) {
    const f = inspectBatchWire(wire);
    return { format: "NB", formatName: "NB", signerKeyId: f.signerKeyId, recipientKeyId: f.recipientKeyId, sha256: hash };
  }
  if (wire[0] === NS && wire[1] === NS_STAMP) {
    const f = inspectStreamStamp(wire);
    return { format: "NS", formatName: "NS", signerKeyId: f.signerKeyId, recipientKeyId: f.recipientKeyId, sha256: hash };
  }
  throw new Error("unknown_version");
}

/**
 * Checks the signature as a third party: no recipient key, no decryption, no
 * replay window. Covers NQ v2 to v6 and BQE suites 0x03, 0x04 and 0x05. NQ v1 is accepted here because an attestation records history,
 * not permission to act; BQE suites 0x01 and 0x02 are refused (no recipient binding).
 */
/** The key algorithm a signed format needs (spec 8.5, 8.8, 12.2). */
export function signerAlgorithmFor(formatName: string): string {
  if (formatName === "NQ4" || formatName === "BQE5") return "MLDSA44-Ed25519";
  if (formatName === "NQ5") return "ML-DSA-65";
  if (formatName === "NQ6") return "ML-DSA-87";
  return "ML-DSA-44";
}

export async function thirdPartySignatureCheck(wire: Uint8Array, facts: WireFacts, pk: Uint8Array): Promise<string | null> {
  try {
    // Blind: the signature over mu is all there is to check. The content is not here.
    if (facts.blind) return blindSignatureFault(parseBlindRequest(wire), pk);
    if (facts.format === "NQ2" || facts.format === "NQ3" || facts.format === "NQ4" || facts.format === "NQ5" || facts.format === "NQ6") {
      const o = { recipientKeyIds: [facts.recipientKeyId!], acceptBroadcast: true };
      const level = levelForVersion(wire[0]);
      const r = facts.format === "NQ2" ? await decodeVernotNQ2(wire, pk, o)
        : facts.format === "NQ3" ? await decodeVernotNQ3(wire, pk, o)
        : facts.format === "NQ4" ? await decodeVernotNQ4(wire, pk, o)
        : await decodeVernotNQLevel(level![0], wire, pk, o);
      return r.verified ? null : r.rejectReason ?? "bad_signature";
    }
    if (facts.format === "NB") return batchWireSignatureFault(wire, pk);
    if (facts.format === "NS") return streamStampSignatureFault(wire, pk);
    if (facts.format === "NQ") {
      const r = await decodeVernotNQ(wire, pk);
      return r.verified ? null : r.rejectReason ?? "bad_signature";
    }
    const r = await verifySuite3Signature(wire, pk);
    return r.verified ? null : r.rejectReason ?? "bad_signature";
  } catch (e) {
    return /^(truncated|invalid_message|unknown_type|unknown_metadata_key|unknown_metadata_value)/.exec((e as Error).message)?.[1] ?? "invalid_message";
  }
}

// ─── Statement ──────────────────────────────────────────────────────────────

export function checkAttestationShape(a: unknown): a is Attestation {
  const x = a as Attestation;
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const keys = ["v", "attester_key_id", "message_sha256", "message_format", "signer_key_id", "recipient_key_id",
    "rule_set", "results", "attested_at", "log_id", "log_index"];
  const extra = Object.keys(x).filter((k) => !keys.includes(k));
  if (!keys.every((k) => k in x) || extra.some((k) => k !== "ext")) return false;
  if ("ext" in x && !checkAttestationExt(x.ext)) return false;
  if (x.v !== 1) return false;
  if (![x.attester_key_id, x.message_sha256, x.signer_key_id, x.log_id].every((h) => typeof h === "string" && HEX64.test(h))) return false;
  if (x.recipient_key_id !== null && !(typeof x.recipient_key_id === "string" && HEX64.test(x.recipient_key_id))) return false;
  if (!["NQ6", "NQ5", "NQ4", "NQ3", "NQ2", "NQ", "BQE", "NB", "NS"].includes(x.message_format)) return false;
  if (typeof x.rule_set !== "string" || !RULE_SET.test(x.rule_set)) return false;
  if (!x.results || typeof x.results !== "object" || Array.isArray(x.results)) return false;
  if (!Object.values(x.results).every((r) => r === "pass" || r === "fail")) return false;
  if (typeof x.attested_at !== "string" || !TS.test(x.attested_at) || !Number.isFinite(Date.parse(x.attested_at))) return false;
  return Number.isSafeInteger(x.log_index) && x.log_index >= 0;
}

const EXT_KEY = /^[a-z][a-z0-9_.]{0,63}$/;
const EXT_MAX_KEYS = 32;
const EXT_MAX_BYTES = 4096;

/** `ext` is a non-empty object of at most 32 lowercase keys with flat values, at most 4,096 bytes of JCS. */
export function checkAttestationExt(ext: unknown): boolean {
  if (!ext || typeof ext !== "object" || Array.isArray(ext)) return false;
  const k = Object.keys(ext);
  if (k.length === 0 || k.length > EXT_MAX_KEYS || !k.every((n) => EXT_KEY.test(n))) return false;
  const flat = (v: unknown) => v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
  if (!Object.values(ext).every(flat)) return false;
  try { return new TextEncoder().encode(jcs(ext)).length <= EXT_MAX_BYTES; } catch { return false; }
}

export function signAttestation(a: Attestation, attesterSecretKey: Uint8Array): SignedAttestation {
  if (!checkAttestationShape(a)) throw new Error("invalid_message: attestation shape");
  const sig = ml_dsa44.sign(new TextEncoder().encode(jcs(a)), attesterSecretKey, { context: ATTEST_CONTEXT });
  return { attestation: a, signature: b64url(sig) };
}

/** signAttestation through a key that may be remote (KMS/HSM). Same output. */
export async function signAttestationWith(a: Attestation, signer: MlDsa44KeySigner): Promise<SignedAttestation> {
  if (!checkAttestationShape(a)) throw new Error("invalid_message: attestation shape");
  const sig = await signWith(signer, new TextEncoder().encode(jcs(a)), ATTEST_CONTEXT);
  return { attestation: a, signature: b64url(sig) };
}

/** The log leaf for a signed attestation. */
export const attestationLeaf = (s: SignedAttestation): Uint8Array =>
  new TextEncoder().encode(jcs(s.batch !== undefined ? { attestation: s.attestation, batch: s.batch } : { attestation: s.attestation, signature: s.signature }));

// ─── Verifying a receipt ────────────────────────────────────────────────────

export interface TrustedLog {
  publicKey: Uint8Array;
  origin: string;
  /** When the log key was revoked. Checkpoints dated at or after it are refused. */
  revoked_at?: string | null;
  /** When the log key was compromised, if earlier than revoked_at. */
  compromised_since?: string | null;
}

/** A checkpoint the verifier (or a monitor it trusts) saw and stored before any compromise. */
export interface PinnedCheckpoint {
  log_id: string;
  size: number;
  root: Uint8Array;
  time: string;
}

interface ReceiptVerifyBase {
  /** Resolves the attester key (an ordinary registry record, spec 10.4). */
  resolver: KeyResolver;
  /** Logs this verifier trusts, by log_id or as a list. */
  logs: TrustedLog[];
  /** Rule set the verifier requires, for example "vernot-core@1". Optional. */
  ruleSet?: string;
  /** Pinned checkpoints. Required to accept a receipt once its attester or log key is revoked. */
  pinned?: PinnedCheckpoint[];
  /** The log's maximum merge delay. Default and ceiling 24 hours (spec 10.4). */
  mmdMs?: number;
  /**
   * An outside anchor (TSA time-stamps over log checkpoints, spec 10.6) holding a checkpoint
   * that includes this receipt. `inclusion` proves the leaf under that checkpoint; omit it when
   * the receipt's own inclusion is for the anchored tree size.
   */
  anchor?: { record: AnchorRecord; inclusion?: { tree_size: number; hashes: string[] } };
  /** Refuse unless `anchor` dates the receipt. Without it, the time rests on the operator's keys. */
  requireAnchor?: boolean;
  /** TSA pins, minimum distinct TSAs and Rekor trust for the anchor. Defaults: the built-in pins, 2, none. */
  anchorTrust?: { pins?: string[]; minTsa?: number; rekor?: RekorTrust };
}

/** Spec 10.4: the largest allowed maximum merge delay. */
export const ATTEST_MMD_MS = 24 * 3600_000;

/**
 * signerResolver resolves the message signer's key: the wire signature is re-verified and a
 * receipt whose first checkpoint is at or after the key's compromised_since (or revocation, or
 * expiry) is refused. It is required; without it the verdict is signer_unchecked unless the caller
 * passes skipSignerCheck: true, and then says signerKeyChecked: false (R3S-05).
 */
export type ReceiptVerifyOptions = ReceiptVerifyBase & (
  | { signerResolver: KeyResolver; skipSignerCheck?: boolean }
  | { signerResolver?: undefined; skipSignerCheck: true }
);

export type ReceiptVerdict =
  | { ok: true; attestedAt: string; /** First checkpoint time: use it, not attestedAt, for archive and key-status decisions (spec 10.4). */ trustedTime: string; results: Record<string, CheckResult>; allPassed: boolean; logIndex: number; treeSize: number; historical: true; signerKeyChecked: boolean; /** Earliest outside TSA time over a checkpoint holding the receipt, when an anchor was given. */ anchoredAt?: string }
  | { ok: false; reason: string };

/**
 * Checks a receipt for the wire you hold, in the order of spec 10.4: attester
 * key status, signature, message hash, signer key, then log inclusion under a
 * signed checkpoint. The result is historical (spec 11.4): it shows the message
 * existed and was checked at attested_at. It never authorizes acting on it now.
 */
export async function verifyReceipt(receipt: Receipt, wire: Uint8Array, opts: ReceiptVerifyOptions): Promise<ReceiptVerdict> {
  const fail = (reason: string): ReceiptVerdict => ({ ok: false, reason });
  const a = receipt?.attestation;
  if (!checkAttestationShape(a) || (typeof receipt.signature === "string") === (receipt.batch !== undefined)) return fail("invalid_message");
  if (opts.ruleSet && a.rule_set !== opts.ruleSet) return fail("rule_set_mismatch");

  // 1. Attester key, judged at attested_at: the log stops it being backdated.
  const rec = await resolveKey(opts.resolver, a.attester_key_id);
  if (rec === "unavailable") return fail("unavailable");
  if (!rec || rec.key_id !== a.attester_key_id || rec.algorithm !== "ML-DSA-44") return fail("key_unknown");
  if (bytesToHex(sha256(rec.public_key)) !== a.attester_key_id) return fail("key_mismatch");
  const at = Date.parse(a.attested_at);
  if (!Number.isFinite(at)) return fail("invalid_message");
  const attesterAt = keyTrustedAt(rec, at);
  if (attesterAt === "revoked") return fail("key_revoked");
  if (attesterAt === "expired") return fail("key_expired");

  // 2. Signature: on the attestation, or on the batch root it sits under.
  if (!attestationSignatureOk(receipt, rec.public_key)) return fail("bad_signature");

  // 3-4. The wire we hold is the one attested. A blind receipt (spec 10.4.1) binds mu, so a
  // full wire is first turned into its blind request with the signer's public key.
  const blind = a.rule_set === BLIND_RULE_SET;
  if (!blind && isBlindRequest(wire)) return fail("message_mismatch");
  if (blind && !isBlindRequest(wire)) {
    if (!opts.signerResolver) return fail("signer_unchecked");
    const srec = await resolveKey(opts.signerResolver, a.signer_key_id);
    if (srec === "unavailable") return fail("unavailable");
    if (!srec) return fail("signer_key_unknown");
    try { wire = blindRequestOf(wire, srec.public_key); } catch { return fail("message_mismatch"); }
  }
  let facts: WireFacts;
  try { facts = inspectWire(wire); } catch (e) { return fail((e as Error).message); }
  if (facts.sha256 !== a.message_sha256) return fail("message_mismatch");
  if (facts.signerKeyId !== a.signer_key_id || facts.format !== a.message_format || facts.recipientKeyId !== a.recipient_key_id) {
    return fail("message_mismatch");
  }

  // 5. Inclusion under a signed checkpoint from a log we trust.
  const log = opts.logs.find((l) => logIdOf(l.publicKey) === a.log_id);
  if (!log) return fail("log_unknown");
  const cp = typeof receipt.checkpoint === "string" ? verifyCheckpoint(receipt.checkpoint, log.publicKey, log.origin) : null;
  if (!cp) return fail("bad_checkpoint");
  const inc = receipt.inclusion;
  if (!inc || inc.tree_size !== cp.size || !Array.isArray(inc.hashes)) return fail("bad_inclusion");
  let path: Uint8Array[];
  try { path = inc.hashes.map((h) => fromB64url(h)); } catch { return fail("bad_inclusion"); }
  const leaf = leafHash(attestationLeaf(receipt.batch !== undefined ? { attestation: a, batch: receipt.batch } : { attestation: a, signature: receipt.signature }));
  if (!verifyInclusion(leaf, a.log_index, cp.size, path, cp.root)) return fail("bad_inclusion");
  if (Date.parse(a.attested_at) > Date.parse(cp.time)) return fail("bad_inclusion");
  // Spec 10.4: the checkpoint must come within the MMD of attested_at, so the operator holding
  // both keys cannot backdate attested_at by more than the MMD. Receipts carry the first checkpoint.
  if (Date.parse(cp.time) - Date.parse(a.attested_at) > Math.min(opts.mmdMs ?? ATTEST_MMD_MS, ATTEST_MMD_MS)) return fail("bad_timestamp");

  // 5b. Signer key, judged at the checkpoint time, not attested_at (spec 10.4: the operator
  // chooses attested_at; the first checkpoint holding the leaf is the trusted time).
  if (!opts.signerResolver && opts.skipSignerCheck !== true) return fail("signer_unchecked");
  if (opts.signerResolver) {
    const srec = await resolveKey(opts.signerResolver, a.signer_key_id);
    if (srec === "unavailable") return fail("unavailable");
    if (!srec || srec.key_id !== a.signer_key_id || srec.algorithm !== signerAlgorithmFor(facts.formatName) || bytesToHex(sha256(srec.public_key)) !== a.signer_key_id) {
      return fail("signer_key_unknown");
    }
    const st = keyTrustedAt(srec, Date.parse(cp.time));
    if (st !== "active") return fail(`signer_key_${st}`);
    // Re-verify the wire signature ourselves: never take the attester's "pass" for it (R3S-01).
    if (!keyAllowsFormat(srec, facts.formatName)) return fail("signer_format_not_allowed");
    if (await thirdPartySignatureCheck(wire, facts, srec.public_key)) return fail("signer_bad_signature");
  }

  // 7 (computed first, used by 6). Outside time (audit M2): without it, attested_at and the checkpoint
  // time both come from keys the operator holds. A TSA-dated checkpoint holding the leaf bounds how far back it can go.
  // Keyed by the TSA minimum: a revocation rescue asks for at least two, whatever anchorTrust.minTsa says.
  const anchorDone = new Map<number, { ok: true; at: string } | { ok: false; reason: string }>();
  const configuredMinTsa = opts.anchorTrust?.minTsa ?? 2;
  const anchorCheck = async (minTsa = configuredMinTsa): Promise<{ ok: true; at: string } | { ok: false; reason: string }> => {
    const done = anchorDone.get(minTsa);
    if (done) return done;
    const res = await (async () => {
      const t = opts.anchorTrust ?? {};
      const chk = await verifyAnchor(opts.anchor!.record, t.pins ?? DEFAULT_TSA_PINS.map((p) => p.spki_sha256), minTsa, t.rekor);
      if (!chk.ok || !chk.anchored_at) return { ok: false as const, reason: `anchor_${chk.reason ?? "invalid"}` };
      const acp = anchoredCheckpoint(opts.anchor!.record, log.publicKey, log.origin);
      if (!acp) return { ok: false as const, reason: "anchor_no_checkpoint" };
      const ai = opts.anchor!.inclusion ?? (inc.tree_size === acp.size ? inc : null);
      if (!ai || ai.tree_size !== acp.size || !Array.isArray(ai.hashes) || a.log_index >= acp.size) return { ok: false as const, reason: "anchor_bad_inclusion" };
      let ap: Uint8Array[];
      try { ap = ai.hashes.map((h) => fromB64url(h)); } catch { return { ok: false as const, reason: "anchor_bad_inclusion" }; }
      if (!verifyInclusion(leaf, a.log_index, acp.size, ap, acp.root)) return { ok: false as const, reason: "anchor_bad_inclusion" };
      const anchorMs = Date.parse(chk.anchored_at);
      if (!(anchorMs >= at)) return { ok: false as const, reason: "anchor_before_attestation" };
      // The first anchor after a merge: at most the MMD plus one anchoring period.
      if (anchorMs - at > Math.min(opts.mmdMs ?? ATTEST_MMD_MS, ATTEST_MMD_MS) + ANCHOR_MAX_AGE_MS) return { ok: false as const, reason: "anchor_too_late" };
      return { ok: true as const, at: chk.anchored_at };
    })();
    anchorDone.set(minTsa, res);
    return res;
  };

  // 6. After a revocation, the log's own signed time is not trusted: anyone holding the
  // keys could fork a log and backdate. Require inclusion under a checkpoint pinned before it,
  // or an outside anchor (two or more pinned TSAs) dated before it: the TSAs, not the operator's
  // keys, then prove the leaf existed before the key could be misused (spec 10.4).
  const logCut = revocationCutoff({ revoked_at: log.revoked_at ?? null, compromised_since: log.compromised_since ?? null });
  if (logCut !== null && !(Date.parse(cp.time) < logCut)) return fail("log_revoked");
  const cutoffs = [revocationCutoff(rec), logCut].filter((x): x is number => x !== null);
  let rescuedAt: string | undefined;
  if (cutoffs.length > 0) {
    const cutoff = Math.min(...cutoffs);
    const pi = receipt.pinned_inclusion;
    const pin = (opts.pinned ?? []).find((p) => p.log_id === a.log_id && pi && p.size === pi.tree_size);
    let pinned = false;
    if (pin && pi && Array.isArray(pi.hashes) && Date.parse(pin.time) < cutoff && a.log_index < pin.size) {
      let pp: Uint8Array[];
      try { pp = pi.hashes.map((h) => fromB64url(h)); } catch { return fail("bad_inclusion"); }
      pinned = verifyInclusion(leaf, a.log_index, pin.size, pp, pin.root);
    }
    if (!pinned) {
      const ac = opts.anchor ? await anchorCheck(Math.max(configuredMinTsa, 2)) : null;
      if (!ac?.ok || !(Date.parse(ac.at) < cutoff)) return fail("unanchored_after_revocation");
      rescuedAt = ac.at;
    }
  }

  let anchoredAt: string | undefined;
  if (opts.anchor) {
    const ac = await anchorCheck();
    if (!ac.ok) return fail(ac.reason);
    anchoredAt = ac.at;
  } else if (opts.requireAnchor) {
    return fail("unanchored");
  }

  const allPassed = Object.values(a.results).every((r) => r === "pass");
  return { ok: true, attestedAt: a.attested_at, trustedTime: rescuedAt ?? cp.time, results: a.results, allPassed, logIndex: a.log_index, treeSize: cp.size, historical: true, signerKeyChecked: opts.signerResolver !== undefined, ...(anchoredAt ? { anchoredAt } : {}) };
}
