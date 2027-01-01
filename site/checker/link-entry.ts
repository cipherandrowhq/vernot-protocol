// Bundle entry for assets/receipt-link.js (r/index.html): opens a receipt link, checks the sender's
// record and the recipient's own copy in the browser, and sends an acknowledgement.
// Only the link id, the signing key id and the sender's domain reach VERNOT Cloud; the key after # never does.
import {
  parseLinkFragment, readReceiptLink, acknowledgeReceiptLink, cleanName, RECEIPT_LINK_NAME_MAX, type ReceiptLinkPayload, type ReadAck,
  newLinkKey, sealLinkPayload, openAckName, ackSecret, ackSecretHash, linkPayloadProblem, receiptLinkUrl,
  RECEIPT_LINK_VERSION, RECEIPT_LINK_NOTE_MAX, RECEIPT_LINK_MAX_CT, RECEIPT_LINK_DEFAULT_DAYS, RECEIPT_LINK_MAX_DAYS,
} from "vernot/receipts/link";
import { verifyRecord, stampRecord, type RecordReport, type RecordBundle } from "vernot/record";
import { createIdentity } from "vernot/sdk";
import { proveRegistration } from "vernot/registrationProof";
import { blindStampRequest } from "vernot/receipts/blind";
import { b64url, fromEnvelope } from "vernot/mcpEnvelope";
import { logIdOf } from "vernot/receipts/checkpoint";
import type { Receipt } from "vernot/receipts/attestation";
import type { KeyRecord, KeyResolver } from "vernot/verifier";
import { ClockError, atReport, liveReceiptTrust, loggedBeforeReport, trustedLogs, type CheckOptions } from "./core";

export { parseLinkFragment, cleanName, RECEIPT_LINK_NAME_MAX };
export { registryKeys, liveReceiptTrust } from "./core";
export { sheetPdf } from "./receipt-pdf";

export interface OwnerResult { verified: boolean; domain?: string; reason?: string }

export interface OpenedLink {
  payload: ReceiptLinkPayload;
  created_at: string; expires_at: string;
  acks: ReadAck[];
  /** The signature (and receipt, when the page trusts a log) checked, no files yet. */
  report: RecordReport;
  agentId?: string;
  owner: OwnerResult | null;
  /** The key registry did not answer, so the signature is neither confirmed nor refused. */
  unreachable?: true;
  /** The key was reported stolen after this record was stamped, from a time before the stamp. */
  theft?: { stampedAt: string; reportedAt: string; since: string };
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
  const receipts = receiptTrust ? { resolver: receiptTrust.attester, logs: trustedLogs(receiptTrust) } : undefined;
  // The checks below read any failed lookup as an unknown key, so a wrong clock on this device is noted here.
  let clock: ClockError | undefined, signer: KeyRecord | null = null, down = false;
  const watched: KeyResolver = { resolve: async (id) => { try { return (signer = await keys.resolve(id)); } catch (e) { if (e instanceof ClockError) clock = e; else down = true; throw e; } } };
  const report = await verifyRecord(l.payload.bundle, {}, watched, { allowMissing: true, ...(receipts ? { receipts } : {}) });
  if (clock) throw clock;
  const theft = report.problems.includes("receipt signer_key_revoked") && signer ? await theftAfterStamp(l.payload.bundle, signer, keys, receiptTrust!, receipts!) : undefined;
  let agentId: string | undefined;
  if (report.signer) { try { agentId = (await keys.resolve(report.signer))?.agent_id; } catch { agentId = undefined; } }
  const owner = l.payload.owner_domain && report.signer ? await ownerCheck(apiUrl, l.payload.owner_domain, report.signer, agentId) : null;
  return { payload: l.payload, created_at: l.created_at, expires_at: l.expires_at, acks: l.acks, report, agentId, owner, ...(theft ? { theft } : {}), ...(down ? { unreachable: true as const } : {}) };
}

/** Only when the later theft report is the one thing against the record: everything else must hold, the manifest included. */
async function theftAfterStamp(bundle: RecordBundle, rec: KeyRecord, keys: KeyResolver, trust: NonNullable<CheckOptions["receiptTrust"]>, receipts: NonNullable<Parameters<typeof verifyRecord>[3]>["receipts"]): Promise<OpenedLink["theft"]> {
  const early = await loggedBeforeReport(bundle.stamp!.receipt as Receipt, fromEnvelope(bundle.envelope as Parameters<typeof fromEnvelope>[0]), rec, keys, trust);
  if (!early) return undefined;
  const rest = await verifyRecord(bundle, {}, atReport(rec, keys), { allowMissing: true, receipts });
  return rest.problems.length === 0 ? { stampedAt: early.trustedTime, reportedAt: rec.revoked_at!, since: rec.compromised_since! } : undefined;
}

/** The page's public keys, from its meta tags. */
export interface FileTrust { registry: string; registryPk: string; logPk: string; origin: string; attesterPk: string; shardPks?: string }

/**
 * The record with everything needed to check it later without this site, in one file: the bundle, and beside it the
 * members of a trust.json (the key registry's own signed record of the signing key, the log, attester and registry keys).
 *   vernot verify record receipt.json --trust receipt.json --files .
 * Only the record's own members are copied: anything else in the bundle is the sender's, and a trust member among
 * it (attesters, receipt_logs) would be read as a key to trust.
 */
export async function signedFile(o: OpenedLink, t: FileTrust): Promise<string> {
  const r = await fetch(`${t.registry.replace(/\/$/, "")}/public-keys/${o.report.signer}?signed=1`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`registry ${r.status}`);
  const key = (s: string) => s.replace(/\s+/g, "");
  const { vernot_record, envelope, manifest, stamp } = o.payload.bundle;
  // The one log this record's stamp is in, so the file stays small.
  const logs = trustedLogs(await liveReceiptTrust(t.logPk, t.origin, t.attesterPk, t.shardPks)), id = (stamp?.receipt as Receipt | undefined)?.attestation?.log_id;
  const log = logs.find((l) => logIdOf(l.publicKey) === id) ?? logs[0];
  return JSON.stringify({ vernot_record, envelope, manifest, ...(stamp ? { stamp } : {}), attester: { public_key: key(t.attesterPk) }, receipt_log: { public_key: b64url(log.publicKey), origin: log.origin }, registry: { public_key: key(t.registryPk) }, signers: [await r.json()] }, null, 2) + "\n";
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

/** Decrypts acknowledgement names for a link the sender made (they kept the key). */
export async function ackNames(acks: Array<{ at: string; name_ct?: string }>, key: string): Promise<ReadAck[]> {
  return Promise.all(acks.map(async (a) => ({ at: a.at, name: a.name_ct ? await openAckName(a.name_ct, key) : null })));
}

/** What the sample needs from the signed-in dashboard: register a key, stamp a blind request, retire the key. */
export interface SampleCalls {
  register(body: { public_key_b64: string; algorithm: string; agent_id: string; pop: { issued_at: string; signature_b64: string } }): Promise<unknown>;
  stamp(data: string): Promise<{ receipt?: Receipt }>;
  retire(keyId: string): Promise<unknown>;
}

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

/**
 * A signed and stamped sample record (one small text file), so a new account can try the whole partner
 * flow before its agents stamp anything. Its key is made here, registered so the link page can check it,
 * and retired once the stamp proves when it signed. If the stamp is refused (hourly limit, monthly cap)
 * the record goes out signed only, and its key stays registered because nothing else dates the signature.
 */
export async function sampleBundle(company: string, owner: string, calls: SampleCalls): Promise<RecordBundle> {
  const identity = await createIdentity();
  const agentId = `dashboard-sample-${[...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  const pop = await proveRegistration({ public_key: identity.publicKey, algorithm: identity.alg, agent_id: agentId, owner, secretKey: identity.secretKey });
  await calls.register({ public_key_b64: b64(identity.publicKey), algorithm: identity.alg, agent_id: agentId, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } });
  const text = `Sample record from ${company || "your team"}.\nInvoice 1001: 12 pallets, net 30.\nMade in the VERNOT Cloud dashboard to try receipt links.\n`;
  const { bundle } = await stampRecord({ v: { identity, peers: [] }, items: [{ name: "sample-invoice-1001.txt", kind: "file", bytes: text }], scope: "everything", subject: "Sample record" });
  if (!bundle) throw new Error("Could not make the sample record.");
  const receipt = await calls.stamp(b64(blindStampRequest(fromEnvelope(bundle.envelope), identity.publicKey))).then((r) => r?.receipt, () => undefined);
  if (receipt) {
    bundle.stamp = { status: "stamped", receipt };
    await calls.retire(identity.keyId).catch(() => {});
  }
  return bundle;
}

export { receiptLinkUrl, RECEIPT_LINK_DEFAULT_DAYS, RECEIPT_LINK_MAX_DAYS };
