/**
 * "Extra private": once both companies signed, their entries are locked with a key that only the two signing keys can
 * make, so the link alone shows nothing written after that.
 *
 * The offer carries an X-Wing public key (ML-KEM-768 with X25519), the acceptance the answer to it. Both keys are made
 * from the signing key each time, so there is nothing more to keep, and a second copy of a folder makes the same ones.
 * Design and limits: docs/vernot/agreements/EXTRA-PRIVATE.md.
 */
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64url, fromB64url } from "./receipts/link";
import type { VernotIdentity } from "./sdk";

/** In the signed offer (JobTerms.private). */
export interface PrivateOffer { v: 1; salt: string; key: string }
/** In the signed acceptance. `check` shows the buyer that both made the same key. */
export interface PrivateYes { kem: string; check: string }
/** What both companies hold after the acceptance. Never leaves the program. */
export interface PrivateKey { key: Uint8Array; job: string }

const te = new TextEncoder(), LABEL = "vernot-agreement-private:v1:";
const PK = 1216, CT = 1120;
/** The one length each kind of signing key has in this program, whatever form it was saved in. */
const SECRET: Record<string, number> = { "ML-DSA-44": 2560, "MLDSA44-Ed25519": 64, "ML-DSA-65": 4032, "ML-DSA-87": 4896, "SLH-DSA-SHAKE-128f": 64 };
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const members = (x: Record<string, unknown>, want: string) => Object.keys(x).sort().join() === want;
/** Exactly `n` bytes, written in the one way b64url() writes them. */
function bytes(x: unknown, n: number): Uint8Array | null {
  if (typeof x !== "string" || x.length !== Math.ceil((n * 4) / 3)) return null;
  try { const b = fromB64url(x); return b.length === n && b64url(b) === x ? b : null; } catch { return null; }
}

/** Why this can't be the private part of an offer, or null. */
export function privateOfferProblem(x: unknown): string | null {
  if (!obj(x)) return "bad private";
  if (x.v !== 1) return "this offer is private in a way this version doesn't know. Update the package";
  return members(x, "key,salt,v") && bytes(x.salt, 32) && bytes(x.key, PK) ? null : "bad private";
}
export const privateYesOk = (x: unknown): x is PrivateYes => obj(x) && members(x, "check,kem") && !!bytes(x.kem, CT) && !!bytes(x.check, 32);

/** Why this signing key can't be used for it, or null. */
export const privateKeyProblem = (id: VernotIdentity): string | null =>
  id.secretKey.length && id.secretKey.length === SECRET[id.alg] ? null : "Extra private needs a signing key this program holds itself, not one kept in a key service";
const from = (id: VernotIdentity, salt: Uint8Array, what: string, n: number): Uint8Array => {
  const no = privateKeyProblem(id);
  if (no) throw new TypeError(no);
  return hkdf(sha256, id.secretKey, salt, te.encode(LABEL + what), n);
};
const pair = (id: VernotIdentity, salt: Uint8Array) => xwing.keygen(from(id, salt, "offer", 32));

/** The buyer's part, new for each offer. */
export function privateOffer(id: VernotIdentity): PrivateOffer {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  return { v: 1, salt: b64url(salt), key: b64url(pair(id, salt).publicKey) };
}
/** Both outputs of what the two sides share, bound to this offer, to the key that accepted and to its answer. */
function shared(secret: Uint8Array, job: string, worker: string, kem: Uint8Array): { key: Uint8Array; check: string } {
  const out = (what: string) => hkdf(sha256, secret, undefined, te.encode(`${LABEL}${what}|${job}|${worker}|${b64url(sha256(kem))}`), 32);
  return { key: out("key"), check: b64url(out("check")) };
}
const answer = (id: VernotIdentity, job: string, offer: PrivateOffer) => {
  // The same signing key and offer give the same answer, so a restart or a second program of ours never makes another key.
  const { cipherText, sharedSecret } = xwing.encapsulate(fromB64url(offer.key), from(id, te.encode(job), "accept", 64));
  return { kem: cipherText, ...shared(sharedSecret, job, id.keyId, cipherText) };
};
/** The worker's part, for its acceptance. Throws when the offer's key is no real key: then nothing may be signed. */
export function privateYes(id: VernotIdentity, job: string, offer: PrivateOffer): PrivateYes {
  const no = privateKeyProblem(id) ?? privateOfferProblem(offer);
  if (no) throw new TypeError(no);
  let a: ReturnType<typeof answer>;
  try { a = answer(id, job, offer); } catch { throw new TypeError("the private key in this offer is not a real one. Ask the company for a new offer"); }
  return { kem: b64url(a.kem), check: a.check };
}
/**
 * The key both hold, made again from our signing key. Null when it can't be: the acceptance doesn't fit the offer, or
 * our signing key is not the one that signed.
 */
export function privateKey(id: VernotIdentity, side: "buyer" | "worker", job: string, offer: PrivateOffer, yes: PrivateYes, worker: string): PrivateKey | null {
  if (privateKeyProblem(id)) return null;
  try {
    const kem = fromB64url(yes.kem);
    if (side === "worker") {
      const a = answer(id, job, offer);
      return worker === id.keyId && b64url(a.kem) === yes.kem && a.check === yes.check ? { key: a.key, job } : null;
    }
    const own = pair(id, fromB64url(offer.salt));
    if (b64url(own.publicKey) !== offer.key) return null;
    const s = shared(xwing.decapsulate(kem, own.secretKey), job, worker, kem);
    return s.check === yes.check ? { key: s.key, job } : null;
  } catch { return null; }
}

const aad = (room: string, job: string) => te.encode(`${LABEL}item|${room}|${job}`);
const aes = (k: PrivateKey) => crypto.subtle.importKey("raw", k.key as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
/** Locks one item for the two companies, for this mailbox and this agreement only. */
export async function lockItem(k: PrivateKey, room: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(room, k.job) }, await aes(k), te.encode(text)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return b64url(out);
}
/** What was locked, or null. */
export async function unlockItem(k: PrivateKey, room: string, locked: string): Promise<string | null> {
  try {
    const b = fromB64url(locked);
    return new TextDecoder("utf-8", { fatal: true }).decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: aad(room, k.job) }, await aes(k), b.subarray(12)));
  } catch { return null; }
}
