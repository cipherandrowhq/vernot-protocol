// SPDX-License-Identifier: Apache-2.0
/**
 * vernot pack: puts receipts, the signed messages you kept and the files a stamped record lists into
 * one zip to hand to the other side of a dispute, with a plain-English cover page.
 * With --receipts or --from and --to it first asks VERNOT Cloud (VERNOT_API_KEY) for the account's receipts,
 * the keys and the outside timestamps; your messages and files are never sent.
 * vernot verify-pack: checks such a zip or folder, offline. It also takes an audit pack from the dashboard,
 * or the folder where scheduled exports arrive (auditCheck.ts).
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { buildProofPackage, packContents, verifyProofPackage, PACK_REASONS, ProofPackageError } from "../../../src/vernot/pack/proofPackage";
import { auditKind, verifyAuditExports, verifyAuditPack, AUDIT_REASONS, type AuditVerdict, type ExportVerdict } from "../../../src/vernot/pack/auditCheck";
import { unzip, zipStore } from "../../../src/vernot/pack/zipStore";
import type { PackFile } from "../../../src/vernot/pack/manifest";
import { fromEnvelope } from "../../../src/vernot/mcpEnvelope";
import { parseMaxAge, TrustError, type AnchorsFileJson, type TrustFileJson } from "../../../src/vernot/receipts/offlineVerify";
import type { Receipt } from "../../../src/vernot/receipts/attestation";
import type { RecordBundle } from "../../../src/vernot/record";
import { buildFromParts, fetchPackParts, type PackSelection } from "../../../src/vernot/pack/packJob";
import type { ProofPackage } from "../../../src/vernot/pack/proofPackage";
import { linkApiKey, linkApiUrl, NO_KEY } from "./link";
import { cleanText } from "./record";

interface Io { out: (s: string) => void; err: (s: string) => void }
type Flags = Record<string, string | true>;

export const PACK_USAGE = `vernot pack <receipts dir, receipt.json or record bundle>... --trust <trust.json> --title <T> --out <package.zip> [--messages <dir>] [--files <dir>] [--anchors <anchors.json>] [--note <N>] [--prepared-by <P>]
  vernot pack (--receipts <17,s2/8> | --from <YYYY-MM-DD> --to <YYYY-MM-DD>) --title <T> --out <package.zip> [--messages <dir>] [--files <dir>] [--note <N>] [--prepared-by <P>]   (asks VERNOT Cloud for your receipts, keys and timestamps)`;
export const VERIFY_PACK_USAGE = "vernot verify-pack <proof package, audit pack or folder of scheduled exports> [--trust <trust.json>] [--max-age 24h] [--manifest-sha256 <hex>] [--ignore-cover] [--json]";

/** Every file under `dir`. Links are refused: a package must hold what it shows. */
function walk(dir: string): PackFile[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  const out: PackFile[] = [];
  const go = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) throw new Error(`${p} is a link, not a file`);
      if (e.isDirectory()) go(p);
      else if (e.isFile()) out.push({ name: relative(dir, p).split(sep).join("/"), data: new Uint8Array(readFileSync(p)) });
    }
  };
  go(dir);
  return out;
}
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as unknown;
/** Anything but an object would read as "no trust file", and the package's own keys would be used instead. */
const trustFile = (p: string): TrustFileJson => {
  const t = readJson(p);
  if (typeof t !== "object" || t === null || Array.isArray(t)) throw new Error(`${p} is not a trust file`);
  return t as TrustFileJson;
};
const str = (f: Flags, k: string) => (typeof f[k] === "string" ? (f[k] as string) : undefined);

export interface PackDeps { env?: NodeJS.ProcessEnv; cwd?: string; fetch?: typeof fetch; now?: () => Date }

export async function packCommand(targets: string[], flags: Flags, raw: Io, deps: PackDeps = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const io: Io = { out: (s) => raw.out(cleanText(s, false)), err: (s) => raw.err(cleanText(s, false)) };
  const out = str(flags, "out"), title = str(flags, "title"), trustPath = str(flags, "trust");
  const refs = str(flags, "receipts"), from = str(flags, "from"), to = str(flags, "to");
  const cloud: PackSelection | null = refs ? { receipts: refs.split(/[\s,]+/).map((r) => r.replace(/^#/, "")).filter(Boolean) } : from && to ? { from, to } : null;
  if (!out || !title || (cloud ? targets.length > 0 || trustPath || (refs && (from || to)) : !targets.length || !trustPath)) { io.err(`usage: ${PACK_USAGE}`); return 2; }
  const note = str(flags, "note"), preparedBy = str(flags, "prepared-by");
  if (cloud) {
    const env = deps.env ?? process.env, key = linkApiKey(env, deps.cwd ?? process.cwd());
    if (!key) { io.err(NO_KEY); return 2; }
    try {
      const own = [str(flags, "messages"), str(flags, "files")].flatMap((d) => (d ? walk(d) : []));
      const parts = await fetchPackParts({ apiUrl: linkApiUrl(env), apiKey: key, selection: cloud, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      const p = await buildFromParts({ title, note, preparedBy, generatedAt: now().toISOString(), parts, files: own });
      for (const r of p.not_found) io.err(`left out receipt ${r}: not one of yours`);
      for (const r of p.undated) io.err(`left out receipt ${r}: no outside timestamp from its first day is on file`);
      if (p.closed) io.err("left out receipts older than the Free plan opens: pay as you go opens them again");
      return save(p, out, io);
    } catch (e) { io.err((e as Error).message.split(key).join("[key]")); return e instanceof ProofPackageError && e.failures.length ? 1 : 2; }
  }
  const receipts: Receipt[] = [];
  const messages: PackFile[] = [];
  let files: PackFile[] = [], trust: TrustFileJson, anchors: AnchorsFileJson | undefined;
  try {
    for (const t of targets) {
      const list = statSync(t).isDirectory() ? readdirSync(t).filter((f) => f.endsWith(".json")).sort().map((f) => join(t, f)) : [t];
      if (!list.length) throw new Error(`${t} holds no .json receipts`);
      for (const p of list) {
        const j = readJson(p) as Partial<Receipt> & Partial<RecordBundle>;
        if (j?.vernot_record !== undefined && j.envelope) {
          // A bundle from `vernot stamp` carries both the signed message and its receipt.
          if (!j.stamp?.receipt) throw new Error(`${p} was signed but never stamped, so it has no receipt`);
          receipts.push(j.stamp.receipt as Receipt);
          messages.push({ name: basename(p), data: fromEnvelope(j.envelope) });
        } else if (j?.attestation) receipts.push(j as Receipt);
        else throw new Error(`${p} is not a receipt or a record bundle`);
      }
    }
    const m = str(flags, "messages"), f = str(flags, "files"), a = str(flags, "anchors");
    if (m) messages.push(...walk(m));
    if (f) files = walk(f);
    trust = trustFile(trustPath!);
    if (a) anchors = readJson(a) as AnchorsFileJson;
  } catch (e) { io.err((e as Error).message); return 2; }

  let p: ProofPackage;
  try {
    p = await buildProofPackage({ title, note, preparedBy, generatedAt: now().toISOString(), receipts, trust, anchors, messages, files });
  } catch (e) {
    if (e instanceof ProofPackageError || e instanceof TrustError) { io.err(e.message); return e instanceof ProofPackageError && e.failures.length ? 1 : 2; }
    throw e;
  }
  return save(p, out, io);
}

function save(p: ProofPackage, out: string, io: Io): number {
  try { writeFileSync(out, zipStore(p.files, new Date(p.manifest.generated_at)), { flag: "wx" }); } catch (e) {
    io.err((e as NodeJS.ErrnoException).code === "EEXIST" ? `${out} already exists; pass another --out` : `cannot write ${out}: ${(e as Error).message}`); return 2;
  }
  for (const w of p.warnings) io.err(`warning: ${w}`);
  for (const u of p.unused) io.err(`left out ${u}: it matches no receipt or stamped record here`);
  io.out(`${out}: ${p.receipts} receipt${p.receipts === 1 ? "" : "s"}, ${p.with_message} with the signed message, ${p.fingerprint_only.length} fingerprint only`);
  io.out(`manifest sha256 ${p.manifest_sha256}`);
  io.out("Read COVER.html inside before you send it: it shows the text of every message you included.");
  return 0;
}

export async function verifyPackCommand(targets: string[], flags: Flags, raw: Io): Promise<number> {
  const io: Io = { out: (s) => raw.out(cleanText(s, flags.json === true)), err: (s) => raw.err(cleanText(s, false)) };
  if (targets.length !== 1) { io.err(`usage: ${VERIFY_PACK_USAGE}`); return 2; }
  const maxAge = str(flags, "max-age");
  const maxAgeMs = maxAge === undefined ? undefined : parseMaxAge(maxAge);
  if (maxAgeMs === null) { io.err("--max-age must be a positive duration such as 90m, 24h or 7d"); return 2; }
  let files: PackFile[], trust: TrustFileJson | undefined;
  const audit = (kind: "pack" | "export") => {
    const extra = ["manifest-sha256", "ignore-cover"].find((k) => flags[k] !== undefined);
    if (extra) { io.err(`--${extra} is for proof packages, not ${kind === "pack" ? "audit packs" : "audit exports"}`); return null; }
    return { trust, ...(maxAgeMs ? { trustOptions: { maxAgeMs } } : {}) };
  };
  try {
    const t = str(flags, "trust");
    if (t) trust = trustFile(t);
    if (statSync(targets[0]).isDirectory()) {
      // Exports can be large: list the folder first, and read one part at a time.
      const names = readdirSync(targets[0], { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      if (auditKind(names.map((name) => ({ name }))) === "export") {
        const o = audit("export");
        if (!o) return 2;
        return exportReport(await verifyAuditExports(names, async (n) => new Uint8Array(readFileSync(join(targets[0], n))), async (z) => packContents(await unzip(z)), o), flags, io);
      }
    }
    files = packContents(statSync(targets[0]).isDirectory() ? walk(targets[0]) : await unzip(new Uint8Array(readFileSync(targets[0]))));
  } catch (e) { io.err(`cannot read: ${(e as Error).message}`); return 2; }
  if (auditKind(files) === "pack") {
    const o = audit("pack");
    return o ? auditReport(await verifyAuditPack(files, o), flags, io) : 2;
  }
  const v = await verifyProofPackage(files, {
    trust, ...(maxAgeMs ? { trustOptions: { maxAgeMs } } : {}), expectedManifestSha256: str(flags, "manifest-sha256")?.toLowerCase(), ignoreCover: flags["ignore-cover"] === true,
  });
  if (flags.json === true) { io.out(JSON.stringify(v, null, 2)); return v.ok ? 0 : 1; }
  for (const w of v.warnings) io.err(`warning: ${w}`);
  if (!v.ok) {
    io.out(`FAILED: ${PACK_REASONS[v.reason!] ?? v.reason}${v.name ? ` (${v.name})` : ""} [${v.reason}]`);
    for (const f of v.failures.slice(0, 20)) io.out(`  ${f.name}: ${f.reason}`);
    return 1;
  }
  const r = v.receipts;
  io.out(`OK: ${r.total} receipt${r.total === 1 ? "" : "s"} checked, ${r.with_message} with the signed message, ${r.fingerprint_only} fingerprint only, ${r.anchored} with an outside timestamp`);
  if (v.files_matched) io.out(`${v.files_matched} file${v.files_matched === 1 ? " is" : "s are"} listed in a stamped record`);
  io.out(v.pages_checked ? "The cover pages match the receipts." : "The cover pages were not checked.");
  if (v.keys_from === "package") keysUsed("package", v.key_ids, io);
  return 0;
}

function keysUsed(what: string, ids: { attesters: string[]; logs: string[] }, io: Io): void {
  io.out(`Keys used (from the ${what}):`);
  for (const k of ids.attesters) io.out(`  attester ${k}`);
  for (const k of ids.logs) io.out(`  log ${k}`);
  io.out("To check against VERNOT's published keys, save https://api.vernot.dev/api/vernot/trust-keys and pass it with --trust.");
}

const many = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const auditWhy = (r: string) => (AUDIT_REASONS[r] ? `${AUDIT_REASONS[r]} [${r}]` : r);

function auditCounts(r: AuditVerdict["receipts"], io: Io): void {
  io.out(`${many(r.total, "receipt")} checked, ${r.anchored} with an outside timestamp`);
  if (r.undated) io.out(`${r.undated} in the log with no signed checkpoint from the first day, so the time on ${r.undated === 1 ? "it" : "them"} is only the service's word`);
  if (r.recorded_failures) io.out(`${many(r.recorded_failures, "receipt")} ${r.recorded_failures === 1 ? "records" : "record"} a message that failed a check when it was stamped`);
}
function auditLimits(from: "you" | "pack", ids: AuditVerdict["key_ids"], io: Io): void {
  io.out("Which receipts belong to the account is what VERNOT Cloud says. summary.pdf is a copy to read; this checked bundle.json, not the PDF.");
  if (from === "pack") keysUsed("pack", ids, io);
}

function auditReport(v: AuditVerdict, flags: Flags, io: Io): number {
  if (flags.json === true) { io.out(JSON.stringify(v, null, 2)); return v.ok ? 0 : 1; }
  for (const w of v.warnings) io.err(`warning: ${w}`);
  if (!v.ok) {
    io.out(`FAILED: ${auditWhy(v.reason!)}${v.name ? ` (${v.name})` : ""}`);
    for (const f of v.failures.slice(0, 20)) io.out(`  ${f.name}: ${f.reason}`);
    return 1;
  }
  io.out(`OK: audit pack for account ${v.company_id}, ${v.range!.from} to ${v.range!.to}`);
  auditCounts(v.receipts, io);
  if (!v.whole) io.out("This is one part. Check the folder that holds every part and the index to see that none is missing.");
  auditLimits(v.keys_from, v.key_ids, io);
  return 0;
}

function exportReport(v: ExportVerdict, flags: Flags, io: Io): number {
  if (flags.json === true) { io.out(JSON.stringify(v, null, 2)); return v.ok ? 0 : 1; }
  for (const w of v.warnings) io.err(`warning: ${w}`);
  for (const e of v.exports) io.out(`${e.ok ? "ok    " : "FAILED"} ${e.from} to ${e.to}: ${many(e.receipts, "receipt")} in ${many(e.parts, "file")}`);
  if (!v.ok) {
    io.out(`FAILED: ${auditWhy(v.reason!)} (${v.name})`);
    for (const f of v.failures.slice(0, 20)) io.out(`  ${f.name}: ${f.reason}${f.detail ? `, ${f.detail}` : ""}`);
    return 1;
  }
  io.out(`OK: ${many(v.exports.length, "export")} for account ${v.company_id}, every listed file is here and unchanged`);
  auditCounts(v.receipts, io);
  for (const g of v.gaps) io.out(`No export here covers ${g.from === g.to ? g.from : `${g.from} to ${g.to}`}`);
  auditLimits(v.keys_from, v.key_ids, io);
  return 0;
}
