// Bundle entry for assets/pack-check.js: a worker that checks a proof package or audit pack zip for verify.html.
// The zip is read in this browser and never uploaded.
import { packContents, verifyProofPackage, PACK_REASONS } from "vernot/pack/proofPackage";
import { auditKind, verifyAuditPack, AUDIT_REASONS } from "vernot/pack/auditCheck";
import { unzip } from "vernot/pack/zipStore";
import type { TrustFileJson } from "vernot/receipts/offlineVerify";

const plain = (list: Array<{ name: string; reason: string }>, words: Record<string, string>) =>
  list.slice(0, 20).map(({ name, reason }) => ({ name, reason: words[reason] ? `${words[reason][0].toUpperCase()}${words[reason].slice(1)}.` : reason.replace(/_/g, " ") }));

export async function checkPack(data: Uint8Array, trust?: TrustFileJson) {
  let files;
  try { files = packContents(await unzip(data)); } catch { return { readable: false as const }; }
  if (!files.some((f) => f.name === "manifest.json")) return { readable: false as const };
  if (auditKind(files) === "pack") {
    const a = await verifyAuditPack(files, { trust });
    return {
      readable: true as const, audit: true as const, ok: a.ok, why: a.reason ? AUDIT_REASONS[a.reason] ?? a.reason : null, about: a.name ?? null, published: a.keys_from === "you",
      receipts: a.receipts, range: a.range ?? null, company_id: a.company_id ?? null, whole: a.whole, key_ids: a.key_ids, failures: plain(a.failures, AUDIT_REASONS),
    };
  }
  const v = await verifyProofPackage(files, { trust });
  const cover = v.ok && v.pages_checked ? new TextDecoder().decode(files.find((f) => f.name === "COVER.html")!.data) : null;
  return {
    readable: true as const, ok: v.ok, why: v.reason ? PACK_REASONS[v.reason] ?? v.reason : null, about: v.name ?? null, title: v.title ?? null,
    published: v.keys_from === "you", receipts: v.receipts, files_matched: v.files_matched, manifest_sha256: v.manifest_sha256 ?? null, key_ids: v.key_ids, failures: plain(v.failures, PACK_REASONS), cover,
  };
}

if (typeof document === "undefined" && typeof self !== "undefined") {
  self.onmessage = async (e: MessageEvent<{ file: Blob; trust?: TrustFileJson }>) => {
    try { self.postMessage({ ok: true, result: await checkPack(new Uint8Array(await e.data.file.arrayBuffer()), e.data.trust) }); }
    catch (err) { self.postMessage({ ok: false, message: (err as Error).message }); }
  };
}
