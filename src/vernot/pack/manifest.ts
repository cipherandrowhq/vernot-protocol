/**
 * Evidence pack manifest (`vernot-evidence-pack/1`): every file in a pack with its SHA-256, so a
 * changed, missing or extra file is found offline. Sealing the manifest hash with a receipt or an
 * outside timestamp is done by the caller; this file only builds and checks the list.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { jcs } from "../jcs";

export const EVIDENCE_PACK_FORMAT = "vernot-evidence-pack/1";
export const MAX_PACK_FILES = 100_000;
export interface PackFile { name: string; data: Uint8Array }
export interface PackManifest {
  format: typeof EVIDENCE_PACK_FORMAT;
  profile: string;
  generated_at: string;
  files: { name: string; sha256: string; size: number }[];
}
const te = new TextEncoder();
const hex = (b: Uint8Array) => bytesToHex(sha256(b));
const NAME = /^(?!.*(^|\/)\.\.?(\/|$))(?!.*\/(\/|$))[A-Za-z0-9._\-][A-Za-z0-9._\-\/]{0,199}$/;
/** SHA-256 (hex) of the manifest's JCS text: the value to seal. */
export const manifestHash = (m: PackManifest): string => hex(te.encode(jcs(m)));

export function buildPackManifest(files: PackFile[], o: { generatedAt: string; profile: string }): { manifest: PackManifest; manifest_sha256: string } {
  if (files.length > MAX_PACK_FILES) throw new RangeError("too many files");
  const seen = new Set<string>();
  for (const f of files) {
    if (!NAME.test(f.name) || f.name.startsWith("/") || seen.has(f.name)) throw new TypeError(`bad or repeated file name: ${f.name}`);
    seen.add(f.name);
  }
  const manifest: PackManifest = {
    format: EVIDENCE_PACK_FORMAT, profile: o.profile, generated_at: o.generatedAt,
    files: files.map((f) => ({ name: f.name, sha256: hex(f.data), size: f.data.length })).sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
  return { manifest, manifest_sha256: manifestHash(manifest) };
}

export type PackCheck =
  | { ok: true; manifest_sha256: string }
  | { ok: false; reason: "pack_manifest_invalid" | "pack_manifest_changed" | "pack_file_changed" | "pack_file_missing" | "pack_file_unlisted"; name?: string };

/** Checks the files against the manifest. `expectedHash` is the sealed hash, when the caller has one. */
export function verifyPackFiles(files: PackFile[], m: PackManifest, expectedHash?: string): PackCheck {
  if (!m || m.format !== EVIDENCE_PACK_FORMAT || !Array.isArray(m.files) || !m.files.every((e) => e && typeof e.name === "string" && NAME.test(e.name))) return { ok: false, reason: "pack_manifest_invalid" };
  if (new Set(m.files.map((e) => e.name)).size !== m.files.length) return { ok: false, reason: "pack_manifest_invalid" };
  let h: string;
  try { h = manifestHash(m); } catch { return { ok: false, reason: "pack_manifest_invalid" }; }
  if (expectedHash !== undefined && h !== expectedHash) return { ok: false, reason: "pack_manifest_changed" };
  const have = new Map<string, PackFile>();
  for (const f of files) {
    if (have.has(f.name)) return { ok: false, reason: "pack_file_unlisted", name: f.name };
    have.set(f.name, f);
  }
  for (const e of m.files) {
    const f = have.get(e.name);
    if (!f) return { ok: false, reason: "pack_file_missing", name: e.name };
    if (f.data.length !== e.size || hex(f.data) !== e.sha256) return { ok: false, reason: "pack_file_changed", name: e.name };
  }
  const listed = new Set(m.files.map((e) => e.name));
  for (const f of files) if (!listed.has(f.name)) return { ok: false, reason: "pack_file_unlisted", name: f.name };
  return { ok: true, manifest_sha256: h };
}
