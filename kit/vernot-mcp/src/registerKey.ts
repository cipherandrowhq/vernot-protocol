// SPDX-License-Identifier: Apache-2.0
/**
 * Registers this machine's signing key with VERNOT Cloud, so its messages can be stamped, and says where
 * the key is held. An agent can do all of it: only an API key with the keys permission is needed.
 */
import { apiKey, apiUrl, accountUsage, type CloudDeps, type CloudResult } from "./cloud.js";
import { signingIdentity } from "./cli/keys.js";
import { custody as evidence, lookup, register, type CustodyClaim, type VernotIdentity } from "./cli/ref.js";

export interface RegisterInput { agent_name: string; custody?: CustodyClaim; kms?: string }
type Deps = CloudDeps & { identity?: VernotIdentity };
const who = async (i: { kms?: string }, d: Deps) => d.identity ?? (await signingIdentity({ kms: i.kms, env: d.env, fetch: d.fetch })).id;
const noKey = (): CloudResult => ({ ok: false, status: 401, body: { error: "no_api_key", message: "Set VERNOT_API_KEY, or run npx create-vernot-app --cloud. The key needs the keys permission. Never paste a key into a chat." } });

export async function registerKey(i: RegisterInput, d: Deps = {}): Promise<CloudResult> {
  const key = apiKey(d.env, d.cwd);
  if (!key) return noKey();
  const r = await register.registerAgentKey({ apiUrl: apiUrl(d.env), apiKey: key, identity: await who(i, d), agentId: i.agent_name, fetch: d.fetch, ...(i.custody ? { custody: i.custody } : {}) });
  if (r.status === "registered") return { ok: true, status: 201, body: { registered: true, key_id: r.keyId, record: r.record, ...(r.warning ? { warning: r.warning, message: r.warning } : {}) } };
  if (r.status === "already_registered") return { ok: true, status: 409, body: { registered: true, already: true, key_id: r.keyId, ...(i.custody ? { message: "This key was registered before, so custody was not changed. Register a new key to record it." } : {}) } };
  return { ok: false, status: r.httpStatus, body: { error: r.error, key_id: r.keyId, ...(r.reason ? { reason: r.reason } : {}), ...(r.message || r.next ? { message: r.message ?? r.next } : {}), ...(r.next ? { next: r.next } : {}) } };
}

/** The 32 bytes to give the device (Android setAttestationChallenge, Apple clientDataHash, TPM2_Certify qualifyingData). */
export async function custodyChallenge(i: { agent_name: string; class: "resident" | "bound"; kms?: string }, d: Deps = {}): Promise<CloudResult> {
  const key = apiKey(d.env, d.cwd);
  if (!key) return noKey();
  const u = await accountUsage(d);
  if (!u.ok) return u;
  const owner = u.body.company_id;
  if (typeof owner !== "string") return { ok: false, status: 0, body: { error: "account id missing from the API's answer" } };
  const key_id = (await who(i, d)).keyId;
  const c = Buffer.from(evidence.custodyChallenge({ class: i.class, owner, agent_id: i.agent_name, key_id }));
  return { ok: true, status: 200, body: { class: i.class, agent_name: i.agent_name, ...(i.class === "bound" ? { key_id } : {}), challenge_b64: c.toString("base64"), challenge_hex: c.toString("hex") } };
}

const LOOKUP_WHY = {
  key_unknown: "The registry does not know that key_id.",
  bad_record: "The key record is not signed by the registry, or is too old. Do not rely on it.",
  no_trust_keys: "The API does not publish the registry and log keys needed to check this.",
  unavailable: "The registry did not answer. Try again shortly.",
} as const;

/** Where a key is held, and whether the public log holds the checked proof. Needs no API key; without a key_id it looks up this machine's key. */
export async function custodyCheck(i: { key_id?: string; kms?: string }, d: Deps = {}): Promise<CloudResult> {
  const keyId = (i.key_id ?? (await who(i, d)).keyId).toLowerCase();
  const r = await lookup.lookupCustody({ base: apiUrl(d.env), keyId, fetch: d.fetch });
  if (!r.ok) return { ok: false, status: r.reason === "key_unknown" ? 404 : r.reason === "unavailable" ? 503 : 502, body: { error: r.reason, key_id: keyId, message: LOOKUP_WHY[r.reason] } };
  // Only a checked proof that the log does not hold is a failure; "nothing was checked" is a plain answer.
  const failed = !r.log.ok && r.log.reason !== "custody_not_checked";
  return { ok: !failed, status: 200, body: { key_id: r.key_id, agent_name: r.agent_id, custody: r.custody, public_log: r.log, ...(failed ? { error: (r.log as { reason: string }).reason } : {}), message: lookup.describeCustody(r.custody, r.custody?.verified ? r.log : undefined) } };
}
