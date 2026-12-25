/**
 * Registers an agent's public key with VERNOT Cloud, so its messages can be stamped (a stamp for an
 * unregistered key is refused with key_unknown). Reads the account id the proof must name from
 * GET /v1/account/usage, signs the proof of possession (spec 12.2) on this machine and sends
 * only the public key and the proof. The API key needs the "keys" permission.
 */
import { proveRegistration, registrationClaimBytes, REGISTER_POP_CONTEXT, type KeyAlgorithm } from "./registrationProof";
import { signWith } from "./kms/mlDsaSigner";
import { custodyChallenge, type CustodyBinding } from "./custodyEvidence";
import type { CustodyKind } from "./custody";
import type { VernotIdentity } from "./sdk";
import { cleanApiKey } from "./apiKey";

/** The hardware maker's proof, all values base64. Spec 12.2.1 says how to make each one. */
export type CustodyEvidence =
  | { format: "android-key"; x5c: string[] }
  | { format: "apple"; attestation_object: string }
  | { format: "tpm2-certify"; x5c: string[]; cert_info: string; pub_area: string; signature: string };

/** Where the key is held. Without `evidence` it is recorded as your own statement, not as checked. */
export type CustodyClaim =
  | { class: "software"; hide_in_receipts?: boolean }
  | { class: "resident" | "bound"; kind: CustodyKind; evidence?: CustodyEvidence; hide_in_receipts?: boolean };

/** What a proof must name: `challenge(class)` is the 32 bytes to give the device. */
export interface CustodyRequest { owner: string; agent_id: string; key_id: string; challenge(c: CustodyBinding["class"]): Uint8Array }

export interface RegisterAgentKeyOptions {
  /** API base, e.g. https://api.vernot.dev */
  apiUrl: string;
  /** A VERNOT API key with the keys permission. */
  apiKey: string;
  identity: VernotIdentity;
  /**
   * The signed formats this key may use (spec 12.2). Leave it out for ordinary messages. To stamp batches or
   * streams list them, for example ["NQ2", "SJ1", "NB", "NS"]: ML-DSA-44 keys only, and set when the key is registered.
   */
  formats?: string[];
  /** Your name for this agent, e.g. "freight-broker". Letters, digits and . _ : @ / - only. */
  agentId: string;
  /** Optional: where the key is held, or a function that makes the proof once the account id is known. */
  custody?: CustodyClaim | ((r: CustodyRequest) => CustodyClaim | Promise<CustodyClaim>);
  fetch?: typeof fetch;
}

export type RegisterAgentKeyResult =
  /** `warning`: custody was sent, but the service did not record it (it does not support custody yet). The key itself is registered. */
  | { status: "registered"; keyId: string; record: unknown; warning?: string }
  | { status: "already_registered"; keyId: string }
  | { status: "failed"; keyId: string; httpStatus: number; error: string; reason?: string; message?: string; next?: string };

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

const CUSTODY_NOT_RECORDED = "The key is registered, but the service did not record where it is held: this server does not take custody yet. Register a new key with custody once it does.";

export async function registerAgentKey(o: RegisterAgentKeyOptions): Promise<RegisterAgentKeyResult> {
  const f = o.fetch ?? fetch;
  const base = o.apiUrl.replace(/\/+$/, "");
  const keyId = o.identity.keyId;
  const apiKey = cleanApiKey(o.apiKey);
  const signer = o.identity.keySigner;
  if (!signer && !o.identity.secretKey?.length) throw new Error("registerAgentKey: this identity has no secret key and no key signer");
  const fail = async (r: Response): Promise<RegisterAgentKeyResult> => {
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const text = (k: "reason" | "message" | "next") => (typeof body[k] === "string" ? { [k]: body[k] as string } : {});
    return { status: "failed", keyId, httpStatus: r.status, error: String(body.error ?? body.message ?? `http ${r.status}`), ...text("reason"), ...text("message"), ...text("next") };
  };
  const unreachable = (e: unknown): RegisterAgentKeyResult => ({ status: "failed", keyId, httpStatus: 0, error: `could not reach ${base}: ${(e as Error)?.message ?? e}`, next: "Check the connection, then run it again. Registering twice is fine." });
  let who: Response, r: Response;
  try { who = await f(`${base}/v1/account/usage`, { headers: { "X-API-Key": apiKey } }); } catch (e) { return unreachable(e); }
  if (!who.ok) return fail(who);
  const owner = ((await who.json()) as { company_id?: string }).company_id;
  if (!owner) return { status: "failed", keyId, httpStatus: 0, error: "account id missing from /v1/account/usage (server older than 0.2.0)" };
  const algorithm = o.identity.alg as KeyAlgorithm;
  const custody = typeof o.custody === "function"
    ? await o.custody({ owner, agent_id: o.agentId, key_id: keyId, challenge: (c) => custodyChallenge({ class: c, owner, agent_id: o.agentId, key_id: keyId }) })
    : o.custody;
  let pop: { issued_at: string; signature: Uint8Array };
  if (signer) {
    const issued_at = new Date().toISOString();
    pop = { issued_at, signature: await signWith(signer, registrationClaimBytes({ owner, agent_id: o.agentId, key_id: keyId, algorithm, issued_at }), REGISTER_POP_CONTEXT) };
  } else pop = await proveRegistration({ public_key: o.identity.publicKey, algorithm, agent_id: o.agentId, owner, secretKey: o.identity.secretKey });
  try { r = await f(`${base}/v1/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
    body: JSON.stringify({ public_key_b64: b64(o.identity.publicKey), algorithm, agent_id: o.agentId, ...(o.formats ? { formats: o.formats } : {}), pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) }, ...(custody ? { custody } : {}) }),
  }); } catch (e) { return unreachable(e); }
  if (r.status === 201) {
    const record = (await r.json()) as { vernot_custody?: unknown } | null;
    return { status: "registered", keyId, record, ...(custody && !record?.vernot_custody ? { warning: CUSTODY_NOT_RECORDED } : {}) };
  }
  if (r.status === 409) return { status: "already_registered", keyId };
  return fail(r);
}
