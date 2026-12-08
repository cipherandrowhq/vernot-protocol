/**
 * Post-quantum signatures on A2A Agent Cards (spec 12.5, "Signed Agent Cards").
 *
 * A2A 1.0 (section 8.4) signs a card with JWS over the JCS form of the card without
 * `signatures`, and allows several signatures. This adds one with `alg` "ML-DSA-44"
 * (the JOSE name from draft-ietf-cose-dilithium, empty ML-DSA context) and `kid` set to
 * the VERNOT key_id, so the card stays valid for every other A2A client.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { jcs } from "./jcs";
import { parseIJson } from "./ijson";
import { b64url, fromB64url } from "./mcpEnvelope";
import { signWith } from "./kms/mlDsaSigner";
import { keyRecordStatus, resolveKey, type KeyResolver } from "./verifier";
import type { VernotIdentity } from "./sdk";
import type { A2AAgentCard } from "./a2aEnvelope";

export const CARD_JWS_ALG = "ML-DSA-44";

export interface AgentCardSignature {
  protected: string;
  signature: string;
  header?: Record<string, unknown>;
}

export type SignedAgentCard = A2AAgentCard & { signatures?: AgentCardSignature[] };

const te = new TextEncoder();
const b64urlText = (s: string) => b64url(te.encode(s));

/** The JWS payload: JCS of the card with `signatures` removed (A2A 8.4.1). */
export function cardPayload(card: SignedAgentCard): string {
  const { signatures: _drop, ...rest } = card;
  return jcs(rest);
}

const signingInput = (protectedB64: string, card: SignedAgentCard) => te.encode(`${protectedB64}.${b64urlText(cardPayload(card))}`);

/**
 * Adds an ML-DSA-44 signature to the card, beside any it already has. Only ML-DSA-44
 * identities (local or KMS) sign cards: JOSE has no registered name for the composite key yet.
 */
export async function signAgentCard(card: SignedAgentCard, identity: VernotIdentity, opts: { jku?: string } = {}): Promise<SignedAgentCard> {
  if (identity.alg !== "ML-DSA-44") throw new TypeError("signAgentCard: needs an ML-DSA-44 identity (no JOSE name for the composite key yet)");
  const header = { alg: CARD_JWS_ALG, typ: "JOSE", kid: identity.keyId, ...(opts.jku ? { jku: opts.jku } : {}) };
  const protectedB64 = b64urlText(jcs(header));
  const input = signingInput(protectedB64, card);
  const sig = identity.keySigner ? await signWith(identity.keySigner, input) : ml_dsa44.sign(input, identity.secretKey);
  return { ...card, signatures: [...(card.signatures ?? []), { protected: protectedB64, signature: b64url(sig) }] };
}

export type AgentCardCheck =
  | { ok: true; keyId: string; agentId: string; owner: string }
  | { ok: false; reason: "signature_required" | "key_unknown" | "wrong_signer" | "key_revoked" | "key_expired" | "bad_signature" | "unavailable" };

/** Who may have signed the card. At least one field is required; every field given must match. */
export interface ExpectedCardSigner { keyIds?: string[]; agentId?: string; owner?: string }

/**
 * Checks the card's ML-DSA-44 signatures. A card is verified when one of them is by a key
 * the resolver knows, that `expect` names, that is active now, and the signature holds.
 * Signatures with other algorithms are skipped (check those with a JOSE library).
 */
export async function verifyAgentCard(
  card: SignedAgentCard, resolver: KeyResolver, expect: ExpectedCardSigner, now: () => number = Date.now,
): Promise<AgentCardCheck> {
  if (!expect || (expect.keyIds === undefined && expect.agentId === undefined && expect.owner === undefined)) {
    throw new TypeError("verifyAgentCard: say which signer you expect (keyIds, agentId or owner)");
  }
  let worst: AgentCardCheck = { ok: false, reason: "signature_required" };
  const rank = { signature_required: 0, key_unknown: 1, wrong_signer: 2, key_expired: 3, key_revoked: 4, bad_signature: 5, unavailable: 6 };
  const note = (reason: keyof typeof rank) => { if (!worst.ok && rank[reason] > rank[worst.reason]) worst = { ok: false, reason }; };
  for (const s of Array.isArray(card.signatures) ? card.signatures : []) {
    if (!s || typeof s.protected !== "string" || typeof s.signature !== "string") continue;
    let h: { alg?: unknown; kid?: unknown; crit?: unknown };
    // Strict I-JSON: a header with duplicate members is refused, not read two ways.
    try { h = parseIJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(fromB64url(s.protected))) as typeof h; } catch { note("bad_signature"); continue; }
    if (!h || h.alg !== CARD_JWS_ALG || typeof h.kid !== "string") continue;
    if (h.crit !== undefined) { note("bad_signature"); continue; } // RFC 7515 4.1.11: we understand no critical extensions
    const rec = await resolveKey(resolver, h.kid);
    if (rec === "unavailable") { note("unavailable"); continue; }
    if (!rec || rec.key_id !== h.kid) { note("key_unknown"); continue; }
    if (rec.algorithm !== "ML-DSA-44") { note("bad_signature"); continue; }
    if ((expect.keyIds && !expect.keyIds.includes(rec.key_id)) || (expect.agentId !== undefined && rec.agent_id !== expect.agentId) ||
        (expect.owner !== undefined && rec.owner !== expect.owner)) { note("wrong_signer"); continue; }
    const status = keyRecordStatus(rec, now());
    if (status !== "active") { note(status === "revoked" ? "key_revoked" : "key_expired"); continue; }
    let sig: Uint8Array;
    try { sig = fromB64url(s.signature); } catch { note("bad_signature"); continue; }
    let good = false;
    try { good = ml_dsa44.verify(sig, signingInput(s.protected, card), rec.public_key); } catch { good = false; }
    if (good) return { ok: true, keyId: rec.key_id, agentId: rec.agent_id, owner: rec.owner };
    note("bad_signature");
  }
  return worst;
}
