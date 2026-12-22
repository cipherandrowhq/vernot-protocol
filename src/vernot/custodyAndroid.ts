/**
 * Checks an Android key attestation (custody evidence format `android-key`): a certificate chain the
 * phone's secure hardware issued for a key it holds, up to one of Google's published roots.
 *
 * What it shows: the attested key was made in, and stays in, the StrongBox chip of a locked device that
 * booted verified software. Not that the app or the agent using it is honest.
 *
 * - `resident`: the attested key is the VERNOT key itself (ML-DSA, Android 17 and later).
 * - `bound`: the attested key is another key on the device, made for one VERNOT key id.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "./codebook";
import { custodyChallenge, eq, evidenceFail as fail, isCa, mlDsaKey, signedBy, type CustodyBinding } from "./custodyEvidence";
import { body, der, kids, parseCert, type Cert } from "./receipts/rfc3161";

/** SHA-256 of the SPKI of each root at https://android.googleapis.com/attestation/root (read 21 Dec 2026). */
export const ANDROID_ROOTS = [
  "feb2ea7551ee316ed4bb443c8293b884dbfdea40b603ee3e4f4a897e4580fbae", // RSA 4096
  "3ee44512a1af2beb39c889490c60ea3f82e43f5d5a5532f5ab9419f676cd07ec", // P-384, Key Attestation CA1
  "448683040b314116a2de8d318812da1d14ee2102a661859d8a8750ab1e4234c1", // ML-DSA-87, PQC Key Attestation CA1
];
const EXT = "1.3.6.1.4.1.11129.2.1.17";
const CHAIN_MAX = 8, CERT_MAX = 16_384;

export interface AndroidAttestation {
  version: number;
  /** 0 software, 1 trusted environment, 2 StrongBox: the lower of who attested and who holds the key. */
  securityLevel: number;
  challenge: Uint8Array;
  generated: boolean;
  signs: boolean;
  deviceLocked: boolean;
  verifiedBoot: boolean;
  spki: Uint8Array;
}

const int = (b: Uint8Array): number => {
  if (!b.length || b.length > 4 || b[0] & 0x80) throw new Error("der: bad integer");
  return b.reduce((a, x) => a * 256 + x, 0);
};

/** The `[n] EXPLICIT` members of an AuthorizationList. Its tag numbers go past 30, which `der` does not read. */
function authList(b: Uint8Array): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  for (let p = 0; p < b.length; ) {
    if ((b[p] & 0xe0) !== 0xa0) throw new Error("der: bad authorization list");
    let n = b[p] & 0x1f, q = p;
    if (n === 0x1f) {
      n = 0;
      let i = 0;
      do { q++; if (++i > 4 || q >= b.length) throw new Error("der: bad tag"); n = n * 128 + (b[q] & 0x7f); } while (b[q] & 0x80);
    }
    // The length and content, read as if behind a one byte tag.
    const one = b.slice(q);
    one[0] = 0xa0;
    const e = der(one);
    if (out.has(n)) throw new Error("der: repeated tag");
    out.set(n, body(one, e));
    p = q + e.end;
  }
  return out;
}

function parseExtension(leaf: Cert): AndroidAttestation {
  const x = leaf.exts.get(EXT)!, top = der(x);
  const f = kids(x, top);
  if (f.length !== 8 || top.end !== x.length) throw new Error("der: bad key description");
  const num = (i: number) => int(body(x, f[i]));
  const hw = authList(body(x, f[7]));
  const inner = (n: number) => { const v = hw.get(n); return v ? body(v, der(v)) : undefined; };
  const purposes = hw.get(1), rot = hw.get(704), origin = inner(702);
  let deviceLocked = false, verifiedBoot = false;
  if (rot) {
    const r = kids(rot, der(rot));
    deviceLocked = r[1].tag === 0x01 && body(rot, r[1])[0] === 0xff;
    verifiedBoot = r[2].tag === 0x0a && int(body(rot, r[2])) === 0;
  }
  return {
    version: num(0), securityLevel: Math.min(num(1), num(3)), challenge: body(x, f[4]),
    generated: origin !== undefined && int(origin) === 0,
    signs: purposes !== undefined && kids(purposes, der(purposes)).some((e) => int(body(purposes, e)) === 2),
    deviceLocked, verifiedBoot, spki: leaf.spki,
  };
}

export type RevokedSerials = (serialsHex: string[]) => Promise<boolean>;

/** The chain, leaf first, up to a pinned root. Throws CustodyEvidenceError. Does not look at who the key is for. */
export async function verifyAndroidChain(x5c: Uint8Array[], o: { nowMs: number; roots?: readonly string[]; revoked: RevokedSerials }): Promise<AndroidAttestation> {
  if (!Array.isArray(x5c) || x5c.length < 2 || x5c.length > CHAIN_MAX || !x5c.every((c) => c instanceof Uint8Array && c.length <= CERT_MAX)) fail("evidence_invalid", `the chain must hold 2 to ${CHAIN_MAX} certificates`);
  let certs: Cert[], att: AndroidAttestation;
  try {
    certs = x5c.map((c) => { if (der(c).end !== c.length) throw new Error("der: trailing bytes"); return parseCert(c); });
    if (!certs[0].exts.has(EXT)) throw new Error("no attestation in the first certificate");
    att = parseExtension(certs[0]);
  } catch (e) { return fail("evidence_invalid", `the certificate chain cannot be read: ${(e as Error).message}`); }
  const roots = o.roots ?? ANDROID_ROOTS, last = certs.length - 1;
  if (!roots.includes(bytesToHex(sha256(certs[last].spki)))) fail("evidence_untrusted", "the chain does not end at a Google attestation root");
  for (const [i, c] of certs.entries()) {
    if (i < last && (!eq(c.issuer, certs[i + 1].subject) || !(await signedBy(c, certs[i + 1])))) fail("evidence_untrusted", `certificate ${i + 1} is not signed by the next one`);
    // An attested key can sign too, so only the first certificate may carry an attestation and the rest must be CAs.
    if (i > 0 && (c.exts.has(EXT) || (i < last && !isCa(c)))) fail("evidence_untrusted", `certificate ${i + 1} may not issue attestations`);
    // The root is trusted by its key, and phones carry older copies of its certificate.
    if (i < last && (o.nowMs < c.notBefore || o.nowMs > c.notAfter)) fail("evidence_expired", `certificate ${i + 1} is not valid today; attest a new key on the device`);
  }
  let revoked: boolean;
  try { revoked = await o.revoked(certs.map((c) => bytesToHex(c.serial).replace(/^0+(?=.)/, ""))); }
  catch { return fail("evidence_unavailable", "Google's revocation list could not be read; try again"); }
  if (revoked) fail("evidence_revoked", "Google revoked a certificate in this chain");
  return att;
}

/** Checks that the evidence is StrongBox hardware on a sound device and belongs to this VERNOT key. */
export async function verifyAndroidCustody(x5c: Uint8Array[], b: CustodyBinding, o: { nowMs: number; roots?: readonly string[]; revoked: RevokedSerials }): Promise<void> {
  const a = await verifyAndroidChain(x5c, o);
  if (a.securityLevel !== 2) fail("evidence_not_hardware", "the key is not in a StrongBox chip");
  if (!a.generated || !a.signs) fail("evidence_not_hardware", "the key must be a signing key made inside the chip, not imported");
  if (!a.deviceLocked || !a.verifiedBoot) fail("evidence_not_hardware", "the device is unlocked or did not boot verified software");
  if (!eq(a.challenge, custodyChallenge(b))) fail("evidence_mismatch", "the evidence was made for another key, agent or account");
  if (b.class === "resident") {
    const k = mlDsaKey(a.spki);
    if (!k || bytesToHex(sha256(k.key)) !== b.key_id) fail("evidence_mismatch", "the attested key is not the key being registered");
  }
}

const STATUS_URL = "https://android.googleapis.com/attestation/status";
/** Google's published list of revoked attestation certificates. Throws when it cannot be read. */
export function androidRevocations(fetchImpl: typeof fetch = fetch): RevokedSerials {
  return async (serials) => {
    const r = await fetchImpl(STATUS_URL, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    const { entries } = await r.json() as { entries?: Record<string, unknown> };
    if (!entries || typeof entries !== "object") throw new Error("bad list");
    // The list holds lower-case hex serials and, for older ones, decimal.
    return serials.some((s) => Object.hasOwn(entries, s) || Object.hasOwn(entries, BigInt(`0x${s}`).toString()));
  };
}
