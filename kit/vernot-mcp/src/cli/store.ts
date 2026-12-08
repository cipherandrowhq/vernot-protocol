// SPDX-License-Identifier: Apache-2.0
/**
 * Trail files on disk. A run writes <stamp>-<name>.jsonl (one signed record per line, mode
 * 0600) and <stamp>-<name>.meta.json (who signed it, mode, start time; no command arguments,
 * which can hold connection strings).
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { trail, env, type TrailRecord, type TrailReport, type VernotIdentity } from "./ref.js";
import { keyRecord, publicKeyJson, vernotHome, type PublicKeyJson } from "./keys.js";

export type Mode = "observe" | "enforce" | "demo";

export interface TrailMeta {
  vernot_trail_file: 1;
  name: string;
  mode: Mode;
  started_at: string;
  signer: PublicKeyJson;
  key_source: string;
}

export const trailsDir = (e: NodeJS.ProcessEnv = process.env) => join(vernotHome(e), "trails");
const metaPath = (file: string) => file.replace(/\.jsonl$/, ".meta.json");
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "trail";

/** Creates an empty trail file and its meta file, and returns a writer for records. */
export function newTrailFile(dir: string, name: string, mode: Mode, id: VernotIdentity, keySource: string, now = new Date()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${slug(name)}.jsonl`);
  const meta: TrailMeta = { vernot_trail_file: 1, name, mode, started_at: now.toISOString(), signer: publicKeyJson(id), key_source: keySource };
  writeFileSync(metaPath(file), JSON.stringify(meta, null, 2), { mode: 0o600, flag: "wx" });
  writeFileSync(file, "", { mode: 0o600, flag: "wx" });
  return { file, meta, write: (rec: TrailRecord) => appendFileSync(file, JSON.stringify(rec) + "\n") };
}

export interface TrailSummary { file: string; name: string; mode: Mode | "unknown"; started_at: string; records: number; key_id: string }

/** Trail files in `dir`, newest first. */
export function listTrails(dir: string): TrailSummary[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => {
    const file = join(dir, f);
    const meta = readMeta(file);
    const text = readFileSync(file, "utf8");
    return {
      file: f, name: meta?.name ?? f, mode: meta?.mode ?? ("unknown" as const), key_id: meta?.signer.key_id ?? "",
      started_at: meta?.started_at ?? statSync(file).mtime.toISOString(), records: text.split("\n").filter((l) => l.trim()).length,
    };
  }).sort((a, b) => b.started_at.localeCompare(a.started_at));
}

export function readMeta(file: string): TrailMeta | null {
  try { return JSON.parse(readFileSync(metaPath(file), "utf8")) as TrailMeta; } catch { return null; }
}

/** A trail's records. A torn last line (the run was killed mid-write) is left out. */
export function readRecords(file: string): TrailRecord[] {
  const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim());
  const out: TrailRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i]) as TrailRecord); } catch (e) { if (i < lines.length - 1) throw e; }
  }
  return out;
}

// ─── shareable traces ──────────────────────────────────────────────────────

export interface Trace {
  vernot_trace: 1;
  name: string;
  mode: string;
  exported_at: string;
  /** True when argument and output values were removed. Tool names, order, errors and timing stay. */
  redacted: boolean;
  signer: PublicKeyJson;
  records: TrailRecord[];
}

export function makeTrace(file: string, withValues: boolean): Trace {
  const meta = readMeta(file);
  if (!meta) throw new Error(`${basename(file)}: no .meta.json beside it, so the signer is unknown`);
  const records = readRecords(file);
  return {
    vernot_trace: 1, name: meta.name, mode: meta.mode, exported_at: new Date().toISOString(), redacted: !withValues,
    signer: meta.signer, records: withValues ? records : trail.redactTrail(records),
  };
}

export interface TraceCheck extends TrailReport { key_id: string }

/**
 * Checks a trace: the key id is the SHA-256 of the public key, and every record verifies and
 * chains under it. Pass `keyId` (from a source you trust) to also pin who signed it.
 */
export async function checkTrace(t: Trace, keyId?: string): Promise<TraceCheck> {
  const fail = (p: string): TraceCheck => ({ ok: false, records: t?.records?.length ?? 0, problems: [p], unansweredCalls: [], signer: "", key_id: t?.signer?.key_id ?? "" });
  if (!t || t.vernot_trace !== 1 || !t.signer || !Array.isArray(t.records)) return fail("not a VERNOT trace");
  let pk: Uint8Array;
  try { pk = env.fromB64url(t.signer.public_key); } catch { return fail("signer public key is not base64url"); }
  if (createHash("sha256").update(pk).digest("hex") !== t.signer.key_id) return fail("signer key_id is not the SHA-256 of its public key");
  if (keyId && keyId !== t.signer.key_id) return fail(`signed by ${t.signer.key_id}, not the key you expected (${keyId})`);
  const rep = await trail.verifyTrail(t.records, [keyRecord(t.signer)]);
  if (rep.ok && rep.signer !== t.signer.key_id && rep.records > 0) return { ...rep, ok: false, problems: ["records are signed by another key"], key_id: t.signer.key_id };
  return { ...rep, key_id: t.signer.key_id };
}
