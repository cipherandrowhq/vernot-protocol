/**
 * VERNOT Codebook — Shared type/key/value mappings for all binary formats
 * Patent Pending — Cipher & Row, March 2026
 *
 * Used by: VERNOT-B, VERNOT-N, VERNOT-BC, VERNOT-NQ, VERNOT-BQE
 *
 * CODEBOOK ARCHITECTURE:
 *   - Domain codebooks (freight, government, defense, insurance, etc.)
 *     are loaded by vertical — each deployment uses only the codebooks it needs
 *   - Encrypted codebook mode (VERNOT-S): codebook entries are XOR'd with a
 *     deployment-specific key so wire bytes don't reveal field names
 *   - Classification level tagging: government messages carry a classification
 *     byte that gates handling, logging, and retention policies
 */

// ─── Type byte mapping ──────────────────────────────────────────────────────

export const TYPE_MAP: Record<string, number> = {
  deal_proposal:     0x01,
  deal_counter:      0x02,
  deal_accept:       0x03,
  deal_reject:       0x04,
  support_query:     0x05,
  support_response:  0x06,
  fallback_response: 0x07,
  error:             0x08,
  reasoning:         0x09,
  // Government / military extensions (0x10–0x1F)
  contract_solicitation: 0x10,
  contract_response:     0x11,
  contract_award:        0x12,
  contract_modification: 0x13,
  classified_request:    0x14,
  classified_response:   0x15,
  // Document extraction (VERNOT-D) (0x20–0x2F)
  document_extraction:   0x20,
  document_verification: 0x21,
  // General agent types (0x30–0x3F)
  agent_message:         0x30,
  agent_output:          0x31,
  tool_call:             0x32,
  tool_result:           0x33,
  task_request:          0x34,
  task_update:           0x35,
  task_result:           0x36,
  handoff:               0x37,
  approval_request:      0x38,
  approval_granted:      0x39,
  approval_denied:       0x3A,
};

export const REVERSE_TYPE: Record<number, string> = {};
for (const [k, v] of Object.entries(TYPE_MAP)) REVERSE_TYPE[v] = k;

// ─── Classification Levels (NIST SP 800-171 / CNSSI 1253) ──────────────────

export const CLASSIFICATION = {
  UNCLASSIFIED:          0x00,
  CUI:                   0x01, // Controlled Unclassified Information
  CONFIDENTIAL:          0x02,
  SECRET:                0x03,
  TOP_SECRET:            0x04,
  TOP_SECRET_SCI:        0x05, // Sensitive Compartmented Information
  FOUO:                  0x06, // For Official Use Only (legacy, maps to CUI)
} as const;

export type ClassificationLevel = keyof typeof CLASSIFICATION;

export const REVERSE_CLASSIFICATION: Record<number, string> = {};
for (const [k, v] of Object.entries(CLASSIFICATION)) REVERSE_CLASSIFICATION[v] = k;

// ─── Metadata key codebook — CORE (always loaded) ──────────────────────────

export const KEY_CODEBOOK_CORE: Record<string, number> = {
  deal_id:             0x01,
  lane:                0x02,
  reasoning:           0x03,
  terms_proposed:      0x04,
  rate_per_mile:       0x05,
  payment_terms:       0x06,
  detention_rate:      0x07,
  fuel_surcharge:      0x08,
  tonu_fee:            0x09,
  liability_cap:       0x0A,
  equipment_type:      0x0B,
  terms:               0x1A,
  final_terms:         0x1B,
  // Cross-domain keys (0x1C–0x1F)
  classification:      0x1C,  // classification level byte
  handling_caveats:    0x1D,  // NOFORN, RELTO, ORCON, etc.
  originator_id:       0x1E,  // originating agency/entity
  expiry:              0x1F,  // message/classification expiry timestamp
};

// ─── Metadata key codebook — GOVERNMENT/DEFENSE vertical (0x20–0x3F) ──────

export const KEY_CODEBOOK_GOV: Record<string, number> = {
  contract_number:       0x20,
  contract_type:         0x21,  // FFP, CPFF, CPIF, IDIQ, BPA, T&M
  dfars_clause:          0x22,  // DFARS clause reference
  far_clause:            0x23,  // FAR clause reference
  cage_code:             0x24,  // Commercial and Government Entity code
  duns_number:           0x25,  // D-U-N-S number
  clearance_level:       0x26,  // personnel clearance required
  program_id:            0x27,  // program/project identifier
  clin_number:           0x28,  // Contract Line Item Number
  period_of_performance: 0x29,
  place_of_performance:  0x2A,
  set_aside_type:        0x2B,  // 8(a), HUBZone, SDVOSB, WOSB
  naics_code:            0x2C,
  psc_code:              0x2D,  // Product Service Code
  option_year:           0x2E,
  gfe_gfp:               0x2F,  // Gov't Furnished Equipment/Property
  security_marking:      0x30,  // portion marking string
  dissemination_control: 0x31,  // NOFORN, RELTO, FVEY, etc.
  audit_trail_id:        0x32,  // immutable audit reference
  approving_authority:   0x33,  // human-in-the-loop authority
};

// ─── Metadata key codebook — INSURANCE vertical (0x40–0x4F) ────────────────

export const KEY_CODEBOOK_INSURANCE: Record<string, number> = {
  policy_number:         0x40,
  coverage_type:         0x41,
  premium:               0x42,
  deductible:            0x43,
  coverage_limit:        0x44,
  effective_date:        0x45,
  expiration_date:       0x46,
  underwriter_id:        0x47,
  risk_score:            0x48,
  claims_history:        0x49,
  endorsement:           0x4A,
  subrogation_status:    0x4B,
};

// ─── Metadata key codebook — CONSTRUCTION vertical (0x50–0x5F) ─────────────

export const KEY_CODEBOOK_CONSTRUCTION: Record<string, number> = {
  project_id:            0x50,
  bid_amount:            0x51,
  change_order:          0x52,
  lien_waiver:           0x53,
  retainage_pct:         0x54,
  substantial_completion: 0x55,
  bonding_requirement:   0x56,
  prevailing_wage:       0x57,
  safety_rating:         0x58,
  permit_number:         0x59,
};

// ─── Merged codebook (active vertical selected at runtime) ──────────────────

export type CodebookVertical = "freight" | "government" | "insurance" | "construction" | "all";

/** Build the active KEY_CODEBOOK based on deployment vertical */
export function buildKeyCodebook(vertical: CodebookVertical = "freight"): Record<string, number> {
  const merged: Record<string, number> = Object.assign(Object.create(null), KEY_CODEBOOK_CORE);
  switch (vertical) {
    case "government":
      Object.assign(merged, KEY_CODEBOOK_GOV);
      break;
    case "insurance":
      Object.assign(merged, KEY_CODEBOOK_INSURANCE);
      break;
    case "construction":
      Object.assign(merged, KEY_CODEBOOK_CONSTRUCTION);
      break;
    case "all":
      Object.assign(merged, KEY_CODEBOOK_GOV, KEY_CODEBOOK_INSURANCE, KEY_CODEBOOK_CONSTRUCTION);
      break;
    // "freight" uses only CORE (backwards compatible)
  }
  return merged;
}

export function buildReverseKeyCodebook(vertical: CodebookVertical = "freight"): Record<number, string> {
  const codebook = buildKeyCodebook(vertical);
  const reverse: Record<number, string> = Object.create(null);
  for (const [k, v] of Object.entries(codebook)) reverse[v] = k;
  return reverse;
}

// Lookup tables must never resolve Object.prototype names ("constructor", "toString", ...).
for (const t of [TYPE_MAP, REVERSE_TYPE, CLASSIFICATION, REVERSE_CLASSIFICATION, KEY_CODEBOOK_CORE,
  KEY_CODEBOOK_GOV, KEY_CODEBOOK_INSURANCE, KEY_CODEBOOK_CONSTRUCTION]) Object.setPrototypeOf(t, null);

// Default: freight (backwards compatible with existing code)
export const KEY_CODEBOOK = buildKeyCodebook("freight");
export const REVERSE_KEY = buildReverseKeyCodebook("freight");

// ─── Metadata value codebook ────────────────────────────────────────────────

export const VALUE_CODEBOOK: Record<string, number> = {
  // Freight values
  "negotiable":    0x01,
  "NET-7":         0x02,
  "NET-14":        0x03,
  "NET-21":        0x04,
  "NET-30":        0x05,
  "NET-48":        0x06,
  "NET-60":        0x07,
  "NET-90":        0x08,
  "dry_van":       0x09,
  "dry_van_53ft":  0x0A,
  "reefer":        0x0B,
  "flatbed":       0x0C,
  // Government contract types (0x10–0x1F)
  "FFP":           0x10,  // Firm Fixed Price
  "CPFF":          0x11,  // Cost Plus Fixed Fee
  "CPIF":          0x12,  // Cost Plus Incentive Fee
  "CPAF":          0x13,  // Cost Plus Award Fee
  "IDIQ":          0x14,  // Indefinite Delivery/Indefinite Quantity
  "BPA":           0x15,  // Blanket Purchase Agreement
  "T&M":           0x16,  // Time and Materials
  "LH":            0x17,  // Labor Hour
  "FPI":           0x18,  // Fixed Price Incentive
  // Set-aside types (0x20–0x2F)
  "8a":            0x20,
  "HUBZone":       0x21,
  "SDVOSB":        0x22,  // Service-Disabled Veteran-Owned Small Business
  "WOSB":          0x23,  // Women-Owned Small Business
  "small_business": 0x24,
  "full_open":     0x25,
  // Dissemination controls (0x30–0x3F)
  "NOFORN":        0x30,  // No Foreign Nationals
  "RELTO":         0x31,  // Releasable To (+ country list)
  "FVEY":          0x32,  // Five Eyes only
  "ORCON":         0x33,  // Originator Controlled
  "PROPIN":        0x34,  // Caution — Proprietary Information
  "REL_NATO":      0x35,  // Releasable to NATO
  // Insurance values (0x40–0x4F)
  "auto_liability":   0x40,
  "cargo":            0x41,
  "general_liability": 0x42,
  "workers_comp":     0x43,
  "umbrella":         0x44,
  "errors_omissions": 0x45,
};

export const REVERSE_VAL: Record<number, string> = {};
for (const [k, v] of Object.entries(VALUE_CODEBOOK)) REVERSE_VAL[v] = k;
Object.setPrototypeOf(VALUE_CODEBOOK, null);
Object.setPrototypeOf(REVERSE_VAL, null);

// ─── ID prefix codebook ────────────────────────────────────────────────────

export const ID_PREFIX: Record<string, number> = {
  req:  0x01,
  resp: 0x02,
  deal: 0x03,
  fb:   0x04,
  evt:  0x05,
  // Government extensions
  sol:  0x06,  // solicitation
  mod:  0x07,  // modification
  awd:  0x08,  // award
};

export const REVERSE_PREFIX: Record<number, string> = {};
for (const [k, v] of Object.entries(ID_PREFIX)) REVERSE_PREFIX[v] = k;
Object.setPrototypeOf(ID_PREFIX, null);
Object.setPrototypeOf(REVERSE_PREFIX, null);

// ─── Version bytes ──────────────────────────────────────────────────────────

export const VERSION = {
  B:   0x02,
  B3:  0x03,
  BQE: 0x08,
  BC:  0x0A,
  N:   0x0E,
  NQ:  0x0F,
  NQ2: 0x11,
  NQ3: 0x12,  // NQ v3: HashML-DSA-44 (SHA-256) pre-hash, optional
  NQ4: 0x13,  // NQ v4: composite ML-DSA-44 + Ed25519 (RFC 10073), hybrid
  NQ5: 0x16,  // NQ v5: ML-DSA-65, optional
  NQ6: 0x17,  // NQ v6: ML-DSA-87, optional
  NQ7: 0x18,  // NQ v7: SLH-DSA-SHAKE-128f (FIPS 205), optional, hash-based backup
  S:   0x10,  // VERNOT-S: encrypted codebook mode (future)
} as const;

export type VernotFormat = "J" | "B" | "BC" | "N" | "NQ" | "NQ2" | "NQ3" | "NQ4" | "NQ5" | "NQ6" | "NQ7" | "BQE" | "S";

// ═══════════════════════════════════════════════════════════════════════════
// ENCRYPTED CODEBOOK MODE (VERNOT-S)
// ═══════════════════════════════════════════════════════════════════════════
//
// For government/defense deployments where codebook byte patterns are a
// side-channel risk (attacker can identify field types without decrypting),
// the codebook can be XOR-encrypted with a per-deployment key.
//
// How it works:
//   1. Deployment generates a 256-byte substitution table from a shared secret
//   2. All codebook byte values (keys, values, type bytes) are substituted
//      through this table before going on the wire
//   3. Receiver uses the inverse table to recover original codebook bytes
//   4. The substitution table is derived deterministically from a shared key
//      so no extra wire overhead is needed
//
// This prevents traffic analysis from revealing which metadata fields are
// present without decrypting the message. Combined with VERNOT-BQE (which
// encrypts the payload), this provides defense-in-depth.
// ═══════════════════════════════════════════════════════════════════════════

/** Generate a 256-byte substitution table from a shared secret */
export async function generateSubstitutionTable(
  sharedSecret: Uint8Array
): Promise<{ encrypt: Uint8Array; decrypt: Uint8Array }> {
  // Derive 256 bytes from the secret using iterative SHA-256
  const encrypt = new Uint8Array(256);
  const decrypt = new Uint8Array(256);

  // Initialize identity mapping
  for (let i = 0; i < 256; i++) encrypt[i] = i;

  // Fisher-Yates shuffle seeded by SHA-256 chain
  let seed = new Uint8Array(
    await crypto.subtle.digest("SHA-256", sharedSecret)
  );

  for (let i = 255; i > 0; i--) {
    // Use seed bytes to pick swap index
    const seedIdx = i % 32;
    if (seedIdx === 0) {
      // Rehash for more randomness
      seed = new Uint8Array(await crypto.subtle.digest("SHA-256", seed));
    }
    const j = seed[seedIdx] % (i + 1);
    // Swap
    const tmp = encrypt[i];
    encrypt[i] = encrypt[j];
    encrypt[j] = tmp;
  }

  // Build inverse table
  for (let i = 0; i < 256; i++) decrypt[encrypt[i]] = i;

  return { encrypt, decrypt };
}

/** Apply substitution to a buffer (in-place for codebook bytes only) */
export function applySubstitution(
  buf: Uint8Array,
  table: Uint8Array,
  bytePositions: number[]
): void {
  for (const pos of bytePositions) {
    if (pos < buf.length) {
      buf[pos] = table[buf[pos]];
    }
  }
}

// ─── Classification Enforcement ──────────────────────────────────────────────

export interface ClassificationPolicy {
  /** Maximum classification level this deployment can handle */
  maxLevel: number;
  /** Whether to log message content (NEVER for SECRET+) */
  allowContentLogging: boolean;
  /** Message retention in days (shorter for higher classifications) */
  retentionDays: number;
  /** Require human-in-the-loop for this level and above */
  humanApprovalRequired: boolean;
}

export const CLASSIFICATION_POLICIES: Record<number, ClassificationPolicy> = {
  [CLASSIFICATION.UNCLASSIFIED]: {
    maxLevel: 0, allowContentLogging: true, retentionDays: 365, humanApprovalRequired: false,
  },
  [CLASSIFICATION.CUI]: {
    maxLevel: 1, allowContentLogging: true, retentionDays: 180, humanApprovalRequired: false,
  },
  [CLASSIFICATION.CONFIDENTIAL]: {
    maxLevel: 2, allowContentLogging: false, retentionDays: 90, humanApprovalRequired: false,
  },
  [CLASSIFICATION.SECRET]: {
    maxLevel: 3, allowContentLogging: false, retentionDays: 30, humanApprovalRequired: true,
  },
  [CLASSIFICATION.TOP_SECRET]: {
    maxLevel: 4, allowContentLogging: false, retentionDays: 7, humanApprovalRequired: true,
  },
  [CLASSIFICATION.TOP_SECRET_SCI]: {
    maxLevel: 5, allowContentLogging: false, retentionDays: 1, humanApprovalRequired: true,
  },
};

// ─── Helpers ────────────────────────────────────────────────────────────────

export function concatBufs(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const result = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { result.set(c, off); off += c.length; }
  return result;
}

export function hexToBytes(hex: string): Uint8Array {
  if (!hex || hex.length % 2 !== 0) return new Uint8Array(32);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export { bytesToHex } from "../lib/hex";

// ─── Codebook version 1 (spec 5.4) ──────────────────────────────────────────
// Frozen: the one-encoding rule (code, never literal) applies to these entries only.
// A later version only adds entries; decoders accept those as literals, and encoders
// write them as codes only to peers whose key record lists that codebook_version.

export const CODEBOOK_VERSION = 1;

export const KEY_CODEBOOK_V1: ReadonlySet<string> = new Set([
  "deal_id", "lane", "reasoning", "terms_proposed", "rate_per_mile", "payment_terms", "detention_rate",
  "fuel_surcharge", "tonu_fee", "liability_cap", "equipment_type", "terms", "final_terms", "classification",
  "handling_caveats", "originator_id", "expiry",
]);

export const VALUE_CODEBOOK_V1: ReadonlySet<string> = new Set([
  "negotiable", "NET-7", "NET-14", "NET-21", "NET-30", "NET-48", "NET-60", "NET-90", "dry_van", "dry_van_53ft",
  "reefer", "flatbed", "FFP", "CPFF", "CPIF", "CPAF", "IDIQ", "BPA", "T&M", "LH", "FPI", "8a", "HUBZone", "SDVOSB",
  "WOSB", "small_business", "full_open", "NOFORN", "RELTO", "FVEY", "ORCON", "PROPIN", "REL_NATO", "auto_liability",
  "cargo", "general_liability", "workers_comp", "umbrella", "errors_omissions",
]);

export const ID_PREFIX_V1: ReadonlySet<string> = new Set(["req", "resp", "deal", "fb", "evt", "sol", "mod", "awd"]);
