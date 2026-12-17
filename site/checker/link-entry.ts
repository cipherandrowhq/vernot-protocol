// Bundle entry for assets/receipt-link.js (r/index.html): opens a receipt link, checks the sender's
// record and the recipient's own copy in the browser, and sends an acknowledgement.
// Only the link id, the signing key id and the sender's domain reach VERNOT Cloud; the key after # never does.
import {
  parseLinkFragment, readReceiptLink, acknowledgeReceiptLink, cleanName, RECEIPT_LINK_NAME_MAX, type ReceiptLinkPayload, type ReadAck,
  newLinkKey, sealLinkPayload, ackSecret, ackSecretHash, linkPayloadProblem, receiptLinkUrl,
  RECEIPT_LINK_VERSION, RECEIPT_LINK_NOTE_MAX, RECEIPT_LINK_MAX_CT, RECEIPT_LINK_DEFAULT_DAYS, RECEIPT_LINK_MAX_DAYS,
} from "vernot/receipts/link";
import { verifyRecord, stampRecord, type RecordReport, type RecordBundle } from "vernot/record";
import { createIdentity } from "vernot/sdk";
import type { KeyResolver } from "vernot/verifier";
import type { CheckOptions } from "./core";

export { parseLinkFragment, cleanName, RECEIPT_LINK_NAME_MAX };
export { registryKeys, liveReceiptTrust } from "./core";

export interface OwnerResult { verified: boolean; domain?: string; reason?: string }

export interface OpenedLink {
  payload: ReceiptLinkPayload;
  created_at: string; expires_at: string;
  acks: ReadAck[];
  /** The signature (and receipt, when the page trusts a log) checked, no files yet. */
  report: RecordReport;
  agentId?: string;
  owner: OwnerResult | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetches and decrypts a link. A new link can take up to about a minute to reach a far Cloudflare
 * location, so a 404 is retried for `waitMs` (default 70 s) before it counts as missing.
 */
export async function openLink(apiUrl: string, id: string, key: string, o: { waitMs?: number; onWait?: () => void } = {}): Promise<Awaited<ReturnType<typeof readReceiptLink>>> {
  const until = Date.now() + (o.waitMs ?? 70_000);
  for (let delay = 3000; ; delay = Math.min(delay * 2, 15_000)) {
    try {
      return await readReceiptLink({ apiUrl, id, key });
    } catch (e) {
      if ((e as { status?: number }).status !== 404 || Date.now() + delay > until) throw e;
      o.onWait?.();
      await sleep(delay);
    }
  }
}

/** Asks Cloud whether `domain` lists the signing key (GET /v1/owner-check). Fails closed. */
export async function ownerCheck(apiUrl: string, domain: string, keyId: string, agentId?: string): Promise<OwnerResult> {
  const q = new URLSearchParams({ domain, key_id: keyId, ...(agentId ? { agent_id: agentId } : {}) });
  try {
    const r = await fetch(`${apiUrl.replace(/\/$/, "")}/v1/owner-check?${q}`, { headers: { accept: "application/json" } });
    if (!r.ok) return { verified: false, domain, reason: "check_unavailable" };
    const j = await r.json() as { owner_verified?: boolean; owner_domain?: string; reason?: string };
    return j.owner_verified === true && j.owner_domain === domain ? { verified: true, domain } : { verified: false, domain, reason: j.reason ?? "not_listed" };
  } catch {
    return { verified: false, domain, reason: "check_unavailable" };
  }
}

/** Opens the link, checks the bundle's signature (and receipt) and the sender's domain. */
export async function openAndCheck(apiUrl: string, id: string, key: string, keys: KeyResolver, receiptTrust?: CheckOptions["receiptTrust"], onWait?: () => void): Promise<OpenedLink> {
  const l = await openLink(apiUrl, id, key, { onWait });
  const receipts = receiptTrust ? { resolver: receiptTrust.attester, logs: [{ publicKey: receiptTrust.logPk, origin: receiptTrust.origin }] } : undefined;
  const report = await verifyRecord(l.payload.bundle, {}, keys, { allowMissing: true, ...(receipts ? { receipts } : {}) });
  let agentId: string | undefined;
  if (report.signer) { try { agentId = (await keys.resolve(report.signer))?.agent_id; } catch { agentId = undefined; } }
  const owner = l.payload.owner_domain && report.signer ? await ownerCheck(apiUrl, l.payload.owner_domain, report.signer, agentId) : null;
  return { payload: l.payload, created_at: l.created_at, expires_at: l.expires_at, acks: l.acks, report, agentId, owner };
}

async function sha256Hex(b: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");
}

export interface CopyResult { file: string; size: number; match: string | null }

/**
 * Hashes files the recipient drops, on their device, and matches each to the record by hash and size,
 * whatever the file is called locally. A match means something only when the record's signature checked
 * (OpenedLink.report.problems is empty), because that is what makes the listed hashes the sender's.
 */
export async function checkCopies(payload: ReceiptLinkPayload, files: File[]): Promise<CopyResult[]> {
  const out: CopyResult[] = [];
  for (const f of files) {
    const sha = await sha256Hex(await f.arrayBuffer());
    const item = payload.bundle.manifest.items.find((i) => i.sha256 === sha && i.size === f.size);
    out.push({ file: f.name, size: f.size, match: item ? item.name : null });
  }
  return out;
}

export async function acknowledge(apiUrl: string, id: string, key: string, name: string) {
  return acknowledgeReceiptLink({ apiUrl, id, key, ...(cleanName(name) ? { name } : {}) });
}

// ── Sender side, for the dashboard's Partners page ──────────────────────────
// The dashboard encrypts here, in the browser, exactly as the SDK does: Cloud gets ciphertext and the
// SHA-256 of the acknowledgement secret, and the key stays in the link after #.

/** Why a parsed file is not a record bundle, or null when it is one. */
export function bundleProblem(b: unknown): string | null {
  const x = b as Partial<RecordBundle> | null;
  if (!x || typeof x !== "object" || Array.isArray(x)) return "This file is not a VERNOT record.";
  if (x.vernot_record === undefined || !x.envelope || !x.manifest || !Array.isArray(x.manifest.items)) return "This file is not a VERNOT record. Make one with vernot stamp or the SDK's stampRecord.";
  return linkPayloadProblem({ v: RECEIPT_LINK_VERSION, bundle: x });
}

export interface SealedLink { key: string; ct: string; ack_hash: string }
/** Encrypts a record for a new link. Post { ct, ack_hash } to Cloud; keep the key. */
export async function sealForLink(bundle: RecordBundle, o: { ownerDomain?: string; note?: string } = {}): Promise<SealedLink> {
  const key = newLinkKey();
  const payload: ReceiptLinkPayload = {
    v: RECEIPT_LINK_VERSION, bundle,
    ...(o.ownerDomain ? { owner_domain: o.ownerDomain.trim().toLowerCase().replace(/\.$/, "") } : {}),
    ...(o.note ? { note: o.note.slice(0, RECEIPT_LINK_NOTE_MAX) } : {}),
  };
  const problem = linkPayloadProblem(payload);
  if (problem) throw new TypeError(problem);
  const ct = await sealLinkPayload(payload, key);
  if (ct.length > RECEIPT_LINK_MAX_CT) throw new TypeError("This record is too large for a link.");
  return { key, ct, ack_hash: await ackSecretHash(await ackSecret(key)) };
}

/** Reads acknowledgement names for a link the sender made (they kept the key). */
export async function senderView(apiUrl: string, id: string, key: string): Promise<{ acks: ReadAck[]; note?: string; subject?: string }> {
  const l = await readReceiptLink({ apiUrl, id, key });
  return { acks: l.acks, note: l.payload.note, subject: l.payload.bundle.manifest.subject };
}

/**
 * A signed sample record (one small text file), made with a throwaway key, so a new account can try the
 * whole partner flow before it stamps anything. It is signed, not stamped, and says so on the link page.
 */
export async function sampleBundle(company: string): Promise<RecordBundle> {
  const identity = await createIdentity();
  const text = `Sample record from ${company || "your team"}.\nInvoice 1001: 12 pallets, net 30.\nMade in the VERNOT Cloud dashboard to try receipt links.\n`;
  const { bundle } = await stampRecord({ v: { identity, peers: [] }, items: [{ name: "sample-invoice-1001.txt", kind: "file", bytes: text }], scope: "everything", subject: "Sample record" });
  if (!bundle) throw new Error("Could not make the sample record.");
  return bundle;
}

export { receiptLinkUrl, RECEIPT_LINK_DEFAULT_DAYS, RECEIPT_LINK_MAX_DAYS };
