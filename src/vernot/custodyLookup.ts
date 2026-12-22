/**
 * Looks up one key at a registry and says where it is held, and whether the public log holds the checked
 * proof (custodyLog.ts). Open routes only: no API key. Pass `trust` to use keys you pinned (a trust file or
 * a snapshot); without it the keys are the ones the API publishes at /api/vernot/trust-keys.
 */
import type { KeyCustody } from "./custody";
import { checkCustodyLog, CUSTODY_LOG_REASONS, type CustodyLogCheck, type CustodyLogProof } from "./custodyLog";
import { fromB64url } from "./mcpEnvelope";
import { verifySignedRecord, type SignedRecord } from "./registryAuthority";

interface Pin { public_key?: string; origin?: string }
export interface CustodyLookupTrust { registry?: Pin | null; revocation_log?: Pin | null }
export type CustodyLookup =
  | { ok: false; reason: "key_unknown" | "bad_record" | "no_trust_keys" | "unavailable" }
  | { ok: true; key_id: string; agent_id: string; custody: KeyCustody | null; log: CustodyLogCheck; keys_from: "you" | "published" };

const pk = (p: Pin | null | undefined) => { try { const b = fromB64url(p!.public_key!); return b.length === 1312 ? b : null; } catch { return null; } };

/** `base` is the API's address, e.g. https://api.example.com. Never throws. */
export async function lookupCustody(o: { base: string; keyId: string; trust?: CustodyLookupTrust; size?: number; fetch?: typeof fetch; nowMs?: number }): Promise<CustodyLookup> {
  const get = async (path: string) => {
    const r = await (o.fetch ?? fetch)(`${o.base.replace(/\/$/, "")}/api/vernot/${path}`, { headers: { Accept: "application/json" }, redirect: "error" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`answered ${r.status}`);
    return r.json() as Promise<unknown>;
  };
  const now = o.nowMs ?? Date.now();
  if (!/^[0-9a-f]{64}$/.test(o.keyId)) return { ok: false, reason: "key_unknown" };
  try {
    const trust = o.trust ?? ((await get("trust-keys")) as CustodyLookupTrust | null);
    const registry = pk(trust?.registry);
    if (!registry) return { ok: false, reason: "no_trust_keys" };
    const signed = (await get(`public-keys/${o.keyId}?signed=1`)) as SignedRecord | null;
    if (!signed) return { ok: false, reason: "key_unknown" };
    const rec = await verifySignedRecord(signed, registry, o.keyId, now).catch(() => null);
    if (!rec) return { ok: false, reason: "bad_record" };
    const base = { ok: true as const, key_id: rec.key_id, agent_id: rec.agent_id, custody: rec.vernot_custody ?? null, keys_from: o.trust ? "you" as const : "published" as const };
    if (!rec.vernot_custody?.verified) return { ...base, log: { ok: false, reason: "custody_not_checked" } };
    const publicKey = pk(trust!.revocation_log), origin = trust!.revocation_log?.origin;
    if (!publicKey || !origin) return { ok: false, reason: "no_trust_keys" };
    const proof = (await get(`public-keys/${o.keyId}/custody-log${o.size === undefined ? "" : `?size=${o.size}`}`)) as CustodyLogProof | null;
    return { ...base, log: checkCustodyLog(rec, proof, { publicKey, origin }, now) };
  } catch { return { ok: false, reason: "unavailable" }; }
}

const KIND: Record<string, string> = { kms: "a cloud key service (KMS)", hsm: "a hardware security module", secure_enclave: "an Apple Secure Enclave", strongbox: "an Android phone's StrongBox chip", tpm2: "a TPM chip" };
const day = (t: string) => `${t.slice(0, 16).replace("T", " ")} UTC`;

/** One plain sentence or two for a person. Says what was checked and never more. */
export function describeCustody(custody: KeyCustody | null | undefined, log?: CustodyLogCheck): string {
  if (!custody) return "The key's owner has not said where it is kept.";
  if (custody.class === "software") return "Kept in software, by the owner's own statement.";
  const where = custody.class === "resident" ? `The signing key is kept in ${KIND[custody.kind!]}` : `The signing key is tied to a second key kept in ${KIND[custody.kind!]}`;
  if (!custody.verified) return `${where}, by the owner's own statement. No maker's proof was checked.`;
  const checked = `${where}. The registry checked the hardware maker's proof on ${day(custody.verified_at!)}`;
  if (!log) return `${checked}.`;
  return log.ok ? `${checked}, and the public log has held that check since ${day(log.logged_at)}.` : `${checked}, but that is not confirmed by the public log: ${CUSTODY_LOG_REASONS[log.reason]}.`;
}
