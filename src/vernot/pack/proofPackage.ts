/**
 * Proof package (`vernot-proof-package/1`): one folder or zip to hand to the other side of a dispute,
 * or to a lawyer. It holds receipts, the signed messages they are for, the files a stamped record
 * lists, the keys and anchors to check them with, and a plain-English cover page.
 *
 * It is built where the messages are (your browser, the CLI, an agent), because VERNOT Cloud never
 * had them: a receipt holds a fingerprint of the signed message, not the message. A receipt whose
 * message is left out stays in the package as a fingerprint only, which is how you withhold content.
 *
 * Checking it (verifyProofPackage) trusts nothing the sender wrote. Receipts go through the same
 * offline check as `vernot verify dir`, a file counts only when a stamped record lists its SHA-256,
 * and every page meant for people is rebuilt from the checked contents and must match byte for byte.
 * The manifest alone proves nothing: anyone can rebuild it. The receipts are the evidence.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import {
  loadTrust, loadAnchors, isSignedRecord, verifyFolder, WireIndex, TrustError,
  type AnchorsFileJson, type Anchors, type ReceiptReport, type Trust, type TrustFileJson, type LoadTrustOptions,
} from "../receipts/offlineVerify";
import { checkAttestationShape, inspectWire, type Receipt } from "../receipts/attestation";
import type { AnchorRecord } from "../receipts/anchor";
import type { VernotJ } from "../core";
import { StaticKeyResolver, verifyVernot } from "../verifier";
import { buildPackManifest, verifyPackFiles, type PackFile, type PackManifest } from "./manifest";
import { COVER_VERSION, renderPages, type CoverAbout, type CoverItem } from "./proofCover";

export { COVER_VERSION } from "./proofCover";
export const PROOF_PACKAGE_FORMAT = "vernot-proof-package/1";
export const PROOF_CHECKER_URL = "https://vernot.dev/verify";
/** Most receipts in one package. */
export const PROOF_MAX_RECEIPTS = 5_000;

const te = new TextEncoder();
const hex = (b: Uint8Array) => bytesToHex(sha256(b));
const json = (v: unknown) => te.encode(JSON.stringify(v, null, 1) + "\n");

export class ProofPackageError extends Error {
  constructor(message: string, readonly failures: Array<{ name: string; reason: string }> = []) { super(message); }
}

export interface ProofPackageInput {
  /** Title and note are the sender's own words; the cover says so. */
  title: string;
  note?: string;
  /** Who made the package, in their own words. */
  preparedBy?: string;
  generatedAt: string;
  receipts: Receipt[];
  /** GET /api/vernot/trust-keys plus `signers`: what the receipts are checked against. */
  trust: TrustFileJson;
  anchors?: AnchorsFileJson | AnchorRecord[];
  /** Signed messages (wires) you kept. Each is matched to a receipt by its digest. */
  messages?: PackFile[];
  /** Files. Each must be listed, by SHA-256, in a stamped record among the messages. */
  files?: PackFile[];
  /** Receipt links by receipt name (see `receiptNames`) or log index. Links can expire; the package does not need them. */
  receiptLinks?: Record<string, string>;
  checkerUrl?: string;
}

export interface ProofPackage {
  files: PackFile[];
  manifest: PackManifest;
  manifest_sha256: string;
  receipts: number;
  with_message: number;
  fingerprint_only: string[];
  /** Email addresses that can be read in its messages and files. */
  emails: string[];
  /** Messages and files you passed that match nothing here. They are not in the package. */
  unused: string[];
  warnings: string[];
}

const RECORD_KEY = "vernot_record";
interface RecordItemJson { name: string; sha256: string; size: number }

/** The files a stamped record message lists, or [] for any other message. */
function recordItems(m: VernotJ | null): RecordItemJson[] {
  if (!m || m.type !== "agent_output" || (m.metadata?.[RECORD_KEY] as { v?: unknown } | undefined)?.v !== 1) return [];
  try {
    const items = (JSON.parse(m.content) as { items?: unknown }).items;
    return Array.isArray(items)
      ? items.filter((i): i is RecordItemJson => !!i && typeof i.name === "string" && typeof i.sha256 === "string" && Number.isSafeInteger(i.size))
      : [];
  } catch { return []; }
}

/** Oldest first, with no ties: two logs can stamp at the same instant. */
function inOrder(x: Receipt, y: Receipt): number {
  const a = x.attestation, b = y.attestation;
  const less = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);
  return less(a.attested_at, b.attested_at) || a.log_index - b.log_index || less(a.log_id, b.log_id);
}

/** File stem per receipt: the log index, with the log's id when the package covers more than one log. */
export function receiptNames(receipts: Receipt[]): string[] {
  const many = new Set(receipts.map((r) => r.attestation.log_id)).size > 1;
  return receipts.map((r) => (many ? `${r.attestation.log_index}-${r.attestation.log_id.slice(0, 8)}` : String(r.attestation.log_index)));
}

/** A file name safe in a zip and on every system; unique within `used`. */
function safeName(name: string, used: Set<string>): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(-100) || "file";
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${i}-${base}`;
  used.add(n.toLowerCase());
  return n;
}

interface Checked { reports: ReceiptReport[]; items: CoverItem[]; listed: Map<string, RecordItemJson> }

/** Checks receipts against wires and reads each message that checks out. */
async function check(
  named: Array<{ name: string; receipt: Receipt }>, wires: Map<string, Uint8Array>, files: PackFile[],
  trustJson: TrustFileJson, trust: Trust, anchors: Anchors, links: Record<string, string>,
): Promise<Checked> {
  const { results } = await verifyFolder(named.map((n) => ({ file: `${n.name}.receipt.json`, receipt: n.receipt })), new WireIndex(wires), trust, { anchors });
  // Only a record the registry signed can name an agent; a plain record is the sender's own claim.
  const signedIds = new Set((trustJson.signers ?? []).flatMap((s) => (isSignedRecord(s) ? [`${s.record.key_id}:${s.record.agent_id}`] : [])));
  const held = new Map(files.map((f) => [`${hex(f.data)}:${f.data.length}`, f.name]));
  const listed = new Map<string, RecordItemJson>();
  const resolver = new StaticKeyResolver([...trust.signers.values()]);
  const items: CoverItem[] = [];
  for (const [i, r] of results.entries()) {
    const wire = r.wire && r.status === "ok" ? wires.get(r.wire)! : null;
    let msg: VernotJ | null = null;
    if (wire) {
      try {
        const facts = inspectWire(wire);
        const v = await verifyVernot(wire, {
          mode: "archive", resolver, trustedTime: r.trusted_time, acceptBroadcast: true, allowLegacyNQ: true,
          ...(facts.recipientKeyId ? { recipientKeyIds: [facts.recipientKeyId] } : {}),
        });
        if (v.verified) msg = v.msg;
      } catch { /* encrypted, or a saved blind request: nothing readable */ }
    }
    const rec = recordItems(msg);
    for (const it of rec) listed.set(`${it.sha256}:${it.size}`, it);
    const signer = r.signer_key_id ?? "";
    const agentId = trust.signers.get(signer)?.agent_id;
    items.push({
      name: named[i].name,
      logIndex: r.log_index ?? -1,
      stampedAt: r.attested_at ?? "",
      loggedBy: r.trusted_time ?? "",
      anchoredAt: r.anchor?.ok ? r.anchor.anchored_at ?? null : null,
      signerKeyId: signer,
      agentId: agentId && signedIds.has(`${signer}:${agentId}`) ? agentId : null,
      fingerprint: r.message_sha256 ?? "",
      hasMessage: wire !== null,
      message: msg ? { id: msg.id, type: msg.type, timestamp: msg.timestamp, content: msg.content, metadata: msg.metadata ?? {} } : null,
      files: rec.map((it) => ({ name: it.name, sha256: it.sha256, size: it.size, included: held.get(`${it.sha256}:${it.size}`) ?? null })),
      checksFailed: r.all_checks_passed === false,
      link: links[named[i].name] ?? null,
    });
  }
  return { reports: results, items, listed };
}

const httpsUrl = (u: string, what: string): string => {
  let p: URL;
  try { p = new URL(u); } catch { throw new ProofPackageError(`${what} is not a link`); }
  if (p.protocol !== "https:") throw new ProofPackageError(`${what} must start with https://`);
  return p.href;
};
const text = (s: unknown, max: number, what: string): string => {
  if (typeof s !== "string" || s.length > max) throw new ProofPackageError(`${what} must be text of at most ${max} characters`);
  return s;
};

const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z$/;

/** Reads about.json; throws on anything the cover cannot safely show. */
function parseAbout(a: CoverAbout): CoverAbout {
  if (!a || typeof a !== "object") throw new ProofPackageError("about.json is unreadable");
  if (!a.title || !ISO_TIME.test(a.generated_at) || !Number.isFinite(Date.parse(a.generated_at))) throw new ProofPackageError("a title and a valid date are needed");
  if (typeof (a.receipt_links ?? {}) !== "object" || Array.isArray(a.receipt_links)) throw new ProofPackageError("receipt links are unreadable");
  const links: Record<string, string> = {};
  for (const [k, v] of Object.entries(a.receipt_links ?? {})) links[text(k, 40, "receipt name")] = httpsUrl(v, "receipt link");
  return {
    format: PROOF_PACKAGE_FORMAT, cover_version: a.cover_version, title: text(a.title, 200, "title"), note: text(a.note ?? "", 4_000, "note"),
    prepared_by: text(a.prepared_by ?? "", 200, "prepared by"), generated_at: text(a.generated_at, 40, "date"),
    checker_url: httpsUrl(a.checker_url, "checker link"), receipt_links: links,
  };
}

const EMAIL = /[\w.+-]{1,64}@[a-z\d-]{1,63}(?:\.[a-z\d-]{2,63})+/gi;
/** Email addresses whoever gets the package can read, in its messages and files, so the sender hears of them first. */
function emailsIn(items: CoverItem[], files: PackFile[]): string[] {
  const found = new Set<string>();
  const look = (v: unknown, depth = 0): void => {
    if (typeof v === "string") {
      // Words kept as JSON are read as JSON, so an escaped line break never joins an address.
      if (depth < 32 && /^\s*[[{]/.test(v)) { try { return look(JSON.parse(v), depth + 1); } catch { /* plain text */ } }
      for (const x of v.match(EMAIL) ?? []) found.add(x.toLowerCase());
    }
    else if (v && typeof v === "object" && depth < 32) for (const [k, x] of Object.entries(v)) { look(k, depth + 1); look(x, depth + 1); }
  };
  for (const { message: m } of items) if (m) { look(m.content); look(m.metadata); }
  for (const f of files) { try { look(new TextDecoder("utf-8", { fatal: true }).decode(f.data)); } catch { /* not text */ } }
  return [...found];
}

/** Builds the package. Throws when a receipt does not check out: a package that fails its own check helps nobody. */
export async function buildProofPackage(i: ProofPackageInput): Promise<ProofPackage> {
  if (!Array.isArray(i.receipts) || i.receipts.length === 0) throw new ProofPackageError("choose at least one receipt");
  if (i.receipts.length > PROOF_MAX_RECEIPTS) throw new ProofPackageError(`at most ${PROOF_MAX_RECEIPTS} receipts in one package`);
  if (!i.receipts.every((r) => checkAttestationShape(r?.attestation))) throw new ProofPackageError("a receipt is unreadable");
  const seen = new Set<string>();
  const receipts = i.receipts
    .filter((r) => { const k = `${r.attestation.log_id}:${r.attestation.log_index}`; return !seen.has(k) && !!seen.add(k); })
    .sort(inOrder);
  const names = receiptNames(receipts);
  const links: Record<string, string> = {};
  for (const [n, name] of names.entries()) {
    const u = i.receiptLinks?.[name] ?? i.receiptLinks?.[String(receipts[n].attestation.log_index)];
    if (u) links[name] = u;
  }
  const about = parseAbout({
    format: PROOF_PACKAGE_FORMAT, cover_version: COVER_VERSION, title: i.title, note: i.note ?? "", prepared_by: i.preparedBy ?? "",
    generated_at: i.generatedAt, checker_url: i.checkerUrl ?? PROOF_CHECKER_URL, receipt_links: links,
  });
  const trust = await loadTrust(i.trust);
  const anchors = loadAnchors(i.anchors ?? []);
  const named = receipts.map((receipt, n) => ({ name: names[n], receipt }));

  // Match by digest, then name each message after its receipt.
  const given = new Map((i.messages ?? []).map((m, n) => [`${n}:${m.name}`, m]));
  const index = new WireIndex(new Map([...given].map(([k, m]) => [k, m.data])));
  const wires = new Map<string, Uint8Array>();
  const usedMsgs = new Set<string>();
  for (const { name, receipt } of named) {
    const hit = index.find(receipt, trust);
    if (hit) { wires.set(`${name}.wire`, given.get(hit)!.data); usedMsgs.add(hit); }
  }
  // Two copies of one message count as used once either is.
  const kept = new Set([...wires.values()].map(hex));
  const unused = [...given].filter(([k, m]) => !usedMsgs.has(k) && !kept.has(hex(m.data))).map(([, m]) => m.name);

  const first = await check(named, wires, [], i.trust, trust, anchors, links);
  const failures = first.reports.flatMap((r, n) => (r.status.startsWith("ok") ? [] : [{ name: names[n], reason: r.code ?? r.status }]));
  if (failures.length) throw new ProofPackageError(`${failures.length} receipt${failures.length === 1 ? " does" : "s do"} not check out: ${failures.slice(0, 5).map((f) => `${f.name} (${f.reason})`).join(", ")}`, failures);

  const usedNames = new Set<string>();
  const files: PackFile[] = [];
  const inPack = new Set<string>();
  for (const f of i.files ?? []) {
    const k = `${hex(f.data)}:${f.data.length}`;
    if (!first.listed.has(k)) { unused.push(f.name); continue; }
    if (inPack.has(k)) continue;
    inPack.add(k);
    files.push({ name: `files/${safeName(f.name, usedNames)}`, data: f.data });
  }
  const { items } = await check(named, wires, files, i.trust, trust, anchors, links);
  const core: PackFile[] = [
    { name: "about.json", data: json(about) },
    { name: "trust.json", data: json(i.trust) },
    { name: "anchors.json", data: json({ anchors: anchors.records, proofs: anchors.proofs } satisfies AnchorsFileJson) },
    ...named.map((n) => ({ name: `receipts/${n.name}.receipt.json`, data: json(n.receipt) })),
    ...[...wires].map(([n, data]) => ({ name: `messages/${n}`, data })),
    ...files,
  ];
  const all = [...renderPages(about, items), ...core];
  const { manifest, manifest_sha256 } = buildPackManifest(all, { generatedAt: about.generated_at, profile: PROOF_PACKAGE_FORMAT });
  return {
    files: [...all, { name: "manifest.json", data: json(manifest) }], manifest, manifest_sha256, receipts: receipts.length, with_message: wires.size,
    fingerprint_only: items.filter((x) => !x.hasMessage).map((x) => x.name), emails: emailsIn(items, files), unused, warnings: trust.warnings,
  };
}

/** Each failure code in plain words. */
export const PACK_REASONS: Record<string, string> = {
  pack_manifest_invalid: "the file list is missing or unreadable", pack_manifest_changed: "the file list is not the one you were given the hash of",
  pack_file_changed: "a file was changed after the package was made", pack_file_missing: "a file is missing", pack_file_unlisted: "a file was added",
  pack_file_unexpected: "a file that no proof package has was added", pack_receipt_failed: "a receipt does not check out", pack_message_unmatched: "a message has no receipt",
  pack_file_not_stamped: "a file is not listed in any stamped record", pack_page_changed: "a page says something the receipts do not",
  pack_page_disagrees: "a page shows a name or time that your keys do not support", pack_cover_version_unknown: "the package was made by a different version, so its cover pages cannot be checked here (vernot verify-pack --ignore-cover checks only the receipts)",
  trust_refused: "your trust file was refused", trust_unreadable: "your trust file could not be read", pack_no_receipts: "it holds no receipts",
  pack_about_invalid: "its title page data is missing or unreadable", pack_trust_invalid: "its key file is missing or unreadable", pack_anchors_invalid: "its timestamp file is missing or unreadable",
  pack_receipt_invalid: "a receipt is unreadable", pack_receipt_misnamed: "a receipt has the wrong name",
};

export interface VerifyProofOptions {
  /** Your own trust.json (GET /api/vernot/trust-keys). Without it the keys inside the package are used, and the verdict says so. */
  trust?: TrustFileJson;
  trustOptions?: LoadTrustOptions;
  /** The manifest hash you were given another way, if any. */
  expectedManifestSha256?: string;
  /** Accept a cover this version cannot rebuild. The receipts are still checked; the pages are not. */
  ignoreCover?: boolean;
}

export interface ProofVerdict {
  ok: boolean;
  /** Why it failed, as a code. `name` is the file or receipt it is about. */
  reason?: string;
  name?: string;
  failures: Array<{ name: string; reason: string }>;
  manifest_sha256?: string;
  /** Whose keys the receipts were checked with. "package" means the sender's copy: compare `key_ids` with the published keys. */
  keys_from: "you" | "package";
  key_ids: { attesters: string[]; logs: string[] };
  /** False when `ignoreCover` let an unknown cover through. */
  pages_checked: boolean;
  receipts: { total: number; with_message: number; fingerprint_only: number; anchored: number };
  /** Files whose SHA-256 a stamped record lists. */
  files_matched: number;
  title?: string;
  results: ReceiptReport[];
  warnings: string[];
}

const RECEIPT_FILE = /^receipts\/([0-9]+(?:-[0-9a-f]{8})?)\.receipt\.json$/;

/** Checks a package offline. Pass every file in it; the names decide what each one is. */
export async function verifyProofPackage(pack: PackFile[], o: VerifyProofOptions = {}): Promise<ProofVerdict> {
  const v: ProofVerdict = {
    ok: false, failures: [], keys_from: o.trust ? "you" : "package", key_ids: { attesters: [], logs: [] }, pages_checked: false,
    receipts: { total: 0, with_message: 0, fingerprint_only: 0, anchored: 0 }, files_matched: 0, results: [], warnings: [],
  };
  const no = (reason: string, name?: string): ProofVerdict => ({ ...v, reason, ...(name ? { name } : {}), failures: v.failures.length ? v.failures : [{ name: name ?? "package", reason }] });
  const read = <T,>(name: string): T | null => {
    const f = pack.find((x) => x.name === name);
    if (!f) return null;
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(f.data)) as T; } catch { return null; }
  };

  const manifest = read<PackManifest>("manifest.json");
  if (!manifest || manifest.profile !== PROOF_PACKAGE_FORMAT) return no("pack_manifest_invalid", "manifest.json");
  const listed = verifyPackFiles(pack.filter((f) => f.name !== "manifest.json"), manifest, o.expectedManifestSha256);
  if (!listed.ok) return no(listed.reason, listed.name);
  v.manifest_sha256 = listed.manifest_sha256;

  let about: CoverAbout;
  try {
    const given = read<CoverAbout>("about.json")!;
    about = parseAbout(given);
    // The builder writes links in their normal form; any other form could read as one address and open another.
    if (about.checker_url !== given.checker_url || Object.entries(about.receipt_links).some(([k, u]) => given.receipt_links[k] !== u)) throw new ProofPackageError("a link is not in its normal form");
  } catch { return no("pack_about_invalid", "about.json"); }
  if (about.generated_at !== manifest.generated_at) return no("pack_about_invalid", "about.json");
  v.title = about.title;
  const packTrust = read<TrustFileJson>("trust.json");
  const anchorsJson = read<AnchorsFileJson>("anchors.json");
  if (!packTrust) return no("pack_trust_invalid", "trust.json");
  if (!anchorsJson || !Array.isArray(anchorsJson.anchors)) return no("pack_anchors_invalid", "anchors.json");
  const anchors = loadAnchors(anchorsJson);

  const named: Array<{ name: string; receipt: Receipt }> = [];
  for (const f of pack) {
    const m = RECEIPT_FILE.exec(f.name);
    if (!m) { if (f.name.startsWith("receipts/")) return no("pack_receipt_invalid", f.name); continue; }
    const receipt = read<Receipt>(f.name);
    if (!receipt || !checkAttestationShape(receipt.attestation)) return no("pack_receipt_invalid", f.name);
    named.push({ name: m[1], receipt });
  }
  if (named.length === 0) return no("pack_no_receipts");
  // The order and names the builder gives, so the rebuilt pages match, and a renamed receipt is refused.
  named.sort((a, b) => inOrder(a.receipt, b.receipt));
  const want = receiptNames(named.map((n) => n.receipt));
  const misnamed = named.findIndex((n, k) => n.name !== want[k]);
  if (misnamed >= 0) return no("pack_receipt_misnamed", `receipts/${named[misnamed].name}.receipt.json`);

  const wires = new Map(pack.filter((f) => f.name.startsWith("messages/")).map((f) => [f.name.slice("messages/".length), f.data]));
  const files = pack.filter((f) => f.name.startsWith("files/"));

  let own: Trust | null = null, inside: Trust | null = null;
  let trustJson: TrustFileJson = packTrust;
  try {
    if (o.trust) {
      // The package's signer records count only when your registry key signed them, and yours come last so they win:
      // an old record in the package must not hide a revocation you know about.
      trustJson = { ...o.trust, signers: Array.isArray(packTrust.signers) && Array.isArray(o.trust.signers ?? []) ? [...packTrust.signers.filter(isSignedRecord), ...(o.trust.signers ?? [])] : o.trust.signers };
      own = await loadTrust(trustJson, o.trustOptions);
    }
  } catch (e) { v.warnings.push((e as Error).message); return no(e instanceof TrustError ? "trust_refused" : "trust_unreadable"); }
  try { inside = await loadTrust(packTrust, o.trust ? {} : o.trustOptions); } catch (e) { v.warnings.push((e as Error).message); return no("pack_trust_invalid", "trust.json"); }
  const trust = own ?? inside;
  v.warnings.push(...trust.warnings);
  v.key_ids = { attesters: trust.attesters.map((a) => a.key_id), logs: trust.logs.map((l) => hex(l.publicKey)) };
  if (!own) v.warnings.push("The keys used here came from the package itself. Compare them with the published keys before you rely on this result.");

  if (!trust.feedCheckedAt) v.warnings.push("No revocation list was given, so a key revoked after its record was saved would not show here.");

  const c = await check(named, wires, files, trustJson, trust, anchors, about.receipt_links);
  v.results = c.reports;
  v.receipts = {
    total: named.length, with_message: c.reports.filter((r) => r.status === "ok").length,
    fingerprint_only: c.reports.filter((r) => r.status === "ok, wire missing").length, anchored: c.reports.filter((r) => r.anchor?.ok).length,
  };
  v.failures = c.reports.flatMap((r, k) => (r.status.startsWith("ok") ? [] : [{ name: `receipts/${named[k].name}.receipt.json`, reason: r.code ?? r.status }]));
  if (v.failures.length) return no("pack_receipt_failed", v.failures[0].name);
  const matched = new Set(c.reports.map((r) => r.wire));
  for (const n of wires.keys()) if (!matched.has(n)) return no("pack_message_unmatched", `messages/${n}`);
  for (const f of files) {
    if (!c.listed.has(`${hex(f.data)}:${f.data.length}`)) return no("pack_file_not_stamped", f.name);
    v.files_matched++;
  }

  // The pages people read are rebuilt from what was just checked. Anything else in the package is refused.
  const isCore = (n: string) => /^(about|trust|anchors|manifest)\.json$/.test(n) || /^(receipts|messages|files)\//.test(n);
  const pages = pack.filter((f) => !isCore(f.name));
  if (about.cover_version !== COVER_VERSION) {
    if (!o.ignoreCover) return no("pack_cover_version_unknown", "COVER.html");
    v.warnings.push("This version cannot rebuild the package's cover pages, so do not rely on what they say. The receipts were checked.");
    return { ...v, ok: true };
  }
  // Rebuilt with the package's own keys, as the sender's tool did; the verdict above used yours.
  const view = own ? await check(named, wires, files, packTrust, inside, anchors, about.receipt_links) : c;
  // A name or an anchor time the pages show must hold under your keys too, not only under the sender's.
  for (const [k, x] of view.items.entries()) {
    if ((x.agentId && x.agentId !== c.items[k].agentId) || (x.anchoredAt && x.anchoredAt !== c.items[k].anchoredAt)) return no("pack_page_disagrees", `receipts/${x.name}.receipt.json`);
  }
  const rebuilt = new Map(renderPages(about, view.items).map((p) => [p.name, hex(p.data)]));
  for (const p of pages) {
    const h = rebuilt.get(p.name);
    if (h === undefined) return no("pack_file_unexpected", p.name);
    if (h !== hex(p.data)) return no("pack_page_changed", p.name);
    rebuilt.delete(p.name);
  }
  for (const n of rebuilt.keys()) return no("pack_file_missing", n);
  return { ...v, ok: true, pages_checked: true };
}

/**
 * Tidies what unzipping or copying adds: system files (.DS_Store, __MACOSX) and one folder around
 * everything. Nothing else is dropped, so an extra file still fails the check.
 */
export function packContents(files: PackFile[]): PackFile[] {
  const kept = files.map((f) => ({ ...f, name: f.name.replace(/\\/g, "/") }))
    .filter((f) => !/(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/.test(f.name));
  const top = kept[0]?.name.split("/")[0];
  return kept.length > 0 && !kept.some((f) => f.name === "manifest.json") && kept.every((f) => f.name.startsWith(`${top}/`))
    ? kept.map((f) => ({ ...f, name: f.name.slice(top!.length + 1) })) : kept;
}
