/**
 * Registers an agent's public key with VERNOT Cloud, so its messages can be stamped (a stamp for an
 * unregistered key is refused with key_unknown). Reads the account id the proof must name from
 * GET /v1/account/usage, signs the proof of possession (spec 12.2) on this machine and sends
 * only the public key and the proof. The API key needs the "keys" permission.
 */
import { proveRegistration, type KeyAlgorithm } from "./registrationProof";
import type { VernotIdentity } from "./sdk";

export interface RegisterAgentKeyOptions {
  /** API base, e.g. https://api.vernot.dev */
  apiUrl: string;
  /** A VERNOT API key with the keys permission. */
  apiKey: string;
  identity: VernotIdentity;
  /** Your name for this agent, e.g. "freight-broker". Letters, digits and . _ : @ / - only. */
  agentId: string;
  fetch?: typeof fetch;
}

export type RegisterAgentKeyResult =
  | { status: "registered"; keyId: string; record: unknown }
  | { status: "already_registered"; keyId: string }
  | { status: "failed"; keyId: string; httpStatus: number; error: string; next?: string };

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

export async function registerAgentKey(o: RegisterAgentKeyOptions): Promise<RegisterAgentKeyResult> {
  const f = o.fetch ?? fetch;
  const base = o.apiUrl.replace(/\/+$/, "");
  const keyId = o.identity.keyId;
  if (!o.identity.secretKey?.length) throw new Error("registerAgentKey: this identity has no secret key here (KMS); register it from the dashboard's Agents page");
  const fail = async (r: Response): Promise<RegisterAgentKeyResult> => {
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: "failed", keyId, httpStatus: r.status, error: String(body.error ?? body.message ?? `http ${r.status}`), next: body.next as string | undefined };
  };
  const who = await f(`${base}/v1/account/usage`, { headers: { "X-API-Key": o.apiKey } });
  if (!who.ok) return fail(who);
  const owner = ((await who.json()) as { company_id?: string }).company_id;
  if (!owner) return { status: "failed", keyId, httpStatus: 0, error: "account id missing from /v1/account/usage (server older than 0.2.0)" };
  const algorithm = o.identity.alg as KeyAlgorithm;
  const pop = await proveRegistration({ public_key: o.identity.publicKey, algorithm, agent_id: o.agentId, owner, secretKey: o.identity.secretKey });
  const r = await f(`${base}/v1/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": o.apiKey },
    body: JSON.stringify({ public_key_b64: b64(o.identity.publicKey), algorithm, agent_id: o.agentId, pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } }),
  });
  if (r.status === 201) return { status: "registered", keyId, record: await r.json() };
  if (r.status === 409) return { status: "already_registered", keyId };
  return fail(r);
}
