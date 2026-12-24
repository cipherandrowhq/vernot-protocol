// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot stamp` and `vernot verify record`: stamp files as one record, and check them later.
 *
 *   vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools]
 *                [--identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
 *   vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--require-stamped] [--allow-missing] [--json]
 *
 * stamp hashes each file as a stream (a large recording is never loaded), signs one message that lists every
 * file's name, kind, size and SHA-256, and stamps it blind: one stamp for the whole bundle, and Vernot Cloud sees
 * a key id, a digest and a signature, never a file or its name. The bundle JSON holds no file content.
 * The key is --identity (default ~/.vernot/identity.json, made on first use). The stamp uses VERNOT_API_KEY
 * and VERNOT_API_URL (default https://api.vernot.dev); --no-stamp only signs. VERNOT Cloud stamps only keys your
 * account registered: --register adds this key under the name you give, then stamps (safe to repeat).
 *
 * Without --kind each file's kind comes from its extension (.wav recording, .txt/.vtt/.srt transcript, .eml message,
 * anything else file), so a call recording and its transcript can sit in one bundle. --kind sets every file to one kind.
 * Naming files on the command line is asking to stamp them, so the scope here defaults to "everything".
 * --scope narrows it: a kind the scope leaves out is skipped and named on stderr.
 *
 * Exit codes. stamp: 0 stamped (or signed with --no-stamp), 1 nothing in scope or the stamp did not come back
 * (the bundle is still written, with its stamp status), 2 bad usage. verify record: 0 ok, 1 a check failed, 2 bad usage.
 */
import { cleanApiKey } from "../../../src/vernot/apiKey";
import { readFileSync, openSync, writeSync, closeSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hashFile } from "../../../src/vernot/recordFile";
import { stampRecord, verifyRecord, resolveScope, inferRecordKind, type RecordItem, type RecordKind, type RecordBundle, type RecordFile, type StampScope } from "../../../src/vernot/record";
import { loadOrCreateIdentity, defaultIdentityPath } from "../../../src/vernot/identityFile";
import { Stamper, type StampOutcome } from "../../../src/vernot/stampQueue";
import { registerAgentKey } from "../../../src/vernot/cloudRegister";
import { loadTrust, TrustError } from "../../../src/vernot/receipts/offlineVerify";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import type { Io } from "./vernot";

/** What a stamp needs from a Stamper. Tests pass their own. */
export interface StamperLike {
  stamp(signed: Uint8Array, opts?: { signerPublicKey?: Uint8Array }): Promise<StampOutcome>;
  close?(opts?: { timeoutMs?: number }): Promise<number>;
}
export interface CliDeps {
  /** Environment to read VERNOT_API_KEY and VERNOT_API_URL from. Default process.env. */
  env?: Record<string, string | undefined>;
  /** Makes the stamper. Default a Stamper sending blind stamps. */
  stamper?: (cfg: { apiUrl: string; apiKey: string }) => StamperLike;
  /** Registers the signing key for --register. Default registerAgentKey. */
  register?: typeof registerAgentKey;
  /** HTTP client for `vernot snapshot pull` and `vernot link`. Default the global fetch. */
  fetch?: typeof fetch;
  /** Folder to look for .vernot/api-key in (`vernot link`). Default the working folder. */
  cwd?: string;
}

type Flags = Record<string, string | true>;
const KINDS: RecordKind[] = ["file", "recording", "transcript", "message"];

export { hashFile };

/** A name from a bundle that is safe to open inside --files: a plain file name, no folder, not hidden. */
export const safeName = (n: string) => typeof n === "string" && n.length > 0 && n === basename(n) && !n.includes("\\") && !n.startsWith(".") && !n.includes("\0");

/** Escapes control, bidi and invisible characters so a file name or a server message cannot drive the terminal. */
export function cleanText(s: string, keepNewlines = false): string {
  const re = keepNewlines ? /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b\u200e\u200f\ufeff]/g
    : /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b\u200e\u200f\ufeff]/g;
  return s.replace(re, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}
const safeIo = (io: Io, keepNewlines = false): Io => ({ out: (s) => io.out(cleanText(s, keepNewlines)), err: (s) => io.err(cleanText(s)) });

export async function stampCommand(files: string[], flags: Flags, rawIo: Io, deps: CliDeps = {}): Promise<number> {
  const io = safeIo(rawIo);
  const usage = "usage: vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]";
  if (files.length === 0) { io.err(usage); return 2; }
  const given = typeof flags.kind === "string" ? (flags.kind as RecordKind) : undefined;
  if (given && !KINDS.includes(given)) { io.err(`--kind must be one of ${KINDS.join(", ")}`); return 2; }
  let scope: StampScope = "everything";
  if (typeof flags.scope === "string") {
    try { resolveScope(flags.scope as StampScope); scope = flags.scope as StampScope; } catch (e) { io.err((e as Error).message); return 2; }
  }
  const noStamp = flags["no-stamp"] === true;
  const registerAs = typeof flags.register === "string" ? flags.register : undefined;
  if (noStamp && registerAs !== undefined) { io.err("--register is for stamping; leave out --no-stamp"); return 2; }
  const env = deps.env ?? process.env;
  let apiKey: string | undefined;
  if (!noStamp) try { apiKey = cleanApiKey(env.VERNOT_API_KEY ?? ""); } catch (e) { io.err(`VERNOT_API_KEY: ${(e as Error).message}`); return 2; }
  const apiUrl = env.VERNOT_API_URL ?? "https://api.vernot.dev";
  if (!noStamp && !apiKey) { io.err("set VERNOT_API_KEY to stamp, or pass --no-stamp to sign without stamping"); return 2; }

  const names = files.map((f) => basename(f));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) { io.err(`two files are named ${dup}: a bundle lists files by name, so rename one`); return 2; }
  const items: RecordItem[] = [];
  for (const f of files) {
    try {
      if (!statSync(f).isFile()) throw new Error("not a file");
      items.push({ name: basename(f), kind: given ?? inferRecordKind(basename(f)), ...(await hashFile(f)) });
    } catch (e) { io.err(`cannot read ${f}: ${(e as Error).message}`); return 2; }
  }
  const out = typeof flags.out === "string" ? flags.out : join(dirname(files[0]), `${basename(files[0])}.vernot-record.json`);
  try { statSync(out); io.err(`${out} already exists; pass another --out`); return 2; } catch { /* free */ }

  let identity;
  try { identity = await loadOrCreateIdentity(typeof flags.identity === "string" ? flags.identity : defaultIdentityPath()); } catch (e) {
    io.err(`cannot load the signing key: ${(e as Error).message}`); return 2;
  }
  if (registerAs !== undefined) {
    let r;
    try { r = await (deps.register ?? registerAgentKey)({ apiUrl, apiKey: apiKey!, identity, agentId: registerAs }); } catch (e) {
      io.err(`could not register the signing key: ${(e as Error).message}; nothing was signed or stamped`); return 1;
    }
    if (r.status === "failed") { io.err(`could not register the signing key (${r.error}); nothing was signed or stamped.${r.next ? ` ${r.next}` : ""}`); return 1; }
    if (r.status === "registered") io.out(`registered key ${identity.keyId} as ${registerAs}`);
  }
  const stamper = noStamp ? undefined : (deps.stamper ?? ((c) => new Stamper({ ...c, blind: true })))({ apiUrl, apiKey: apiKey! });
  let res;
  try {
    res = await stampRecord({ v: { identity, peers: [] }, items, scope, ...(typeof flags.subject === "string" ? { subject: flags.subject } : {}),
      ...(stamper ? { stamper: stamper as unknown as Stamper } : {}) });
  } catch (e) { io.err((e as Error).message); return 2; } finally { await stamper?.close?.({ timeoutMs: 0 }).catch(() => 0); }
  for (const s of res.skipped) io.err(`skipped ${s.name}: scope "${scope}" leaves out kind ${s.kind}`);
  if (!res.bundle) { io.err(`nothing to stamp: scope "${scope}" leaves out every file`); return 1; }

  try {
    const fd = openSync(out, "wx", 0o644);
    try { writeSync(fd, JSON.stringify(res.bundle, null, 2) + "\n"); } finally { closeSync(fd); }
  } catch (e) { io.err(`cannot write ${out}: ${(e as Error).message}`); return 2; }
  const n = res.bundle.manifest.items.length;
  const what = `${n} file${n === 1 ? "" : "s"} as one bundle`;
  if (noStamp) { io.out(`signed ${what} (not stamped), key ${identity.keyId}: ${out}`); return 0; }
  const st = res.stamp!;
  if (st.status === "stamped") { io.out(`stamped ${what}, key ${identity.keyId}: ${out}`); return 0; }
  const why = "reason" in st && st.reason ? `, ${st.reason}` : "message" in st && st.message ? `, ${st.message}` : "";
  io.err(`signed ${what} but not stamped (${st.status}${why}); the bundle is saved at ${out} with no receipt`);
  if ("reason" in st && st.reason === "key_unknown") io.err(`VERNOT Cloud stamps only keys your account registered. Delete ${out}, then run the same command with --register and a name for this key, for example --register my-agent. The API key needs the keys scope.`);
  else if ("next" in st && st.next) io.err(st.next);
  return 1;
}

export async function verifyRecordCommand(pos: string[], flags: Flags, rawIo: Io): Promise<number> {
  const io = safeIo(rawIo, flags.json === true);
  const usage = "usage: vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--require-stamped] [--allow-missing] [--json]";
  const [target] = pos;
  if (!target || pos.length > 1 || typeof flags.files !== "string" || typeof flags.trust !== "string") { io.err(usage); return 2; }
  const json = flags.json === true;
  let trust;
  try { trust = await loadTrust(JSON.parse(readFileSync(flags.trust, "utf8"))); } catch (e) {
    io.err(e instanceof TrustError ? e.message : `cannot read trust file: ${(e as Error).message}`); return 2;
  }
  if (!json) for (const w of trust.warnings) io.err(`warning: ${w}`);
  let bundle: RecordBundle;
  try { bundle = JSON.parse(readFileSync(target, "utf8")); } catch (e) { io.err(`cannot read bundle: ${(e as Error).message}`); return 2; }

  // Hash only the files the bundle names, inside --files, by plain name: a name with a folder in it is never opened.
  const dir = resolve(flags.files);
  const files: Record<string, RecordFile> = {};
  const unsafe = new Set<string>();
  const listed = Array.isArray(bundle?.manifest?.items) ? bundle.manifest.items : [];
  for (const it of listed) {
    const n = (it as { name?: unknown })?.name as string;
    if (!safeName(n)) { unsafe.add(String(n)); continue; }
    const p = join(dir, n);
    try { if (statSync(p).isFile()) files[n] = await hashFile(p); } catch { /* not held */ }
  }
  const r = await verifyRecord(bundle, files, new StaticKeyResolver([...trust.signers.values()]), {
    receipts: { resolver: new StaticKeyResolver(trust.attesters), logs: trust.logs },
    requireStamped: flags["require-stamped"] === true,
    allowMissing: flags["allow-missing"] === true,
  });
  for (const i of r.items) if (unsafe.has(i.name)) { i.reason = "unsafe name, not opened"; r.problems.push(`${i.name}: ${i.reason}`); r.ok = false; }
  if (json) io.out(JSON.stringify({ ...r, feed_checked_at: trust.feedCheckedAt, warnings: trust.warnings }, null, 2));
  else {
    for (const i of r.items) io.out(`${i.name}  ${i.ok ? "ok" : i.reason}`);
    if (r.ok) {
      io.out(`record ok: signed by ${r.signer} at ${r.signedAt}` + (r.stamped ? `, stamped at ${r.stampedAt}` : ", not stamped (no receipt: the signer's own time only)"));
    } else io.out(`record failed: ${r.problems.join("; ")}`);
  }
  return r.ok ? 0 : 1;
}
