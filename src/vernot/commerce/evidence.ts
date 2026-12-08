/**
 * Commerce evidence: one protocol-neutral record of "this artifact was presented, these
 * signatures on it verified, and it links to these other artifacts", signed with VERNOT and
 * attested to the receipt log.
 *
 * Why this exists next to AP2, UCP, ACP and x402's own signatures: their signatures prove
 * who signed. They do not prove when a neutral party saw the artifact, that the signing key
 * was still good then, that nobody changed the record since, or that a checkout on one
 * protocol is the same purchase as a payment on another. The record answers those, and it
 * keeps working whatever algorithm the protocol signs with (ES256 today, ML-DSA later).
 *
 * Privacy: a record carries hashes and verification results, never the artifact, the
 * buyer, the card or the address. Identifiers are hashed with their namespace.
 */
import type { VernotJ } from "../core";
import { jcs } from "../jcs";
import { encodeVernotNQ2, NQ2_BROADCAST } from "../encoderNQ";
import { verifyVernot, type KeyResolver } from "../verifier";
import type { ReceiptLog } from "../receipts/log";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions, type ReceiptVerdict } from "../receipts/attestation";
import { sha256b64 } from "./jose";

/**
 * The protocol's home domain. One value: the UCP namespace and the spec and schema URLs derive from it.
 * vernot.dev is the working choice (John's decision 4 Dec: protocol on the VERNOT domain), not yet confirmed.
 */
export const VERNOT_DOMAIN = "vernot.dev";
/** Reverse domain form, for namespaces such as UCP capability names. */
export const reverseDomain = (d: string = VERNOT_DOMAIN): string => d.split(".").reverse().join(".");

export const EVIDENCE_EXT = "commerce-evidence/1";
/** Existing codebook type: no wire change. The record says what was verified. */
export const EVIDENCE_TYPE = "document_verification";

export type CommerceProtocol = "ap2" | "ucp" | "acp" | "x402" | "a2a" | "mcp";

export interface SignatureCheck {
  /** Who signed, in the protocol's own terms: merchant, user, agent, verifier, platform, client. */
  role: string;
  alg: string;
  /** RFC 7638 thumbprint of the key that verified. */
  jkt: string;
  kid: string | null;
  result: "pass" | "fail";
  /** False for ES256, EdDSA and other classical algorithms. Recorded, never used to refuse. */
  quantum_safe: boolean;
}

/** Link names other records can join on. Values are hashes (see idRef), never raw identifiers. */
export type EvidenceLinks = Partial<Record<
  | "checkout_hash" | "transaction_id" | "open_mandate" | "closed_mandate" | "receipt_reference"
  | "checkout_ref" | "order_ref" | "payment_ref" | "session_ref" | "x402_payload" | "a2a_message" | "evidence",
  string
>>;

export interface Evidence {
  v: 1;
  protocol: CommerceProtocol;
  protocol_version: string;
  /** For example checkout_mandate, payment_mandate, checkout_receipt, ucp_checkout, acp_complete. */
  artifact: string;
  /** SHA-256 of the artifact exactly as presented (base64url). Whoever holds it can re-check. */
  digest: string;
  signatures: SignatureCheck[];
  links: EvidenceLinks;
  /** What the artifact reports, when it reports one: success, error. */
  outcome: string | null;
}

/** A namespaced, hashed identifier: joins records without putting the identifier in the log. */
export const idRef = (ns: string, id: string): string => sha256b64(`${ns}:${id}`);

export function evidenceMessage(e: Evidence, id: string, timestamp = new Date().toISOString()): VernotJ {
  return {
    id, type: EVIDENCE_TYPE, content: jcs(e), confidence: null,
    metadata: { vernot_ext: EVIDENCE_EXT, protocol: e.protocol, artifact: e.artifact }, timestamp, signature: "",
  };
}

export interface Witness { publicKey: Uint8Array; secretKey: Uint8Array; keyId: string }

export interface Witnessed {
  evidence: Evidence;
  /** NQ2 wire: ML-DSA-44, addressed to anyone (broadcast), as the receipt log accepts today. */
  wire: Uint8Array;
  receipt: Receipt | null;
}

/** Signs the record and, if a log is given, attests it and returns the receipt. */
export async function witness(e: Evidence, by: Witness, log?: ReceiptLog, id = `ev_${crypto.randomUUID().replace(/-/g, "")}`): Promise<Witnessed> {
  const wire = await encodeVernotNQ2(evidenceMessage(e, id), by.secretKey, by.publicKey, NQ2_BROADCAST);
  return { evidence: e, wire, receipt: log ? await log.attest(wire) : null };
}

export type EvidenceVerdict =
  | { ok: true; evidence: Evidence; signerKeyId: string; receipt: Extract<ReceiptVerdict, { ok: true }> | null }
  | { ok: false; reason: string };

/**
 * Checks a witnessed record, for example at dispute time: the VERNOT signature (archive
 * mode, judged at the receipt's trusted time), the receipt, and if `artifact` is given,
 * that it is the exact artifact the record describes.
 */
export async function checkEvidence(
  wire: Uint8Array, receipt: Receipt | null, o: { resolver: KeyResolver; receipts?: ReceiptVerifyOptions; artifact?: Uint8Array | string },
): Promise<EvidenceVerdict> {
  let r: Extract<ReceiptVerdict, { ok: true }> | null = null;
  if (receipt) {
    if (!o.receipts) return { ok: false, reason: "receipt_options_missing" };
    const rv = await verifyReceipt(receipt, wire, o.receipts);
    if (!rv.ok) return { ok: false, reason: `receipt_${rv.reason}` };
    r = rv;
  }
  const v = await verifyVernot(wire, { mode: "archive", resolver: o.resolver, acceptBroadcast: true, ...(r ? { trustedTime: r.trustedTime } : {}) });
  if (!v.verified) return { ok: false, reason: v.rejectReason ?? "bad_signature" };
  if (v.msg.type !== EVIDENCE_TYPE || v.msg.metadata.vernot_ext !== EVIDENCE_EXT) return { ok: false, reason: "not_evidence" };
  let e: Evidence;
  try { e = JSON.parse(v.msg.content) as Evidence; } catch { return { ok: false, reason: "invalid_message" }; }
  if (jcs(e) !== v.msg.content || e.v !== 1) return { ok: false, reason: "invalid_message" };
  if (o.artifact !== undefined && sha256b64(o.artifact) !== e.digest) return { ok: false, reason: "artifact_mismatch" };
  return { ok: true, evidence: e, signerKeyId: v.keyId, receipt: r };
}

// ─── Joining records across protocols ───────────────────────────────────────

/**
 * An index over verified records. `trail` follows links across protocols (an A2A message,
 * a UCP checkout, its AP2 mandates and receipts, an x402 payment). `openMandateUses` is the
 * AP2 double-spend check (AP2 security considerations, "Double Spend"): every closed mandate
 * presented under one open mandate, and whether a rejection receipt released it.
 */
export class EvidenceIndex {
  private all: Evidence[] = [];

  add(e: Evidence): void { this.all.push(e); }

  /** Every record reachable from `value` through shared link values. */
  trail(value: string): Evidence[] {
    const seen = new Set<Evidence>();
    const vals = new Set([value]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of this.all) {
        if (seen.has(e)) continue;
        const lv = Object.values(e.links).filter((x): x is string => typeof x === "string");
        if (lv.some((x) => vals.has(x)) || vals.has(e.digest)) {
          seen.add(e);
          lv.forEach((x) => vals.add(x));
          vals.add(e.digest);
          grew = true;
        }
      }
    }
    return this.all.filter((e) => seen.has(e));
  }

  /**
   * Closed mandates presented under one open mandate. `live` lists those not released by an
   * error receipt; more than one live use of the same open mandate is the double spend AP2
   * asks verifiers to catch.
   */
  openMandateUses(openMandate: string): { closed: string[]; live: string[]; doubleSpend: boolean } {
    const closed = [...new Set(this.all
      .filter((e) => e.protocol === "ap2" && e.links.open_mandate === openMandate && e.links.closed_mandate)
      .map((e) => e.links.closed_mandate!))];
    const released = new Set(this.all
      .filter((e) => e.protocol === "ap2" && /_receipt$/.test(e.artifact) && e.outcome === "error" && e.links.receipt_reference)
      .map((e) => e.links.receipt_reference!));
    const live = closed.filter((c) => !released.has(c));
    return { closed, live, doubleSpend: live.length > 1 };
  }
}
