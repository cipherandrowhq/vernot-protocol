// SPDX-License-Identifier: Apache-2.0
/**
 * "Stamp this file" from a chat, in the format `vernot stamp <file>` writes: one signed message lists each file's name,
 * size and SHA-256. The files are read here and never sent, and the record is saved beside the first one.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { env, record, recordFile, sdk, verifier, type VernotIdentity } from "./cli/ref.js";
import { refOf } from "./stamp.js";
import type { Draft } from "./vernot.js";
import type { RecordBundle, RecordManifest } from "../../../src/vernot/record";

export const MAX_FILES = 200;
const jcs = (v: unknown) => env.jcs(v as never);
const json = (f: string): unknown => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

export class FileProblem extends Error {}

/** Reads and hashes the files. The paths may be relative to the folder the chat works in, or start with ~/. */
export async function listFiles(paths: string[], cwd = process.cwd()): Promise<{ manifest: RecordManifest; first: string }> {
  if (!paths.length || paths.length > MAX_FILES) throw new FileProblem(`Give 1 to ${MAX_FILES} files.`);
  const full = paths.map((p) => resolve(cwd, p.replace(/^~(?=[/\\])/, homedir()))), names = full.map((p) => basename(p));
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new FileProblem(`Two files are named ${twice}. A record lists files by name, so rename one or make two receipts.`);
  const items: RecordManifest["items"] = [];
  for (const [i, p] of full.entries()) {
    try {
      if (statSync(p).isDirectory()) throw new Error("it is a folder: list the files in it");
      if ([...names[i]].length > 200) throw new Error("its name is longer than 200 characters");
      items.push({ name: names[i], kind: record.inferRecordKind(names[i]), ...(await recordFile.hashFile(p)) });
    } catch (e) { throw new FileProblem(`Cannot read ${p}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : (e as Error).message}.`); }
  }
  return { manifest: { items }, first: full[0] };
}

/** The message that is signed, as stampRecord makes it. */
export const recordDraft = (m: RecordManifest): Draft => ({ id: sdk.freshId("rec"), type: "agent_output", content: jcs(m), metadata: { [record.RECORD_KEY]: { v: record.RECORD_VERSION } } });

/** Where the record goes: beside the file, never over another file. */
export const recordPaths = (first: string): string[] => ["", "-2", "-3", "-4", "-5", "-6", "-7", "-8", "-9"].map((n) => join(dirname(first), `${basename(first)}.vernot-record${n}.json`));

/** Whose account a key is for: the key's own hash, and the account when Cloud says it. A new sign in is a new key on the same account. */
export interface Whose { key: string; account: string | null }
interface Made extends Whose { path: string; receipt: string }
const listFile = (home: string, base: string, m: RecordManifest, id: VernotIdentity) => join(home, "stamped", `${createHash("sha256").update(jcs([base, id.keyId, m.items])).digest("hex").slice(0, 32)}.json`);
const listed = (file: string): Made[] => { const l = json(file); return Array.isArray(l) ? l.filter((x) => typeof x?.path === "string" && typeof x.receipt === "string" && typeof x.key === "string") : []; };

/** Remembers where the record of these files is and which account has the receipt. Without it, asking again makes another receipt. */
export function remember(home: string, base: string, m: RecordManifest, id: VernotIdentity, made: Made): void {
  const file = listFile(home, base, m, id), tmp = `${file}.${randomBytes(6).toString("hex")}`;
  try {
    mkdirSync(join(home, "stamped"), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify([...listed(file).filter((x) => x.path !== made.path), made]), { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch { rmSync(tmp, { force: true }); }
}

/** The records of exactly these files with a receipt on this account, so asking twice does not pay twice. `who` is asked only when a key does not match. */
export async function madeBefore(home: string, base: string, m: RecordManifest, first: string, id: VernotIdentity, key: string, who: () => Promise<string | null>): Promise<{ path: string; receipt: unknown; envelope: unknown }[]> {
  const out: { path: string; receipt: unknown; envelope: unknown }[] = [];
  let account: string | null | undefined;
  for (const made of listed(listFile(home, base, m, id))) {
    if (made.key !== key) { account ??= await who(); if (!account || account !== made.account) continue; }
    for (const path of new Set([made.path, ...recordPaths(first)])) {
      const b = json(path) as RecordBundle | null;
      if (b?.stamp?.status !== "stamped" || refOf(b.stamp.receipt) !== made.receipt || !sameFiles(b.manifest, m)) continue;
      const r = await record.verifyRecord(b, Object.fromEntries(m.items.map((i) => [i.name, { sha256: i.sha256, size: i.size }])), new verifier.StaticKeyResolver([sdk.publicRecord(id)])).catch(() => null);
      if (r?.ok) { out.push({ path, receipt: b.stamp.receipt, envelope: b.envelope }); break; }
    }
  }
  return out;
}

/** A signed record of these files whose answer was lost: only the same signed bytes, by the same keys, get the same receipt. */
export function waitingFor(m: RecordManifest, first: string, dir: string, id: VernotIdentity, key: string): unknown {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => /^waiting-[0-9a-f]{16}\.json$/.test(n)); } catch { return null; }
  for (const n of names) {
    const w = json(join(dir, n)) as { envelope?: { key_id?: string }; manifest?: RecordManifest; beside?: string; key?: string } | null;
    if (w?.envelope?.key_id === id.keyId && w.key === key && w.beside === first && sameFiles(w.manifest, m)) return w.envelope;
  }
  return null;
}

const sameFiles = (a: RecordManifest | undefined, b: RecordManifest): boolean => { try { return Array.isArray(a?.items) && jcs(a.items) === jcs(b.items); } catch { return false; } };
