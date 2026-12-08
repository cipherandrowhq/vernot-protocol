/**
 * Who may read one receipt from the hosted log (Jack, 6 Dec 2026): the company that stamped it,
 * the owner of its signer or recipient key, or someone holding a read grant that owner issued.
 * Checkpoints and consistency proofs stay readable to any caller allowed in at all.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";

export const READ_GRANT_PREFIX = "vrg_";
export const READ_GRANT_MAX_DAYS = 365;
export const READ_GRANT_MAX_KEYS = 32;

/** A read grant as stored. The token itself is never stored, only its SHA-256. */
export interface ReadGrant {
  id: string;
  owner_company: string;
  token_sha256: string;
  /** Receipts naming any of these keys (as signer or recipient) may be read. */
  key_ids: string[];
  label: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export const readGrantTokenHash = (token: string): string => bytesToHex(sha256(new TextEncoder().encode(token)));

export function newReadGrantToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return READ_GRANT_PREFIX + btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface ReceiptParties { signer_key_id: string; recipient_key_id?: string | null }

export interface ReadCaller {
  /** Authenticated company, or null for a grant-token-only caller. */
  companyId: string | null;
  /** True when this company stamped this receipt. */
  stamped: boolean;
  /** A grant presented with the request, already looked up by token hash. */
  grant?: ReadGrant | null;
}

/**
 * ownerOf returns the registry owner of a key, or null. A grant counts only while its issuer
 * still owns the key it names, so a key handed to another owner stops the old grants.
 */
export async function receiptReadAllowed(
  parties: ReceiptParties, caller: ReadCaller, ownerOf: (keyId: string) => Promise<string | null>, nowMs: number,
): Promise<boolean> {
  if (caller.companyId && caller.stamped) return true;
  const keys = [parties.signer_key_id, parties.recipient_key_id].filter((k): k is string => typeof k === "string" && k.length > 0);
  const owners = await Promise.all(keys.map(async (k) => [k, await ownerOf(k)] as const));
  if (caller.companyId && owners.some(([, o]) => o === caller.companyId)) return true;
  const g = caller.grant;
  if (!g || g.revoked_at || !(Date.parse(g.expires_at) > nowMs)) return false;
  return owners.some(([k, o]) => o === g.owner_company && g.key_ids.includes(k));
}
