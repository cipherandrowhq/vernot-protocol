/**
 * Posts each anchor statement to a Sigstore Rekor public log, and checks what a
 * Rekor answer says (audit PRO-04). Rekor is append-only and publicly
 * monitored, so every anchor the operator ever signed with its anchor key can
 * be listed by anyone: a second fork shows up as an extra entry.
 *
 * Entry kind: hashedrekord v0.0.1. The artifact is JCS(statement); its SHA-256
 * is the anchor digest. The anchor key is ECDSA P-256 and is used for nothing else.
 */
import { jcs } from "../jcs";
import { der, kids } from "./rfc3161";

export const REKOR_PUBLIC = "https://rekor.sigstore.dev";
export const REKOR_STAGING = "https://rekor.sigstage.dev";

/** Rekor log keys (ECDSA P-256 SPKI, base64), read from /api/v1/log/publicKey on 4 Dec 2026. */
export const REKOR_KEYS: Record<string, string> = {
  [REKOR_PUBLIC]: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==",
  [REKOR_STAGING]: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDODRU688UYGuy54mNUlaEBiQdTE9nYLr0lg6RXowI/QV/RE1azBn4Eg5/2uTOMbhB1/gfcHzijzFi9Tk+g1Prg==",
};

/**
 * The production anchor key (ECDSA P-256 SPKI, base64), made 10 Dec 2026; also pinned in the spec.
 * Clients pass it as RevocationFeedOptions.anchorTrust.
 */
export const PINNED_ANCHOR_SPKI_B64: string | null =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEzMfTycboen8APInBFwXX6/TNsD3OdcUd+CfWBHgu5Fqo9A+IgedEX1zRbc/Is/OyMvnrDRFHmZHFshyIX/M9hA==";

export interface RekorEntry {
  uuid: string;
  body: string;
  integratedTime: number;
  logID: string;
  logIndex: number;
  /** Base64 ECDSA signature by the Rekor log key over JCS({body, integratedTime, logID, logIndex}). */
  signedEntryTimestamp: string;
}

const te = new TextEncoder();
const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export function spkiPem(spki: Uint8Array): string {
  const s = b64(spki);
  return `-----BEGIN PUBLIC KEY-----\n${s.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    let x = v.subarray(i);
    if (x[0] & 0x80) x = new Uint8Array([0, ...x]);
    return [0x02, x.length, ...x];
  };
  const h = raw.length / 2;
  const body = [...int(raw.subarray(0, h)), ...int(raw.subarray(h))];
  return new Uint8Array([0x30, body.length, ...body]);
}

function derToRaw(sig: Uint8Array, size = 32): Uint8Array {
  const [r, s] = kids(sig, der(sig)).map((e) => sig.subarray(e.start + e.hdr, e.end));
  const out = new Uint8Array(size * 2);
  const put = (v: Uint8Array, at: number) => { if (v.length > size + 1 || (v.length === size + 1 && v[0] !== 0)) throw new Error("ecdsa: bad integer"); const t = v.subarray(Math.max(0, v.length - size)); out.set(t, at + size - t.length); };
  put(r, 0); put(s, size);
  return out;
}

async function verifyP256(spki: Uint8Array, derSig: Uint8Array, data: Uint8Array): Promise<boolean> {
  try {
    const k = await crypto.subtle.importKey("spki", spki as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, derToRaw(derSig) as BufferSource, data as BufferSource);
  } catch { return false; }
}

/** The anchor key: ECDSA P-256 PKCS#8 (base64), held as a secret, used only to sign anchor statements. */
export async function importAnchorKey(pkcs8B64: string): Promise<{ sign: (data: Uint8Array) => Promise<Uint8Array>; spki: Uint8Array }> {
  const sk = await crypto.subtle.importKey("pkcs8", unb64(pkcs8B64) as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const jwk = (await crypto.subtle.exportKey("jwk", sk)) as JsonWebKey;
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", pub)) as ArrayBuffer);
  return {
    spki,
    sign: async (data) => rawToDer(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, sk, data as BufferSource))),
  };
}

/** Posts a hashedrekord entry for `artifact` (JCS of the statement). Returns the stored entry or throws. */
export async function postToRekor(
  artifact: Uint8Array, key: { sign: (d: Uint8Array) => Promise<Uint8Array>; spki: Uint8Array },
  opts: { base?: string; fetch?: (u: string, i: RequestInit) => Promise<Response> } = {},
): Promise<RekorEntry> {
  const base = opts.base ?? REKOR_PUBLIC;
  const f = opts.fetch ?? ((u, i) => fetch(u, i));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", artifact as BufferSource));
  const proposed = {
    apiVersion: "0.0.1", kind: "hashedrekord",
    spec: {
      signature: { content: b64(await key.sign(artifact)), publicKey: { content: b64(te.encode(spkiPem(key.spki))) } },
      data: { hash: { algorithm: "sha256", value: hex(digest) } },
    },
  };
  const r = await f(`${base}/api/v1/log/entries`, {
    method: "POST", body: JSON.stringify(proposed),
    headers: { "Content-Type": "application/json", Accept: "application/json" }, signal: AbortSignal.timeout(15_000),
  });
  if (r.status !== 201 && r.status !== 409) throw new Error(`rekor: HTTP ${r.status}`);
  if (r.status === 409) {
    // Already logged: fetch it by the location Rekor returns.
    const loc = r.headers.get("Location");
    if (!loc) throw new Error("rekor: 409 without location");
    return parseEntries(await (await f(new URL(loc, base).toString(), { method: "GET", headers: { Accept: "application/json" } })).json())[0];
  }
  return parseEntries(await r.json())[0];
}

/** Rekor's {uuid: entry} map to entries. */
export function parseEntries(j: unknown): RekorEntry[] {
  if (!j || typeof j !== "object") throw new Error("rekor: bad answer");
  return Object.entries(j as Record<string, Record<string, unknown>>).map(([uuid, e]) => {
    const v = (e.verification ?? {}) as Record<string, unknown>;
    if (typeof e.body !== "string" || typeof e.integratedTime !== "number" || typeof e.logID !== "string" || typeof e.logIndex !== "number" || typeof v.signedEntryTimestamp !== "string") {
      throw new Error("rekor: bad entry");
    }
    return { uuid, body: e.body, integratedTime: e.integratedTime, logID: e.logID, logIndex: e.logIndex, signedEntryTimestamp: v.signedEntryTimestamp };
  });
}

/** RFC 6962 leaf hash of a Rekor entry body: the last 64 hex of its uuid. */
export async function leafHashHex(body: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([0, ...body]) as BufferSource)));
}

/** Same entry, whatever uuid form (with or without the tree id prefix). */
export const sameUuid = (a: string, b: string) => a.length >= 64 && b.length >= 64 && a.slice(-64) === b.slice(-64);

export interface RekorCheck { ok: boolean; reason?: string; digest?: string; integratedTime?: number }

/**
 * Checks one entry: Rekor's signed entry timestamp under the pinned Rekor key, a hashedrekord body
 * signed by `anchorSpki`, and (when given) that the hash is `digest` and the signature covers `artifact`.
 */
export async function verifyRekorEntry(e: RekorEntry, anchorSpki: Uint8Array, opts: { rekorKey?: string; artifact?: Uint8Array } = {}): Promise<RekorCheck> {
  try {
    const set = te.encode(jcs({ body: e.body, integratedTime: e.integratedTime, logID: e.logID, logIndex: e.logIndex }));
    const rk = unb64(opts.rekorKey ?? REKOR_KEYS[REKOR_PUBLIC]);
    if (!(await verifyP256(rk, unb64(e.signedEntryTimestamp), set))) return { ok: false, reason: "bad_set" };
    // The uuid is the RFC 6962 leaf hash of the body, optionally after a 16-hex tree id (R3V-04).
    const bodyBytes = unb64(e.body);
    if (!/^([0-9a-f]{16})?[0-9a-f]{64}$/.test(e.uuid) || e.uuid.slice(-64) !== await leafHashHex(bodyBytes)) return { ok: false, reason: "bad_uuid" };
    const body = JSON.parse(new TextDecoder().decode(bodyBytes));
    if (body?.kind !== "hashedrekord" || body?.apiVersion !== "0.0.1") return { ok: false, reason: "wrong_kind" };
    const pem = new TextDecoder().decode(unb64(String(body.spec?.signature?.publicKey?.content ?? "")));
    if (pem.replace(/\s+/g, "") !== spkiPem(anchorSpki).replace(/\s+/g, "")) return { ok: false, reason: "other_key" };
    const digest = String(body.spec?.data?.hash?.value ?? "");
    if (body.spec?.data?.hash?.algorithm !== "sha256" || !/^[0-9a-f]{64}$/.test(digest)) return { ok: false, reason: "bad_hash" };
    if (opts.artifact) {
      const d = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", opts.artifact as BufferSource)));
      if (d !== digest) return { ok: false, reason: "wrong_digest" };
      if (!(await verifyP256(anchorSpki, unb64(String(body.spec.signature.content)), opts.artifact))) return { ok: false, reason: "bad_signature" };
    }
    return { ok: true, digest, integratedTime: e.integratedTime };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

/**
 * Every entry Rekor's index holds for the anchor key. Throws rather than return a partial list
 * (R3V-02): more than `max` uuids, a failed fetch, or an answer for another uuid. The index is
 * Rekor's search service, not part of its signed log; a monitor can also scan the log itself.
 */
export async function rekorEntriesForKey(anchorSpki: Uint8Array, opts: { base?: string; fetch?: (u: string, i: RequestInit) => Promise<Response>; max?: number } = {}): Promise<RekorEntry[]> {
  const base = opts.base ?? REKOR_PUBLIC;
  const f = opts.fetch ?? ((u, i) => fetch(u, i));
  const max = opts.max ?? 2_000;
  const r = await f(`${base}/api/v1/index/retrieve`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ publicKey: { format: "x509", content: b64(te.encode(spkiPem(anchorSpki))) } }),
  });
  if (!r.ok) throw new Error(`rekor: HTTP ${r.status}`);
  const uuids = (await r.json()) as unknown;
  if (!Array.isArray(uuids)) throw new Error("rekor: bad index answer");
  if (uuids.length > max) throw new Error(`rekor: ${uuids.length} entries, more than ${max}`);
  const out: RekorEntry[] = [];
  const seen = new Set<string>();
  for (const u of uuids) {
    if (typeof u !== "string" || !/^([0-9a-f]{16})?[0-9a-f]{64}$/.test(u)) throw new Error("rekor: bad uuid in index");
    if (seen.has(u.slice(-64))) continue;
    seen.add(u.slice(-64));
    const e = await f(`${base}/api/v1/log/entries/${u}`, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!e.ok) throw new Error(`rekor: entry ${u}: HTTP ${e.status}`);
    const got = parseEntries(await e.json());
    if (got.length !== 1 || !sameUuid(got[0].uuid, u) || got[0].uuid.slice(-64) !== (await leafHashHex(unb64(got[0].body)))) throw new Error(`rekor: entry ${u}: answer does not match`);
    out.push(got[0]);
  }
  return out;
}
