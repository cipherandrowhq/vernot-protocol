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

/** One line of plain text: no control or direction marks, single spaces, at most SUMMARY_MAX characters. Null when nothing is left. */
export function cleanSummary(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const s = [...x.replace(/[\p{Cs}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim()];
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
