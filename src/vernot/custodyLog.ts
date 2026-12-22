/**
 * Checked custody proofs in the public log (spec 12.2.1, 12.4). When a registry checks a hardware
 * maker's proof, it adds one entry to the log that carries its revocations:
 *
 *   { "v": 1, "type": "custody", "custody_sha256": "<hex>", "logged_at": "<timestamp>" }
 *
 * The entry holds a hash of the custody record, so the log names no key, agent, account or device.
 * Anyone with the signed key record can recompute the hash and check, under the log's signed
 * checkpoint, that the registry said so by then and did not change the record later.
 * Clients that know only revocations skip the entry (RevocationFeedClient always has).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "./codebook";
import { checkKeyCustody, type KeyCustody } from "./custody";
import { jcs } from "./jcs";
import { verifyCheckpoint } from "./receipts/checkpoint";
import { leafHash, verifyInclusion } from "./receipts/merkle";

const te = new TextEncoder();
const HASH_LABEL = "vernot-custody-log-v1";
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Milliseconds of a Section 4 timestamp; NaN for anything else, a date that does not exist included. */
const time = (s: string): number => {
  const t = TS.test(s) ? Date.parse(s) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString() === s ? t : NaN;
};
/** A checked proof is logged at once. An entry logged later than this after the check is refused. */
export const CUSTODY_LOG_MAX_DELAY_MS = 300_000;
const CLOCK_SKEW_MS = 300_000;

export interface CustodyLogEntry { v: 1; type: "custody"; custody_sha256: string; logged_at: string }
/** GET /api/vernot/public-keys/<key_id>/custody-log. Hashes are hex, as in the revocation feed. */
export interface CustodyLogProof { index: number; entry: string; proof: string[]; checkpoint: string }

export const CUSTODY_LOG_REASONS = {
  custody_not_checked: "the key record does not say that a hardware maker's proof was checked",
  custody_log_missing: "the public log has no entry for this key's custody proof",
  custody_log_bad_proof: "the log proof is not in a form this version can read",
  custody_log_bad_checkpoint: "the checkpoint is not signed by the log you trust",
  custody_log_not_included: "the entry is not in the log at that checkpoint",
  custody_log_mismatch: "the entry is for another key, proof or date",
  custody_log_bad_time: "the dates do not fit: the check, the entry and the checkpoint must follow each other",
} as const;
export type CustodyLogReason = keyof typeof CUSTODY_LOG_REASONS;

export type CustodyLogCheck =
  | { ok: false; reason: CustodyLogReason }
  | {
    ok: true;
    index: number;
    /** When the log says it added the entry. */
    logged_at: string;
    /** The entry was in the log by the time of the checkpoint you gave. An anchored or cosigned checkpoint makes this an outside date. */
    in_log_by: string;
  };

/** Hash of what the registry checked. Null when the record says no proof was checked. */
export function custodyLogHash(keyId: string, c: KeyCustody | undefined): string | null {
  if (!checkKeyCustody(c) || !c.verified || !/^[0-9a-f]{64}$/.test(keyId)) return null;
  const body = { key_id: keyId, class: c.class, kind: c.kind!, evidence_format: c.evidence_format!, evidence_sha256: c.evidence_sha256!, verified_at: c.verified_at! };
  return bytesToHex(sha256(te.encode(`${HASH_LABEL}\n` + jcs(body))));
}

/** The entry to append, or null when there is nothing to log. */
export function custodyLogEntry(keyId: string, c: KeyCustody | undefined, nowMs: number): CustodyLogEntry | null {
  const h = custodyLogHash(keyId, c);
  return h === null ? null : { v: 1, type: "custody", custody_sha256: h, logged_at: new Date(Math.max(nowMs, Date.parse(c!.verified_at!))).toISOString() };
}

/** Reads a log entry strictly; null for any other type or shape. */
export function parseCustodyLogEntry(entry: string): CustodyLogEntry | null {
  let v: CustodyLogEntry;
  try { v = JSON.parse(entry); if (jcs(v as never) !== entry) return null; } catch { return null; }
  if (!v || typeof v !== "object" || Object.keys(v).sort().join() !== "custody_sha256,logged_at,type,v") return null;
  if (v.v !== 1 || v.type !== "custody" || typeof v.custody_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(v.custody_sha256)) return null;
  return typeof v.logged_at === "string" && Number.isFinite(time(v.logged_at)) ? v : null;
}

const timesFit = (c: KeyCustody, loggedAt: string) => {
  const d = time(loggedAt) - time(c.verified_at!); // NaN fits nothing
  return d >= 0 && d <= CUSTODY_LOG_MAX_DELAY_MS;
};

/**
 * Checks that a key's custody record is in the log. `rec` must come from a signed key record you have
 * verified (verifySignedRecord); `log` is the pinned revocation log key and origin. Never throws.
 */
export function checkCustodyLog(
  rec: { key_id: string; vernot_custody?: KeyCustody }, p: CustodyLogProof | null | undefined,
  log: { publicKey: Uint8Array; origin: string }, nowMs: number = Date.now(),
): CustodyLogCheck {
  const no = (reason: CustodyLogReason): CustodyLogCheck => ({ ok: false, reason });
  const want = custodyLogHash(rec.key_id, rec.vernot_custody);
  if (!want) return no("custody_not_checked");
  if (p === null || p === undefined) return no("custody_log_missing");
  if (typeof p !== "object" || typeof p.checkpoint !== "string" || typeof p.entry !== "string" || !Number.isSafeInteger(p.index) || p.index < 0
    || !Array.isArray(p.proof) || p.proof.length > 64 || !p.proof.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))) return no("custody_log_bad_proof");
  const cp = verifyCheckpoint(p.checkpoint, log.publicKey, log.origin);
  if (!cp) return no("custody_log_bad_checkpoint");
  const hashes = p.proof.map((h) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16)));
  if (p.index >= cp.size || !verifyInclusion(leafHash(te.encode(p.entry)), p.index, cp.size, hashes, cp.root)) return no("custody_log_not_included");
  const e = parseCustodyLogEntry(p.entry);
  if (!e || e.custody_sha256 !== want) return no("custody_log_mismatch");
  const t = Date.parse(cp.time);
  if (!timesFit(rec.vernot_custody!, e.logged_at) || Date.parse(e.logged_at) > t || t > nowMs + CLOCK_SKEW_MS) return no("custody_log_bad_time");
  return { ok: true, index: p.index, logged_at: e.logged_at, in_log_by: cp.time };
}

/** The same check for a holder of the whole feed: `logged` is RevocationFeedClient.custody, `feedAt` its last checkpoint time. */
export function checkCustodyInFeed(
  rec: { key_id: string; vernot_custody?: KeyCustody }, logged: ReadonlyMap<string, string>, feedAt: string | null,
): { ok: true; logged_at: string } | { ok: false; reason: CustodyLogReason } | null {
  const want = custodyLogHash(rec.key_id, rec.vernot_custody);
  if (!want) return { ok: false, reason: "custody_not_checked" };
  const at = logged.get(want), checked = time(rec.vernot_custody!.verified_at!);
  if (at !== undefined) return timesFit(rec.vernot_custody!, at) ? { ok: true, logged_at: at } : { ok: false, reason: "custody_log_bad_time" };
  if (!Number.isFinite(checked)) return { ok: false, reason: "custody_log_bad_time" };
  // A feed that ends before the entry was due says nothing either way.
  return feedAt && Date.parse(feedAt) >= checked + CUSTODY_LOG_MAX_DELAY_MS ? { ok: false, reason: "custody_log_missing" } : null;
}
