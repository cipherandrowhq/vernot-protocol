// SPDX-License-Identifier: Apache-2.0
/**
 * Key record types shared by the hosted registry (registry.ts) and the open pieces that sign and
 * check records: registryAuthority.ts (signed records, revocation feed) and selfRegistry.ts (a
 * registry a self-hoster runs). Kept apart from registry.ts so the open kit carries no storage code.
 */
import type { KeyAlgorithm } from "./registrationProof";
import type { KeyCustody } from "./custody";

export interface StoredKeyRecord {
  key_id: string;
  public_key_b64: string;
  algorithm: KeyAlgorithm;
  agent_id: string;
  owner: string;
  registered_at: string;
  expires_at: string;
  revoked_at: string | null;
  /** Set with revoked_at: signatures from this instant on are not trusted (spec 12.4). */
  compromised_since?: string | null;
  /** Times compromised_since was moved earlier after the revocation (R3T-02). */
  compromise_corrections?: number;
  /**
   * Why the key was revoked: "superseded" (routine rotation or retirement) or "compromised".
   * Absent means unspecified. Informational only: trust is decided by revoked_at and
   * compromised_since (spec 12.4), and the reason is not in the revocation feed or the signed record.
   */
  revocation_reason?: RevocationReason;
  /** X-Wing only: BQE suites the holder accepts (spec 12.2). */
  suites?: number[];
  /** ML-DSA-44 only: signed formats this key signs and accepts (spec 12.2). Absent = pure formats only. Batch (NB) and stream (NS) must be listed. */
  formats?: SignedFormat[];
  /** Highest codebook version (spec 5.4) the holder decodes. Absent means 1. */
  codebook_version?: number;
  /** Where the key is held (spec 12.2, custody.ts). */
  vernot_custody?: KeyCustody;
  /** Where the public log holds the hash of a checked custody proof (custodyLog.ts). Not part of the signed record. */
  custody_log_index?: number;
}

export const SIGNED_FORMATS = ["NQ", "NQ2", "NQ3", "NQ4", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1", "NQ5", "NQ6", "NB", "NS"] as const;
/** Formats a composite key may list (spec 12.2). */
export const COMPOSITE_FORMATS = ["NQ4", "SJ1", "BQE5"] as const;
export type SignedFormat = (typeof SIGNED_FORMATS)[number];

export const REVOCATION_REASONS = ["superseded", "compromised"] as const;
export type RevocationReason = (typeof REVOCATION_REASONS)[number];
export const isRevocationReason = (v: unknown): v is RevocationReason => v === "superseded" || v === "compromised";

export class RegistryUnavailableError extends Error {
  constructor(message = "key registry unavailable") {
    super(message);
    this.name = "RegistryUnavailableError";
  }
}
