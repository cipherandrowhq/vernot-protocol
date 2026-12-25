/**
 * Receipt links: send a stamped record to someone who has no VERNOT account, and let them say they got it.
 *
 *   const link = await createReceiptLink({ apiUrl, apiKey, bundle, ownerDomain: "acme.com" });
 *   // link.url = https://vernot.dev/r/#<id>.<key>   (put it in your own email, ticket or chat)
 *
 * What travels where:
 * - The bundle (record.ts) holds file names, sizes and hashes plus the receipt, never file content. It is
 *   encrypted here (AES-256-GCM) before it leaves the process. VERNOT Cloud stores only the ciphertext.
 * - The key is in the link's fragment (after #). Browsers never send the fragment to a server, so neither
 *   vernot.dev nor VERNOT Cloud ever sees it. Anyone the link is forwarded to can read the names and hashes;
 *   nobody can read a file from it. The recipient checks the copy they already have, on their own device.
 * - Acknowledging proves the person held the link: the page shows an acknowledgement secret derived from
 *   the key, and Cloud stored only its SHA-256 when the link was made. The typed name is encrypted with the
 *   link key, so Cloud stores a time and ciphertext. An acknowledgement is what VERNOT Cloud recorded, not
 *   a signature: it does not say who the person is, only that someone holding the link clicked at that time.
 */
import { cleanApiKey } from "../apiKey";
import { bytesToHex } from "../codebook";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { RecordBundle } from "../record";
import type { Receipt } from "./attestation";

export const RECEIPT_LINK_VERSION = 1;
/** Where links open. Only this origin: a link that points elsewhere is not a VERNOT receipt link. */
export const RECEIPT_LINK_PAGE = "https://vernot.dev/r/";
/** Client path (the public /v1 API). Cloud serves it from the /api/vernot handler, like every /v1 route. */
export const RECEIPT_LINK_API_PATH = "/v1/receipt-links";
export const RECEIPT_LINK_HANDLER_PATH = "/api/vernot/receipt-links";
/** Largest ciphertext Cloud stores (a 200-file bundle with its receipt is about 40 KB). */
export const RECEIPT_LINK_MAX_CT = 96 * 1024;
export const RECEIPT_LINK_MAX_DAYS = 400;
export const RECEIPT_LINK_DEFAULT_DAYS = 90;
export const RECEIPT_LINK_NOTE_MAX = 500;
export const RECEIPT_LINK_NAME_MAX = 100;
/** Most acknowledgements one link keeps. */
export const RECEIPT_LINK_MAX_ACKS = 20;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const AAD_PAYLOAD = "vernot-receipt-link:v1:payload";
const AAD_NAME = "vernot-receipt-link:v1:ack-name";
const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export const b64url = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export function fromB64url(s: string): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error("bad_base64url");
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}

/** What the link carries, encrypted. */
export interface ReceiptLinkPayload {
  v: typeof RECEIPT_LINK_VERSION;
  bundle: RecordBundle;
  /** The sender's domain. Shown as the sender only when that domain's /.well-known/vernot-keys.json lists the signing key. */
  owner_domain?: string;
  /** A short message to the recipient. Plain text. */
  note?: string;
}

export const isLinkId = (s: unknown): s is string => typeof s === "string" && ID_RE.test(s);
export const isLinkKey = (s: unknown): s is string => typeof s === "string" && KEY_RE.test(s);

/** A new 256-bit link key, base64url. */
export function newLinkKey(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
/** A new 128-bit link id, base64url. Cloud makes these. */
export function newLinkId(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

async function hkdf(key: string, info: string, bits = 256): Promise<Uint8Array> {
  if (!isLinkKey(key)) throw new Error("bad_link_key");
  const ikm = await crypto.subtle.importKey("raw", fromB64url(key), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) }, ikm, bits));
}
async function encKey(key: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", await hkdf(key, "vernot-receipt-link:v1:enc"), "AES-GCM", false, ["encrypt", "decrypt"]);
}
/** The acknowledgement secret: shown only to someone holding the key. */
export async function ackSecret(key: string): Promise<string> {
  return b64url(await hkdf(key, "vernot-receipt-link:v1:ack"));
}
/** What Cloud stores to check an acknowledgement: SHA-256 of the secret, hex. */
export async function ackSecretHash(secret: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(secret))));
}

async function seal(key: string, plain: Uint8Array, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, await encKey(key), plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64url(out);
}
async function open(key: string, sealed: string, aad: string): Promise<Uint8Array> {
  const b = fromB64url(sealed);
  if (b.length < 12 + 16) throw new Error("bad_ciphertext");
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: te.encode(aad) }, await encKey(key), b.subarray(12)));
  } catch {
    throw new Error("wrong_key_or_tampered");
  }
}

/** Strict shape check of a payload. Returns the problem, or null. */
export function linkPayloadProblem(p: unknown): string | null {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "not_an_object";
  const o = p as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["v", "bundle", "owner_domain", "note"].includes(k)) return `unknown_member:${k}`;
  if (o.v !== RECEIPT_LINK_VERSION) return "bad_version";
  const b = o.bundle as Partial<RecordBundle> | undefined;
  if (!b || typeof b !== "object" || b.vernot_record !== 1 || !b.envelope || !b.manifest || !Array.isArray(b.manifest.items)) return "bad_bundle";
  if (o.owner_domain !== undefined && (typeof o.owner_domain !== "string" || !HOST_RE.test(o.owner_domain))) return "bad_owner_domain";
  if (o.note !== undefined && (typeof o.note !== "string" || o.note.length > RECEIPT_LINK_NOTE_MAX)) return "bad_note";
  return null;
}

/** Encrypts a payload under a link key. */
export async function sealLinkPayload(payload: ReceiptLinkPayload, key: string): Promise<string> {
  const bad = linkPayloadProblem(payload);
  if (bad) throw new TypeError(`receipt link: ${bad}`);
  return sealPadded(JSON.stringify(payload), key);
}
async function sealPadded(json: string, key: string): Promise<string> {
  let text = json;
  // Cloud refuses any string that decodes to a post-quantum secret key's length (secretKeyGuard.ts), so a
  // ciphertext never takes one of those lengths: trailing spaces keep the JSON the same.
  while (SECRET_KEY_LENGTHS.has(te.encode(text).length + 28)) text += " ";
  return seal(key, te.encode(text), AAD_PAYLOAD);
}
/** ML-DSA-44, ML-KEM-768 and ML-DSA-65 secret key lengths (secretKeyGuard.ts). */
const SECRET_KEY_LENGTHS = new Set([2560, 2400, 4032]);

/** Decrypts and checks a payload. Throws wrong_key_or_tampered or bad_payload:<why>. */
export async function openLinkPayload(ct: string, key: string): Promise<ReceiptLinkPayload> {
  const plain = await open(key, ct, AAD_PAYLOAD);
  let p: unknown;
  try { p = JSON.parse(td.decode(plain)); } catch { throw new Error("bad_payload:not_json"); }
  const bad = linkPayloadProblem(p);
  if (bad) throw new Error(`bad_payload:${bad}`);
  return p as ReceiptLinkPayload;
}

/** A link to one receipt with no record behind it: the words stay with the sender. */
export interface BareReceiptPayload {
  v: typeof RECEIPT_LINK_VERSION;
  receipt: Receipt;
  /** The sender's own words, when they chose to add them. None of these is part of the signed receipt or checked. */
  reference?: string;
  /** What the sender calls their company. */
  from?: string;
  /** What the sender says the message was about. */
  about?: string;
}
export const RECEIPT_LINK_REF_MAX = 64;
export const RECEIPT_LINK_ABOUT_MAX = 200;
export type ReceiptLinkWords = Pick<BareReceiptPayload, "reference" | "from" | "about">;
const WORD_MAX = { reference: RECEIPT_LINK_REF_MAX, from: RECEIPT_LINK_NAME_MAX, about: RECEIPT_LINK_ABOUT_MAX } as const;

export function bareReceiptProblem(p: unknown): string | null {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "not_an_object";
  const o = p as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["v", "receipt", "reference", "from", "about"].includes(k)) return `unknown_member:${k}`;
  if (o.v !== RECEIPT_LINK_VERSION) return "bad_version";
  const r = o.receipt as Partial<Receipt> | undefined;
  if (!r || typeof r !== "object" || typeof r.checkpoint !== "string" || !r.attestation || typeof r.attestation !== "object") return "bad_receipt";
  for (const k of ["reference", "from", "about"] as const) {
    const w = o[k];
    if (w !== undefined && (typeof w !== "string" || !w || w.length > WORD_MAX[k] || cleanLine(w, WORD_MAX[k]) !== w)) return `bad_${k}`;
  }
  return null;
}
/** Encrypts a bare receipt for a new link. Post { ct, ack_hash } to Cloud; keep the key. */
export async function sealReceiptLink(receipt: Receipt, words: ReceiptLinkWords | string = {}): Promise<{ key: string; ct: string; ack_hash: string }> {
  const w = typeof words === "string" ? { reference: words } : words, payload: BareReceiptPayload = { v: RECEIPT_LINK_VERSION, receipt };
  // A reference that is too long is refused, not cut: half an order number names another order.
  if (w.reference && cleanLine(w.reference, RECEIPT_LINK_REF_MAX + 1)) payload.reference = cleanLine(w.reference, RECEIPT_LINK_REF_MAX + 1);
  for (const k of ["from", "about"] as const) { const x = cleanLine(w[k] ?? "", WORD_MAX[k]); if (x) payload[k] = x; }
  const bad = bareReceiptProblem(payload);
  if (bad) throw new TypeError(`receipt link: ${bad}`);
  const key = newLinkKey(), ct = await sealPadded(JSON.stringify(payload), key);
  if (ct.length > RECEIPT_LINK_MAX_CT) throw new TypeError("receipt link: receipt too large");
  return { key, ct, ack_hash: await ackSecretHash(await ackSecret(key)) };
}
/** Fetches and decrypts a link of either kind. A link with a record in it answers "record". */
export async function readBareReceiptLink(o: { apiUrl: string; id: string; key: string; fetch?: Fetch }): Promise<{ payload: BareReceiptPayload; expires_at: string; acks: StoredAck[] } | "record"> {
  if (!isLinkId(o.id) || !isLinkKey(o.key)) throw new TypeError("receipt link: bad id or key");
  const s = await call<StoredLink>(o.fetch ?? fetch, `${o.apiUrl.replace(/\/$/, "")}${RECEIPT_LINK_API_PATH}/${o.id}`, { method: "GET" });
  let p: unknown;
  try { p = JSON.parse(td.decode(await open(o.key, s.ct, AAD_PAYLOAD))); } catch (e) { throw (e as Error).message === "wrong_key_or_tampered" ? e : new Error("bad_payload:not_json"); }
  if (!linkPayloadProblem(p)) return "record";
  const bad = bareReceiptProblem(p);
  if (bad) throw new Error(`bad_payload:${bad}`);
  return { payload: p as BareReceiptPayload, expires_at: s.expires_at, acks: s.acks ?? [] };
}

/** Encrypts the name a recipient typed, so Cloud stores only ciphertext. */
export async function sealAckName(name: string, key: string): Promise<string> {
  const n = cleanName(name);
  if (!n) throw new TypeError("receipt link: empty name");
  return seal(key, te.encode(n), AAD_NAME);
}
export async function openAckName(ct: string, key: string): Promise<string | null> {
  try { return cleanName(td.decode(await open(key, ct, AAD_NAME))); } catch { return null; }
}
/** One line, no control characters, at most RECEIPT_LINK_NAME_MAX characters. */
export function cleanName(s: string): string { return cleanLine(s, RECEIPT_LINK_NAME_MAX); }
function cleanLine(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).replace(/[\ud800-\udbff]$/, "").trim();
}

/** The link to share. Id and key both sit in the fragment, so no server log ever holds them. */
export function receiptLinkUrl(id: string, key: string, page = RECEIPT_LINK_PAGE): string {
  if (!isLinkId(id) || !isLinkKey(key)) throw new TypeError("receipt link: bad id or key");
  return `${page}#${id}.${key}`;
}

/** Reads `#<id>.<key>` (with or without the #). Null when it is not a receipt link fragment. */
export function parseLinkFragment(hash: string): { id: string; key: string } | null {
  const m = /^#?([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(String(hash ?? "").trim());
  return m ? { id: m[1], key: m[2] } : null;
}

/** One acknowledgement as Cloud returns it. */
export interface StoredAck { at: string; name_ct?: string }
/** What GET /api/vernot/receipt-links/<id> returns. */
export interface StoredLink { id: string; ct: string; created_at: string; expires_at: string; acks: StoredAck[] }

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function call<T>(f: Fetch, url: string, init: RequestInit): Promise<T> {
  const r = await f(url, init);
  const body = (await r.json().catch(() => ({}))) as { error?: string } & T;
  if (!r.ok) throw Object.assign(new Error(`receipt link: ${body.error ?? `HTTP ${r.status}`}`), { status: r.status, code: body.error });
  return body;
}

export interface CreateReceiptLinkOptions {
  apiUrl: string;
  apiKey: string;
  bundle: RecordBundle;
  ownerDomain?: string;
  note?: string;
  /** Days until Cloud deletes it. Default 90, at most 400. */
  expiresDays?: number;
  fetch?: Fetch;
  /** Where the link opens. Default https://vernot.dev/r/. */
  page?: string;
  /** An https URL VERNOT Cloud POSTs to each time someone acknowledges (see verifyAckWebhook). */
  notifyUrl?: string;
}
export interface CreatedReceiptLink {
  url: string; id: string;
  /** Keep it to read acknowledgement names later. Cloud never has it. */
  key: string;
  expires_at: string;
  /** With notifyUrl: the secret to check acknowledgement webhooks with (verifyAckWebhook). Shown once. */
  webhook_secret?: string;
}

/** Encrypts the bundle, stores the ciphertext on VERNOT Cloud and returns the link. */
export async function createReceiptLink(o: CreateReceiptLinkOptions): Promise<CreatedReceiptLink> {
  const key = newLinkKey();
  const payload: ReceiptLinkPayload = {
    v: RECEIPT_LINK_VERSION, bundle: o.bundle,
    ...(o.ownerDomain ? { owner_domain: o.ownerDomain.trim().toLowerCase().replace(/\.$/, "") } : {}),
    ...(o.note ? { note: o.note } : {}),
  };
  const ct = await sealLinkPayload(payload, key);
  if (ct.length > RECEIPT_LINK_MAX_CT) throw new TypeError("receipt link: bundle too large");
  const f = o.fetch ?? fetch;
  const r = await call<{ id: string; expires_at: string; webhook_secret?: string }>(f, o.apiUrl.replace(/\/$/, "") + RECEIPT_LINK_API_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cleanApiKey(o.apiKey)}` },
    body: JSON.stringify({ ct, ack_hash: await ackSecretHash(await ackSecret(key)), expires_days: o.expiresDays ?? RECEIPT_LINK_DEFAULT_DAYS, ...(o.notifyUrl ? { notify_url: o.notifyUrl } : {}) }),
  });
  if (!isLinkId(r.id)) throw new Error("receipt link: Cloud returned a bad id");
  return { url: receiptLinkUrl(r.id, key, o.page), id: r.id, key, expires_at: r.expires_at, ...(r.webhook_secret ? { webhook_secret: r.webhook_secret } : {}) };
}

export interface ReadAck { at: string; name: string | null }
/** Fetches a link and decrypts it, with acknowledgement names. For the sender (who kept the key) and the page. */
export async function readReceiptLink(o: { apiUrl: string; id: string; key: string; fetch?: Fetch }): Promise<{ payload: ReceiptLinkPayload; created_at: string; expires_at: string; acks: ReadAck[] }> {
  if (!isLinkId(o.id) || !isLinkKey(o.key)) throw new TypeError("receipt link: bad id or key");
  const s = await call<StoredLink>(o.fetch ?? fetch, `${o.apiUrl.replace(/\/$/, "")}${RECEIPT_LINK_API_PATH}/${o.id}`, { method: "GET" });
  const payload = await openLinkPayload(s.ct, o.key);
  const acks = await Promise.all((s.acks ?? []).map(async (a) => ({ at: a.at, name: a.name_ct ? await openAckName(a.name_ct, o.key) : null })));
  return { payload, created_at: s.created_at, expires_at: s.expires_at, acks };
}

/** One link as the sender's account lists it: no ciphertext, no key, only counts and times. */
export interface ListedReceiptLink { id: string; created_at: string; expires_at: string; acks: number; last_ack_at: string | null }

/** The account's receipt links (GET /v1/receipt-links). Cloud has no keys, so names stay unread here. */
export async function listReceiptLinks(o: { apiUrl: string; apiKey: string; fetch?: Fetch }): Promise<{ links: ListedReceiptLink[] }> {
  const r = await call<{ links?: unknown }>(o.fetch ?? fetch, o.apiUrl.replace(/\/$/, "") + RECEIPT_LINK_API_PATH, {
    method: "GET",
    headers: { Authorization: `Bearer ${cleanApiKey(o.apiKey)}` },
  });
  if (!Array.isArray(r.links)) throw new Error("receipt link: Cloud returned no list");
  const links = (r.links as Array<Partial<ListedReceiptLink>>).filter((l) => isLinkId(l?.id)).map((l) => ({
    id: l.id!, created_at: String(l.created_at ?? ""), expires_at: String(l.expires_at ?? ""),
    acks: Number.isFinite(l.acks) ? Number(l.acks) : 0, last_ack_at: typeof l.last_ack_at === "string" ? l.last_ack_at : null,
  }));
  return { links };
}

/** Deletes a link the account made (DELETE /v1/receipt-links/<id>). The link stops opening at once. */
export async function deleteReceiptLink(o: { apiUrl: string; apiKey: string; id: string; fetch?: Fetch }): Promise<{ deleted: true }> {
  if (!isLinkId(o.id)) throw new TypeError("receipt link: bad id");
  await call<unknown>(o.fetch ?? fetch, `${o.apiUrl.replace(/\/$/, "")}${RECEIPT_LINK_API_PATH}/${o.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${cleanApiKey(o.apiKey)}` },
  });
  return { deleted: true };
}

/** Records an acknowledgement. The name is optional and encrypted before it is sent. */
export async function acknowledgeReceiptLink(o: { apiUrl: string; id: string; key: string; name?: string; fetch?: Fetch }): Promise<StoredAck> {
  if (!isLinkId(o.id) || !isLinkKey(o.key)) throw new TypeError("receipt link: bad id or key");
  const name = o.name ? cleanName(o.name) : "";
  return call<StoredAck>(o.fetch ?? fetch, `${o.apiUrl.replace(/\/$/, "")}${RECEIPT_LINK_API_PATH}/${o.id}/ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ack_proof: await ackSecret(o.key), ...(name ? { name_ct: await sealAckName(name, o.key) } : {}) }),
  });
}

// ─── Acknowledgement webhooks ────────────────────────────────────────────────
//
// A sender who passes notifyUrl gets a POST each time someone acknowledges. It uses the Standard Webhooks
// layout (webhook-id, webhook-timestamp, webhook-signature "v1,<base64 HMAC-SHA256>"), so any Standard
// Webhooks library verifies it with the link's whsec_ secret. The body carries the time and the
// acknowledgement name still encrypted: decrypt it with readAckWebhook and the key you kept.

export const ACK_WEBHOOK_TYPE = "receipt_link.acknowledged";
export const ACK_WEBHOOK_TOLERANCE_SEC = 300;

/** Body of an acknowledgement webhook. */
export interface AckWebhookBody { type: typeof ACK_WEBHOOK_TYPE; link_id: string; at: string; name_ct?: string; count: number }

/** A new per-link webhook secret, Standard Webhooks style (whsec_ + base64 of 32 bytes). */
export function newWebhookSecret(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return "whsec_" + btoa(String.fromCharCode(...b));
}
function secretBytes(secret: string): Uint8Array {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(secret)) throw new Error("bad_webhook_secret");
  return Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
}
/** The webhook-signature value for one delivery. */
export function ackWebhookSignature(secret: string, msgId: string, timestamp: number, body: string): string {
  const mac = hmac(sha256, secretBytes(secret), te.encode(`${msgId}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

/**
 * Checks an acknowledgement webhook (headers as received, body as the raw string) and returns its body.
 * Throws bad_signature, stale or bad_body. Constant-time compare; tolerance 5 minutes.
 */
export function verifyAckWebhook(headers: Headers | Record<string, string>, rawBody: string, secret: string, nowMs = Date.now()): AckWebhookBody {
  const h = (n: string) => (headers instanceof Headers ? headers.get(n) : headers[n] ?? headers[n.toLowerCase()]) ?? "";
  const id = h("webhook-id"), ts = Number(h("webhook-timestamp")), sigs = h("webhook-signature");
  if (!id || !Number.isSafeInteger(ts)) throw new Error("bad_signature");
  if (Math.abs(nowMs / 1000 - ts) > ACK_WEBHOOK_TOLERANCE_SEC) throw new Error("stale");
  const want = ackWebhookSignature(secret, id, ts, rawBody);
  let ok = false;
  for (const t of sigs.trim().split(/ +/).slice(0, 16)) {
    if (t.length !== want.length) continue;
    let d = 0;
    for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ want.charCodeAt(i);
    if (d === 0) ok = true;
  }
  if (!ok) throw new Error("bad_signature");
  let b: AckWebhookBody;
  try { b = JSON.parse(rawBody) as AckWebhookBody; } catch { throw new Error("bad_body"); }
  if (b?.type !== ACK_WEBHOOK_TYPE || !isLinkId(b.link_id) || typeof b.at !== "string") throw new Error("bad_body");
  return b;
}

/** The acknowledgement with its name decrypted, using the link key you kept from createReceiptLink. */
export async function readAckWebhook(body: AckWebhookBody, key: string): Promise<{ link_id: string; at: string; name: string | null; count: number }> {
  return { link_id: body.link_id, at: body.at, name: body.name_ct ? await openAckName(body.name_ct, key) : null, count: body.count };
}
