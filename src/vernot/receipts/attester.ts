/**
 * The attester role of the receipt log (spec 10.4), split from the log so the
 * two keys can live in different workers (PRO-06 residual).
 *
 * An Attester checks a wire as a third party and returns a signed attestation
 * for a given log position. The log never holds the attester secret: it only
 * checks what comes back (checkReturnedAttestation) before appending.
 */
import { signWith, type MlDsa44KeySigner } from "../kms/mlDsaSigner";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { jcs, fromB64url, b64url } from "../mcpEnvelope";
import { keyRecordStatus, keyAllowsFormat, resolveKey, type KeyResolver } from "../verifier";
import {
  inspectWire, thirdPartySignatureCheck, signerAlgorithmFor, signAttestation, signAttestationWith, checkAttestationShape, attestationSignatureOk,
  batchStatement, batchStatementBytes, batchTree, ATTEST_BATCH_CONTEXT, ATTEST_BATCH_MAX,
  type Attestation, type CheckResult, type ExtValue, type SignedAttestation, type WireFacts, checkAttestationExt,
} from "./attestation";
import { BLIND_RULE_SET } from "./blind";

export class AttestError extends Error {
  constructor(public code: string) { super(code); }
}

export const CORE_RULE_SET = "vernot-core@1";

/** How far the attester's clock may differ from the log's before the log refuses its attested_at (R3S-01). */
export const ATTEST_CLOCK_SKEW_MS = 60_000;

/** How far ahead of the attester's clock a log may push attested_at (its own monotonic floor). */
export const NOT_BEFORE_MAX_AHEAD_MS = 24 * 3_600_000;

export interface KeyPair { publicKey: Uint8Array; secretKey: Uint8Array }

/** A key held here (KeyPair) or in a KMS/HSM (publicKey + signer). */
export type SigningKey = KeyPair | { publicKey: Uint8Array; signer: MlDsa44KeySigner };

export const isRemoteKey = (k: SigningKey): k is { publicKey: Uint8Array; signer: MlDsa44KeySigner } => "signer" in k && !!k.signer;

/** Extra checks a rule set runs on a wire whose signature already passed. */
export type RuleCheck = (wire: Uint8Array, facts: WireFacts) => Promise<Record<string, CheckResult>> | Record<string, CheckResult>;

/** Where the attestation will sit, chosen by the log. */
export interface AttestContext {
  logId: string;
  logIndex: number;
  /** Latest attested_at already in the log; the attester never signs an earlier time. */
  notBefore: string | null;
}

/** Where a batch will sit: its first attestation gets firstIndex, the next firstIndex + 1, ... */
export interface BatchContext {
  logId: string;
  firstIndex: number;
  notBefore: string | null;
}

/**
 * The attester's answer to a batch: one entry per wire, in order. Accepted wires get
 * consecutive log indices from firstIndex; refused ones get a code and no index. One
 * signature covers the accepted ones (null when none were accepted).
 */
export interface BatchAttestation {
  items: ({ ok: true; attestation: Attestation } | { ok: false; code: string })[];
  signature: string | null;
}

/** An attester's split of its last attestBatch, in ms: fetching signer records, then the call itself. */
export interface AttesterTiming { records_ms: number; call_ms: number }

export interface Attester {
  readonly publicKey: Uint8Array;
  /** Set by attestBatch, for the log's batch timing. */
  readonly lastBatchTiming?: AttesterTiming;
  /** Log-side source of signer keys, used when the log has no signerResolver of its own. */
  readonly signerResolver?: KeyResolver;
  /** The members to sign for this wire: the caller's, plus any the signer's key record adds (custody). The log checks for exactly these. */
  extFor?(wire: Uint8Array, ext?: Record<string, ExtValue>): Promise<Record<string, ExtValue> | undefined>;
  /** Runs the checks and signs. Throws AttestError when the wire is refused. */
  /** `ext`: members the caller asks the attester to sign into the attestation (spec 10.4). */
  attest(wire: Uint8Array, ctx: AttestContext, ext?: Record<string, ExtValue>): Promise<SignedAttestation>;
  /** Checks many wires and signs once over their batch root. Optional; the log falls back to attest(). */
  attestBatch?(wires: Uint8Array[], ctx: BatchContext, exts?: (Record<string, ExtValue> | undefined)[]): Promise<BatchAttestation>;
}

export interface AttestCoreOptions {
  resolver: KeyResolver;
  keyPair: SigningKey;
  ruleSet?: string;
  rules?: RuleCheck;
  nowMs: number;
}

/** The attester's time for a log position: its own clock, held back only from going before notBefore. */
function attestTime(notBefore: string | null, nowMs: number): string {
  let floor = 0;
  if (notBefore !== null) {
    floor = Date.parse(notBefore);
    if (!Number.isFinite(floor) || floor > nowMs + NOT_BEFORE_MAX_AHEAD_MS) throw new AttestError("invalid_request");
  }
  return new Date(Math.max(nowMs, floor)).toISOString();
}

/** The attester's checks and signature. Shared by LocalAttester and the attester worker. */
export async function attestCore(wire: Uint8Array, ctx: AttestContext, o: AttestCoreOptions, ext?: Record<string, ExtValue>): Promise<SignedAttestation> {
  if (!/^[0-9a-f]{64}$/.test(ctx.logId) || !Number.isSafeInteger(ctx.logIndex) || ctx.logIndex < 0) throw new AttestError("invalid_request");
  const attestation = await buildAttestation(wire, ctx.logId, ctx.logIndex, attestTime(ctx.notBefore, o.nowMs), o, ext);
  return isRemoteKey(o.keyPair) ? signAttestationWith(attestation, o.keyPair.signer) : signAttestation(attestation, o.keyPair.secretKey);
}

/**
 * Batched attestation (spec 10.4): checks each wire, gives the accepted ones consecutive
 * log indices and one shared attested_at, and signs their batch root once.
 */
export async function attestBatchCore(wires: Uint8Array[], ctx: BatchContext, o: AttestCoreOptions, itemResolvers?: KeyResolver[], exts?: (Record<string, ExtValue> | undefined)[]): Promise<BatchAttestation> {
  if (!/^[0-9a-f]{64}$/.test(ctx.logId) || !Number.isSafeInteger(ctx.firstIndex) || ctx.firstIndex < 0) throw new AttestError("invalid_request");
  if (!Array.isArray(wires) || wires.length < 1 || wires.length > ATTEST_BATCH_MAX) throw new AttestError("invalid_request");
  const at = attestTime(ctx.notBefore, o.nowMs);
  const items: BatchAttestation["items"] = [];
  const accepted: Attestation[] = [];
  for (const [k, wire] of wires.entries()) {
    try {
      const a = await buildAttestation(wire, ctx.logId, ctx.firstIndex + accepted.length, at, itemResolvers ? { ...o, resolver: itemResolvers[k] } : o, exts?.[k]);
      accepted.push(a);
      items.push({ ok: true, attestation: a });
    } catch (e) {
      if (!(e instanceof AttestError)) throw e;
      items.push({ ok: false, code: e.code });
    }
  }
  if (accepted.length === 0) return { items, signature: null };
  const st = batchStatement(accepted[0].attester_key_id, ctx.logId, ctx.firstIndex, accepted.length, batchTree(accepted).root);
  const msg = batchStatementBytes(st);
  const sig = isRemoteKey(o.keyPair)
    ? await signWith(o.keyPair.signer, msg, ATTEST_BATCH_CONTEXT)
    : ml_dsa44.sign(msg, o.keyPair.secretKey, { context: ATTEST_BATCH_CONTEXT });
  return { items, signature: b64url(sig) };
}

async function buildAttestation(wire: Uint8Array, logId: string, logIndex: number, attestedAt: string, o: AttestCoreOptions, ext?: Record<string, ExtValue>): Promise<Attestation> {
  if (ext !== undefined && !checkAttestationExt(ext)) throw new AttestError("invalid_request");
  const attesterKeyId = bytesToHex(sha256(o.keyPair.publicKey));
  let facts: WireFacts;
  try { facts = inspectWire(wire); } catch (e) { throw new AttestError((e as Error).message.split(":")[0]); }
  const rec = await resolveKey(o.resolver, facts.signerKeyId);
  if (rec === "unavailable") throw new AttestError("unavailable");
  if (!rec || rec.key_id !== facts.signerKeyId || rec.algorithm !== signerAlgorithmFor(facts.formatName)) throw new AttestError("key_unknown");
  if (rec.key_id === attesterKeyId) throw new AttestError("key_unknown");
  if (!keyAllowsFormat(rec, facts.formatName)) throw new AttestError("format_not_allowed");
  const status = keyRecordStatus(rec, o.nowMs);
  if (status !== "active") throw new AttestError(status === "revoked" ? "key_revoked" : "key_expired");
  const sigFault = await thirdPartySignatureCheck(wire, facts, rec.public_key);
  if (sigFault) throw new AttestError(sigFault);

  const results: Record<string, CheckResult> = { signature: "pass", key_status: "pass" };
  // Content rules need the content; a blind request has none (spec 10.4.1).
  if (o.rules && !facts.blind) {
    for (const [k, v] of Object.entries(await o.rules(wire, facts))) {
      if (k in results) continue; // the core checks cannot be overwritten
      results[k] = v === "pass" ? "pass" : "fail";
    }
  }

  return {
    v: 1,
    attester_key_id: attesterKeyId,
    message_sha256: facts.sha256,
    message_format: facts.format,
    signer_key_id: facts.signerKeyId,
    recipient_key_id: facts.recipientKeyId,
    rule_set: facts.blind ? BLIND_RULE_SET : o.ruleSet ?? CORE_RULE_SET,
    results,
    attested_at: attestedAt,
    log_id: logId,
    log_index: logIndex,
    ...(ext !== undefined ? { ext } : {}),
  };
}

/** In-process attester, for tests and local development. Production uses the attester worker. */
export class LocalAttester implements Attester {
  readonly publicKey: Uint8Array;
  readonly signerResolver: KeyResolver;
  constructor(private o: { keyPair: SigningKey; resolver: KeyResolver; ruleSet?: string; rules?: RuleCheck; now?: () => number }) {
    this.publicKey = o.keyPair.publicKey;
    this.signerResolver = o.resolver;
  }
  attest(wire: Uint8Array, ctx: AttestContext, ext?: Record<string, ExtValue>): Promise<SignedAttestation> {
    return attestCore(wire, ctx, { ...this.o, nowMs: (this.o.now ?? Date.now)() }, ext);
  }
  attestBatch(wires: Uint8Array[], ctx: BatchContext, exts?: (Record<string, ExtValue> | undefined)[]): Promise<BatchAttestation> {
    return attestBatchCore(wires, ctx, { ...this.o, nowMs: (this.o.now ?? Date.now)() }, undefined, exts);
  }
}

/**
 * What the log checks on an attestation before appending it: shape, the pinned
 * attester's signature, the wire it holds, the position it asked for, and time order.
 * Returns an error code, or null when it may be appended.
 */
export function checkReturnedAttestation(
  s: SignedAttestation, wire: Uint8Array, ctx: AttestContext, attesterPk: Uint8Array, logPk: Uint8Array, ext?: Record<string, ExtValue>,
): string | null {
  const a = s?.attestation;
  if (!checkAttestationShape(a) || typeof s.signature !== "string" || s.batch !== undefined) return "attester_bad_attestation";
  const attesterKeyId = bytesToHex(sha256(attesterPk));
  if (attesterKeyId === bytesToHex(sha256(logPk)) || a.attester_key_id !== attesterKeyId) return "attester_bad_attestation";
  if (!attestationSignatureOk(s, attesterPk)) return "attester_bad_signature";
  return checkAttestationBinding(a, wire, ctx, ext);
}

/** The non-signature half of checkReturnedAttestation: wire, position, core results, time order. */
/** `ext` is what the log asked the attester to sign: the attestation must carry exactly that, nothing else. */
export function checkAttestationBinding(a: Attestation, wire: Uint8Array, ctx: AttestContext, ext?: Record<string, ExtValue>): string | null {
  if (jcs(a.ext ?? null) !== jcs(ext ?? null)) return "attester_bad_attestation";
  let facts: WireFacts;
  try { facts = inspectWire(wire); } catch { return "attester_message_mismatch"; }
  if (a.message_sha256 !== facts.sha256 || a.signer_key_id !== facts.signerKeyId ||
    a.message_format !== facts.format || a.recipient_key_id !== facts.recipientKeyId ||
    (a.rule_set === BLIND_RULE_SET) !== (facts.blind === true)) return "attester_message_mismatch";
  if (a.log_id !== ctx.logId || a.log_index !== ctx.logIndex) return "attester_bad_attestation";
  if (a.results.signature !== "pass" || a.results.key_status !== "pass") return "attester_bad_attestation";
  if (ctx.notBefore !== null && Date.parse(a.attested_at) < Date.parse(ctx.notBefore)) return "attester_time";
  return null;
}

/**
 * How long the log accepts a key check a stamp batcher of its own worker just made, in ms. Within it
 * the log does not read the key again; past it (a busy queue) the log reads the key itself. So a
 * revocation takes hold in the log about this long after the registry has it, plus any difference
 * between the two objects' clocks (not bounded here; Cloudflare keeps them within a few ms). 0 turns the reuse off.
 */
export const KEY_STATUS_FRESH_MS = 500;

/**
 * How far ahead of the log's clock a batcher's check may read and still count. On Cloudflare Date.now()
 * is the time of the last I/O of the request the code runs for, so the log's clock can lag a batcher's
 * by the length of a batch (preview run 5). A time further ahead than this is not believed.
 */
export const KEY_CLOCK_LAG_MS = 2_000;

/** True when a batcher's check, made at `checkedAt` (ms), may stand in for the log's own at `nowMs`. */
export function keyCheckFresh(checkedAt: number | undefined, nowMs: number): boolean {
  return typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt <= nowMs + KEY_CLOCK_LAG_MS && nowMs - checkedAt <= KEY_STATUS_FRESH_MS;
}

/**
 * The log's own check of the wire (R3S-01): it resolves the signer key itself and
 * verifies the signature and key status, so it never relies on the attester's "pass".
 */
export async function logSideSignerCheck(wire: Uint8Array, resolver: KeyResolver | undefined, nowMs: number, signatureChecked = false): Promise<string | null> {
  if (!resolver) return "signer_unresolved";
  let facts: WireFacts;
  try { facts = inspectWire(wire); } catch { return "invalid_message"; }
  const rec = await resolveKey(resolver, facts.signerKeyId);
  if (rec === "unavailable") return "unavailable";
  if (!rec || rec.key_id !== facts.signerKeyId || rec.algorithm !== signerAlgorithmFor(facts.formatName) || bytesToHex(sha256(rec.public_key)) !== facts.signerKeyId) return "key_unknown";
  if (!keyAllowsFormat(rec, facts.formatName)) return "format_not_allowed";
  const status = keyRecordStatus(rec, nowMs);
  if (status !== "active") return status === "revoked" ? "key_revoked" : "key_expired";
  // signatureChecked: a stamp batcher of this same worker already verified the signature under this
  // key id (the id is the hash of the public key, so the result cannot differ). Key status is read here.
  return signatureChecked ? null : thirdPartySignatureCheck(wire, facts, rec.public_key);
}

/** attested_at must lie in [max(last, now - skew), max(last, now + skew)] on the log's clock (R3S-01). */
export function attestedAtFault(attestedAt: string, notBefore: string | null, logNowMs: number): string | null {
  const t = Date.parse(attestedAt);
  if (!Number.isFinite(t)) return "attester_time";
  const last = notBefore === null ? -Infinity : Date.parse(notBefore);
  if (!Number.isFinite(last) && notBefore !== null) return "attester_time";
  if (t < Math.max(last, logNowMs - ATTEST_CLOCK_SKEW_MS) || t > Math.max(last, logNowMs + ATTEST_CLOCK_SKEW_MS)) return "attester_time";
  return null;
}
