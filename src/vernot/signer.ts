/**
 * Who signed a reply (spec 6.4, 6.5, x402 extension). A verified signature only shows that
 * some registered key signed; a client must also check it is the party it asked.
 */

/** The signer as verifyVernot reports it. */
export interface VerifiedSigner { keyId: string; agentId?: string; owner?: string }

/** The party a reply must come from: one of these key IDs, or this agent_id under this owner. */
export interface ExpectedSigner { keyIds?: string[]; agentId?: string; owner?: string }

export interface SignerCheck { signer: VerifiedSigner; expected: ExpectedSigner }

/** True when `got` is one of `want.keyIds`, or has both `want.agentId` and `want.owner`. An empty expectation never matches. */
export function signerMatches(got: VerifiedSigner, want: ExpectedSigner): boolean {
  if (!got || !want || typeof got.keyId !== "string" || got.keyId === "") return false;
  if (Array.isArray(want.keyIds) && want.keyIds.includes(got.keyId)) return true;
  return typeof want.agentId === "string" && want.agentId !== "" && typeof want.owner === "string" && want.owner !== ""
    && got.agentId === want.agentId && got.owner === want.owner;
}

export const signerOk = (c: SignerCheck | undefined): boolean => !!c && signerMatches(c.signer, c.expected);
