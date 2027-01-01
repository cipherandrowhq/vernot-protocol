// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot stamp` and `vernot verify record`: stamp files as one record, and check them later.
 *
 *   vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools]
 *                [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
 *   vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]
 *
 * stamp hashes each file as a stream (a large recording is never loaded), signs one message that lists every
 * file's name, kind, size and SHA-256, and stamps it blind: one stamp for the whole bundle, and Vernot Cloud sees
 * a key id, a digest and a signature, never a file or its name. The bundle JSON holds no file content.
 * The key is the one of an agent set up here (--agent, as name, live/name or test/name), or --identity. With neither it is
 * ~/.vernot/identity.json when that is there and an API key is, else the only agent set up here, else a new
 * ~/.vernot/identity.json. Several agents: it asks which, never guesses. The stamp uses VERNOT_API_KEY, else the
 * key saved by a browser sign in (see link.ts), and VERNOT_API_URL (default https://api.vernot.dev); --no-stamp only signs. VERNOT Cloud stamps only keys your
 * account registered: --register adds this key under the name you give, then stamps (safe to repeat).
 *
 * Without --kind each file's kind comes from its extension (.wav recording, .txt/.vtt/.srt transcript, .eml message,
 * anything else file), so a call recording and its transcript can sit in one bundle. --kind sets every file to one kind.
 * Naming files on the command line is asking to stamp them, so the scope here defaults to "everything".
 * --scope narrows it: a kind the scope leaves out is skipped and named on stderr.
 *
 * Exit codes. stamp: 0 stamped (or signed with --no-stamp), 1 nothing in scope or the stamp did not come back
 * (the bundle is still written, with its stamp status), 2 bad usage. verify record: 0 ok, 1 a check failed, 2 bad usage.
 *
 * verify record is offline. With --get-signer it first reads the signer's public key record from VERNOT Cloud when the
 * trust file does not name that key. Only the key id is sent, and the record counts only with the signature of the
 * registry key in the trust file.
 */
import { cleanApiKey } from "../../../src/vernot/apiKey";
import { existsSync, readFileSync, openSync, writeSync, closeSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hashFile } from "../../../src/vernot/recordFile";
import { stampRecord, verifyRecord, resolveScope, inferRecordKind, type RecordItem, type RecordKind, type RecordBundle, type RecordFile, type StampScope } from "../../../src/vernot/record";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { Stamper, type StampOutcome } from "../../../src/vernot/stampQueue";
import { registerAgentKey } from "../../../src/vernot/cloudRegister";
import { loadTrust, TrustError, type TrustFileJson } from "../../../src/vernot/receipts/offlineVerify";
import type { SignedRecord } from "../../../src/vernot/registryAuthority";
import { StaticKeyResolver, type KeyRecord } from "../../../src/vernot/verifier";
import { findApiKey, savedKeyNote, NO_KEY } from "./link";
import { agentApiKey, agentIdentity, homeDir, label, pickAgent, setupAgents, type SetupAgent } from "./agent";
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
  /** Folder to look for .vernot/api-key in. Default the working folder. */
  cwd?: string;
}

type Flags = Record<string, string | true>;
const KINDS: RecordKind[] = ["file", "recording", "transcript", "message"];

export { hashFile };

/** What to do when the month's receipts are used up. */
const capNote = (key: string) => `The ${key.startsWith("vn_test_") ? "Test receipts of this account are used up for this month. They start again on the 1st." : "receipts of this account are used up for this month. An owner can raise the limit in the dashboard under Plan and billing, or wait for the 1st."}`;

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
  const usage = "usage: vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]";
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
  const agentName = typeof flags.agent === "string" ? flags.agent : undefined;
  if (agentName !== undefined && (registerAs !== undefined || flags.identity !== undefined)) { io.err("--agent signs with that agent's own key; leave out --identity and --register"); return 2; }
  const env = deps.env ?? process.env, here = setupAgents(env);
  let apiKey: string | undefined, keyFile: string | undefined, agent: SetupAgent | undefined;
  if (!noStamp) try {
    const found = findApiKey(env, deps.cwd ?? process.cwd());
    keyFile = found?.file; apiKey = cleanApiKey(found?.key ?? "");
  } catch (e) { io.err(`${keyFile ?? "VERNOT_API_KEY"}: ${(e as Error).message}`); return 2; }
  const apiUrl = env.VERNOT_API_URL ?? "https://api.vernot.dev";
  const identityFile = typeof flags.identity === "string" ? flags.identity : join(homeDir(env), "identity.json");
  // A key that worked before setup made agents goes on signing. Without one, or without an API key for it, an agent set up here does.
  if (agentName !== undefined || (!noStamp && here.length && flags.identity === undefined && registerAs === undefined && !(apiKey && existsSync(identityFile)))) {
    const got = pickAgent(here, agentName, keyFile || noStamp ? undefined : apiKey);
    if (typeof got === "string") { io.err(got); return 2; }
    agent = got;
    if (!noStamp && (keyFile || !apiKey)) {
      let k;
      try { k = await agentApiKey(agent, env, deps.cwd ?? process.cwd(), deps.fetch ?? fetch); } catch (e) { io.err(`could not reach VERNOT Cloud to check the saved API keys: ${(e as Error).message}; nothing was signed or stamped`); return 1; }
      if (!k) { io.err(`no API key saved on this computer works for the account of ${label(agent)}. Make a ${agent.live ? "Live" : "Test"} key in the dashboard under API keys and set VERNOT_API_KEY`); return 2; }
      apiKey = k.key; keyFile = k.file;
    }
  }
  if (!noStamp && !apiKey) { io.err(`${NO_KEY} Or pass --no-stamp to sign without stamping.`); return 2; }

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
  try { identity = agent ? await agentIdentity(agent) : await loadOrCreateIdentity(identityFile); } catch (e) {
    io.err(`cannot load the signing key: ${(e as Error).message}`); return 2;
  }
  if (agent) io.err(`signing as ${label(agent)}`);
  if (keyFile) io.err(savedKeyNote(apiKey!, keyFile));
  if (registerAs !== undefined) {
    let r;
    try { r = await (deps.register ?? registerAgentKey)({ apiUrl, apiKey: apiKey!, identity, agentId: registerAs }); } catch (e) {
      io.err(`could not register the signing key: ${(e as Error).message}; nothing was signed or stamped`); return 1;
    }
    if (r.status === "failed") { io.err(`could not register the signing key (${r.error}); nothing was signed or stamped.${r.next ? ` ${r.next}` : ""}`); return 1; }
    io.out(r.status === "registered" ? `registered key ${identity.keyId} as ${registerAs}` : `key ${identity.keyId} is registered already, so nothing changed`);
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
  if (st.status === "stamped") {
    io.out(`stamped ${what}, key ${identity.keyId}: ${out}`);
    const at = (st as { receipt?: { attestation?: { log_index?: unknown } } }).receipt?.attestation?.log_index;
    if (Number.isSafeInteger(at)) io.out(`receipt ${at}${/^https:\/\/api\.vernot\.dev\/?$/.test(apiUrl) ? `: https://dash.vernot.dev/account/#${apiKey!.startsWith("vn_test_") ? "test-" : ""}receipt=${at}` : ""}`);
    return 0;
  }
  const why = "reason" in st && st.reason ? `, ${st.reason}` : "message" in st && st.message ? `, ${st.message}` : "";
  io.err(`signed ${what} but not stamped (${st.status}${why}); the bundle is saved at ${out} with no receipt`);
  if ("reason" in st && st.reason === "key_unknown" && agent) io.err(`VERNOT Cloud no longer knows the key of ${label(agent)}. See the agent in the dashboard, or set up a new one`);
  else if ("reason" in st && st.reason === "key_unknown") io.err(`VERNOT Cloud stamps only keys your account registered. Delete ${out}, then run the same command with ${here.length ? `--agent ${label(here[0])} to sign as an agent set up here, or with ` : ""}--register and a name for this key, for example --register my-agent. The API key needs the keys scope.`);
  else if ("reason" in st && st.reason === "monthly_cap_reached") io.err(`${capNote(apiKey!)} Then delete ${out} and run the same command again.`);
  else if ("next" in st && st.next) io.err(st.next);
  return 1;
}

const GET_TRUST = "curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys";
/** The signer's key record, checked against the registry key in the trust file, or why there is none. */
async function getSigner(keyId: string, pins: TrustFileJson, deps: CliDeps): Promise<KeyRecord | string> {
  if (!pins.registry?.public_key) return `The trust file has no registry key, so a signer's record can't be checked. Get one that has it: ${GET_TRUST}`;
  const api = ((deps.env ?? process.env).VERNOT_API_URL ?? "https://api.vernot.dev").replace(/\/+$/, "");
  try {
    const res = await (deps.fetch ?? fetch)(`${api}/api/vernot/public-keys/${keyId}?signed=1`, { signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return `VERNOT Cloud has no record of the key that signed this, ${keyId}. Ask whoever sent it for their public key.`;
    if (!res.ok) return `Could not read the signer's key record: HTTP ${res.status}`;
    const got = (await res.json()) as SignedRecord;
    // Only a record the registry signed: loadTrust also takes a plain key, which nothing would vouch for here.
    const rec = got?.record && typeof got.signature === "string" ? (await loadTrust({ ...pins, signers: [got] })).signers.get(keyId) : undefined;
    return rec ?? "The signer's key record from VERNOT Cloud is not signed by the registry key in the trust file, so it was not used.";
  } catch (e) { return `Could not read the signer's key record: ${(e as Error).message}`; }
}

export async function verifyRecordCommand(pos: string[], flags: Flags, rawIo: Io, deps: CliDeps = {}): Promise<number> {
  const io = safeIo(rawIo, flags.json === true);
  const usage = "usage: vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]";
  const [target] = pos;
  if (!target || pos.length > 1 || typeof flags.files !== "string" || typeof flags.trust !== "string") { io.err(usage); return 2; }
  const json = flags.json === true;
  let trust, pins: TrustFileJson;
  try { pins = JSON.parse(readFileSync(flags.trust, "utf8")); trust = await loadTrust(pins); } catch (e) {
    io.err(e instanceof TrustError ? e.message : `cannot read trust file: ${(e as Error).message}`);
    if ((e as { code?: string }).code === "ENOENT") io.err(`To save VERNOT's public keys: ${GET_TRUST}`);
    return 2;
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
  const said = (bundle?.stamp?.receipt as { attestation?: { signer_key_id?: unknown } } | undefined)?.attestation?.signer_key_id ?? (bundle?.envelope as unknown as { key_id?: unknown } | undefined)?.key_id;
  const unnamed = typeof said === "string" && /^[0-9a-f]{64}$/.test(said) && !trust.signers.has(said) ? said : null;
  if (unnamed && flags["get-signer"] === true) {
    const got = await getSigner(unnamed, pins, deps);
    if (typeof got === "string") { io.err(got); return 1; }
    trust.signers.set(unnamed, got);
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
    if (unnamed && r.problems.some((p) => p === "receipt signer_key_unknown" || p === "key_unknown")) io.err(`The check could not finish: ${flags.trust} does not name the key that signed this, ${unnamed}. Run the same command again with --get-signer. It reads that key's public record from VERNOT Cloud and sends only the key id.`);
  }
  return r.ok ? 0 : 1;
}
