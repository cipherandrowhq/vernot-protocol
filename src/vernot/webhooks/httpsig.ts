/**
 * VERNOT signed API calls: RFC 9421 HTTP Message Signatures with ML-DSA-44,
 * using the alg identifier "ml-dsa-44" from C2SP httpsig-pq v1.0.1 (pure ML-DSA,
 * empty context, the RFC 9421 signature base signed as is).
 *
 * Hybrid uses two labels on one message, as RFC 9421 and httpsig-pq suggest:
 *   vn  = ml-dsa-44   (quantum safe)
 *   vnc = ed25519     (classical, RFC 9421 registry)
 * Both cover the same components. Body integrity comes from Content-Digest (RFC 9530).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { b64, toBytes, unb64, utf8 } from "./encoding";
import { keyValidAt, signRaw, verifyRaw, type SigAlg, type SigningKey, type TrustedKey } from "./keys";
import type { ReplayGuard } from "../replayGuard";

export const LABEL_PQ = "vn";
export const LABEL_CLASSICAL = "vnc";
export const DEFAULT_TAG = "vernot-api";
export const DEFAULT_MAX_AGE_SEC = 300;

export interface HttpMessage {
  method: string;
  /** The full target URI, as the server will reconstruct it. */
  url: string;
  headers: Headers | Record<string, string>;
  body?: Uint8Array | string | null;
}

export const contentDigest = (body: Uint8Array | string | null | undefined): string => `sha-256=:${b64(sha256(toBytes(body)))}:`;

function getHeader(h: Headers | Record<string, string>, name: string): string | null {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name);
  const rec = h as Record<string, string>;
  for (const k of Object.keys(rec)) if (k.toLowerCase() === name) return rec[k];
  return null;
}

const COMPONENT_RE = /^(@method|@target-uri|@authority|@path|@query|[a-z0-9][a-z0-9_\-.]*)$/;

function componentValue(m: HttpMessage, c: string): string | null {
  switch (c) {
    case "@method": return m.method.toUpperCase();
    case "@target-uri": return m.url;
    case "@authority": return new URL(m.url).host.toLowerCase();
    case "@path": return new URL(m.url).pathname || "/";
    case "@query": return new URL(m.url).search || "?";
    default: {
      const v = getHeader(m.headers, c);
      return v === null ? null : v.trim().replace(/\s*\r?\n\s*/g, " ");
    }
  }
}

interface SigParams { created: number; expires?: number; nonce?: string; keyid: string; alg: SigAlg; tag: string }

const quote = (s: string): string => {
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error("invalid_message: parameter must be printable ASCII");
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
};

function serializeParams(components: string[], p: SigParams): string {
  let s = `(${components.map((c) => `"${c}"`).join(" ")});created=${p.created}`;
  if (p.expires !== undefined) s += `;expires=${p.expires}`;
  if (p.nonce !== undefined) s += `;nonce=${quote(p.nonce)}`;
  return `${s};keyid=${quote(p.keyid)};alg=${quote(p.alg)};tag=${quote(p.tag)}`;
}

/** RFC 9421 section 2.5. Returns null when a covered component is missing. */
export function signatureBase(m: HttpMessage, components: string[], paramsValue: string): string | null {
  const lines: string[] = [];
  for (const c of components) {
    const v = componentValue(m, c);
    if (v === null) return null;
    lines.push(`"${c}": ${v}`);
  }
  lines.push(`"@signature-params": ${paramsValue}`);
  return lines.join("\n");
}

export interface SignHttpOptions {
  /** Seconds since the epoch. Default now. */
  created?: number;
  /** Lifetime in seconds; sets expires. Default 300. */
  ttlSec?: number;
  /** Unique per request; lets the receiver refuse replays inside the window. Default random. */
  nonce?: string;
  tag?: string;
  /** Extra header names to cover, lowercase (for example "webhook-id"). */
  extraHeaders?: string[];
}

/**
 * Signs a request (or webhook POST). Returns the headers to add: content-digest,
 * signature-input and signature. Keys: one ml-dsa-44 key, plus an ed25519 key for hybrid.
 */
export function signHttpMessage(m: HttpMessage, keys: SigningKey[], o: SignHttpOptions = {}): Record<string, string> {
  const pq = keys.filter((k) => k.alg === "ml-dsa-44");
  const cl = keys.filter((k) => k.alg === "ed25519");
  if (pq.length !== 1 || cl.length > 1 || keys.length !== pq.length + cl.length) {
    throw new Error("invalid_keys: one ml-dsa-44 key, plus at most one ed25519 key");
  }
  const digest = contentDigest(m.body);
  const msg: HttpMessage = { ...m, headers: withHeader(m.headers, "content-digest", digest) };
  const components = ["@method", "@target-uri", "content-digest", ...(o.extraHeaders ?? [])];
  for (const c of components) if (!COMPONENT_RE.test(c)) throw new Error(`invalid_message: component ${c}`);
  const created = o.created ?? Math.floor(Date.now() / 1000);
  const nonce = o.nonce ?? b64(crypto.getRandomValues(new Uint8Array(16)));
  const inputs: string[] = [];
  const sigs: string[] = [];
  for (const [label, k] of [[LABEL_PQ, pq[0]], ...(cl[0] ? [[LABEL_CLASSICAL, cl[0]]] : [])] as [string, SigningKey][]) {
    const params = serializeParams(components, { created, expires: created + (o.ttlSec ?? DEFAULT_MAX_AGE_SEC), nonce, keyid: k.keyId, alg: k.alg, tag: o.tag ?? DEFAULT_TAG });
    const base = signatureBase(msg, components, params);
    if (base === null) throw new Error("invalid_message: a covered header is missing");
    inputs.push(`${label}=${params}`);
    sigs.push(`${label}=:${b64(signRaw(k, utf8(base)))}:`);
  }
  return { "content-digest": digest, "signature-input": inputs.join(", "), signature: sigs.join(", ") };
}

function withHeader(h: Headers | Record<string, string>, name: string, value: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof (h as Headers).forEach === "function" && typeof (h as Headers).get === "function") (h as Headers).forEach((v, k) => { out[k] = v; });
  else for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  out[name] = value;
  return out;
}

// ─── Parsing (the subset of RFC 8941 these two fields use) ─────────────────

interface ParsedInput { components: string[]; params: Record<string, string | number>; raw: string }

const LABEL_RE = /^[a-z*][a-z0-9_\-.*]*/;

function skipWs(s: string, i: number): number { while (s[i] === " " || s[i] === "\t") i++; return i; }

function parseString(s: string, i: number): [string, number] {
  if (s[i] !== '"') throw new Error("sf");
  let out = "";
  for (i++; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\") { const n = s[++i]; if (n !== '"' && n !== "\\") throw new Error("sf"); out += n; }
    else if (ch === '"') return [out, i + 1];
    else if (ch < " " || ch > "~") throw new Error("sf");
    else out += ch;
  }
  throw new Error("sf");
}

/** Parses Signature-Input. Throws on anything outside the expected grammar. */
export function parseSignatureInput(field: string): Map<string, ParsedInput> {
  const out = new Map<string, ParsedInput>();
  let i = skipWs(field, 0);
  while (i < field.length) {
    const label = LABEL_RE.exec(field.slice(i))?.[0];
    if (!label || field[i + label.length] !== "=" || field[i + label.length + 1] !== "(") throw new Error("sf");
    const start = i + label.length + 1;
    i = start + 1;
    const components: string[] = [];
    for (;;) {
      i = skipWs(field, i);
      if (field[i] === ")") { i++; break; }
      const [c, j] = parseString(field, i);
      components.push(c);
      i = j;
      if (field[i] !== " " && field[i] !== ")") throw new Error("sf");
    }
    const params: Record<string, string | number> = {};
    while (field[i] === ";") {
      const key = /^[a-z*][a-z0-9_\-.*]*/.exec(field.slice(i + 1))?.[0];
      if (!key || field[i + 1 + key.length] !== "=") throw new Error("sf");
      if (key in params) throw new Error("sf");
      i += 2 + key.length;
      if (field[i] === '"') { const [v, j] = parseString(field, i); params[key] = v; i = j; }
      else { const n = /^-?[0-9]{1,15}/.exec(field.slice(i))?.[0]; if (!n) throw new Error("sf"); params[key] = Number(n); i += n.length; }
    }
    if (out.has(label)) throw new Error("sf");
    out.set(label, { components, params, raw: field.slice(start, i) });
    i = skipWs(field, i);
    if (i < field.length) { if (field[i] !== ",") throw new Error("sf"); i = skipWs(field, i + 1); }
  }
  return out;
}

/** Parses Signature: label=:base64:, ... */
export function parseSignature(field: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const part of field.split(",")) {
    const m = /^\s*([a-z*][a-z0-9_\-.*]*)=:([A-Za-z0-9+/=]*):\s*$/.exec(part);
    if (!m || out.has(m[1])) throw new Error("sf");
    const bytes = unb64(m[2]);
    if (!bytes) throw new Error("sf");
    out.set(m[1], bytes);
  }
  return out;
}

export interface VerifyHttpOptions {
  keys: TrustedKey[];
  /** "pq" (default): a valid vn signature. "hybrid": vn and vnc, over the same components. */
  policy?: "pq" | "hybrid";
  tag?: string;
  maxAgeSec?: number;
  /** Header names that must be covered beyond @method, @target-uri and content-digest. */
  requireHeaders?: string[];
  /** Refuses a second use of (keyid, nonce). Requires a nonce. */
  replayGuard?: ReplayGuard;
  now?: () => number;
}

export type HttpVerdict =
  | { ok: true; keyId: string; classicalKeyId?: string; created: number; replay: "checked" | "unchecked" }
  | { ok: false; reason: "missing_signature" | "invalid_message" | "digest_mismatch" | "missing_component" | "wrong_tag" | "stale" | "future" | "expired" | "unknown_key" | "bad_signature" | "hybrid_required" | "replay" | "unavailable" };

/** Verifies an incoming request against the caller's keys. Use the raw body bytes. */
export async function verifyHttpMessage(m: HttpMessage, o: VerifyHttpOptions): Promise<HttpVerdict> {
  const sigInput = getHeader(m.headers, "signature-input");
  const sigField = getHeader(m.headers, "signature");
  if (!sigInput || !sigField) return { ok: false, reason: "missing_signature" };
  let inputs: Map<string, ParsedInput>;
  let sigs: Map<string, Uint8Array>;
  try { inputs = parseSignatureInput(sigInput); sigs = parseSignature(sigField); } catch { return { ok: false, reason: "invalid_message" }; }

  const digest = getHeader(m.headers, "content-digest");
  if (digest === null || digest.trim() !== contentDigest(m.body)) return { ok: false, reason: "digest_mismatch" };

  const nowSec = Math.floor((o.now ?? Date.now)() / 1000);
  const required = ["@method", "@target-uri", "content-digest", ...(o.requireHeaders ?? [])];

  const check = (label: string, alg: SigAlg): HttpVerdict | { ok: true; keyId: string; created: number; nonce?: string; components: string[] } => {
    const inp = inputs.get(label);
    const sig = sigs.get(label);
    if (!inp || !sig) return { ok: false, reason: label === LABEL_PQ ? "missing_signature" : "hybrid_required" };
    const p = inp.params;
    if (p.alg !== alg || typeof p.keyid !== "string" || typeof p.created !== "number") return { ok: false, reason: "invalid_message" };
    if (p.tag !== (o.tag ?? DEFAULT_TAG)) return { ok: false, reason: "wrong_tag" };
    for (const r of required) if (!inp.components.includes(r)) return { ok: false, reason: "missing_component" };
    if (new Set(inp.components).size !== inp.components.length) return { ok: false, reason: "invalid_message" };
    const maxAge = o.maxAgeSec ?? DEFAULT_MAX_AGE_SEC;
    if (p.created < nowSec - maxAge) return { ok: false, reason: "stale" };
    if (p.created > nowSec + 30) return { ok: false, reason: "future" };
    if (typeof p.expires === "number" && p.expires <= nowSec) return { ok: false, reason: "expired" };
    const key = o.keys.find((k) => k.keyId === p.keyid && k.alg === alg && keyValidAt(k, p.created as number * 1000));
    if (!key) return { ok: false, reason: "unknown_key" };
    const base = signatureBase(m, inp.components, inp.raw);
    if (base === null) return { ok: false, reason: "missing_component" };
    if (!verifyRaw(key, sig, utf8(base))) return { ok: false, reason: "bad_signature" };
    return { ok: true, keyId: key.keyId, created: p.created, nonce: typeof p.nonce === "string" ? p.nonce : undefined, components: inp.components };
  };

  const pq = check(LABEL_PQ, "ml-dsa-44");
  if (!pq.ok) return pq as HttpVerdict;
  const pqOk = pq as { keyId: string; created: number; nonce?: string; components: string[] };
  let classicalKeyId: string | undefined;
  if ((o.policy ?? "pq") === "hybrid") {
    const cl = check(LABEL_CLASSICAL, "ed25519");
    if (!cl.ok) return cl.reason === "missing_signature" ? { ok: false, reason: "hybrid_required" } : (cl as HttpVerdict);
    const clOk = cl as { keyId: string; components: string[]; created: number; nonce?: string };
    if (clOk.components.join(" ") !== pqOk.components.join(" ") || clOk.created !== pqOk.created || clOk.nonce !== pqOk.nonce) {
      return { ok: false, reason: "hybrid_required" };
    }
    classicalKeyId = clOk.keyId;
  }
  let replay: "checked" | "unchecked" = "unchecked";
  if (o.replayGuard) {
    if (!pqOk.nonce) return { ok: false, reason: "invalid_message" };
    const v = await o.replayGuard.check(pqOk.keyId, pqOk.nonce, pqOk.created * 1000, "httpsig");
    if (!v.ok) return { ok: false, reason: v.reason === "replay" || v.reason === "unavailable" ? v.reason : v.reason === "future" ? "future" : "stale" };
    replay = "checked";
  }
  return { ok: true, keyId: pqOk.keyId, ...(classicalKeyId ? { classicalKeyId } : {}), created: pqOk.created, replay };
}
