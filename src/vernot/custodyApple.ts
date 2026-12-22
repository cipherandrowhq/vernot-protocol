/**
 * Checks an Apple App Attest object (custody evidence format `apple`): Apple's certificate for a key made
 * in the Secure Enclave of an iPhone or iPad by a genuine copy of an app.
 *
 * It only proves the `bound` class. App Attest keys are P-256, so the attested key is never the VERNOT key
 * itself: it is another key in the chip, made for one VERNOT key id.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { custodyChallenge, eq, evidenceFail as fail, verifyPath, type CustodyBinding } from "./custodyEvidence";
import { body, der, kids, type Cert } from "./receipts/rfc3161";

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** Apple App Attestation Root CA, https://www.apple.com/certificateauthority/ (read 21 Dec 2026). */
export const APPLE_ROOTS: readonly Uint8Array[] = [
  b64("MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYwJAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwKQXBwbGUgSW5jLjETMBEGA1" +
    "UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNaFw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlvbiBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMw" +
    "EQYDVQQIDApDYWxpZm9ybmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdhNbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9auYe" +
    "n1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwMDaAAwZQIw" +
    "QgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijVoyFraWVIyd/dganmrduC1bmTBGwD"),
];
const NONCE = "1.2.840.113635.100.8.2", PLATFORM = "1.2.840.113635.100.8.7";
const text = new TextEncoder();
const PRODUCTION = new Uint8Array([...text.encode("appattest"), 0, 0, 0, 0, 0, 0, 0]);
const OBJECT_MAX = 16_384;

type Cbor = number | string | Uint8Array | Cbor[] | Map<string, Cbor>;
/** The part of CBOR an attestation object uses. Definite lengths, text map keys, nothing repeated. */
function cbor(b: Uint8Array): Cbor {
  let p = 0;
  const take = (n: number) => { if (n > b.length - p) throw new Error("cbor: truncated"); return b.subarray(p, (p += n)); };
  const read = (depth: number): Cbor => {
    if (depth > 4) throw new Error("cbor: too deep");
    const h = take(1)[0], major = h >> 5;
    let n = h & 31;
    if (n > 26) throw new Error("cbor: bad length");
    if (n >= 24) n = take(1 << (n - 24)).reduce((a, x) => a * 256 + x, 0);
    if (major === 0) return n;
    if (major === 2) return take(n).slice();
    if (major === 3) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(take(n));
    if (n > b.length) throw new Error("cbor: bad length");
    if (major === 4) return Array.from({ length: n }, () => read(depth + 1));
    if (major !== 5) throw new Error("cbor: unexpected type");
    const m = new Map<string, Cbor>();
    for (let i = 0; i < n; i++) {
      const k = read(depth + 1);
      if (typeof k !== "string" || m.has(k)) throw new Error("cbor: bad map key");
      m.set(k, read(depth + 1));
    }
    return m;
  };
  const v = read(0);
  if (p !== b.length) throw new Error("cbor: trailing bytes");
  return v;
}

/** The app and key an attestation object speaks for. */
export interface AppleAttestation {
  /** SHA-256 of the app id (team prefix, a dot, bundle id). */
  appIdHash: Uint8Array;
  keyId: Uint8Array;
}

/** Checks the object against Apple's root and the client data it was made over. */
export async function verifyAppleObject(object: Uint8Array, clientDataHash: Uint8Array, o: { nowMs: number; roots?: readonly Uint8Array[] }): Promise<AppleAttestation> {
  if (!(object instanceof Uint8Array) || object.length > OBJECT_MAX) fail("evidence_invalid", "the attestation object is missing or too long");
  let x5c: Uint8Array[], auth: Uint8Array;
  try {
    const top = cbor(object);
    if (!(top instanceof Map) || top.get("fmt") !== "apple-appattest") throw new Error("not an App Attest object");
    const stmt = top.get("attStmt"), a = top.get("authData");
    const c = stmt instanceof Map ? stmt.get("x5c") : undefined;
    if (!Array.isArray(c) || !c.every((x) => x instanceof Uint8Array) || !(a instanceof Uint8Array) || a.length < 87) throw new Error("missing members");
    x5c = c as Uint8Array[]; auth = a;
  } catch (e) { return fail("evidence_invalid", `the attestation object cannot be read: ${(e as Error).message}`); }
  const leaf = await verifyPath(x5c, { nowMs: o.nowMs, roots: o.roots ?? APPLE_ROOTS, max: 4 });
  let nonce: Uint8Array, point: Uint8Array;
  try { nonce = octets(leaf, NONCE); point = publicPoint(leaf); } catch (e) { return fail("evidence_invalid", `the certificate is not an App Attest certificate: ${(e as Error).message}`); }

  const joined = new Uint8Array(auth.length + clientDataHash.length);
  joined.set(auth); joined.set(clientDataHash, auth.length);
  if (!eq(nonce, sha256(joined))) fail("evidence_mismatch", "the evidence was made for another key, agent or account");
  // rpIdHash 0-31, flags 32, counter 33-36, aaguid 37-52, credential id length 53-54, credential id 55-86.
  if (!eq(auth.subarray(37, 53), PRODUCTION)) fail("evidence_not_hardware", "the app used Apple's development environment");
  if (auth.subarray(33, 37).some((x) => x)) fail("evidence_invalid", "the key was already used before it was attested");
  const keyId = sha256(point);
  if (auth[53] !== 0 || auth[54] !== 32 || !eq(auth.subarray(55, 87), keyId)) fail("evidence_mismatch", "the object names another key than its certificate");
  // A Mac needs a further check of who may use the key, which is not done here, so only phones and tablets pass.
  if (!has(leaf.exts.get(PLATFORM), text.encode("iphoneos"))) fail("evidence_not_hardware", "the proof is not from an iPhone or iPad");
  return { appIdHash: auth.slice(0, 32), keyId };
}

/** The octet string inside `SEQUENCE { [1] { OCTET STRING } }`. */
function octets(leaf: Cert, id: string): Uint8Array {
  const x = leaf.exts.get(id);
  if (!x) throw new Error("no nonce");
  const e = kids(x, kids(x, der(x))[0])[0];
  if (e.tag !== 0x04) throw new Error("bad nonce");
  return body(x, e);
}
/** The uncompressed point of a P-256 certificate key. */
function publicPoint(leaf: Cert): Uint8Array {
  const p = body(leaf.spki, kids(leaf.spki, der(leaf.spki))[1]).subarray(1);
  if (p.length !== 65 || p[0] !== 4) throw new Error("not a P-256 key");
  return p;
}
const has = (b: Uint8Array | undefined, w: Uint8Array) => b !== undefined && b.some((_, i) => i + w.length <= b.length && w.every((x, j) => x === b[i + j]));

/** Checks that the object was made on an iPhone or iPad for this VERNOT key id. */
export async function verifyAppleCustody(object: Uint8Array, b: CustodyBinding, o: { nowMs: number; roots?: readonly Uint8Array[] }): Promise<void> {
  if (b.class !== "bound") fail("evidence_invalid", "an App Attest proof is for class bound");
  await verifyAppleObject(object, custodyChallenge(b), o);
}
