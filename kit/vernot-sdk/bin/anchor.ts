// SPDX-License-Identifier: Apache-2.0
/**
 * vernot anchor: dates files with outside services, straight from this machine. Only each file's SHA-256 is
 * sent, to public time-stamp authorities (or your own) and to OpenTimestamps. No account, no VERNOT server.
 * vernot anchor --finish: fetches the finished Bitcoin proof for records made earlier.
 * vernot verify-anchor: checks a file against its record, offline.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { checkFileAnchor, tsaPin, FILE_ANCHOR_REASONS, FILE_ANCHOR_SUFFIX, type FileAnchor, type FileFingerprint } from "../../../src/vernot/selfAnchor";
import { anchorPath, fingerprintFile, finishPath, readAnchorRecord } from "../../../src/vernot/selfAnchorFiles";
import type { Fetcher } from "../../../src/vernot/receipts/anchor";
import { cleanText } from "./record";

interface Io { out: (s: string) => void; err: (s: string) => void }
type Flags = Record<string, string | true>;

export const ANCHOR_USAGE = `vernot anchor <file>... [--tsa <url> --tsa-cert <cert.pem>]   (writes <file>.anchor.json; only the file's SHA-256 is sent)
  vernot anchor --finish <file.anchor.json>...   (some hours later: fetches the finished Bitcoin proof)`;
export const VERIFY_ANCHOR_USAGE = "vernot verify-anchor <file> [--anchor <file.anchor.json>] [--tsa-cert <cert.pem>] [--min-tsa 2] [--ots-out <file.ots>] [--json]";

const str = (f: Flags, k: string) => (typeof f[k] === "string" ? (f[k] as string) : undefined);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface AnchorDeps { fetch?: Fetcher; now?: () => number; nonce?: () => Uint8Array; calendars?: readonly string[] }

const FINISH = { finished: "Bitcoin proof finished", waiting: "not in a Bitcoin block yet; try again in a few hours", already_finished: "already finished", no_bitcoin_proof: "has no Bitcoin proof to finish" };

async function finish(paths: string[], io: Io, deps: AnchorDeps): Promise<number> {
  let failed = 0;
  for (const p of paths) {
    try { io.out(`${p}: ${FINISH[await finishPath(p, deps)]}`); } catch (e) { io.err(`${p}: ${(e as Error).message}`); failed++; }
  }
  return failed ? 1 : 0;
}

export async function anchorCommand(files: string[], flags: Flags, raw: Io, deps: AnchorDeps = {}): Promise<number> {
  const io: Io = { out: (s) => raw.out(cleanText(s, false)), err: (s) => raw.err(cleanText(s, false)) };
  const url = str(flags, "tsa"), cert = str(flags, "tsa-cert");
  if (!files.length || Boolean(url) !== Boolean(cert) || (flags.finish === true && url)) { raw.err(`usage: ${ANCHOR_USAGE}`); return 2; }
  if (flags.finish === true) return finish(files, io, deps);
  let own: { tsas: Array<{ name: string; url: string }>; pins: string[] } | undefined;
  try {
    if (url && cert) {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("--tsa must be an http or https address");
      own = { tsas: [{ name: u.hostname, url }], pins: [await tsaPin(new Uint8Array(readFileSync(cert)))] };
    }
  } catch (e) { io.err((e as Error).message); return 2; }
  let failed = 0;
  for (const f of files) {
    try {
      const { path, record: rec } = await anchorPath(f, { ...own, ...deps });
      io.out(`${path}: dated by ${rec.tsa.map((t) => t.name).join(" and ")}${rec.ots ? ", sent to Bitcoin" : ""}`);
      if (rec.tsa.length < 2) io.err("warning: only one time-stamp authority answered");
      if (!rec.ots) io.err("warning: no OpenTimestamps calendar answered, so this record rests on the authorities' signatures alone");
    } catch (e) { io.err(`${f}: ${(e as Error).message}`); failed++; }
  }
  if (failed < files.length) io.out("Keep the record next to the file. In a few hours run vernot anchor --finish on it for the finished Bitcoin proof.");
  return failed ? 1 : 0;
}

export async function verifyAnchorCommand(targets: string[], flags: Flags, raw: Io): Promise<number> {
  const io: Io = { out: (s) => raw.out(cleanText(s, flags.json === true)), err: (s) => raw.err(cleanText(s, false)) };
  if (targets.length !== 1) { io.err(`usage: ${VERIFY_ANCHOR_USAGE}`); return 2; }
  const min = str(flags, "min-tsa") === undefined ? 1 : Number(flags["min-tsa"]);
  if (!Number.isInteger(min) || min < 1 || min > 4) { io.err("--min-tsa must be a whole number from 1 to 4"); return 2; }
  const file = targets[0], path = str(flags, "anchor") ?? file + FILE_ANCHOR_SUFFIX, cert = str(flags, "tsa-cert"), otsOut = str(flags, "ots-out");
  let rec: FileAnchor, fp: FileFingerprint, pins: string[] = [];
  try {
    rec = readAnchorRecord(path);
    fp = await fingerprintFile(file);
    if (cert) pins = [await tsaPin(new Uint8Array(readFileSync(cert)))];
  } catch (e) { io.err(`cannot read: ${(e as Error).message}`); return 2; }
  const v = await checkFileAnchor(rec, fp, { pins, minTsa: min });
  if (v.ok && otsOut) {
    if (rec.ots === null) { io.err("this record has no Bitcoin proof to save"); return 2; }
    try { writeFileSync(otsOut, Buffer.from(rec.ots, "base64"), { flag: "wx" }); } catch (e) { io.err(`cannot write ${otsOut}: ${(e as Error).message}`); return 2; }
  }
  if (flags.json === true) { io.out(JSON.stringify({ ...v, sha256: fp.sha256 }, null, 2)); return v.ok ? 0 : 1; }
  if (!v.ok) { io.out(`FAILED: ${FILE_ANCHOR_REASONS[v.reason!]} [${v.reason}]`); return 1; }
  io.out(`OK: this exact file existed by ${v.existed_by}, signed by ${plural(v.tokens.length, "time-stamp authority", "time-stamp authorities")}`);
  if (v.bitcoin.state === "in_block") {
    for (const b of v.bitcoin.blocks) io.out(`Bitcoin: leads to block ${b.height}, Merkle root ${b.merkle_root}`);
    io.out("Look that block up in any block explorer: the Merkle root must be the same. Or save the proof with --ots-out and use the ots tool.");
  }
  else if (v.bitcoin.state === "pending") io.out("Bitcoin: sent, not finished yet. Run vernot anchor --finish on the record.");
  else io.out("Bitcoin: no proof in this record.");
  io.out("This dates the file. It does not say who made it or that it is true.");
  return 0;
}
