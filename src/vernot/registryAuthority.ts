/**
 * Revocation distribution (spec 12.4): signed registry records and a
 * revocation feed in the append-only log.
 *
 * - A lookup answer is { record, issued_at } in JCS form, ML-DSA-44 signed by
 *   the registry key under context "vernot-registry-v1".
 * - Every revocation is appended to the log as a "revocation" entry, and every
 *   checked custody proof as a "custody" entry (custodyLog.ts). A feed
 *   response carries the entries since the client's last size, each with an
 *   inclusion proof, a checkpoint (C2SP signed note, same format as the
 *   receipt log) and a consistency proof from the client's last checkpoint.
 *   RevocationFeedClient checks all of it.
 */
import { checkKeyCustody, type KeyCustody } from "./custody";
import { parseCustodyLogEntry } from "./custodyLog";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex } from "./codebook";
import { signWith, type MlDsa44KeySigner } from "./kms/mlDsaSigner";
import { fromB64url as strictB64url, jcs } from "./mcpEnvelope";
import { isIJsonValue, parseIJson } from "./ijson";
import { isTimestamp } from "./signable";
import { isCodebookVersion, type KeyRecord, type KeyResolver } from "./verifier";
import { RegistryUnavailableError, type StoredKeyRecord } from "./registryTypes";
import type { KeyAlgorithm } from "./registrationProof";
import { ANCHOR_MAX_AGE_MS, anchoredCheckpoints, auditRekorWindow, consistentWithAnchor, verifyAnchor, type AnchorRecord, type RekorTrust } from "./receipts/anchor";
import { sameUuid, type RekorEntry } from "./receipts/rekor";
import {
  TransparencyLog, verifyCheckpoint, verifyInclusion, verifyConsistency, leafHash, fromB64url, logHexToBytes,
  DEFAULT_REVOCATION_LOG_ORIGIN, type Checkpoint,
} from "./transparencyLog";

const te = new TextEncoder();
export const REGISTRY_SIG_CONTEXT = te.encode("vernot-registry-v1");
/** A signed answer older than this is stale: it could hide a later revocation (spec 12.4, 5-minute cache). */
export const SIGNED_RECORD_MAX_AGE_MS = 300_000;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The registry record of spec 12.2 as JSON (public_key base64url). */
export interface RecordJson {
  key_id: string; public_key: string; algorithm: KeyAlgorithm; agent_id: string; owner: string;
  registered_at: string; expires_at: string; revoked_at: string | null; suites?: number[];
  /** Present once revoked (spec 12.4). Signed with the rest. */
  compromised_since?: string;
  /** Signing keys only (spec 12.2). Signed with the rest, so a verifier can admit NQ3 / BQE4 for this key. */
  formats?: string[];
  /** Highest codebook version the holder decodes (spec 5.4, 12.2). Absent means 1. Signed with the rest. */
  codebook_version?: number;
  /** Where the key is held (spec 12.2). Signed with the rest. */
  vernot_custody?: KeyCustody;
}

/** Every signed format name spec 12.2 defines. */
export const SIGNED_FORMATS = ["NQ", "NQ2", "NQ3", "NQ4", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1", "NQ5", "NQ6", "NB", "NS"] as const;
/** A composite (MLDSA44-Ed25519) key signs only these (spec 8.5, 12.2). */
const COMPOSITE_ONLY = ["NQ4", "SJ1", "BQE5"];
/** Formats each key algorithm may list (spec 8.8, 12.2). */
const formatsFor = (alg: string): readonly string[] =>
  alg === "MLDSA44-Ed25519" ? COMPOSITE_ONLY
    : alg === "ML-DSA-65" ? ["NQ5", "SJ1"]
    : alg === "ML-DSA-87" ? ["NQ6", "SJ1"]
    : SIGNED_FORMATS.filter((f) => f !== "NQ4" && f !== "BQE5" && f !== "NQ5" && f !== "NQ6");
export interface SignedRecord { record: RecordJson; issued_at: string; signature: string }

export function recordJson(r: StoredKeyRecord): RecordJson {
  const pk = Uint8Array.from(atob(r.public_key_b64), (c) => c.charCodeAt(0));
  return {
    key_id: r.key_id, public_key: b64url(pk), algorithm: r.algorithm, agent_id: r.agent_id, owner: r.owner,
    registered_at: r.registered_at, expires_at: r.expires_at, revoked_at: r.revoked_at,
    ...(r.compromised_since ? { compromised_since: r.compromised_since } : {}),
    ...(r.suites ? { suites: r.suites } : {}),
    ...(r.formats ? { formats: [...r.formats] } : {}),
    ...(r.codebook_version !== undefined ? { codebook_version: r.codebook_version } : {}),
    ...(r.vernot_custody ? { vernot_custody: r.vernot_custody } : {}),
  };
}

export function signRecord(r: StoredKeyRecord, registrySk: Uint8Array, nowMs = Date.now()): SignedRecord {
  const body = { record: recordJson(r), issued_at: new Date(nowMs).toISOString() };
  return { ...body, signature: b64url(ml_dsa44.sign(te.encode(jcs(body)), registrySk, { context: REGISTRY_SIG_CONTEXT })) };
}

/**
 * Opaque stand-in for `owner` (a tenant id) in records served to the public: stable per owner,
 * so two keys of one owner still compare equal, but the tenant id is not disclosed.
 */
export async function publicOwnerRef(owner: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(`vernot-public-owner-v1:${owner}`)));
  return `anon:${bytesToHex(h).slice(0, 32)}`;
}

/** signRecord for the open lookup: same signature and checks, owner replaced by publicOwnerRef. */
export async function signPublicRecord(r: StoredKeyRecord, registrySk: Uint8Array, nowMs = Date.now()): Promise<SignedRecord> {
  return signRecord({ ...r, owner: await publicOwnerRef(r.owner) }, registrySk, nowMs);
}

/** signRecord through a key that may be remote (AWS KMS). Same bytes signed, same context, same output shape. */
export async function signRecordWith(r: StoredKeyRecord, signer: MlDsa44KeySigner, nowMs = Date.now()): Promise<SignedRecord> {
  const body = { record: recordJson(r), issued_at: new Date(nowMs).toISOString() };
  return { ...body, signature: b64url(await signWith(signer, te.encode(jcs(body)), REGISTRY_SIG_CONTEXT)) };
}

/** signPublicRecord through a key that may be remote (AWS KMS). */
export async function signPublicRecordWith(r: StoredKeyRecord, signer: MlDsa44KeySigner, nowMs = Date.now()): Promise<SignedRecord> {
  return signRecordWith({ ...r, owner: await publicOwnerRef(r.owner) }, signer, nowMs);
}

/** Verifies signature, freshness and key_id. Returns the record, or null. */
export async function verifySignedRecord(
  sr: SignedRecord, registryPk: Uint8Array, expectKeyId: string, nowMs = Date.now(), maxAgeMs = SIGNED_RECORD_MAX_AGE_MS,
): Promise<KeyRecord | null> {
  if (!sr?.record || !isTimestamp(sr.issued_at) || typeof sr.signature !== "string" || !/^[A-Za-z0-9_-]*$/.test(sr.signature)) return null;
  let ok = false;
  try {
    ok = isIJsonValue(sr.record) && ml_dsa44.verify(fromB64url(sr.signature), te.encode(jcs({ record: sr.record, issued_at: sr.issued_at })), registryPk, { context: REGISTRY_SIG_CONTEXT });
  } catch { ok = false; }
  if (!ok) return null;
  const issued = Date.parse(sr.issued_at);
  if (!Number.isFinite(issued) || issued > nowMs + 30_000 || nowMs - issued > maxAgeMs) return null;
  const r = sr.record;
  if (typeof r.public_key !== "string") return null;
  let pk: Uint8Array;
  try { pk = strictB64url(r.public_key); } catch { return null; }
  const kid = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", pk)));
  if (kid !== r.key_id || kid !== expectKeyId) return null;
  if (!["ML-DSA-44", "X-Wing", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87"].includes(r.algorithm)) return null;
  if (r.compromised_since !== undefined && typeof r.compromised_since !== "string") return null;
  if (r.formats !== undefined && (
    r.algorithm === "X-Wing" || !Array.isArray(r.formats) || r.formats.length === 0 ||
    !r.formats.every((f) => formatsFor(r.algorithm).includes(f))
  )) return null;
  if (r.suites !== undefined && (
    r.algorithm !== "X-Wing" || !Array.isArray(r.suites) || r.suites.length === 0 ||
    !r.suites.every((x) => x === 2 || x === 3 || x === 4 || x === 5)
  )) return null;
  if (r.codebook_version !== undefined && !isCodebookVersion(r.codebook_version)) return null;
  return {
    key_id: r.key_id, public_key: pk, algorithm: r.algorithm, agent_id: r.agent_id, owner: r.owner,
    registered_at: r.registered_at, expires_at: r.expires_at, revoked_at: r.revoked_at,
    ...(r.compromised_since !== undefined ? { compromised_since: r.compromised_since } : {}),
    ...(r.formats ? { formats: [...r.formats] } : {}),
    ...(r.suites ? { suites: [...r.suites] } : {}),
    ...(r.codebook_version !== undefined ? { codebook_version: r.codebook_version } : {}),
    // Informational (spec 18.3): a shape this version does not know is ignored, never a refusal.
    ...(checkKeyCustody(r.vernot_custody) ? { vernot_custody: r.vernot_custody } : {}),
  };
}

/**
 * A KeyResolver over a remote registry. Trusts only answers signed by the
 * pinned registry key and issued within 5 minutes. Fails closed: any fetch or
 * check failure reads as unknown. Never serves a record issued more than 5 minutes ago.
 */
export class SignedRegistryResolver implements KeyResolver {
  private cache = new Map<string, { rec: KeyRecord; at: number; issued: number }>();
  constructor(
    private fetchRecord: (keyId: string) => Promise<SignedRecord | null>,
    private registryPk: Uint8Array,
    private opts: { now?: () => number; cacheMs?: number } = {},
  ) {}

  async resolve(keyId: string): Promise<KeyRecord | null> {
    const now = (this.opts.now ?? Date.now)();
    const cacheMs = Math.min(this.opts.cacheMs ?? SIGNED_RECORD_MAX_AGE_MS, SIGNED_RECORD_MAX_AGE_MS);
    const hit = this.cache.get(keyId);
    // Age counts from the record's issued_at, so a revocation reaches us within cacheMs of being made.
    if (hit && now - hit.at < cacheMs && now - hit.issued < cacheMs) return hit.rec;
    let sr: SignedRecord | null;
    try { sr = await this.fetchRecord(keyId); } catch { throw new RegistryUnavailableError(); }
    if (!sr) return null;
    const rec = await verifySignedRecord(sr, this.registryPk, keyId, now);
    if (rec) this.cache.set(keyId, { rec, at: now, issued: Date.parse(sr.issued_at) });
    return rec;
  }
}

// ─── Revocation feed ────────────────────────────────────────────────────────

/** compromised_since is absent in entries logged before it existed; it then means revoked_at. */
export interface RevocationEntry { v: 1; type: "revocation"; key_id: string; revoked_at: string; logged_at: string; compromised_since?: string }

export function revocationEntry(keyId: string, revokedAt: string, nowMs = Date.now(), compromisedSince?: string): RevocationEntry {
  return { v: 1, type: "revocation", key_id: keyId, revoked_at: revokedAt, logged_at: new Date(nowMs).toISOString(),
    ...(compromisedSince !== undefined ? { compromised_since: compromisedSince } : {}) };
}

export interface FeedResponse {
  /** C2SP signed note (receipts/checkpoint.ts). */
  checkpoint: string;
  /** Entries [since, checkpoint.size), each with its inclusion proof. */
  entries: Array<{ index: number; entry: string; proof: string[] }>;
  /** Consistency proof from size `since` to checkpoint.size. */
  consistency: string[];
  since: number;
}

/** Server side. Caps the page so a response stays small; the client pages on. */
export async function buildFeed(log: TransparencyLog, since: number, limit = 500): Promise<FeedResponse> {
  const total = await log.size();
  const from = Math.max(0, Math.min(since, total));
  const to = Math.min(total, from + limit);
  const p = await log.page(from, to);
  const entries = p.entries.map((entry, i) => ({ index: from + i, entry, proof: p.proofs[i] }));
  return { checkpoint: p.checkpoint, entries, consistency: p.consistency, since: from };
}

/** A proof as the log writes it: a list of 32 byte hashes in lowercase hex. */
const hexList = (v: unknown): v is string[] => Array.isArray(v) && v.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h));

/** A feed checkpoint older than this is stale: the feed server signs a fresh one on every request. */
export const FEED_CHECKPOINT_MAX_AGE_MS = 3_600_000;
const FEED_CLOCK_SKEW_MS = 300_000;

export interface RevocationFeedOptions {
  now?: () => number;
  /** Max checkpoint age before apply() refuses it and wrap() fails closed. */
  maxCheckpointAgeMs?: number;
  /** Max age of the anchor checkAnchor accepts (default ANCHOR_MAX_AGE_MS, 2 h). */
  maxAnchorAgeMs?: number;
  /** Pinned anchor key (and Rekor key). When set, checkAnchor refuses to run without the Rekor audit. */
  anchorTrust?: RekorTrust;
}

/**
 * Client side. Holds the last verified checkpoint and the revocations seen.
 * apply() accepts a feed only if the checkpoint is signed by the pinned log
 * key, is fresh and no older than the last one, extends the last one
 * (consistency proof), and every entry is included.
 */
export class RevocationFeedClient {
  private last: Checkpoint | null = null;
  readonly revoked = new Map<string, string>();
  /** key_id to compromised_since, for entries that carry one. */
  readonly compromised = new Map<string, string>();
  /** Checked custody proofs in the log: custody_sha256 to its first logged_at (custodyLog.ts checkCustodyInFeed). */
  readonly custody = new Map<string, string>();
  constructor(
    private logPk: Uint8Array,
    private origin: string = DEFAULT_REVOCATION_LOG_ORIGIN,
    private opts: RevocationFeedOptions = {},
  ) {}

  get size() { return this.last?.size ?? 0; }

  /** Time of the last accepted checkpoint, or null before the first sync. */
  get lastSyncedAt(): string | null { return this.last?.time ?? null; }

  private now() { return (this.opts.now ?? Date.now)(); }
  private maxAge() { return this.opts.maxCheckpointAgeMs ?? FEED_CHECKPOINT_MAX_AGE_MS; }

  /** True when the last accepted checkpoint is missing or older than the max age. */
  isStale(): boolean {
    const t = this.last ? Date.parse(this.last.time) : NaN;
    return !Number.isFinite(t) || this.now() - t > this.maxAge();
  }

  async apply(feed: FeedResponse): Promise<{ ok: true; added: number } | { ok: false; reason: string }> {
    const cp = typeof feed?.checkpoint === "string" ? verifyCheckpoint(feed.checkpoint, this.logPk, this.origin) : null;
    if (!cp) return { ok: false, reason: "bad_checkpoint" };
    // Freeze defence: a replayed old checkpoint, or one older than the last accepted, is refused.
    const t = Date.parse(cp.time);
    const now = this.now();
    if (!Number.isFinite(t) || t > now + FEED_CLOCK_SKEW_MS) return { ok: false, reason: "bad_checkpoint_time" };
    if (now - t > this.maxAge()) return { ok: false, reason: "stale_checkpoint" };
    if (this.last && t < Date.parse(this.last.time)) return { ok: false, reason: "stale_checkpoint" };
    if (feed.since !== this.size) return { ok: false, reason: "wrong_since" };
    if (cp.size < this.size) return { ok: false, reason: "log_shrank" };
    if (this.last && this.last.size > 0) {
      const ok = hexList(feed.consistency) && verifyConsistency(this.last.size, cp.size, this.last.root, cp.root, feed.consistency.map(logHexToBytes));
      if (!ok) return { ok: false, reason: "inconsistent" };
    }
    if (!Array.isArray(feed.entries) || feed.entries.length !== cp.size - this.size) return { ok: false, reason: "missing_entries" };
    const root = cp.root;
    const parsed: RevocationEntry[] = [];
    for (const [i, e] of feed.entries.entries()) {
      if (e?.index !== this.size + i) return { ok: false, reason: "out_of_order" };
      if (typeof e.entry !== "string" || !hexList(e.proof) || !verifyInclusion(leafHash(e.entry), e.index, cp.size, e.proof.map(logHexToBytes), root)) return { ok: false, reason: "not_included" };
      let v: RevocationEntry;
      try { v = parseIJson(e.entry) as RevocationEntry; } catch { return { ok: false, reason: "bad_entry" }; }
      if (jcs(v) !== e.entry) return { ok: false, reason: "bad_entry" };
      parsed.push(v);
    }
    for (const [i, v] of parsed.entries()) {
      const c = parseCustodyLogEntry(feed.entries[i].entry);
      if (c && !this.custody.has(c.custody_sha256)) this.custody.set(c.custody_sha256, c.logged_at);
      if (v?.type !== "revocation") continue;
      if (!this.revoked.has(v.key_id)) this.revoked.set(v.key_id, v.revoked_at);
      // A later entry for a revoked key can only move compromised_since earlier (R3S-03): keep the earliest.
      if (v.compromised_since !== undefined) {
        const cur = this.compromised.get(v.key_id), next = String(v.compromised_since);
        if (cur === undefined || (Date.parse(next) || -Infinity) < (Date.parse(cur) || -Infinity)) this.compromised.set(v.key_id, next);
      }
    }
    this.last = cp;
    return { ok: true, added: parsed.length };
  }

  /**
   * Fork check against a public timestamp anchor (anchor.ts, PRO-04). The anchor must verify
   * (two TSAs under distinct pins) and hold a checkpoint of this feed; the last accepted
   * checkpoint must extend it. `consistency` is the proof from the anchored size to this.size
   * (GET /v1/revocations/consistency?from=<anchored size>&to=<size>).
   * "fork" means the log signed two histories, one of them dated by outside TSAs: keep both as evidence.
   */
  async checkAnchor(
    rec: AnchorRecord, consistency: string[], pins?: string[],
    rekor?: {
      trust: RekorTrust; entries: RekorEntry[]; anchors: AnchorRecord[];
      /** Consistency proof between two sizes of this feed (GET /v1/revocations/consistency). */
      consistency?: (fromSize: number, toSize: number) => Promise<string[]>;
      since?: number;
    },
  ): Promise<{ ok: true; anchored_at: string } | { ok: false; reason: string }> {
    if (!this.last) return { ok: false, reason: "not_synced" };
    if (this.opts.anchorTrust) {
      if (!rekor) return { ok: false, reason: "rekor_required" };
      rekor = { ...rekor, trust: this.opts.anchorTrust };
    }
    const v = await verifyAnchor(rec, pins, 2, rekor?.trust);
    if (!v.ok) return { ok: false, reason: `bad_anchor:${v.reason}` };
    // An old anchor says nothing about the history after it (R3U-01): demand a recent one.
    const age = this.now() - Date.parse(v.anchored_at!);
    if (!(age <= (this.opts.maxAnchorAgeMs ?? ANCHOR_MAX_AGE_MS))) return { ok: false, reason: "stale_anchor" };
    const cps = anchoredCheckpoints(rec, this.logPk, this.origin);
    // Two signed checkpoints for this log in one statement that do not agree: evidence of a fork (R3U-06).
    if (cps.length > 1 && !cps.every((c) => c.size === cps[0].size && bytesToHex(c.root) === bytesToHex(cps[0].root))) return { ok: false, reason: "fork" };
    const cp = cps[0];
    if (!cp) return { ok: false, reason: "not_in_anchor" };
    if (cp.size > this.last.size) return { ok: false, reason: "behind_anchor" };
    if (!consistentWithAnchor(cp, this.last, consistency.map(logHexToBytes))) return { ok: false, reason: "fork" };
    // Split view (PRO-04): every anchor in Rekor under the anchor key must be published and agree.
    if (rekor) {
      if (!rekor.entries.some((e) => rec.rekor && sameUuid(e.uuid, rec.rekor.uuid))) return { ok: false, reason: "not_in_rekor" };
      const cons = rekor.consistency;
      const a = await auditRekorWindow({
        entries: rekor.entries, anchors: rekor.anchors, trust: rekor.trust, since: rekor.since,
        logs: [{ publicKey: this.logPk, origin: this.origin }],
        consistency: cons ? (_o, m, n) => cons(m, n) : undefined,
      });
      if (!a.ok) return { ok: false, reason: a.reason! };
    }
    return { ok: true, anchored_at: v.anchored_at! };
  }

  /**
   * Wraps a resolver for archive mode: a key in the feed reads as revoked at
   * the logged time even when the resolver cannot be reached or is stale.
   * Fails closed (unknown) while the feed itself is stale.
   */
  wrap(inner: KeyResolver | null): KeyResolver {
    return {
      resolve: async (keyId: string) => {
        if (this.isStale()) return null;
        let rec: KeyRecord | null = null;
        // An inner outage stays "unavailable"; the feed alone cannot vouch for an unrevoked key.
        try { rec = inner ? await inner.resolve(keyId) : null; } catch { throw new RegistryUnavailableError(); }
        const at = this.revoked.get(keyId);
        if (!rec || !at) return rec;
        // Merge: keep the earliest compromise time either source knows of.
        const cs = [rec.compromised_since, this.compromised.get(keyId)].filter((x): x is string => typeof x === "string");
        const earliest = cs.sort((a, b) => (Date.parse(a) || -Infinity) - (Date.parse(b) || -Infinity))[0];
        return { ...rec, revoked_at: rec.revoked_at ?? at, ...(earliest !== undefined ? { compromised_since: earliest } : {}) };
      },
    };
  }
}

