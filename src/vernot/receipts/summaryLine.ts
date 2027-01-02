/**
 * Readable summaries: one short line an agent sends with a receipt, so its team can read what it did.
 *
 * The line is signed by the agent's own key together with the receipt's message_sha256, so a line can't be changed or
 * moved to another receipt. It is sent beside the stamp and never goes into the receipt or the public log.
 * Shared by the SDK, the API and the dashboard.
 */
import { bytesToHex } from "../codebook";
import { freshId, type VernotIdentity } from "../sdk";
import { isSignedJ, signJ, verifySignedJ, type SignedJ } from "../signedJ";
import type { KeyResolver } from "../verifier";
import { blindDigestHex, blindRequestOf, parseBlindRequest } from "./blind";

export const SUMMARY_TYPE = "agent_message";
export const SUMMARY_KEY = "vernot.summary";
export const SUMMARY_HEADER = "Vernot-Summary";
/** Longest line, in characters. A longer one is cut. */
export const SUMMARY_MAX = 200;
/** Longest header value: the line, its signature and the envelope, base64url. */
export const SUMMARY_HEADER_MAX = 8192;
const ANY = "0".repeat(64);

/** How long a card number that starts like this can be: Visa, Mastercard, Amex, Discover, Diners, JCB, UnionPay. */
const cardLengths = (d: string): number[] => {
  const n = Number(d.slice(0, 4));
  if (d[0] === "4") return [16, 19];
  if ((n >= 5100 && n < 5600) || (n >= 2221 && n <= 2720) || (n >= 3528 && n <= 3589)) return [16];
  if (/^3[47]/.test(d)) return [15];
  if (/^(30[0-5]|3[689])/.test(d)) return [14];
  return /^(6011|64[4-9]|65|62)/.test(d) ? [16, 17, 18, 19] : [];
};
const luhn = (d: string) => [...d].reverse().reduce((t, c, i) => { const x = Number(c) * (i % 2 ? 2 : 1); return t + (x > 9 ? x - 9 : x); }, 0) % 10 === 0;
/** Takes out numbers that look like payment cards, also written with spaces or dashes, and leaves the last four digits. */
export function hideCards(s: string): string {
  if (!/\d(?:[ -]?\d){13}/.test(s)) return s;
  let out = "";
  for (let i = 0; i < s.length;) {
    let digits = "", hit = 0;
    if (/\d/.test(s[i]) && !/\d/.test(s[i - 1] ?? "") && !/\d\.$/.test(s.slice(Math.max(0, i - 2), i))) {
      for (let j = i; j < s.length && digits.length < 19; j++) {
        if (/[ -]/.test(s[j]) && /\d/.test(s[j + 1] ?? "")) continue;
        if (!/\d/.test(s[j])) break;
        digits += s[j];
        if (digits.length >= 14 && !/\d/.test(s[j + 1] ?? "") && cardLengths(digits).includes(digits.length) && luhn(digits)) { hit = j + 1; break; }
      }
    }
    if (hit) { out += `(looks like a card number, ends ${digits.slice(-4)})`; i = hit; } else out += s[i++];
  }
  return out;
}

/** One line of plain text with no card numbers: no control or direction marks, single spaces, at most SUMMARY_MAX characters. Null when nothing is left. */
export const cleanSummary = (x: unknown): string | null => (typeof x === "string" ? plainLine(hideCards(x.replace(MARKS, ""))) : null);
const MARKS = /[\p{Cs}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
/** The same, whatever its numbers look like: for names that are compared. */
export function plainLine(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const s = [...x.replace(MARKS, "").replace(/[\p{Cc}\s]+/gu, " ").trim()];
  if (!s.length) return null;
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1).join("").trimEnd()}…` : s.join("");
}

const b64url = (t: string) => { let s = ""; for (const x of new TextEncoder().encode(t)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };

/** The message_sha256 a receipt for this wire will hold. */
export async function stampDigest(wire: Uint8Array, blind: boolean, signerPublicKey: Uint8Array): Promise<string> {
  if (blind) return blindDigestHex(parseBlindRequest(blindRequestOf(wire, signerPublicKey)).mu);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", wire as BufferSource)));
}

/** The signed line, as the Vernot-Summary header carries it. `line` must be clean. */
export async function signSummary(id: VernotIdentity, line: string, messageSha256: string, now: () => number = Date.now): Promise<string> {
  const env = await signJ({
    id: freshId("sum"), type: SUMMARY_TYPE, content: line, confidence: null,
    metadata: { [SUMMARY_KEY]: { v: 1, message_sha256: messageSha256 } }, timestamp: new Date(now()).toISOString(),
  }, { alg: id.alg, secretKey: id.secretKey, publicKey: id.publicKey, keySigner: id.keySigner }, ANY);
  return b64url(JSON.stringify(env));
}

export function parseSummaryHeader(h: unknown): SignedJ | null {
  if (typeof h !== "string" || h.length > SUMMARY_HEADER_MAX || !/^[A-Za-z0-9_-]+$/.test(h)) return null;
  try {
    const bin = atob(h.replace(/-/g, "+").replace(/_/g, "/"));
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    return isSignedJ(v) ? v : null;
  } catch { return null; }
}

/** The line, when the receipt's own signer signed it for exactly this receipt. Null otherwise. */
export async function checkSummary(env: unknown, receipt: { message_sha256: string; signer_key_id: string }, resolver: KeyResolver, now: () => number = Date.now): Promise<string | null> {
  if (!isSignedJ(env) || env.key_id !== receipt.signer_key_id || env.message?.type !== SUMMARY_TYPE) return null;
  const r = await verifySignedJ(env, { mode: "archive", resolver, recipientKeyIds: [], acceptBroadcast: true, now }).catch(() => null);
  if (!r?.verified) return null;
  const m = r.msg.metadata[SUMMARY_KEY] as { v?: unknown; message_sha256?: unknown } | undefined;
  if (m?.v !== 1 || m.message_sha256 !== receipt.message_sha256) return null;
  return cleanSummary(r.msg.content) === r.msg.content ? r.msg.content : null;
}
