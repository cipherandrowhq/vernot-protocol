/**
 * Key custody record (spec 18.3, reserved `vernot_custody` key record field). It says where a
 * signing key is held and, if the registry checked a vendor proof, that it did. It never says more
 * than the key's storage: not that the agent behaved or that its software is unmodified.
 */
export const CUSTODY_CLASSES = ["resident", "bound", "software"] as const;
export const CUSTODY_KINDS = ["kms", "hsm", "secure_enclave", "strongbox", "tpm2"] as const;
export const CUSTODY_EVIDENCE_FORMATS = ["webauthn-packed", "webauthn-tpm", "android-key", "apple", "tpm2-certify", "aws-kms-metadata"] as const;

export type CustodyClass = (typeof CUSTODY_CLASSES)[number];
export type CustodyKind = (typeof CUSTODY_KINDS)[number];

export interface KeyCustody {
  class: CustodyClass;
  /** Absent for `software`. */
  kind?: CustodyKind;
  evidence_format?: (typeof CUSTODY_EVIDENCE_FORMATS)[number];
  /** Hex SHA-256 of the stored evidence blob. */
  evidence_sha256?: string;
  /** True only when the registry checked the vendor chain at `verified_at`. */
  verified: boolean;
  verified_at?: string;
  /** Owner choice: leave the custody members out of receipts. */
  hide_in_receipts?: boolean;
}

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const has = <T extends readonly string[]>(l: T, v: unknown): v is T[number] => typeof l.includes === "function" && l.includes(v as string);

/** Shape check for a `vernot_custody` value. Unknown members are refused. */
export function checkKeyCustody(v: unknown): v is KeyCustody {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const c = v as Record<string, unknown>;
  const allowed = new Set(["class", "kind", "evidence_format", "evidence_sha256", "verified", "verified_at", "hide_in_receipts"]);
  if (!Object.keys(c).every((k) => allowed.has(k))) return false;
  if (!has(CUSTODY_CLASSES, c.class) || typeof c.verified !== "boolean") return false;
  if (c.class === "software") return c.kind === undefined && c.evidence_format === undefined && c.evidence_sha256 === undefined && c.verified === false && c.verified_at === undefined;
  if (!has(CUSTODY_KINDS, c.kind)) return false;
  if (c.evidence_format !== undefined && !has(CUSTODY_EVIDENCE_FORMATS, c.evidence_format)) return false;
  if (c.evidence_sha256 !== undefined && !(typeof c.evidence_sha256 === "string" && /^[0-9a-f]{64}$/.test(c.evidence_sha256))) return false;
  // "verified" needs evidence and a time; evidence the registry did not check cannot be called verified.
  if (c.verified && (c.evidence_format === undefined || c.evidence_sha256 === undefined || typeof c.verified_at !== "string" || !TS.test(c.verified_at))) return false;
  if (!c.verified && c.verified_at !== undefined) return false;
  if (c.hide_in_receipts !== undefined && typeof c.hide_in_receipts !== "boolean") return false;
  return true;
}

export const CUSTODY_MEMBER_PREFIX = "vernot.custody_";

/** Receipt `ext` members the attester copies from a key record (flat values, spec 18.3). */
export function custodyExt(c: KeyCustody | undefined): Record<string, string | boolean> | undefined {
  if (!c || c.class === "software" || c.hide_in_receipts) return undefined;
  return { "vernot.custody_class": c.class, "vernot.custody_kind": c.kind as string, "vernot.custody_verified": c.verified };
}
