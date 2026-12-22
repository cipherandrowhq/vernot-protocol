/**
 * Offline receipt checks for the `vernot verify` command: everything a customer needs to show a
 * receipt is good after the stamp service is gone, from files they saved ahead of time.
 *
 * - trust.json: the attester and receipt log public keys (with origins), the registry key, the
 *   signers' key records, an optional revocation feed snapshot, and optional TSA pins and Rekor key.
 *   The answer of GET /api/vernot/trust-keys is a valid trust.json; add `signers` to it.
 * - snapshot.json (optional): a registry snapshot for offline and air gapped checks (spec 12.4.1,
 *   draft): signed key records plus the whole revocation feed under a signed, dated checkpoint.
 *   With a max age, loadTrust refuses (fails closed) a snapshot that is too old or does not verify.
 * - receipts: as the stamp answer gave them ({attestation, signature, inclusion, checkpoint}).
 * - wires: the signed messages. The service never had them for blind stamps, so only you do.
 * - anchors: the records of GET /api/vernot/anchors, optionally with consistency proofs.
 *
 * No network and no file system here: the CLI reads the files and passes bytes and JSON in.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { StaticKeyResolver, keyTrustedAt, revocationCutoff, type KeyRecord } from "../verifier";
import { verifySignedRecord, RevocationFeedClient, type SignedRecord, type FeedResponse } from "../registryAuthority";
import { DEFAULT_REVOCATION_LOG_ORIGIN } from "../transparencyLog";
import { checkCustodyInFeed, CUSTODY_LOG_REASONS } from "../custodyLog";
import {
  verifyReceipt, checkAttestationShape, attestationSignatureOk, attestationLeaf, inspectWire, ATTEST_MMD_MS,
  type Receipt, type TrustedLog,
} from "./attestation";
import { leafHash, verifyInclusion, verifyConsistency } from "./merkle";
import { verifyCheckpoint, logIdOf, type Checkpoint } from "./checkpoint";
import { meetsWitnessQuorum } from "./witness";
import type { WitnessPolicy } from "./witnessPolicy";
import { BLIND_RULE_SET, blindRequestOf, isBlindRequest, parseBlindRequest, blindDigestHex } from "./blind";
import { checkReceiptPolicy, type PolicyCheck } from "./stampPolicy";
import type { StampRules } from "./stampRules";
import { verifyAnchor, anchoredCheckpoint, ANCHOR_MAX_AGE_MS, DEFAULT_TSA_PINS, type AnchorRecord, type AnchorCheck, type RekorTrust } from "./anchor";

// ── trust.json ────────────────────────────────────────────────────────────────

/** A public key as base64 or base64url, with optional status for a rotated or revoked key. */
export interface TrustKeyJson {
  public_key: string;
  key_id?: string;
  revoked_at?: string | null;
  compromised_since?: string | null;
  expires_at?: string | null;
}
export interface TrustLogJson { public_key: string; origin: string; revoked_at?: string | null; compromised_since?: string | null }
/** A signer key record saved without the registry's signature: the customer vouches for it. */
export interface PlainSignerJson {
  key_id?: string; public_key: string; algorithm?: KeyRecord["algorithm"];
  registered_at?: string; expires_at?: string | null; revoked_at?: string | null; compromised_since?: string | null; formats?: string[];
}

export interface TrustFileJson {
  /** Attester key (spec 10.4). `attesters` lists more than one, for example across a rotation. */
  attester?: TrustKeyJson | null;
  attesters?: TrustKeyJson[];
  /** Receipt log key and origin. `receipt_logs` lists more than one. */
  receipt_log?: TrustLogJson | null;
  receipt_logs?: TrustLogJson[];
  /** Where clients hand over checkpoints (published by GET /api/vernot/trust-keys). Not used by verification. */
  monitor_url?: string | null;
  /** Registry key: checks signed key records (GET /api/vernot/public-keys/<key_id>?signed=1). */
  registry?: { public_key: string } | null;
  /** Revocation log key and origin: checks the revocation feed snapshot. */
  revocation_log?: { public_key: string; origin?: string } | null;
  /** Message signers' key records: signed records from the registry, or plain records you saved. */
  signers?: Array<SignedRecord | PlainSignerJson>;
  /** GET /api/vernot/revocations?since=0 (one page or a list of pages in order). */
  revocation_feed?: FeedResponse | FeedResponse[];
  /** SHA-256 hex of each trusted TSA's SPKI. Default: the built-in pins. */
  tsa_pins?: string[];
  /** Distinct TSAs an anchor needs. Default 2. */
  min_tsa?: number;
  /** Pin the anchor key in Sigstore Rekor: anchors must then carry a valid Rekor entry. */
  rekor?: { anchor_spki: string; rekor_key?: string } | null;
}

export interface Trust {
  attesters: KeyRecord[];
  logs: TrustedLog[];
  signers: Map<string, KeyRecord>;
  /** Time of the revocation feed checkpoint applied, if any: revocations after it are not known here. */
  feedCheckedAt: string | null;
  pins: string[];
  minTsa: number;
  rekor?: RekorTrust;
  /** Problems found while loading (a signer record that did not check out is left out, not fatal). */
  warnings: string[];
}

const b64any = (s: string): Uint8Array => {
  const t = s.replace(/[\t\n\f\r ]/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  return Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const keyIdOf = (pk: Uint8Array) => bytesToHex(sha256(pk));
const FAR = Number.MAX_SAFE_INTEGER;

export class TrustError extends Error {}

/**
 * Registry snapshot (spec 12.4.1, draft). Nothing new is signed: each signer record carries the
 * registry's signature (vernot-registry-v1) and the feed pages carry revocation log checkpoints
 * (vernot-checkpoint-v1). The snapshot's date is the time of its last feed checkpoint.
 */
export interface RegistrySnapshotJson {
  v?: 1;
  /** Signed records, as GET /api/vernot/public-keys/<key_id>?signed=1 answers. */
  signers?: SignedRecord[];
  /** GET /api/vernot/revocations from since=0, every page in order. */
  revocation_feed: FeedResponse | FeedResponse[];
}

export interface LoadTrustOptions {
  /** Registry snapshot. Its keys are checked against the registry and revocation log keys pinned in trust.json. */
  snapshot?: RegistrySnapshotJson;
  /** Refuse a revocation feed whose checkpoint is older than this. Required with a snapshot. */
  maxAgeMs?: number;
  /** Clock for the age check (ms). Default Date.now(). */
  nowMs?: number;
}

/** "90s", "45m", "24h", "7d" (or a bare number of seconds) as milliseconds; null if not a positive duration. */
export function parseMaxAge(s: string): number | null {
  const m = /^([0-9]{1,9})([smhd]?)$/.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]] * 1000;
  return n > 0 ? n : null;
}

const FEED_REASONS: Record<string, string> = {
  stale_checkpoint: "older than the max age",
  bad_checkpoint: "checkpoint not signed by the pinned revocation log key",
  bad_checkpoint_time: "checkpoint dated in the future",
};

/** A record the registry signed, never one `loadTrust` would read as a plain record. */
export const isSignedRecord = (s: unknown): s is SignedRecord => {
  const r = s as Partial<SignedRecord> | null;
  return !!r && typeof r === "object" && !!r.record && typeof r.record === "object" && !Array.isArray(r.record) && typeof r.signature === "string";
};

/** Reads trust.json. Throws TrustError when a required key is missing or does not check out. */
export async function loadTrust(j: TrustFileJson, opts: LoadTrustOptions = {}): Promise<Trust> {
  if (!j || typeof j !== "object") throw new TrustError("trust.json: not a JSON object");
  if (j.signers !== undefined && j.signers !== null && !Array.isArray(j.signers)) throw new TrustError("trust.json: signers is not a list");
  const snap = opts.snapshot;
  if (opts.maxAgeMs !== undefined && !(Number.isFinite(opts.maxAgeMs) && opts.maxAgeMs > 0)) throw new TrustError("max age must be a positive duration");
  if (snap !== undefined) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) throw new TrustError("snapshot: not a JSON object");
    if (opts.maxAgeMs === undefined) throw new TrustError("snapshot: a max age is required");
    if (!snap.revocation_feed) throw new TrustError("snapshot: no revocation_feed");
    if (j.revocation_feed) throw new TrustError("snapshot: trust.json has its own revocation_feed; give one or the other");
    if (!j.registry?.public_key || !j.revocation_log?.public_key) throw new TrustError("snapshot: trust.json must pin the registry and revocation_log keys");
    if (snap.signers !== undefined && !Array.isArray(snap.signers)) throw new TrustError("snapshot: signers is not a list");
    const rpk = b64any(j.registry.public_key);
    for (const [i, s] of (snap.signers ?? []).entries()) {
      if (!s || typeof s !== "object" || !s.record || typeof s.signature !== "string") throw new TrustError(`snapshot: signer ${i} is not a signed record`);
      const ok = await verifySignedRecord(s, rpk, s.record.key_id, Date.parse(s.issued_at), FAR).catch(() => null);
      if (!ok) throw new TrustError(`snapshot: signer ${i}: registry signature does not check out`);
    }
    j = { ...j, signers: [...(j.signers ?? []), ...(snap.signers ?? [])], revocation_feed: snap.revocation_feed };
  }
  if (opts.maxAgeMs !== undefined && !j.revocation_feed) throw new TrustError("max age: trust.json has no revocation_feed to date");
  const warnings: string[] = [];
  const attesters = [...(j.attesters ?? []), ...(j.attester ? [j.attester] : [])].map((a, i) => {
    let pk: Uint8Array;
    try { pk = b64any(a.public_key); } catch { throw new TrustError(`trust.json: attester ${i}: public_key is not base64`); }
    const kid = keyIdOf(pk);
    if (a.key_id && a.key_id !== kid) throw new TrustError(`trust.json: attester ${i}: key_id does not match public_key`);
    return { key_id: kid, public_key: pk, algorithm: "ML-DSA-44", agent_id: "attester", owner: "attester", registered_at: "1970-01-01T00:00:00.000Z",
      expires_at: a.expires_at ?? null, revoked_at: a.revoked_at ?? null, ...(a.compromised_since ? { compromised_since: a.compromised_since } : {}) } as KeyRecord;
  });
  if (attesters.length === 0) throw new TrustError("trust.json: no attester key (attester or attesters)");
  const logs: TrustedLog[] = [...(j.receipt_logs ?? []), ...(j.receipt_log ? [j.receipt_log] : [])].map((l, i) => {
    if (typeof l.origin !== "string" || !l.origin) throw new TrustError(`trust.json: receipt log ${i}: origin missing`);
    let pk: Uint8Array;
    try { pk = b64any(l.public_key); } catch { throw new TrustError(`trust.json: receipt log ${i}: public_key is not base64`); }
    return { publicKey: pk, origin: l.origin, revoked_at: l.revoked_at ?? null, compromised_since: l.compromised_since ?? null };
  });
  if (logs.length === 0) throw new TrustError("trust.json: no receipt log key (receipt_log or receipt_logs)");

  const registryPk = j.registry?.public_key ? b64any(j.registry.public_key) : null;
  const signers = new Map<string, KeyRecord>();
  for (const [i, s] of (j.signers ?? []).entries()) {
    try {
      let rec: KeyRecord | null;
      if ((s as SignedRecord).record && typeof (s as SignedRecord).signature === "string") {
        const sr = s as SignedRecord;
        if (!registryPk) { warnings.push(`signer ${i}: signed record but trust.json has no registry key; skipped`); continue; }
        // Judged as of when the registry signed it: a saved record is older than 5 minutes by design.
        rec = await verifySignedRecord(sr, registryPk, sr.record?.key_id, Date.parse(sr.issued_at), FAR);
        if (!rec) { warnings.push(`signer ${i}: registry signature does not check out; skipped`); continue; }
      } else {
        const p = s as PlainSignerJson;
        const pk = b64any(p.public_key);
        const kid = keyIdOf(pk);
        if (p.key_id && p.key_id !== kid) { warnings.push(`signer ${i}: key_id does not match public_key; skipped`); continue; }
        rec = { key_id: kid, public_key: pk, algorithm: p.algorithm ?? "ML-DSA-44", agent_id: "signer", owner: "signer",
          registered_at: p.registered_at ?? "1970-01-01T00:00:00.000Z", expires_at: p.expires_at ?? null, revoked_at: p.revoked_at ?? null,
          ...(p.compromised_since ? { compromised_since: p.compromised_since } : {}), ...(p.formats ? { formats: [...p.formats] } : {}) };
        new StaticKeyResolver([rec]); // throws on a malformed record
      }
      signers.set(rec.key_id, rec);
    } catch (e) { warnings.push(`signer ${i}: ${(e as Error).message}; skipped`); }
  }

  // The revocation feed snapshot can only make a key less trusted: earliest cutoff wins.
  let feedCheckedAt: string | null = null;
  if (j.revocation_feed) {
    if (!j.revocation_log?.public_key) throw new TrustError("trust.json: revocation_feed needs revocation_log (its public key and origin)");
    const strict = opts.maxAgeMs !== undefined;
    const nowMs = opts.nowMs ?? Date.now();
    const client = new RevocationFeedClient(b64any(j.revocation_log.public_key), j.revocation_log.origin ?? DEFAULT_REVOCATION_LOG_ORIGIN,
      { maxCheckpointAgeMs: opts.maxAgeMs ?? FAR, now: () => nowMs });
    const where = snap ? "snapshot" : "trust.json";
    for (const page of Array.isArray(j.revocation_feed) ? j.revocation_feed : [j.revocation_feed]) {
      const r = await client.apply(page);
      if (!r.ok) {
        throw new TrustError(strict && FEED_REASONS[r.reason]
          ? `${where}: revocation_feed refused, ${FEED_REASONS[r.reason]} (${r.reason})`
          : `${where}: revocation_feed does not check out (${r.reason})`);
      }
    }
    feedCheckedAt = client.lastSyncedAt;
    const earliest = (a: string | null | undefined, b: string | undefined) =>
      a && b ? (Date.parse(a) <= Date.parse(b) ? a : b) : (a ?? b ?? null);
    const merge = (rec: KeyRecord): KeyRecord => {
      const rev = client.revoked.get(rec.key_id), cs = client.compromised.get(rec.key_id);
      if (rev === undefined) return rec;
      return { ...rec, revoked_at: earliest(rec.revoked_at, rev), compromised_since: earliest(rec.compromised_since ?? null, cs ?? rev) };
    };
    // Custody never changes a verdict (spec 12.2.1), so a proof the public log does not hold is a warning.
    for (const rec of signers.values()) {
      const c = checkCustodyInFeed(rec, client.custody, feedCheckedAt);
      if (c && !c.ok && c.reason !== "custody_not_checked") warnings.push(`signer ${rec.key_id.slice(0, 16)}: ${CUSTODY_LOG_REASONS[c.reason]} (${c.reason})`);
    }
    for (const [kid, rec] of signers) signers.set(kid, merge(rec));
    // The attester key is a registry record too (spec 10.4): its revocation is in the same feed.
    attesters.splice(0, attesters.length, ...attesters.map(merge));
  }
  const pins = j.tsa_pins?.length ? j.tsa_pins : DEFAULT_TSA_PINS.map((p) => p.spki_sha256);
  const minTsa = Number.isInteger(j.min_tsa) && (j.min_tsa as number) >= 1 ? (j.min_tsa as number) : 2;
  const rekor = j.rekor?.anchor_spki ? { anchorSpki: b64any(j.rekor.anchor_spki), ...(j.rekor.rekor_key ? { rekorKey: j.rekor.rekor_key } : {}) } : undefined;
  return { attesters, logs, signers, feedCheckedAt, pins, minTsa, ...(rekor ? { rekor } : {}), warnings };
}

// ── anchors.json ──────────────────────────────────────────────────────────────

/** GET /api/vernot/anchors answers ({anchors: [...]}), a list of records, and consistency proofs. */
export interface AnchorsFileJson {
  anchors?: Array<AnchorRecord & { id?: number | string }>;
  /** Receipt log consistency proofs (GET /api/vernot/receipts/consistency?from=N&to=M), hashes base64url. */
  proofs?: Array<{ from: number; to: number; hashes: string[] }>;
}
export interface Anchors {
  records: Array<AnchorRecord & { id?: number | string }>;
  proofs: Array<{ from: number; to: number; hashes: string[] }>;
}
export function loadAnchors(j: AnchorsFileJson | AnchorRecord[]): Anchors {
  if (Array.isArray(j)) return { records: j, proofs: [] };
  return { records: Array.isArray(j?.anchors) ? j.anchors : [], proofs: Array.isArray(j?.proofs) ? j.proofs : [] };
}

// ── one receipt ───────────────────────────────────────────────────────────────

export type ReceiptStatus = "ok" | "ok, wire missing" | "wire mismatch" | string;

export interface AnchorReport {
  ok: boolean;
  reason?: string;
  anchor_id?: number | string;
  anchored_at?: string;
  /** Bitcoin confirmation is not checked here: run this command (the OpenTimestamps client). */
  ots_command?: string;
  ots_pending?: string[];
}

export interface ReceiptReport {
  file?: string;
  status: ReceiptStatus;
  /** Failure code when status is not ok. */
  code?: string;
  log_index?: number;
  attested_at?: string;
  /** First checkpoint time: the time key status is judged at (spec 10.4). */
  trusted_time?: string;
  signer_key_id?: string;
  /** SHA-256 of the wire (full stamps) or of mu (blind stamps). */
  message_sha256?: string;
  blind?: boolean;
  all_checks_passed?: boolean;
  wire?: string;
  anchor?: AnchorReport;
  /** With `auditRecord`: the entry is in the log, but no checkpoint from its first day backs its time. */
  late_checkpoint?: true;
  /** The stamp rules fingerprint the attester signed in (stamp rules v2), judged against the rules you supplied. Absent when the receipt carries none. */
  policy?: PolicyCheck | { policy: "needs_wire"; sha256: string };
}

export interface VerifyOptions {
  anchors?: Anchors;
  requireAnchor?: boolean;
  /** Fail closed unless the checkpoint carries `quorum` cosignatures from these witnesses (spec 10.5.1). */
  requireWitness?: WitnessPolicy;
  /** The account's stamp rules. With them, a receipt's signed policy fingerprint is checked and its wire-and-clock rules re-run; a mismatch or a broken rule fails the receipt. */
  policy?: StampRules | null;
  /**
   * Judge the receipt as an entry in an audit record, not as proof of one message: the signer key's status is
   * the one the attester signed at the time (`results.key_status`), and a checkpoint from over 24 hours after
   * the stamp is reported as `late_checkpoint` instead of refused. Only used without a wire.
   */
  auditRecord?: boolean;
  /** Cache of anchor TSA checks, shared across receipts. */
  anchorCache?: Map<AnchorRecord, Promise<AnchorCheck>>;
}

const fail = (code: string, extra: Partial<ReceiptReport> = {}): ReceiptReport => ({ status: code, code, ...extra });

/** Everything verifyReceipt checks except the message itself: for a receipt whose wire is missing. */
function checkWithoutWire(receipt: Receipt, trust: Trust, auditRecord = false): { ok: true; cp: Checkpoint } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  const a = receipt?.attestation;
  if (!checkAttestationShape(a) || (typeof receipt.signature === "string") === (receipt.batch !== undefined)) return no("invalid_message");
  const rec = trust.attesters.find((r) => r.key_id === a.attester_key_id);
  if (!rec) return no("key_unknown");
  const at = Date.parse(a.attested_at);
  if (!Number.isFinite(at)) return no("invalid_message");
  const st = keyTrustedAt(rec, at);
  if (st === "revoked") return no("key_revoked");
  if (st === "expired") return no("key_expired");
  if (!attestationSignatureOk(receipt, rec.public_key)) return no("bad_signature");
  const log = trust.logs.find((l) => logIdOf(l.publicKey) === a.log_id);
  if (!log) return no("log_unknown");
  const cp = typeof receipt.checkpoint === "string" ? verifyCheckpoint(receipt.checkpoint, log.publicKey, log.origin) : null;
  if (!cp) return no("bad_checkpoint");
  const inc = receipt.inclusion;
  if (!inc || inc.tree_size !== cp.size || !Array.isArray(inc.hashes)) return no("bad_inclusion");
  let path: Uint8Array[];
  try { path = inc.hashes.map(b64any); } catch { return no("bad_inclusion"); }
  if (!verifyInclusion(receiptLeaf(receipt), a.log_index, cp.size, path, cp.root)) return no("bad_inclusion");
  if (at > Date.parse(cp.time)) return no("bad_inclusion");
  if (!auditRecord) {
    if (Date.parse(cp.time) - at > ATTEST_MMD_MS) return no("bad_timestamp");
    const srec = trust.signers.get(a.signer_key_id);
    if (!srec) return no("signer_key_unknown");
    const ss = keyTrustedAt(srec, Date.parse(cp.time));
    if (ss !== "active") return no(`signer_key_${ss}`);
  }
  // After a revoked attester or log key, the log's own time is not trusted (spec 10.4); no pins here.
  // verifyOne may still accept it with an anchor dated before the revocation (rescueByAnchor).
  const logCut = revocationCutoff({ revoked_at: log.revoked_at ?? null, compromised_since: log.compromised_since ?? null });
  // A checkpoint at or after the log key's revocation is refused, as verifyReceipt does (spec 10.4).
  if (logCut !== null && !(Date.parse(cp.time) < logCut)) return no("log_revoked");
  if (revocationCutoff(rec) !== null || logCut !== null) {
    return no("unanchored_after_revocation");
  }
  return { ok: true, cp };
}

/**
 * After an attester or log key revocation, the log's own time proves nothing (spec 10.4). An anchor
 * dated by outside TSAs before the earliest cutoff, over a checkpoint holding the leaf, does: it is
 * the only way an offline verifier with no pinned checkpoints keeps an older receipt. Called only
 * when every other check passed and the revocation was the last thing refused.
 */
async function rescueByAnchor(receipt: Receipt, trust: Trust, opts: VerifyOptions): Promise<{ cp: Checkpoint; anchor: AnchorReport } | null> {
  if (!opts.anchors || opts.anchors.records.length === 0) return null;
  const a = receipt.attestation;
  const rec = trust.attesters.find((r) => r.key_id === a.attester_key_id);
  const log = trust.logs.find((l) => logIdOf(l.publicKey) === a.log_id);
  if (!rec || !log) return null;
  const cp = verifyCheckpoint(receipt.checkpoint, log.publicKey, log.origin);
  if (!cp) return null;
  const cuts = [revocationCutoff(rec), revocationCutoff({ revoked_at: log.revoked_at ?? null, compromised_since: log.compromised_since ?? null })].filter((c): c is number => c !== null);
  if (cuts.length === 0) return null;
  const anchor = await dateByAnchors(receipt, cp, trust, opts.anchors, opts.anchorCache ?? new Map(), Math.max(trust.minTsa, 2));
  if (!anchor.ok || !(Date.parse(anchor.anchored_at!) < Math.min(...cuts))) return null;
  return { cp, anchor };
}

const receiptLeaf = (r: Receipt) => leafHash(attestationLeaf(r.batch !== undefined ? { attestation: r.attestation, batch: r.batch } : { attestation: r.attestation, signature: r.signature }));

const strictAnchorCaches = new WeakMap<Map<AnchorRecord, Promise<AnchorCheck>>, Map<number, Map<AnchorRecord, Promise<AnchorCheck>>>>();

/** Dates a receipt by the earliest anchor whose checkpoint holds its leaf (spec 10.6). */
async function dateByAnchors(receipt: Receipt, cp: Checkpoint, trust: Trust, anchors: Anchors, cache: Map<AnchorRecord, Promise<AnchorCheck>>, minTsa = trust.minTsa): Promise<AnchorReport> {
  // Checks under a stricter minimum (the revocation rescue) get their own cache.
  if (minTsa !== trust.minTsa) {
    let byMin = strictAnchorCaches.get(cache);
    if (!byMin) strictAnchorCaches.set(cache, byMin = new Map());
    cache = byMin.get(minTsa) ?? byMin.set(minTsa, new Map()).get(minTsa)!;
  }
  const a = receipt.attestation;
  const log = trust.logs.find((l) => logIdOf(l.publicKey) === a.log_id)!;
  const at = Date.parse(a.attested_at);
  let best: AnchorReport | null = null;
  let firstReason: string | null = null;
  const note = (r: string) => { if (firstReason === null || firstReason === "no_checkpoint") firstReason = r; };
  for (const rec of anchors.records) {
    if (!cache.has(rec)) cache.set(rec, verifyAnchor(rec, trust.pins, minTsa, trust.rekor));
    const chk = await cache.get(rec)!;
    if (!chk.ok || !chk.anchored_at) { note(chk.reason ?? "invalid"); continue; }
    const acp = anchoredCheckpoint(rec, log.publicKey, log.origin);
    if (!acp) { if (firstReason === null) firstReason = "no_checkpoint"; continue; }
    if (!holdsLeaf(receipt, cp, acp, anchors.proofs)) { note("bad_inclusion"); continue; }
    const ms = Date.parse(chk.anchored_at);
    if (!(ms >= at)) { note("before_attestation"); continue; }
    if (best && Date.parse(best.anchored_at!) <= ms) continue;
    best = { ok: true, anchor_id: rec.id, anchored_at: chk.anchored_at };
    if (chk.ots) {
      best.ots_pending = chk.ots.pending;
      best.ots_command = `ots verify -d ${rec.digest} anchor-${rec.id ?? rec.digest.slice(0, 12)}.ots`;
    }
  }
  if (!best) return { ok: false, reason: anchors.records.length ? (firstReason ?? "no_checkpoint") : "none_given" };
  // The first anchor after the merge comes within the MMD plus one anchoring period (as verifyReceipt).
  if (Date.parse(best.anchored_at!) - at > ATTEST_MMD_MS + ANCHOR_MAX_AGE_MS) return { ...best, ok: false, reason: "too_late" };
  return best;
}

/** The leaf at log_index is in the anchored tree: same tree, an inclusion we hold, or a consistency proof. */
function holdsLeaf(receipt: Receipt, cp: Checkpoint, acp: Checkpoint, proofs: Anchors["proofs"]): boolean {
  const idx = receipt.attestation.log_index;
  if (idx >= acp.size) return false;
  if (acp.size === cp.size) return bytesToHex(acp.root) === bytesToHex(cp.root);
  const [small, big] = acp.size < cp.size ? [acp, cp] : [cp, acp];
  // Logs of different shards can share sizes, so any proof with these sizes may be the one.
  const proved = proofs.some((p) => {
    if (p?.from !== small.size || p.to !== big.size || !Array.isArray(p.hashes)) return false;
    try { return verifyConsistency(small.size, big.size, small.root, big.root, p.hashes.map(b64any)); } catch { return false; }
  });
  if (!proved) return false;
  // The receipt's own inclusion proves the leaf under cp; consistency carries it to the anchored tree.
  return true;
}

/**
 * Checks one receipt. With a wire: the full check of verifyReceipt (the wire must be the one
 * attested). Without one: everything except the message, reported as "ok, wire missing".
 */
export async function verifyOne(receipt: Receipt, wire: Uint8Array | null, trust: Trust, opts: VerifyOptions = {}): Promise<ReceiptReport> {
  const a = receipt?.attestation;
  const base: Partial<ReceiptReport> = checkAttestationShape(a)
    ? { log_index: a.log_index, attested_at: a.attested_at, signer_key_id: a.signer_key_id, message_sha256: a.message_sha256, blind: a.rule_set === BLIND_RULE_SET }
    : {};
  let cp: Checkpoint;
  let status: ReceiptStatus;
  let allPassed: boolean | undefined;
  let trustedTime: string | undefined; // the anchor's time when an anchor rescued the receipt
  if (wire) {
    const v = await verifyReceipt(receipt, wire, {
      resolver: new StaticKeyResolver(trust.attesters), logs: trust.logs, signerResolver: new StaticKeyResolver([...trust.signers.values()]),
    });
    let rescued: Awaited<ReturnType<typeof rescueByAnchor>> = null;
    if (!v.ok && v.reason === "unanchored_after_revocation") rescued = await rescueByAnchor(receipt, trust, opts);
    if (!v.ok && !rescued) return v.reason === "message_mismatch" ? fail("wire mismatch", { ...base, code: "message_mismatch" }) : fail(v.reason, base);
    const log = trust.logs.find((l) => logIdOf(l.publicKey) === a.log_id)!;
    cp = verifyCheckpoint(receipt.checkpoint, log.publicKey, log.origin)!;
    trustedTime = rescued ? rescued.anchor.anchored_at : undefined;
    status = "ok";
    allPassed = v.ok ? v.allPassed : Object.values(a.results).every((r) => r === "pass");
  } else {
    const v = checkWithoutWire(receipt, trust, opts.auditRecord);
    const rescued = !v.ok && v.reason === "unanchored_after_revocation" ? await rescueByAnchor(receipt, trust, opts) : null;
    if (!v.ok && !rescued) return fail(v.reason, base);
    cp = v.ok ? v.cp : rescued!.cp;
    trustedTime = v.ok ? undefined : rescued!.anchor.anchored_at;
    status = "ok, wire missing";
    allPassed = Object.values(a.results).every((r) => r === "pass");
  }
  const out: ReceiptReport = { status, ...base, trusted_time: trustedTime ?? cp.time, all_checks_passed: allPassed };
  if (!wire && opts.auditRecord && Date.parse(cp.time) - Date.parse(a.attested_at) > ATTEST_MMD_MS) out.late_checkpoint = true;
  const ph = a.ext?.["vernot.policy_sha256"];
  if (typeof ph === "string") {
    if (wire) {
      // A blind stamp's rules were judged on the blind request, so a full wire is turned into one first.
      let policyWire = wire;
      if (a.rule_set === BLIND_RULE_SET && !isBlindRequest(wire)) {
        const srec = trust.signers.get(a.signer_key_id);
        try { policyWire = blindRequestOf(wire, srec!.public_key); } catch { policyWire = wire; }
      }
      out.policy = checkReceiptPolicy(receipt, policyWire, opts.policy);
      if (out.policy.policy === "mismatch" || out.policy.policy === "rule_broken") {
        const code = `policy_${out.policy.policy}`;
        return { ...out, status: code, code };
      }
    } else out.policy = { policy: "needs_wire", sha256: ph };
  }
  if (opts.requireWitness && !meetsWitnessQuorum(receipt.checkpoint, opts.requireWitness.witnesses, opts.requireWitness.quorum, Math.floor(Date.now() / 1000))) {
    return { ...out, status: "witness_missing", code: "witness_missing" };
  }
  if (opts.anchors && opts.anchors.records.length > 0) {
    out.anchor = await dateByAnchors(receipt, cp, trust, opts.anchors, opts.anchorCache ?? new Map());
  } else if (opts.requireAnchor) {
    out.anchor = { ok: false, reason: "none_given" };
  }
  if (opts.requireAnchor && !out.anchor?.ok) {
    const code = out.anchor?.reason === "none_given" ? "unanchored" : `anchor_${out.anchor?.reason}`;
    return { ...out, status: code, code };
  }
  return out;
}

// ── wires: match by digest ────────────────────────────────────────────────────

/** Indexes wires by SHA-256 of the bytes, and lazily by blind digest SHA-256(mu) per signer key. */
export class WireIndex {
  private full = new Map<string, string>();
  private blindBy = new Map<string, Map<string, string>>();
  constructor(private wires: Map<string, Uint8Array>) {
    for (const [name, w] of wires) {
      this.full.set(bytesToHex(sha256(w)), name);
      // A saved blind request is matched by its mu directly.
      if (isBlindRequest(w)) { try { this.full.set(blindDigestHex(parseBlindRequest(w).mu), name); } catch { /* not a blind request */ } }
    }
  }
  get size() { return this.wires.size; }
  names() { return [...this.wires.keys()]; }
  bytes(name: string) { return this.wires.get(name) ?? null; }
  /** The wire whose digest the receipt holds, or null. */
  find(receipt: Receipt, trust: Trust): string | null {
    const a = receipt?.attestation;
    if (!a || typeof a.message_sha256 !== "string") return null;
    const hit = this.full.get(a.message_sha256);
    if (hit) return hit;
    if (a.rule_set !== BLIND_RULE_SET) return null;
    const signer = trust.signers.get(a.signer_key_id);
    if (!signer) return null;
    let idx = this.blindBy.get(signer.key_id);
    if (!idx) {
      idx = new Map();
      for (const [name, w] of this.wires) {
        if (isBlindRequest(w)) continue;
        try {
          if (inspectWire(w).signerKeyId !== signer.key_id) continue;
          idx.set(blindDigestHex(parseBlindRequest(blindRequestOf(w, signer.public_key)).mu), name);
        } catch { /* not a wire for this signer */ }
      }
      this.blindBy.set(signer.key_id, idx);
    }
    return idx.get(a.message_sha256) ?? null;
  }
}

export interface FolderSummary { total: number; ok: number; wire_missing: number; wire_mismatch: number; failed: number; anchored: number }

/**
 * Checks every receipt. A wire whose file name matches the receipt's (stem before the first
 * dot, e.g. 42.receipt.json and 42.wire) is checked against it; otherwise wires match by digest.
 */
export async function verifyFolder(
  receipts: Array<{ file: string; receipt: Receipt | null; error?: string }>, wires: WireIndex, trust: Trust, opts: VerifyOptions = {},
): Promise<{ results: ReceiptReport[]; summary: FolderSummary }> {
  const cache = opts.anchorCache ?? new Map();
  const stem = (f: string) => f.replace(/^.*[\\/]/, "").split(".")[0];
  const byStem = new Map<string, string>();
  for (const name of wires.names()) byStem.set(stem(name), name);
  const results: ReceiptReport[] = [];
  for (const r of receipts) {
    if (!r.receipt) { results.push({ file: r.file, status: "invalid_receipt_file", code: "invalid_receipt_file" }); continue; }
    let name = wires.find(r.receipt, trust);
    if (!name) {
      const same = byStem.get(stem(r.file));
      if (same) name = same; // a wire saved beside the receipt that does not match: shown as wire mismatch
    }
    const rep = await verifyOne(r.receipt, name ? wires.bytes(name) : null, trust, { ...opts, anchorCache: cache });
    results.push({ file: r.file, ...rep, ...(name ? { wire: name } : {}) });
  }
  const summary: FolderSummary = { total: results.length, ok: 0, wire_missing: 0, wire_mismatch: 0, failed: 0, anchored: 0 };
  for (const x of results) {
    if (x.status === "ok") summary.ok++;
    else if (x.status === "ok, wire missing") summary.wire_missing++;
    else if (x.status === "wire mismatch") summary.wire_mismatch++;
    else summary.failed++;
    if (x.anchor?.ok) summary.anchored++;
  }
  return { results, summary };
}


/** One line per receipt for people. */
export function formatLine(r: ReceiptReport): string {
  const bits = [r.file ?? "receipt", r.status];
  if (r.log_index !== undefined) bits.push(`log_index ${r.log_index}`);
  if (r.attested_at) bits.push(`attested ${r.attested_at}`);
  if (r.anchor?.ok) bits.push(`anchored ${r.anchor.anchored_at}`);
  else if (r.anchor && r.status.startsWith("ok")) bits.push(`anchor not checked: ${r.anchor.reason}`);
  if (r.policy && r.policy.policy !== "none") bits.push(`stamp rules ${r.policy.policy}${"checked" in r.policy ? ` (re-ran ${r.policy.checked.join(", ")}${r.policy.unchecked.length ? `; not re-run: ${r.policy.unchecked.join(", ")}` : ""})` : ""}`);
  if (r.all_checks_passed === false) bits.push("note: the stamp recorded a failed check");
  return bits.join("  ");
}
