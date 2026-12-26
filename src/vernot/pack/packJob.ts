/**
 * The steps around buildProofPackage that the dashboard, `vernot pack` and the MCP server share:
 * asking VERNOT Cloud for the receipts, keys and timestamps, and sorting out what the person's own
 * files are. Messages and files are only read here. Nothing in this file sends them anywhere.
 */
import { fromEnvelope } from "../mcpEnvelope";
import type { Receipt } from "../receipts/attestation";
import type { AnchorsFileJson, TrustFileJson } from "../receipts/offlineVerify";
import type { PackFile } from "./manifest";
import { buildProofPackage, PROOF_MAX_RECEIPTS, ProofPackageError, type ProofPackage } from "./proofPackage";

/** One answer from POST /api/vernot/account/proof-inputs. */
export interface PackPart {
  receipts: Receipt[]; trust: TrustFileJson; anchors: AnchorsFileJson;
  /** Asked for, but not this account's or not there. */
  not_found: string[];
  /** Left out: no checkpoint from the receipt's first day is on file, so its time cannot be shown. */
  undated: string[];
  /** Left out: some receipts are older than the Free plan opens. */
  closed?: true;
  next_before?: number | null;
}
/** Receipt numbers ("17", or "s2/8" on a second log), or a range of UTC dates (YYYY-MM-DD, both included). */
export type PackSelection = { receipts: string[] } | { from: string; to: string };

/** The signed messages in a file: a record bundle, an envelope, a list of either, or one per line. Null when it holds none. */
export function messagesIn(data: Uint8Array): Uint8Array[] | null {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data).trim(); } catch { return null; }
  if (!/^[[{]/.test(text)) return null;
  let values: unknown[];
  try { const j = JSON.parse(text) as unknown; values = Array.isArray(j) ? j : [j]; } catch {
    try { values = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as unknown); } catch { return null; }
  }
  const out: Uint8Array[] = [];
  for (const v of values) {
    const o = v as { envelope?: unknown; vernot?: unknown } | null;
    const env = o?.envelope ?? (o?.vernot === 1 ? o : null);
    if (!env) continue;
    try { out.push(fromEnvelope(env)); } catch { /* not a VERNOT envelope */ }
  }
  return out.length ? out : null;
}

/** A date range arrives in pages; keys, signers and timestamps repeat between them. */
export function mergeParts(parts: PackPart[]): PackPart {
  if (!parts.length) throw new ProofPackageError("choose at least one receipt");
  const byKey = <T,>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
  return {
    receipts: parts.flatMap((p) => p.receipts),
    trust: { ...parts[0].trust, signers: byKey(parts.flatMap((p) => p.trust.signers ?? []), (s) => JSON.stringify(s)) },
    anchors: { anchors: byKey(parts.flatMap((p) => p.anchors.anchors ?? []), (a) => String(a.id)) },
    not_found: parts.flatMap((p) => p.not_found), undated: parts.flatMap((p) => p.undated),
    ...(parts.some((p) => p.closed) ? { closed: true as const } : {}),
  };
}

export interface PackJob { title: string; note?: string; preparedBy?: string; generatedAt: string; parts: PackPart[]; files: PackFile[] }

/** Builds the package from Cloud's answer and files of any kind. `unused` lists the files that matched nothing. */
export async function buildFromParts(j: PackJob): Promise<ProofPackage & { not_found: string[]; undated: string[]; closed?: true }> {
  const all = mergeParts(j.parts);
  if (!all.receipts.length) throw new ProofPackageError(all.undated.length ? "those receipts have no outside timestamp from their first day, so their time cannot be shown" : all.closed ? "those receipts are older than the Free plan opens. Pay as you go opens them again" : "no receipts of yours match");
  const messages: PackFile[] = [], files: PackFile[] = [];
  // Each input has its own name while matching, so two files called invoice.pdf stay apart.
  const names = new Map<string, string>();
  j.files.forEach((f, n) => {
    const id = `${n}/${f.name}`;
    names.set(id, f.name);
    (messagesIn(f.data) ?? [f.data]).forEach((data, k) => messages.push({ name: `${id}#${k}`, data }));
    files.push({ name: id, data: f.data });
  });
  const p = await buildProofPackage({ title: j.title, note: j.note, preparedBy: j.preparedBy, generatedAt: j.generatedAt, receipts: all.receipts, trust: all.trust, anchors: all.anchors, messages, files });
  const missed = new Set(p.unused), used = new Set<string>();
  for (const m of messages) if (!missed.has(m.name)) used.add(m.name.slice(0, m.name.lastIndexOf("#")));
  for (const f of files) if (!missed.has(f.name)) used.add(f.name);
  return { ...p, unused: [...names].filter(([id]) => !used.has(id)).map(([, n]) => n), not_found: all.not_found, undated: all.undated, ...(all.closed ? { closed: true as const } : {}) };
}

/** Everything Cloud holds for the chosen receipts, page by page. */
export async function fetchPackParts(o: { apiUrl: string; apiKey: string; selection: PackSelection; fetch?: typeof fetch }): Promise<PackPart[]> {
  const parts: PackPart[] = [];
  let before: number | undefined, got = 0;
  for (;;) {
    const res = await (o.fetch ?? fetch)(`${o.apiUrl.replace(/\/+$/, "")}/api/vernot/account/proof-inputs`, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-API-Key": o.apiKey },
      body: JSON.stringify({ ...o.selection, ...(before === undefined ? {} : { before }) }), redirect: "error",
    });
    const j = (await res.json().catch(() => ({}))) as Partial<PackPart> & { message?: string };
    if (!res.ok || !Array.isArray(j.receipts) || !j.trust || !j.anchors) {
      throw new ProofPackageError(res.status === 401 || res.status === 403 ? "VERNOT Cloud did not accept the API key" : res.status === 404 ? "this server does not collect receipts for proof packages yet: give vernot pack the receipts you hold instead" : j.message ?? `VERNOT Cloud answered ${res.status}`);
    }
    parts.push({ ...(j as PackPart), not_found: j.not_found ?? [], undated: j.undated ?? [] });
    got += j.receipts.length;
    if (got > PROOF_MAX_RECEIPTS) throw new ProofPackageError(`that is more than ${PROOF_MAX_RECEIPTS} receipts: pick fewer days and make more than one package`);
    if (typeof j.next_before !== "number" || j.next_before === before) return parts;
    before = j.next_before;
  }
}
