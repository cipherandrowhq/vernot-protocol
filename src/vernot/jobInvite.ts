/**
 * The invite in an open offer's link, and the code that can go with it. The invite is a signing key made for that one
 * offer. Without a code the link alone gives it. With one, both are needed: a code is short, so each guess is made slow.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64url, fromB64url } from "./receipts/link";
import { createIdentity, type VernotIdentity } from "./sdk";

const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ", INFO = new TextEncoder().encode("vernot-invite-1");
/** Eight letters and numbers without look-alikes, like K7QF-2MXR. */
export function newOfferCode(): string {
  const out: string[] = [];
  while (out.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < 8) out.push(LETTERS[b % 31]);
  return `${out.slice(0, 4).join("")}-${out.slice(4).join("")}`;
}
export const newInviteSeed = (): string => b64url(crypto.getRandomValues(new Uint8Array(32)));
/** The invite's signing key, from the seed in the link and the code, typed in any case and with or without the dash. */
export async function inviteIdentity(seed: string, code?: string): Promise<VernotIdentity> {
  const s = fromB64url(seed), c = code?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 32) throw new TypeError("bad invite");
  return createIdentity({ seed: c === undefined ? hkdf(sha256, s, undefined, INFO, 32) : await scryptAsync(new TextEncoder().encode(c), new Uint8Array([...INFO, ...s]), { N: 2 ** 15, r: 8, p: 1, dkLen: 32 }) });
}
