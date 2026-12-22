// SPDX-License-Identifier: Apache-2.0

/** Field names and autocomplete tokens that mean "never sign this value". */
const SECRET_NAME = /pass(word|wd|code|phrase)?|pwd|secret|token|otp|one-?time|cvv|cvc|card|ccnum|cc-|iban|ssn|social|\bpin\b|pin[-_ ]?(code|number|no)\b|api[-_ ]?key|auth|mfa|2fa|totp|verif(y|ication)[-_ ]?code|security[-_ ]?(code|answer)|recovery|seed|mnemonic|private[-_ ]?key|credential|routing|account[-_ ]?num/i;
const SECRET_QUERY = /(^|[-_.])(pass(word|wd)?|pwd|pw|secret|token|key|apikey|auth|sig|signature|session|sessionid|sid|otp|jwt|bearer|credentials?|cookie|code)([-_.]|$)|token|secret|password|api[-_]?key|signature|session[-_]?id/i;

/** Longest URL, title, typed text and nested string the kit signs or keeps. Longer values are cut with a marker. */
export const MAX_URL = 2048, MAX_TITLE = 512, MAX_TEXT = 8192;

export interface FieldInfo {
  /** Input type attribute, if known. */
  type?: string;
  name?: string;
  id?: string;
  autocomplete?: string;
  ariaLabel?: string;
  placeholder?: string;
}

/**
 * True when a typed value must not be signed or kept: password inputs, one-time codes, card numbers, and fields whose
 * name, id, label or autocomplete hint says so. A heuristic: pass `secret: true` for anything it misses.
 */
export function looksSecret(f: FieldInfo): boolean {
  if ((f.type ?? "").toLowerCase() === "password") return true;
  const ac = (f.autocomplete ?? "").toLowerCase();
  if (/(password|one-time-code|cc-)/.test(ac)) return true;
  return [f.name, f.id, f.ariaLabel, f.placeholder].some((s) => !!s && SECRET_NAME.test(s));
}

const VALUE_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)[-_](live|test|ant|proj)?[-_A-Za-z0-9]{16,}/,       // API keys
  /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/,   // JWT
  /\bBearer\s+\S{8,}/i, /\bBasic\s+[A-Za-z0-9+/=]{8,}/,
];
const luhn = (d: string) => { let s = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; } return s % 10 === 0; };

/** True when the text itself looks like a secret: a key, a JWT, a Bearer header, or a Luhn-valid card number. */
export function looksSecretValue(v: string): boolean {
  if (VALUE_PATTERNS.some((p) => p.test(v))) return true;
  const d = v.replace(/[\s-]/g, "");
  return /^\d{13,19}$/.test(d) && luhn(d);
}

const CTRL = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/** Text for the clear parts of a record: control, zero-width and bidi characters become spaces; cut to `max`. */
export function cleanText(s: unknown, max: number): string { return String(s ?? "").replace(CTRL, " ").slice(0, max); }

/** Replaces key-, JWT-, Bearer- and card-shaped text, and every known secret of 4+ characters, with [redacted]. */
export function scrubText(s: string, known: Iterable<string> = []): string {
  let out = s;
  for (const k of known) if (k.length >= 4) out = out.split(k).join("[redacted]");
  for (const p of VALUE_PATTERNS) out = out.replace(new RegExp(p.source, p.flags.includes("g") ? p.flags : p.flags + "g"), "[redacted]");
  return out.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => (looksSecretValue(m) ? "[redacted]" : m));
}

/** Cuts a string to `max` characters and says how much was cut. */
export function cut(s: string, max: number): string { return s.length <= max ? s : s.slice(0, max) + `…[cut ${s.length - max}]`; }

/** Bounds anything headed for a signed record: long strings are cut, long arrays and deep objects shortened. */
export function bound(x: unknown, depth = 0): unknown {
  if (typeof x === "string") return cut(x, MAX_TEXT);
  if (Array.isArray(x)) return depth > 4 ? "[deep]" : x.slice(0, 64).map((v) => bound(v, depth + 1));
  if (x && typeof x === "object") {
    if (depth > 4) return "[deep]";
    const o: Record<string, unknown> = {};
    let n = 0;
    for (const [k, v] of Object.entries(x)) { if (++n > 64) break; Object.defineProperty(o, cut(k, 128), { value: bound(v, depth + 1), enumerable: true, writable: true, configurable: true }); }
    return o;
  }
  return x;
}

/**
 * The URL with secret-looking query values, path tokens and any fragment replaced, credentials removed, data: and
 * javascript: bodies dropped, and the length bounded.
 */
export function redactUrl(u: string, known: Iterable<string> = []): string {
  let s = String(u);
  // Secrets the harness saw typed: drop them wherever they appear, plain or percent-encoded.
  for (const k of known) {
    if (k.length < 4) continue;
    for (const f of new Set([k, encodeURIComponent(k), encodeURIComponent(k).replace(/%20/g, "+"), encodeURI(k)])) s = s.split(f).join("[redacted]");
  }
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  if (scheme === "data" || scheme === "javascript" || scheme === "blob" || scheme === "vbscript") return `${scheme}:[omitted]`;
  try {
    const url = new URL(s);
    url.username = ""; url.password = "";
    const segs = url.pathname.split("/").map((g) => (/^[A-Za-z0-9_-]{24,}$/.test(g) && /\d/.test(g) && /[A-Za-z]/.test(g) ? "redacted" : g));
    url.pathname = segs.join("/");
    for (const k of [...url.searchParams.keys()]) {
      const v = url.searchParams.get(k) ?? "";
      if (SECRET_QUERY.test(k) || looksSecretValue(v)) url.searchParams.set(k, "[redacted]");
      else if (/[?&#][^=?&#]*=|^[a-z][a-z0-9+.-]*:\/\//i.test(v)) url.searchParams.set(k, redactUrl(v, known));
    }
    if (url.hash) url.hash = "#[redacted]";
    return cut(url.toString(), MAX_URL);
  } catch {
    // A relative address (?next=/cb?token=...) does not parse, so its parameters are read here.
    const q = s.replace(/([?&#])([^=?&#]*)=([^&#]*)/g, (m, d, k, v) => (SECRET_QUERY.test(k) || looksSecretValue(v) ? `${d}${k}=[redacted]` : m));
    return cut(scrubText(q.replace(/\/\/[^/@\s]*@/, "//")), MAX_URL);
  }
}

/** Scheme and origin of a URL as the browser parses it, for the clear part of a record. */
export function urlFacts(u: string): { scheme?: string; origin?: string; idn?: boolean } {
  try {
    const url = new URL(u);
    const origin = url.origin === "null" ? undefined : url.origin;
    return { scheme: url.protocol, ...(origin ? { origin } : {}), ...(url.hostname.split(".").some((l) => l.startsWith("xn--")) ? { idn: true } : {}) };
  } catch { return {}; }
}

/** What goes into a signed record in place of a secret. No length, no hash: nothing to guess against. */
export const REDACTED = { redacted: true } as const;
