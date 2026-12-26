// SPDX-License-Identifier: Apache-2.0
/**
 * Proof packages for agents: one zip a person can hand to the other side of a dispute, or to a lawyer.
 * VERNOT Cloud sends the account's receipts, keys and outside timestamps. The signed messages and files are
 * read here and never sent. The API key is read as in cloud.ts and never taken as an argument or returned.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { apiKey, apiUrl, NO_KEY, type CloudDeps } from "./cloud.js";
// Namespace imports: the reference code is loaded as CommonJS by tsx.
import * as jobNs from "../../../src/vernot/pack/packJob";
import * as packNs from "../../../src/vernot/pack/proofPackage";
import * as auditNs from "../../../src/vernot/pack/auditCheck";
import * as zipNs from "../../../src/vernot/pack/zipStore";
import type { PackFile } from "../../../src/vernot/pack/manifest";
import type { TrustFileJson } from "../../../src/vernot/receipts/offlineVerify";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const job = cjs(jobNs), pack = cjs(packNs), zip = cjs(zipNs), audit = cjs(auditNs);

export type PackResult = { ok: boolean; body: Record<string, unknown> };
const MAX_BYTES = 250_000_000;

/** The files at each path; a folder means every file in it, at any depth. Links are skipped: a package holds what it shows. */
function readAll(paths: string[], cwd: string): PackFile[] {
  const found: string[] = [];
  const go = (p: string) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      if (e.isDirectory()) go(join(p, e.name)); else if (e.isFile()) found.push(join(p, e.name));
    }
  };
  for (const p of paths.map((x) => resolve(cwd, x))) statSync(p).isDirectory() ? go(p) : found.push(p);
  if (found.reduce((a, p) => a + statSync(p).size, 0) > MAX_BYTES) throw new Error("those files are over 250 MB: give only the ones the receipts are for");
  return found.map((p) => ({ name: basename(p), data: new Uint8Array(readFileSync(p)) }));
}

export interface MakeInput { title: string; out: string; receipts?: string[]; from?: string; to?: string; paths?: string[]; note?: string; prepared_by?: string }

export async function makePackage(i: MakeInput, d: CloudDeps = {}): Promise<PackResult> {
  const env = d.env ?? process.env, cwd = d.cwd ?? process.cwd(), key = apiKey(env, cwd);
  if (!key) return { ok: false, body: { error: "no_api_key", message: NO_KEY } };
  try {
    const dates = i.from !== undefined || i.to !== undefined;
    if (dates === Boolean(i.receipts?.length) || (dates && !(i.from && i.to))) throw new Error("give receipts, or both from and to");
    const out = resolve(cwd, i.out);
    if (!out.toLowerCase().endsWith(".zip")) throw new Error("out must end in .zip");
    const files = readAll(i.paths ?? [], cwd);
    const parts = await job.fetchPackParts({ apiUrl: apiUrl(env), apiKey: key, selection: dates ? { from: i.from!, to: i.to! } : { receipts: i.receipts! }, ...(d.fetch ? { fetch: d.fetch } : {}) });
    const p = await job.buildFromParts({ title: i.title, note: i.note, preparedBy: i.prepared_by, generatedAt: new Date().toISOString(), parts, files });
    writeFileSync(out, zip.zipStore(p.files, new Date(p.manifest.generated_at)), { flag: "wx" });
    return { ok: true, body: {
      path: out, receipts: p.receipts, with_message: p.with_message, fingerprint_only: p.fingerprint_only.length, files: p.files.filter((f) => f.name.startsWith("files/")).map((f) => f.name.slice(6)),
      manifest_sha256: p.manifest_sha256, left_out: { files: p.unused, not_your_receipts: p.not_found, no_early_timestamp: p.undated, ...(p.closed ? { older_than_free_plan_opens: true } : {}) },
      next: "Ask the person to read COVER.html inside before it is sent: it shows the text of every message that was included. Do not send it for them unless they say so.",
    } };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ok: false, body: { error: code === "EEXIST" ? "out_exists" : "failed", message: code === "EEXIST" ? `${i.out} already exists: give another out` : (e as Error).message.split(key).join("[key]") } };
  }
}

const AUDIT_NOTE = "This shows each receipt is real, unchanged and in the log, and that no listed file is missing. Which receipts belong to the account is what VERNOT Cloud says. summary.pdf is a copy to read and was not checked.";

/** Checks a proof package, an audit pack or a folder of scheduled exports with VERNOT Cloud's published keys, or with the package's own when offline. */
export async function checkPackage(i: { path: string; offline?: boolean; manifest_sha256?: string }, d: CloudDeps = {}): Promise<PackResult> {
  try {
    const env = d.env ?? process.env, p = resolve(d.cwd ?? process.cwd(), i.path);
    const open = async (z: Uint8Array) => pack.packContents(await zip.unzip(z));
    const folder = statSync(p).isDirectory() ? readdirSync(p, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : null;
    if (folder && audit.auditKind(folder.map((name) => ({ name }))) !== "export") throw new Error("that folder holds no scheduled audit exports; give a zip");
    const files = folder ? [] : await open(new Uint8Array(readFileSync(p)));
    let trust: TrustFileJson | undefined;
    if (!i.offline) {
      const res = await (d.fetch ?? fetch)(`${apiUrl(env)}/api/vernot/trust-keys`, { headers: { Accept: "application/json" }, redirect: "error" });
      if (!res.ok) throw new Error(`could not get the published keys (${res.status}); pass offline: true to check with the package's own keys`);
      trust = (await res.json()) as TrustFileJson;
    }
    if (folder || audit.auditKind(files) === "pack") {
      const v = folder ? await audit.verifyAuditExports(folder, async (n) => new Uint8Array(readFileSync(join(p, n))), open, { trust }) : await audit.verifyAuditPack(files, { trust });
      return { ok: v.ok, body: { ...v, failures: v.failures.slice(0, 20), ...(v.reason ? { why: audit.AUDIT_REASONS[v.reason] ?? v.reason } : {}), keys_from: v.keys_from === "you" ? "published" : "package", note: AUDIT_NOTE } };
    }
    const v = await pack.verifyProofPackage(files, { trust, expectedManifestSha256: i.manifest_sha256?.toLowerCase() });
    return { ok: v.ok, body: {
      ok: v.ok, ...(v.reason ? { reason: v.reason, about: v.name, failures: v.failures.slice(0, 20) } : {}),
      keys_from: v.keys_from === "you" ? "published" : "package", receipts: v.receipts, files_matched: v.files_matched, pages_checked: v.pages_checked,
      manifest_sha256: v.manifest_sha256, warnings: v.warnings,
      ...(v.title !== undefined ? { title_written_by_sender: v.title } : {}),
      note: "This shows which keys signed the messages, by when, and that nothing changed. It does not show that what they say is true.",
    } };
  } catch (e) { return { ok: false, body: { ok: false, error: "failed", message: (e as Error).message } }; }
}
