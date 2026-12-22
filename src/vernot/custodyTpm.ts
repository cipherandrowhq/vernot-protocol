/**
 * Checks a TPM 2.0 key certification (custody evidence format `tpm2-certify`): the chip's attestation key
 * signs a statement, made by TPM2_Certify, that another key was made in the same chip and cannot leave it.
 * Give the 32-byte custody challenge as `qualifyingData`.
 *
 * It only proves the `bound` class: the certified key was made for one VERNOT key id. The attestation key
 * needs a certificate from a root we trust: Microsoft's for Windows machines, or a fleet owner's own when
 * the check is run by them.
 */
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { custodyChallenge, eq, evidenceFail as fail, verifyPath, type CustodyBinding } from "./custodyEvidence";
import { body, der, kids, oid, verifySig } from "./receipts/rfc3161";

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** Microsoft TPM Root Certificate Authority 2014, https://www.microsoft.com/pkiops/certs/ (read 21 Dec 2026). */
export const TPM_ROOTS: readonly Uint8Array[] = [
  b64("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"),
];
const AIK_USAGE = "2.23.133.8.3", SAN = "2.5.29.17", MANUFACTURER = "2.23.133.2.1";
// TPM 2.0 Library, Part 2: algorithm ids, the attestation magic, and TPMA_OBJECT bits.
const HASH: Record<number, (b: Uint8Array) => Uint8Array> = { 0x000b: sha256, 0x000c: sha384, 0x000d: sha512 };
const SIG: Record<number, Record<number, string>> = {
  0x0014: { 0x000b: "1.2.840.113549.1.1.11", 0x000c: "1.2.840.113549.1.1.12", 0x000d: "1.2.840.113549.1.1.13" }, // RSASSA
  0x0018: { 0x000b: "1.2.840.10045.4.3.2", 0x000c: "1.2.840.10045.4.3.3", 0x000d: "1.2.840.10045.4.3.4" }, // ECDSA
};
const GENERATED = 0xff544347, CERTIFY = 0x8017;
const FIXED_TPM = 1 << 1, FIXED_PARENT = 1 << 4, MADE_INSIDE = 1 << 5, SIGNS = 1 << 18;

function reader(b: Uint8Array) {
  let p = 0;
  const take = (n: number) => { if (n > b.length - p) throw new Error("truncated"); return b.subarray(p, (p += n)); };
  const num = (n: number) => take(n).reduce((a, x) => a * 256 + x, 0);
  return { take, num, sized: () => take(num(2)), end: () => { if (p !== b.length) throw new Error("trailing bytes"); } };
}

/** A TPMS_ATTEST made by TPM2_Certify. */
export function parseCertify(b: Uint8Array): { extraData: Uint8Array; name: Uint8Array } {
  const r = reader(b);
  if (r.num(4) !== GENERATED) throw new Error("not made by a TPM");
  if (r.num(2) !== CERTIFY) throw new Error("not a key certification");
  r.sized(); // who signed
  const extraData = r.sized();
  r.take(17 + 8); // clock and firmware version
  const name = r.sized();
  r.sized(); // qualified name
  r.end();
  return { extraData, name };
}

/** A TPMT_SIGNATURE, as the certificate signature algorithm and bytes that mean the same. */
function signature(b: Uint8Array): { alg: string; sig: Uint8Array } {
  const r = reader(b), scheme = r.num(2), alg = SIG[scheme]?.[r.num(2)];
  if (!alg) throw new Error("the signature must be RSASSA or ECDSA with SHA-256 or stronger");
  const int = (v: Uint8Array) => { let i = 0; while (i < v.length - 1 && !v[i]) i++; const t = v.subarray(i), pad = t[0] & 0x80 ? [0] : []; return [2, t.length + pad.length, ...pad, ...t]; };
  let sig: Uint8Array;
  if (scheme === 0x0014) sig = r.sized();
  else {
    const s = [...int(r.sized()), ...int(r.sized())];
    sig = new Uint8Array(s.length < 128 ? [0x30, s.length, ...s] : [0x30, 0x81, s.length, ...s]);
  }
  r.end();
  return { alg, sig };
}

/** The maker named in an attestation key certificate, for example "id:4E544300". */
function manufacturer(san: Uint8Array | undefined): string | undefined {
  if (!san) return undefined;
  for (const general of kids(san, der(san))) {
    if (general.tag !== 0xa4) continue;
    for (const set of kids(san, kids(san, general)[0])) for (const pair of kids(san, set)) {
      const [k, v] = kids(san, pair);
      if (oid(san, k) === MANUFACTURER) return new TextDecoder().decode(body(san, v));
    }
  }
  return undefined;
}

export interface TpmEvidence { x5c: Uint8Array[]; /** TPMS_ATTEST */ certInfo: Uint8Array; /** TPMT_PUBLIC of the certified key */ pubArea: Uint8Array; /** TPMT_SIGNATURE */ signature: Uint8Array }

/** Checks that the statement is a real chip's and was made for this VERNOT key id. */
export async function verifyTpmCustody(e: TpmEvidence, b: CustodyBinding, o: { nowMs: number; roots?: readonly Uint8Array[] }): Promise<void> {
  if (b.class !== "bound") fail("evidence_invalid", "a tpm2-certify proof is for class bound");
  if (![e.certInfo, e.pubArea, e.signature].every((x) => x instanceof Uint8Array && x.length <= 4096)) fail("evidence_invalid", "cert_info, pub_area and signature are needed");
  let made: ReturnType<typeof parseCertify>, s: ReturnType<typeof signature>, nameAlg: number, attributes: number;
  try {
    made = parseCertify(e.certInfo);
    s = signature(e.signature);
    const pub = reader(e.pubArea);
    pub.num(2); nameAlg = pub.num(2); attributes = pub.num(4);
  } catch (x) { return fail("evidence_invalid", `the TPM statement cannot be read: ${(x as Error).message}`); }
  const ak = await verifyPath(e.x5c, { nowMs: o.nowMs, roots: o.roots ?? TPM_ROOTS, max: 5 });
  let maker: string | undefined;
  try { maker = manufacturer(ak.exts.get(SAN)); } catch { /* refused below */ }
  if (!ak.eku.includes(AIK_USAGE) || !maker) fail("evidence_untrusted", "the first certificate is not for a TPM attestation key");
  if (maker!.toUpperCase() === "ID:4D534654") fail("evidence_not_hardware", "this is a virtual TPM, not a chip"); // "MSFT"
  if (!(await verifySig(ak.spki, s.alg, undefined, e.certInfo, s.sig))) fail("evidence_untrusted", "the statement is not signed by the attestation key");
  const h = HASH[nameAlg];
  if (!h || !eq(made.name, new Uint8Array([nameAlg >> 8, nameAlg & 255, ...h(e.pubArea)]))) fail("evidence_mismatch", "the statement is about another key");
  const need = FIXED_TPM | FIXED_PARENT | MADE_INSIDE | SIGNS;
  if ((attributes & need) !== need) fail("evidence_not_hardware", "the key must be a signing key made inside the TPM that cannot leave it");
  if (!eq(made.extraData, custodyChallenge(b))) fail("evidence_mismatch", "the evidence was made for another key, agent or account");
}
