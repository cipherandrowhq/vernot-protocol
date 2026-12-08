/**
 * Client side of key registration (spec 12.2): the proof of possession an agent sends with its public key.
 * Kept apart from registry.ts so the open SDK can export it without the registry service.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { compositeSign } from "./composite";
import { ML_DSA_LEVELS, isHigherMlDsa } from "./mlDsaLevels";
import { bytesToHex } from "./codebook";
import { jcs } from "./mcpEnvelope";

export type KeyAlgorithm = "ML-DSA-44" | "X-Wing" | "MLDSA44-Ed25519" | "ML-DSA-65" | "ML-DSA-87";

/** Proof of possession (spec 12.2): ML-DSA-44 context for the registration claim. */
export const REGISTER_POP_CONTEXT = new TextEncoder().encode("vernot-register-v1");

/**
 * The signed registration claim. For a signing key it is signed by the key itself; for
 * X-Wing by an active ML-DSA-44 or composite key of the same agent and owner, named in signer_key_id.
 */
export interface RegistrationClaim {
  owner: string; agent_id: string; key_id: string; algorithm: KeyAlgorithm; issued_at: string; signer_key_id?: string;
}

export interface RegistrationProof { issued_at: string; signature: Uint8Array; signer_key_id?: string }

/** Signs a registration claim with the key's own algorithm. */
function popSign(alg: KeyAlgorithm, bytes: Uint8Array, sk: Uint8Array): Uint8Array {
  if (alg === "MLDSA44-Ed25519") return compositeSign(bytes, sk, REGISTER_POP_CONTEXT);
  if (isHigherMlDsa(alg)) return ML_DSA_LEVELS[alg].noble.sign(bytes, sk, { context: REGISTER_POP_CONTEXT });
  return ml_dsa44.sign(bytes, sk, { context: REGISTER_POP_CONTEXT });
}

/** The exact bytes a PoP signs: JCS of the claim. */
export function registrationClaimBytes(c: RegistrationClaim): Uint8Array {
  const o: Record<string, string> = { owner: c.owner, agent_id: c.agent_id, key_id: c.key_id, algorithm: c.algorithm, issued_at: c.issued_at };
  if (c.signer_key_id !== undefined) o.signer_key_id = c.signer_key_id;
  return new TextEncoder().encode(jcs(o));
}

/**
 * Client side: makes the proof for registering `public_key`. `secretKey` is the key's
 * own secret key, or for X-Wing the secret key of `signer_key_id` (`signer_algorithm` says
 * whether that key is ML-DSA-44, the default, or composite).
 */
export async function proveRegistration(
  p: {
    public_key: Uint8Array; algorithm: KeyAlgorithm; agent_id: string; owner: string; secretKey: Uint8Array; signer_key_id?: string;
    signer_algorithm?: "ML-DSA-44" | "MLDSA44-Ed25519" | "ML-DSA-65" | "ML-DSA-87"; issued_at?: string;
  },
): Promise<RegistrationProof> {
  const key_id = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", p.public_key)));
  const issued_at = p.issued_at ?? new Date().toISOString();
  const claim: RegistrationClaim = { owner: p.owner, agent_id: p.agent_id, key_id, algorithm: p.algorithm, issued_at,
    ...(p.signer_key_id !== undefined ? { signer_key_id: p.signer_key_id } : {}) };
  const bytes = registrationClaimBytes(claim);
  // A signing key signs with its own algorithm; an X-Wing claim with its signer's (default ML-DSA-44).
  const signature = popSign(p.algorithm === "X-Wing" ? (p.signer_algorithm ?? "ML-DSA-44") : p.algorithm, bytes, p.secretKey);
  return { issued_at, signature, ...(p.signer_key_id !== undefined ? { signer_key_id: p.signer_key_id } : {}) };
}
