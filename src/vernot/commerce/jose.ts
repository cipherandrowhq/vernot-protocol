/**
 * Algorithm-agile JOSE verification for the commerce bindings (AP2, UCP, ACP).
 *
 * VERNOT does not replace a protocol's own signatures: it verifies them and records
 * the result. So this verifier takes whatever the protocol signs with today (ES256,
 * ES384, EdDSA) and what it is likely to add next (ML-DSA in JOSE, `kty: "AKP"`,
 * draft-ietf-cose-dilithium), selected by the JWK and the JWS `alg`.
 */
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { b64url, fromB64url } from "../mcpEnvelope";

export { b64url, fromB64url };

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface Jwk {
  kty: string;
  kid?: string;
  alg?: string;
  crv?: string;
  x?: string;
  y?: string;
  /** AKP (ML-DSA) public key, draft-ietf-cose-dilithium. */
  pub?: string;
  use?: string;
  key_ops?: string[];
  [k: string]: unknown;
}

/** JWS `alg` values this verifier knows. Callers still pass the subset their protocol allows. */
export const JOSE_ALGS = ["ES256", "ES384", "ES512", "EdDSA", "Ed25519", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"] as const;
export type JoseAlg = (typeof JOSE_ALGS)[number];

/** Classical algorithms a quantum computer breaks. Used to label evidence, never to refuse. */
export const QUANTUM_VULNERABLE: ReadonlySet<string> = new Set(["ES256", "ES384", "ES512", "EdDSA", "Ed25519", "RS256", "PS256"]);

const EC_FOR: Record<string, { crv: string; hash: string; size: number }> = {
  ES256: { crv: "P-256", hash: "SHA-256", size: 64 },
  ES384: { crv: "P-384", hash: "SHA-384", size: 96 },
  ES512: { crv: "P-521", hash: "SHA-512", size: 132 },
};
const MLDSA = { "ML-DSA-44": ml_dsa44, "ML-DSA-65": ml_dsa65, "ML-DSA-87": ml_dsa87 } as const;

/** Is this JWK usable to verify a signature (RFC 7517 4.2, 4.3)? */
export function jwkCanVerify(k: Jwk): boolean {
  if (k.use === "enc") return false;
  if (Array.isArray(k.key_ops) && !k.key_ops.includes("verify")) return false;
  return true;
}

/**
 * Verifies `sig` over `input` with `jwk` under `alg`. False on any mismatch between the
 * key and the algorithm (no algorithm confusion), on a bad signature, or on an algorithm
 * the runtime does not support.
 */
export async function verifyJose(alg: string, jwk: Jwk, input: Uint8Array, sig: Uint8Array): Promise<boolean> {
  if (!jwkCanVerify(jwk)) return false;
  if (jwk.alg !== undefined && jwk.alg !== alg && !(alg === "EdDSA" && jwk.alg === "Ed25519") && !(alg === "Ed25519" && jwk.alg === "EdDSA")) return false;
  try {
    const ec = EC_FOR[alg];
    if (ec) {
      if (jwk.kty !== "EC" || jwk.crv !== ec.crv || typeof jwk.x !== "string" || typeof jwk.y !== "string") return false;
      if (sig.length !== ec.size) return false;
      const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: ec.crv, x: jwk.x, y: jwk.y, ext: true }, { name: "ECDSA", namedCurve: ec.crv }, false, ["verify"]);
      return await crypto.subtle.verify({ name: "ECDSA", hash: ec.hash }, key, sig, input);
    }
    if (alg === "EdDSA" || alg === "Ed25519") {
      if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") return false;
      return ed25519.verify(sig, input, fromB64url(jwk.x), { zip215: false });
    }
    if (alg in MLDSA) {
      if (jwk.kty !== "AKP" || typeof jwk.pub !== "string") return false;
      return MLDSA[alg as keyof typeof MLDSA].verify(sig, input, fromB64url(jwk.pub));
    }
  } catch {
    return false;
  }
  return false;
}

/** RFC 7638 thumbprint (base64url SHA-256). AKP members follow draft-ietf-cose-dilithium. */
export function jwkThumbprint(k: Jwk): string {
  let req: Record<string, unknown>;
  if (k.kty === "EC") req = { crv: k.crv, kty: k.kty, x: k.x, y: k.y };
  else if (k.kty === "OKP") req = { crv: k.crv, kty: k.kty, x: k.x };
  else if (k.kty === "AKP") req = { alg: k.alg, kty: k.kty, pub: k.pub };
  else throw new Error("unsupported_key");
  if (Object.values(req).some((v) => typeof v !== "string")) throw new Error("invalid_key");
  return b64url(sha256(te.encode(JSON.stringify(req))));
}

export interface CompactJws {
  header: Record<string, unknown>;
  payload: Record<string, unknown> | null;
  /** The exact bytes that were signed: ASCII(header "." payload). */
  signingInput: Uint8Array;
  signature: Uint8Array;
  raw: string;
}

const jsonObj = (seg: string): Record<string, unknown> => {
  const v = JSON.parse(td.decode(fromB64url(seg)));
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("invalid_message: JOSE segment is not an object");
  return v as Record<string, unknown>;
};

/** Parses a compact JWS. A detached JWS (`h..s`) has payload null until the caller supplies one. */
export function parseCompactJws(raw: string, detachedPayload?: Uint8Array): CompactJws {
  const parts = raw.split(".");
  if (parts.length !== 3) throw new Error("invalid_message: JWS must have three parts");
  const [h, p, s] = parts;
  const header = jsonObj(h);
  if (header.crit !== undefined) throw new Error("invalid_message: crit not supported");
  let payloadSeg = p;
  if (p === "") {
    if (!detachedPayload) throw new Error("invalid_message: detached JWS needs its payload");
    payloadSeg = b64url(detachedPayload);
  }
  const payload = detachedPayload ? null : jsonObj(payloadSeg);
  return { header, payload, signingInput: te.encode(`${h}.${payloadSeg}`), signature: fromB64url(s), raw };
}

export type JwsVerdict =
  | { ok: true; alg: string; kid: string | null; thumbprint: string; quantumSafe: boolean }
  | { ok: false; reason: "alg_not_allowed" | "key_unknown" | "bad_signature" | "invalid_message" };

/**
 * Verifies a parsed JWS. `allowed` is the protocol's algorithm policy; `resolveKey` maps the
 * header (kid, jwk, x5c...) to a key the caller trusts. The header is never trusted on its own.
 */
export async function verifyJws(
  jws: CompactJws, allowed: readonly string[], resolveKey: (header: Record<string, unknown>) => Promise<Jwk | null> | Jwk | null,
): Promise<JwsVerdict> {
  const alg = jws.header.alg;
  if (typeof alg !== "string" || alg === "none") return { ok: false, reason: "invalid_message" };
  if (!allowed.includes(alg)) return { ok: false, reason: "alg_not_allowed" };
  const key = await resolveKey(jws.header);
  if (!key) return { ok: false, reason: "key_unknown" };
  if (!(await verifyJose(alg, key, jws.signingInput, jws.signature))) return { ok: false, reason: "bad_signature" };
  return { ok: true, alg, kid: typeof jws.header.kid === "string" ? jws.header.kid : null, thumbprint: jwkThumbprint(key), quantumSafe: !QUANTUM_VULNERABLE.has(alg) };
}

/** Hash named by an SD-JWT `_sd_alg` (RFC 9901), sha-256 when absent. */
export function sdHashFn(sdAlg: unknown): (b: Uint8Array) => Uint8Array {
  if (sdAlg === undefined || sdAlg === null || sdAlg === "sha-256") return sha256;
  if (sdAlg === "sha-384") return sha384;
  if (sdAlg === "sha-512") return sha512;
  throw new Error("invalid_message: unsupported _sd_alg");
}

/** base64url(hash(ASCII(value))): the form of sd_hash, checkout_hash and receipt references. */
export const hashAscii = (value: string, sdAlg?: unknown): string => b64url(sdHashFn(sdAlg)(te.encode(value)));

/** b64url SHA-256 of bytes or UTF-8 text. */
export const sha256b64 = (v: Uint8Array | string): string => b64url(sha256(typeof v === "string" ? te.encode(v) : v));

// ─── Signing, for tests and for parties that use this module to sign ─────────

export interface JoseSigner { alg: JoseAlg; kid?: string; sign(input: Uint8Array): Promise<Uint8Array>; publicJwk: Jwk }

/** A signer backed by WebCrypto (EC) or noble (Ed25519, ML-DSA). */
export async function generateJoseSigner(alg: JoseAlg, kid?: string): Promise<JoseSigner> {
  const ec = EC_FOR[alg];
  if (ec) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: ec.crv }, true, ["sign", "verify"]) as CryptoKeyPair;
    const pub = await crypto.subtle.exportKey("jwk", kp.publicKey) as JsonWebKey;
    const publicJwk: Jwk = { kty: "EC", crv: ec.crv, x: pub.x!, y: pub.y!, alg, ...(kid ? { kid } : {}) };
    return { alg, kid, publicJwk, sign: async (m) => new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: ec.hash }, kp.privateKey, m)) };
  }
  if (alg === "EdDSA" || alg === "Ed25519") {
    const sk = ed25519.utils.randomSecretKey();
    const publicJwk: Jwk = { kty: "OKP", crv: "Ed25519", x: b64url(ed25519.getPublicKey(sk)), alg, ...(kid ? { kid } : {}) };
    return { alg, kid, publicJwk, sign: async (m) => ed25519.sign(m, sk) };
  }
  const k = MLDSA[alg as keyof typeof MLDSA].keygen();
  const publicJwk: Jwk = { kty: "AKP", alg, pub: b64url(k.publicKey), ...(kid ? { kid } : {}) };
  return { alg, kid, publicJwk, sign: async (m) => MLDSA[alg as keyof typeof MLDSA].sign(m, k.secretKey) };
}

/** Compact JWS over a JSON payload (or detached over raw bytes when `detached` is set). */
export async function signCompactJws(signer: JoseSigner, header: Record<string, unknown>, payload: Uint8Array, detached = false): Promise<string> {
  const h = b64url(te.encode(JSON.stringify({ alg: signer.alg, ...(signer.kid ? { kid: signer.kid } : {}), ...header })));
  const p = b64url(payload);
  const s = b64url(await signer.sign(te.encode(`${h}.${p}`)));
  return detached ? `${h}..${s}` : `${h}.${p}.${s}`;
}
