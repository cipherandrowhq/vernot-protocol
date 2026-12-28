// SPDX-License-Identifier: Apache-2.0
/**
 * The auditor's side of an audit pack: checks one pack (the zip from the dashboard, or one part of a scheduled
 * export), or a whole folder of scheduled exports against the index files sent with them. No network, no file
 * system: the caller reads the files (vernot verify-pack, the vernot_proof_package_check MCP tool).
 *
 * It shows that each receipt is real, unchanged and in the log, and that no file is missing. Which receipts
 * belong to the account is what VERNOT Cloud says, so it cannot show that none was left out of the list.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { fromB64url } from "../mcpEnvelope";
import { loadTrust, verifyOne, type Anchors, type LoadTrustOptions, type Trust, type TrustFileJson } from "../receipts/offlineVerify";
import { verifyCheckpoint, type Checkpoint } from "../receipts/checkpoint";
import { anchoredCheckpoint, consistentWithAnchor, type AnchorRecord } from "../receipts/anchor";
import type { Receipt } from "../receipts/attestation";
import type { PackFile } from "./manifest";

export const AUDIT_PACK_FORMAT = "vernot-audit-pack/1";
export const EXPORT_INDEX_FORMAT = "vernot-audit-export/1";

/** The parts of bundle.json this check reads (written by portal/auditPack.ts). */
interface Bundle {
  format: string; company_id: string; range: { from: string; to: string };
  summary: Record<string, unknown>;
  log: { origin: string; public_key: string | null; attester_public_key: string | null };
  checkpoint: string; checkpoints: string[];
  consistency: Array<{ from_size: number; to_size: number; proof: string[] }>;
  receipts: Array<{ log_index: number; stamped_at: string; attestation: Receipt["attestation"]; signature?: string; batch?: Receipt["batch"]; inclusion: Receipt["inclusion"]; checkpoint_ref: number }>;
  anchors: AnchorRecord[];
}

/** Each failure code in plain words. */
export const AUDIT_REASONS: Record<string, string> = {
  audit_manifest_invalid: "the file list is missing or unreadable", audit_file_changed: "a file was changed after the pack was made",
  audit_file_missing: "a file is missing", audit_file_unlisted: "a file was added", audit_bundle_invalid: "bundle.json is missing or unreadable",
  audit_keys_missing: "the pack holds no public keys; pass VERNOT's published keys with --trust", audit_trust_refused: "the keys could not be used",
  audit_checkpoint_invalid: "the log's signed checkpoint does not check out", audit_log_inconsistent: "two states of the log do not agree with each other",
  audit_receipt_failed: "a receipt does not check out", audit_receipt_twice: "a receipt is in the pack twice", audit_receipt_outside_range: "a receipt was stamped outside the dates of the pack",
  audit_time_changed: "a receipt's listed time is not the time that was signed", audit_summary_wrong: "the summary does not match the receipts",
  export_index_invalid: "an index file is unreadable", export_index_missing: "there is no index file, so it cannot be shown that every part is here",
  export_part_missing: "a part listed in the index is missing", export_part_changed: "a part is not the one the index lists", export_part_unlisted: "a pack is listed in no index",
  export_part_failed: "a part does not check out", export_part_mismatch: "a part is not about what the index says",
};

export interface AuditCheckOptions {
  /** Your own trust.json (GET /api/vernot/trust-keys). Without it the keys inside the pack are used, and the verdict says so. */
  trust?: TrustFileJson;
  trustOptions?: LoadTrustOptions;
}

export interface AuditVerdict {
  ok: boolean;
  /** Why it failed, as a code. `name` is the file or receipt it is about. */
  reason?: string;
  name?: string;
  failures: Array<{ name: string; reason: string }>;
  /** "pack" means the sender's copy of the keys: compare them with the published ones. */
  keys_from: "you" | "pack";
  key_ids: { attesters: string[]; logs: string[] };
  company_id?: string;
  /** UTC days, inclusive. */
  range?: { from: string; to: string };
  log?: string;
  receipts: {
    total: number;
    /** With an outside timestamp from within a day or so of the stamp. */
    anchored: number;
    /** In the log, but with no checkpoint from their first day: their time rests on the service's word. */
    undated: number;
    /** Receipts that record a failed check of the message (a wrong signature, a revoked key). They are genuine records. */
    recorded_failures: number;
  };
  /** False when this pack says it is one part and the rest is elsewhere. */
  whole: boolean;
  warnings: string[];
}

const hex = (d: Uint8Array) => bytesToHex(sha256(d));
const parse = <T,>(d: Uint8Array): T | null => { try { return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(d)) as T; } catch { return null; } };
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const HEX64 = /^[0-9a-f]{64}$/;

/** What a folder or zip holds, so one command can take any of them. */
export function auditKind(files: Array<{ name: string; data?: Uint8Array }>): "pack" | "export" | null {
  if (files.some((f) => INDEX_FILE.test(f.name) || PART_FILE.test(f.name))) return "export";
  const m = files.find((f) => f.name === "manifest.json")?.data;
  const j = m ? parse<{ format?: unknown }>(m) : null;
  return j?.format === AUDIT_PACK_FORMAT ? "pack" : null;
}

type Tally = { anchored: boolean; undated: boolean; recorded_failures: boolean };
interface Checked { verdict: AuditVerdict; receipts: Map<string, Tally>; first: number | null; last: number | null }

async function checkPack(files: PackFile[], o: AuditCheckOptions): Promise<Checked> {
  const v: AuditVerdict = {
    ok: false, failures: [], keys_from: o.trust ? "you" : "pack", key_ids: { attesters: [], logs: [] },
    receipts: { total: 0, anchored: 0, undated: 0, recorded_failures: 0 }, whole: true, warnings: [],
  };
  const checked = new Map<string, Tally>();
  const end = (reason?: string, name?: string): Checked => {
    if (reason && !v.failures.length) v.failures.push({ name: name ?? "pack", reason });
    return { verdict: { ...v, ok: !reason, ...(reason ? { reason } : {}), ...(name ? { name } : {}) }, receipts: checked, first: null, last: null };
  };
  const get = (n: string) => files.find((f) => f.name === n)?.data;

  const manifest = parse<{ format?: unknown; files?: unknown }>(get("manifest.json") ?? new Uint8Array());
  if (!isObj(manifest) || manifest.format !== AUDIT_PACK_FORMAT || !isObj(manifest.files)) return end("audit_manifest_invalid", "manifest.json");
  const listed = new Map(Object.entries(manifest.files));
  if (new Set(files.map((f) => f.name)).size !== files.length) return end("audit_file_unlisted");
  for (const f of files) {
    if (f.name === "manifest.json") continue;
    if (!listed.has(f.name)) return end("audit_file_unlisted", f.name);
    if (listed.get(f.name) !== hex(f.data)) return end("audit_file_changed", f.name);
  }
  for (const n of listed.keys()) if (!files.some((f) => f.name === n)) return end("audit_file_missing", n);

  const b = parse<Bundle>(get("bundle.json") ?? new Uint8Array());
  if (!isObj(b) || b.format !== AUDIT_PACK_FORMAT || !isObj(b.log) || !isObj(b.range) || !isObj(b.summary) || typeof b.checkpoint !== "string"
    || ![b.receipts, b.checkpoints, b.consistency, b.anchors].every(Array.isArray) || !b.receipts.every(isObj) || !b.anchors.every((a) => isObj(a) && isObj(a.statement) && Array.isArray(a.statement.checkpoints))
    || !b.consistency.every((c) => isObj(c) && Array.isArray(c.proof))) return end("audit_bundle_invalid", "bundle.json");
  v.company_id = String(b.company_id);
  v.log = String(b.log.origin);
  const fromMs = Date.parse(b.range.from), toMs = Date.parse(b.range.to);
  if (typeof b.range.from !== "string" || typeof b.range.to !== "string" || !Number.isFinite(fromMs) || !Number.isFinite(toMs)) return end("audit_bundle_invalid", "bundle.json");
  v.range = { from: new Date(fromMs).toISOString().slice(0, 10), to: new Date(toMs).toISOString().slice(0, 10) };
  v.whole = b.summary.complete === true && b.summary.part === undefined;
  v.receipts.total = b.receipts.length;

  if (!o.trust && (!b.log.public_key || !b.log.attester_public_key)) return end("audit_keys_missing");
  let trust: Trust;
  try {
    trust = await loadTrust(o.trust ?? { attester: { public_key: b.log.attester_public_key! }, receipt_log: { public_key: b.log.public_key!, origin: b.log.origin } }, o.trustOptions);
  } catch (e) { v.warnings.push((e as Error).message); return end("audit_trust_refused"); }
  v.warnings.push(...trust.warnings);
  v.key_ids = { attesters: trust.attesters.map((a) => a.key_id), logs: trust.logs.map((l) => hex(l.publicKey)) };

  // The newest state of the log: every other checkpoint in the pack must be an earlier state of it.
  const read = (note: unknown, l: Trust["logs"][number]): Checkpoint | null => { try { return verifyCheckpoint(String(note), l.publicKey, l.origin); } catch { return null; } };
  const log = trust.logs.find((l) => l.origin === b.log.origin && read(b.checkpoint, l));
  const head = log ? read(b.checkpoint, log) : null;
  if (!log || !head) return end("audit_checkpoint_invalid", "bundle.json");
  const proofs = new Map(b.consistency.filter((c) => c.to_size === head.size).map((c) => [c.from_size, c.proof]));
  const agrees = (cp: Checkpoint) => { try { return consistentWithAnchor(cp, head, (proofs.get(cp.size) ?? []).map(fromB64url)); } catch { return false; } };
  for (const [i, note] of b.checkpoints.entries()) {
    const cp = read(note, log);
    if (!cp) return end("audit_checkpoint_invalid", `checkpoint ${i}`);
    if (!agrees(cp)) return end("audit_log_inconsistent", `checkpoint ${i}`);
  }
  for (const [i, a] of b.anchors.entries()) {
    let cp: Checkpoint | null;
    try { cp = anchoredCheckpoint(a, log.publicKey, log.origin); } catch { return end("audit_bundle_invalid", `timestamp ${i}`); }
    if (cp && !agrees(cp)) return end("audit_log_inconsistent", `timestamp ${i}`);
  }

  const anchors: Anchors = { records: b.anchors, proofs: b.consistency.map((c) => ({ from: c.from_size, to: c.to_size, hashes: c.proof })) };
  const anchorCache = new Map(), seen = new Set<number>(), times: string[] = [];
  let passed = 0;
  for (const r of b.receipts) {
    const name = `receipt ${r.log_index}`;
    const receipt = { attestation: r.attestation, ...(r.batch !== undefined ? { batch: r.batch } : { signature: r.signature }), inclusion: r.inclusion, checkpoint: b.checkpoints[r.checkpoint_ref] } as Receipt;
    const bad = (reason: string) => v.failures.push({ name, reason });
    const rep = await verifyOne(receipt, null, { ...trust, logs: [log] }, { anchors, anchorCache, auditRecord: true }).catch(() => null);
    if (!rep || rep.code) { bad(rep?.code ?? "invalid_message"); continue; }
    const at = r.attestation.attested_at, ms = Date.parse(at);
    if (r.attestation.log_index !== r.log_index) { bad("bad_inclusion"); continue; }
    if (seen.has(r.log_index)) { bad("audit_receipt_twice"); continue; }
    seen.add(r.log_index);
    if (typeof r.stamped_at !== "string" || Date.parse(r.stamped_at) !== ms) { bad("audit_time_changed"); continue; }
    if (ms < fromMs || ms > toMs) { bad("audit_receipt_outside_range"); continue; }
    times.push(at);
    const t: Tally = { anchored: rep.anchor?.ok === true, undated: rep.late_checkpoint === true, recorded_failures: !rep.all_checks_passed };
    checked.set(`${log.origin} ${r.log_index}`, t);
    count(v.receipts, t);
    if (rep.all_checks_passed) passed++;
  }
  if (v.failures.length) {
    const f = v.failures[0];
    return end(f.reason in AUDIT_REASONS ? f.reason : "audit_receipt_failed", f.name);
  }
  times.sort();
  const s = b.summary, n = b.receipts.length;
  if (s.receipts_in_pack !== n || s.all_checks_passed !== passed || s.some_checks_failed !== n - passed || (s.first_at ?? null) !== (times[0] ?? null)
    || (s.last_at ?? null) !== (times[n - 1] ?? null) || s.anchors !== b.anchors.length) return end("audit_summary_wrong", "bundle.json");
  if (typeof s.receipts_in_range === "number" && (s.receipts_in_range < n || (s.complete === true && s.receipts_in_range !== n))) return end("audit_summary_wrong", "bundle.json");
  const order = [...seen].sort((a, c) => a - c);
  return { ...end(), first: order[0] ?? null, last: order[n - 1] ?? null };
}

function count(to: AuditVerdict["receipts"], t: Tally): void {
  for (const k of ["anchored", "undated", "recorded_failures"] as const) if (t[k]) to[k]++;
}

/** Checks one audit pack offline. Pass every file in the zip. */
export const verifyAuditPack = async (files: PackFile[], o: AuditCheckOptions = {}): Promise<AuditVerdict> => (await checkPack(files, o)).verdict;

const INDEX_FILE = /^vernot-audit-export-(\d{4}-\d{2}-\d{2})-to-(\d{4}-\d{2}-\d{2})(?:-run-[0-9a-f]{12})?\.json$/;
const PART_FILE = /^vernot-audit-pack-(\d{4}-\d{2}-\d{2})-to-(\d{4}-\d{2}-\d{2})(?:-run-[0-9a-f]{12})?-part-\d{3,}\.zip$/;
/** An index or a part of a scheduled export, by its name. */
export const isExportFile = (name: string) => INDEX_FILE.test(name) || PART_FILE.test(name);

interface ExportIndex {
  format: string; company_id: string; range: { from: string; to: string }; receipts: number; undated: number;
  files: Array<{ file: string; sha256: string; receipts: number; log: string; first_index: number | null; last_index: number | null }>;
}

export interface ExportVerdict {
  ok: boolean;
  reason?: string;
  name?: string;
  failures: Array<{ name: string; reason: string; detail?: string }>;
  keys_from: "you" | "pack";
  key_ids: AuditVerdict["key_ids"];
  company_id?: string;
  exports: Array<{ file: string; ok: boolean; from: string; to: string; parts: number; receipts: number }>;
  receipts: AuditVerdict["receipts"];
  /** Days between the first and the last export that no index covers. */
  gaps: Array<{ from: string; to: string }>;
  warnings: string[];
}

const DAY = 86_400_000;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00.000Z`);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Checks a folder of scheduled exports: every index, every part each one lists (present, the right SHA-256, about
 * the same account, days and log), and every receipt in every part. Files that are not part of an export are left
 * alone. `read` is called once per file, so only one part is held at a time.
 */
export async function verifyAuditExports(names: string[], read: (name: string) => Promise<Uint8Array>, unzip: (z: Uint8Array) => Promise<PackFile[]>, o: AuditCheckOptions = {}): Promise<ExportVerdict> {
  const v: ExportVerdict = { ok: false, failures: [], keys_from: o.trust ? "you" : "pack", key_ids: { attesters: [], logs: [] }, exports: [], receipts: { total: 0, anchored: 0, undated: 0, recorded_failures: 0 }, gaps: [], warnings: [] };
  const have = new Set(names), listed = new Set<string>(), counted = new Set<string>();
  const ids = { attesters: new Set<string>(), logs: new Set<string>() };
  const bad = (name: string, reason: string, detail?: string) => { v.failures.push({ name, reason, ...(detail ? { detail } : {}) }); };
  const indexes = names.filter((n) => INDEX_FILE.test(n)).sort();
  if (!indexes.length) bad("folder", "export_index_missing");
  const days: Array<[number, number]> = [];
  for (const file of indexes) {
    const before = v.failures.length, m = INDEX_FILE.exec(file)!;
    const ix = parse<ExportIndex>(await read(file));
    if (!isObj(ix) || ix.format !== EXPORT_INDEX_FORMAT || !isObj(ix.range) || ix.range.from !== m[1] || ix.range.to !== m[2] || !Array.isArray(ix.files)
      || !ix.files.every((f) => isObj(f) && typeof f.file === "string" && PART_FILE.test(f.file) && HEX64.test(String(f.sha256)))) { bad(file, "export_index_invalid"); continue; }
    v.company_id ??= String(ix.company_id);
    if (v.company_id !== String(ix.company_id)) bad(file, "export_part_mismatch", "another account");
    days.push([dayMs(m[1]), dayMs(m[2])]);
    const inExport = new Set<string>();
    let receipts = 0, undated = 0;
    for (const p of ix.files) {
      if (listed.has(p.file)) { bad(p.file, "export_part_mismatch", "listed twice"); continue; }
      listed.add(p.file);
      if (!have.has(p.file)) { bad(p.file, "export_part_missing"); continue; }
      const zip = await read(p.file);
      if (hex(zip) !== p.sha256) { bad(p.file, "export_part_changed"); continue; }
      let c: Checked;
      try { c = await checkPack(await unzip(zip), o); } catch (e) { bad(p.file, "export_part_failed", (e as Error).message); continue; }
      const r = c.verdict;
      r.key_ids.attesters.forEach((k) => ids.attesters.add(k)); r.key_ids.logs.forEach((k) => ids.logs.add(k));
      for (const w of r.warnings) if (!v.warnings.includes(w)) v.warnings.push(w);
      if (!r.ok) { bad(p.file, "export_part_failed", `${r.name ? `${r.name}: ` : ""}${r.failures[0]?.reason ?? r.reason}`); continue; }
      if (r.company_id !== String(ix.company_id) || r.range!.from !== m[1] || r.range!.to !== m[2] || r.log !== p.log || r.receipts.total !== p.receipts || c.first !== p.first_index || c.last !== p.last_index) { bad(p.file, "export_part_mismatch"); continue; }
      if ([...c.receipts.keys()].some((k) => inExport.has(k))) { bad(p.file, "audit_receipt_twice"); continue; }
      receipts += r.receipts.total; undated += r.receipts.undated;
      // Exports of overlapping days hold the same receipts: count each once.
      for (const [k, t] of c.receipts) {
        inExport.add(k);
        if (counted.has(k)) continue;
        counted.add(k);
        v.receipts.total++;
        count(v.receipts, t);
      }
    }
    if (v.failures.length === before && (receipts !== ix.receipts || undated !== ix.undated)) bad(file, "export_part_mismatch", "the totals do not add up");
    v.exports.push({ file, ok: v.failures.length === before, from: m[1], to: m[2], parts: ix.files.length, receipts: ix.receipts });
  }
  // A repeated export that never finished leaves parts with no index. That is no fault of the finished one for those days.
  for (const n of names) {
    const m = PART_FILE.exec(n);
    if (!m || listed.has(n)) continue;
    const [index] = n.replace("vernot-audit-pack-", "vernot-audit-export-").split("-part-");
    if (index.includes("-run-") && !have.has(`${index}.json`) && days.some(([a, b]) => a <= dayMs(m[1]) && b >= dayMs(m[2]))) v.warnings.push(`${n}: part of an export that did not finish; another export covers these days`);
    else bad(n, "export_part_unlisted");
  }
  days.sort((a, b) => a[0] - b[0]);
  let covered = days[0]?.[1] ?? 0;
  for (const [from, to] of days) {
    if (from > covered + DAY) v.gaps.push({ from: dayOf(covered + DAY), to: dayOf(from - DAY) });
    covered = Math.max(covered, to);
  }
  v.key_ids = { attesters: [...ids.attesters], logs: [...ids.logs] };
  const f = v.failures[0];
  return { ...v, ok: !f, ...(f ? { reason: f.reason, name: f.name } : {}) };
}
