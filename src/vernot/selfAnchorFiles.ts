/** Self-run anchoring for files on disk (Node only): shared by the vernot command and the MCP server. */
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { anchorFile, finishFileAnchor, FileAnchorError, FILE_ANCHOR_REASONS, FILE_ANCHOR_SUFFIX, FILE_ANCHOR_VERSION, type FileAnchor, type FileAnchorOptions, type FileFingerprint } from "./selfAnchor";
import type { Fetcher } from "./receipts/anchor";

/** Hashes as a stream, so a file of any size works. */
export async function fingerprintFile(path: string): Promise<FileFingerprint> {
  if (!statSync(path).isFile()) throw new FileAnchorError("not_a_file", `${path} is not a file; put a folder in a zip first`);
  const h = createHash("sha256");
  let size = 0;
  for await (const c of createReadStream(path)) { h.update(c as Buffer); size += (c as Buffer).length; }
  return { sha256: h.digest("hex"), size };
}

export function readAnchorRecord(path: string): FileAnchor {
  let r: FileAnchor;
  try { r = JSON.parse(readFileSync(path, "utf8")) as FileAnchor; } catch (e) {
    if ((e as NodeJS.ErrnoException).code) throw e;
    throw new FileAnchorError("bad_record", FILE_ANCHOR_REASONS.bad_record);
  }
  if (r?.vernot_file_anchor !== FILE_ANCHOR_VERSION || typeof r.sha256 !== "string") throw new FileAnchorError("bad_record", FILE_ANCHOR_REASONS.bad_record);
  return r;
}

const taken = (p: string) => new FileAnchorError("exists", `${p} already exists; an older date is worth more, so it is kept`);
const text = (r: FileAnchor) => JSON.stringify(r, null, 2) + "\n";

/** Dates the file and writes <path>.anchor.json. Never replaces a record. */
export async function anchorPath(path: string, o: FileAnchorOptions = {}): Promise<{ path: string; record: FileAnchor }> {
  const out = path + FILE_ANCHOR_SUFFIX;
  if (lstatSync(out, { throwIfNoEntry: false })) throw taken(out);
  const record = await anchorFile(basename(path), await fingerprintFile(path), o);
  try { writeFileSync(out, text(record), { flag: "wx" }); } catch (e) { throw (e as NodeJS.ErrnoException).code === "EEXIST" ? taken(out) : e; }
  return { path: out, record };
}

export type FinishState = "finished" | "waiting" | "already_finished" | "no_bitcoin_proof";

/** Fetches the finished Bitcoin proof into the record at `path`. */
export async function finishPath(path: string, o: { fetch?: Fetcher } = {}): Promise<FinishState> {
  if (lstatSync(path).isSymbolicLink()) throw new FileAnchorError("not_a_file", `${path} is a link, not a file`);
  const rec = readAnchorRecord(path);
  if (rec.ots === null) return "no_bitcoin_proof";
  const r = await finishFileAnchor(rec, o);
  if (!r.finished) return r.waiting ? "waiting" : "already_finished";
  // Written beside it and renamed, so a crash never leaves half a record.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text(r.record), { flag: "wx" });
  renameSync(tmp, path);
  return "finished";
}
