/** What every hardware proof check shares: the challenge that names a VERNOT key, and certificate paths. */
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { jcs } from "./jcs";
import { body, der, kids, oid, parseCert, verifySig, type Cert } from "./receipts/rfc3161";

export class CustodyEvidenceError extends Error {
  constructor(readonly code: "evidence_invalid" | "evidence_untrusted" | "evidence_expired" | "evidence_revoked" | "evidence_mismatch" | "evidence_not_hardware" | "evidence_unavailable", message: string) {
    super(message);
    this.name = "CustodyEvidenceError";
  }
}
export const evidenceFail = (code: CustodyEvidenceError["code"], message: string): never => { throw new CustodyEvidenceError(code, message); };

const ML_DSA: Record<string, typeof ml_dsa44> = { "2.16.840.1.101.3.4.3.17": ml_dsa44, "2.16.840.1.101.3.4.3.18": ml_dsa65, "2.16.840.1.101.3.4.3.19": ml_dsa87 };
const CUSTODY_CONTEXT = "vernot-custody-v1";
const BASIC = "2.5.29.19", KEY_USAGE = "2.5.29.15";

export interface CustodyBinding { class: "resident" | "bound"; owner: string; agent_id: string; key_id: string }

/**
 * The 32 bytes to give the device as the attestation challenge. A resident key has no id until it exists,
 * so its challenge names the owner and agent, and the attested key itself must hash to the key id.
 */
export function custodyChallenge(b: CustodyBinding): Uint8Array {
  const o = { class: b.class, owner: b.owner, agent_id: b.agent_id, ...(b.class === "bound" ? { key_id: b.key_id } : {}) };
  return sha256(new TextEncoder().encode(`${CUSTODY_CONTEXT}\n${jcs(o)}`));
}

/** The raw public key of an ML-DSA SPKI, or null for another algorithm. */
export function mlDsaKey(spki: Uint8Array): { alg: string; key: Uint8Array } | null {
  const [a, k] = kids(spki, der(spki));
  const alg = oid(spki, kids(spki, a)[0]);
  return ML_DSA[alg] ? { alg, key: body(spki, k).slice(1) } : null;
}

/** Whether the issuer's key signed this certificate. */
export async function signedBy(cert: Cert, issuer: Cert): Promise<boolean> {
  const pq = ML_DSA[cert.sigAlg];
  if (!pq) return verifySig(issuer.spki, cert.sigAlg, undefined, cert.tbs, cert.sig);
  const k = mlDsaKey(issuer.spki);
  try { return k?.alg === cert.sigAlg && pq.verify(cert.sig, cert.tbs, k.key); } catch { return false; }
}

/** Whether a certificate may issue others. One whose extensions cannot be read may not. */
export function isCa(c: Cert): boolean {
  const b = c.exts.get(BASIC), u = c.exts.get(KEY_USAGE);
  if (!b) return false;
  try {
    const ca = kids(b, der(b))[0];
    if (!ca || ca.tag !== 0x01 || body(b, ca)[0] !== 0xff) return false;
    return !u || (body(u, der(u))[1] & 0x04) !== 0; // keyCertSign
  } catch { return false; }
}

export const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * A chain sent without its root, leaf first, checked up to one of the given root certificates. For vendors
 * whose devices leave the root out. Android's chains carry theirs and have more rules: see custodyAndroid.
 */
export async function verifyPath(x5c: Uint8Array[], o: { nowMs: number; roots: readonly Uint8Array[]; max: number }): Promise<Cert> {
  if (!Array.isArray(x5c) || x5c.length < 1 || x5c.length > o.max || !x5c.every((c) => c instanceof Uint8Array && c.length <= 16_384)) evidenceFail("evidence_invalid", `the chain must hold 1 to ${o.max} certificates`);
  let certs: Cert[];
  try { certs = x5c.map((c) => { if (der(c).end !== c.length) throw new Error("der: trailing bytes"); return parseCert(c); }); }
  catch (e) { return evidenceFail("evidence_invalid", `the certificate chain cannot be read: ${(e as Error).message}`); }
  const roots = o.roots.map(parseCert);
  // A device may send the root too. It is trusted by being pinned, not by being sent.
  if (certs.length > 1 && roots.some((r) => eq(r.raw, certs[certs.length - 1].raw))) certs.pop();
  if (isCa(certs[0])) evidenceFail("evidence_untrusted", "the first certificate is a certificate authority");
  for (const [i, c] of certs.entries()) {
    if (i > 0 && !isCa(c)) evidenceFail("evidence_untrusted", `certificate ${i + 1} may not issue others`);
    const issuers = i + 1 < certs.length ? [certs[i + 1]] : roots;
    let ok = false;
    for (const p of issuers) if (eq(c.issuer, p.subject) && await signedBy(c, p)) ok = true;
    if (!ok) evidenceFail("evidence_untrusted", i + 1 < certs.length ? `certificate ${i + 1} is not signed by the next one` : "the chain does not end at a root we trust");
    if (o.nowMs < c.notBefore || o.nowMs > c.notAfter) evidenceFail("evidence_expired", `certificate ${i + 1} is not valid today; make a new proof on the device`);
  }
  return certs[0];
}
