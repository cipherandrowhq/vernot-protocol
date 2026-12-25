// SPDX-License-Identifier: Apache-2.0
// The two optional extras: an outside time on a signed copy, and a link that opens it. Nothing here runs until a person asks.
import { checkFileAnchor, type FileAnchor } from "@vernotprotocol/sdk";
import type { Proof } from "./core";

export const API = "https://api.vernot.dev";
export const LINK_PAGE = "https://vernot.dev/page/";
/** Largest copy a link opens, unpacked. */
const MAX_JSON = 8_000_000;
/** The service's limit, in base64url characters (pageCopies.ts PAGE_LINK_MAX_CT). */
const MAX_CT = 512 * 1024;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Net { api?: string; fetch?: Fetch }
/** What this browser keeps about a link it made. Only this browser holds `end`, so only it can end the link early. */
export interface PageLink { id: string; key: string; end: string; expires_at: string; made_at: string }

const te = new TextEncoder(), AAD = te.encode("vernot-page-link:v1");
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)));
const b64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));

export class ShareError extends Error { constructor(public code: "offline" | "busy" | "too_large" | "missing" | "damaged", message: string) { super(message); } }

async function call<T>(net: Net, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await (net.fetch ?? ((u, i) => fetch(u, i)))((net.api ?? API) + path, {
      credentials: "omit", referrerPolicy: "no-referrer",
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
  } catch { throw new ShareError("offline", "VERNOT could not be reached. Look at your connection and try again."); }
  if (r.ok) return await r.json() as T;
  if (r.status === 404) throw new ShareError("missing", "This link has ended.");
  if (r.status === 413) throw new ShareError("too_large", "This page is too long for a link. Send the file instead.");
  throw new ShareError("busy", r.status === 429 ? "Too many requests for now. Try again later." : "This did not work just now. Try again in a minute.");
}

// ── Outside time ─────────────────────────────────────────────────────────────

/** Same text for the same values, whatever order the keys come back from storage in. */
function sorted(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(sorted).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${sorted(x)}`).join(",")}}`;
  return JSON.stringify(v);
}

/** The fingerprint of a signed copy. It covers a random salt and the signatures, so the text can't be guessed from it. */
export async function fingerprint(p: Proof): Promise<{ sha256: string; size: number }> {
  const b = te.encode(sorted({ publicKey: p.publicKey, records: p.records }));
  return { sha256: await sha256(b), size: b.length };
}

/** The time outside services gave this copy: it existed by then. Null when there is none, or none that holds. */
export async function outsideTime(p: Proof): Promise<{ existedBy: string; services: number } | null> {
  if (!Array.isArray(p.time?.tsa)) return null;
  const f = await fingerprint(p);
  const anchor: FileAnchor = { vernot_file_anchor: 1, name: "page", ...f, tsa: p.time.tsa, ots: null, created_at: "" };
  const r = await checkFileAnchor(anchor, f);
  if (!r.ok || !r.existed_by) return null;
  // Only services that saw it around that time count, so a later token can't lend weight to an early one.
  const first = Date.parse(r.existed_by);
  return { existedBy: r.existed_by, services: r.tokens.filter((t) => Date.parse(t.genTime) - first <= 600_000).length };
}

/** Sends only the fingerprint, and keeps the answer only when it checks out here. */
export async function addTime(p: Proof, net: Net = {}): Promise<Proof> {
  const { tsa } = await call<NonNullable<Proof["time"]>>(net, "/v1/page-time", { sha256: (await fingerprint(p)).sha256 });
  const dated: Proof = { ...p, time: { tsa } };
  if (!(await outsideTime(dated))) throw new ShareError("busy", "The time services gave no usable answer. Try again in a minute.");
  return dated;
}

// ── Check links ──────────────────────────────────────────────────────────────

const pipe = async (b: Uint8Array, t: CompressionStream | DecompressionStream, max: number): Promise<Uint8Array> => {
  const reader = new Blob([b as BlobPart]).stream().pipeThrough(t as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader(), parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((n += value.length) > max) { void reader.cancel(); throw new Error("too large"); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  parts.reduce((at, x) => (out.set(x, at), at + x.length), 0);
  return out;
};
const aes = (key: string, use: KeyUsage) => crypto.subtle.importKey("raw", unb64(key) as BufferSource, "AES-GCM", false, [use]);

const LINK_MS = 30 * 86_400_000;
/** The secrets for one link. The service derives the same id from `end`'s hash, so they can be kept before anything is sent. */
export async function newLink(): Promise<PageLink> {
  const end = random(), hash = await sha256(te.encode(end));
  const id = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(`vernot-page-link-id:${hash}`)))).slice(0, 22);
  return { id, key: random(), end, expires_at: new Date(Date.now() + LINK_MS).toISOString(), made_at: new Date().toISOString() };
}
/** Locks the copy on this computer, stores the locked copy, and returns the link. The key is only in the link. */
export async function makeLink(p: Proof, net: Net = {}, use?: PageLink): Promise<PageLink> {
  const { key, end, made_at } = use ?? await newLink(), iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await pipe(te.encode(JSON.stringify(p)), new CompressionStream("gzip"), Infinity);
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, await aes(key, "encrypt"), plain as BufferSource));
  const ct = b64(new Uint8Array([...iv, ...box]));
  if (ct.length > MAX_CT) throw new ShareError("too_large", "This page is too long for a link. Send the file instead.");
  const r = await call<{ id: string; expires_at: string }>(net, "/v1/page-links", { ct, end_hash: await sha256(te.encode(end)) });
  return { id: r.id, key, end, expires_at: r.expires_at, made_at };
}
export const linkUrl = (l: Pick<PageLink, "id" | "key">, page = LINK_PAGE) => `${page}#${l.id}.${l.key}`;

/** Ends a link early. One that has already ended counts as ended, but a new one may only be out of sight for a minute. */
export async function endLink(l: PageLink, net: Net = {}, unsure = false): Promise<void> {
  try { await call(net, `/v1/page-links/${l.id}/end`, { end_proof: l.end }); } catch (e) {
    if ((e as ShareError).code !== "missing") throw e;
    if (!unsure && Math.abs(Date.now() - Date.parse(l.made_at)) < 120_000) throw new ShareError("busy", "The link is too new to end. Try again in a minute.");
  }
}

/** The file behind a link, as text for checkProof. The key never leaves the page. */
export async function openLink(id: string, key: string, net: Net = {}): Promise<{ raw: string; expires_at: string }> {
  const r = await call<{ ct: string; expires_at: string }>(net, `/v1/page-links/${id}`);
  try {
    const b = unb64(r.ct);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: AAD }, await aes(key, "decrypt"), b.subarray(12));
    return { raw: new TextDecoder().decode(await pipe(new Uint8Array(plain), new DecompressionStream("gzip"), MAX_JSON)), expires_at: r.expires_at };
  } catch { throw new ShareError("damaged", "Part of this link was changed or cut off. Ask the sender for the whole link."); }
}
