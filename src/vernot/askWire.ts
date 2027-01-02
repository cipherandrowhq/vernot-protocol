// SPDX-License-Identifier: Apache-2.0
/**
 * What connect.ts sends about one tool call: where the program runs, the words a person sees before saying yes, a
 * fingerprint only the agent can make, and the call's arguments sealed so that only the agent can open them again.
 */
import { cleanSummary, hideCards, plainLine } from "./receipts/summaryLine";
import { jcs } from "./mcpEnvelope";

export type Env = Record<string, string | undefined>;
export interface Place {
  /** As the dashboard shows it, such as "Vercel" or "a Mac". */
  label: string;
  /** Someone else's machine, reached by its address. */
  hosted: boolean;
  /** The program may be frozen once its answer is out, so nothing can be left for later. */
  sleeps: boolean;
  /** It answers visitors, so a tool made while it runs may hold who is signed in. */
  visits: boolean;
  /** Where code is written. It makes tools again on each save, which says nothing about visitors. */
  dev: boolean;
  url?: string;
}

/** This program's settings, wherever it runs. */
export function envOf(): Env {
  const g = globalThis as { process?: { env?: Env }; Deno?: { env?: { get(k: string): string | undefined } } };
  if (g.process?.env && Object.keys(g.process.env).length) return g.process.env;
  // Reading a setting can be refused in Deno. Then it is as good as not set.
  return new Proxy({} as Env, { get: (_, k) => { try { return typeof k === "string" ? g.Deno?.env?.get(k) : undefined; } catch { return undefined; } } });
}

/** A name people read in the dashboard: no control characters, and no colon, which separates names there. */
export const nameOk = (x: string, max: number, or = "tool") => [...(plainLine(String(x)) ?? or)].slice(0, max).join("").replace(/:/g, ".").trim() || or;

const https = (h: string | undefined) => (h ? (/^https?:\/\//.test(h) ? h.replace(/^http:/, "https:") : `https://${h}`).replace(/\/+$/, "") : undefined);

export function placeOf(e: Env, given?: string): Place {
  const g = globalThis as { navigator?: { userAgent?: string }; process?: { platform?: string }; Deno?: unknown };
  const named = given ? nameOk(given, 40, "a server") : undefined;
  const on = (label: string, sleeps: boolean, url?: string): Place => ({ label, hosted: true, sleeps, visits: sleeps || Boolean(url), dev: false, ...(https(url) ? { url: https(url) } : {}) });
  if (e.VERCEL && e.VERCEL_ENV !== "development") return e.VERCEL_ENV === "preview" ? on("Vercel preview", true, e.VERCEL_BRANCH_URL ?? e.VERCEL_URL) : on("Vercel", true, e.VERCEL_PROJECT_PRODUCTION_URL ?? e.VERCEL_URL);
  if (e.NETLIFY && !e.NETLIFY_DEV) return on("Netlify", true, e.URL);
  if (e.REPL_ID) return e.REPLIT_DEPLOYMENT ? on("Replit", true, e.REPLIT_DOMAINS?.split(",")[0]) : { ...on("Replit workspace", false, e.REPLIT_DEV_DOMAIN), visits: false, dev: true };
  if (e.SB_REGION || (g.Deno && e.SUPABASE_URL)) return on("Supabase", true, e.SUPABASE_URL ? `${https(e.SUPABASE_URL)}/functions/v1` : undefined);
  if (e.RENDER) return on("Render", false, e.RENDER_EXTERNAL_URL);
  if (e.RAILWAY_ENVIRONMENT || e.RAILWAY_ENVIRONMENT_NAME) return on("Railway", false, e.RAILWAY_PUBLIC_DOMAIN);
  if (e.FLY_APP_NAME) return on("Fly", false, `${e.FLY_APP_NAME}.fly.dev`);
  if (e.K_SERVICE) return on("Google Cloud Run", true);
  if (e.AWS_LAMBDA_FUNCTION_NAME) return on("AWS Lambda", true);
  if (e.DENO_DEPLOYMENT_ID) return on("Deno Deploy", true);
  if (g.navigator?.userAgent === "Cloudflare-Workers") return on(named ?? "Cloudflare Workers", true);
  if (e.GITHUB_ACTIONS) return on("GitHub Actions", false);
  if (e.CODESPACES) return { ...on("a Codespace", false), dev: true };
  const p = g.process?.platform;
  if (named && p !== "darwin" && p !== "win32") return on(named, true); // a laptop is still a laptop
  return { label: p === "darwin" ? "a Mac" : p === "win32" ? "a Windows PC" : p === "linux" ? "a Linux computer" : "a computer", hosted: false, sleeps: false, visits: false, dev: p === "darwin" || p === "win32" };
}

/** The one secret from the dashboard: the agent's name, its account's API key and its own signing key, joined by dots. */
export interface Secret { name?: string; apiKey: string; seed: Uint8Array }
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const b64url = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export function parseSecret(text: string): Secret | null {
  // People paste the whole line, or keep the quotes.
  const t = text.trim().replace(/^(?:export\s+)?VERNOT_KEY\s*=\s*/, "").replace(/^(["'])(.*)\1$/, "$2").trim();
  const m = /^(?:([^\s]{1,128})\.)?(vn_(?:live|test)_[A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{43})$/.exec(t);
  if (!m) return null;
  return { ...(m[1] ? { name: m[1] } : {}), apiKey: m[2], seed: unb64url(m[3]) };
}
export const formatSecret = (name: string, apiKey: string, seed: Uint8Array) => `${name}.${apiKey}.${b64url(seed)}`;

const utf8 = (s: string) => new TextEncoder().encode(s);
/** Two keys made from the agent's own: Cloud holds neither. */
export async function sealKeys(seed: Uint8Array): Promise<{ mac: CryptoKey; box: CryptoKey }> {
  const base = await crypto.subtle.importKey("raw", seed as BufferSource, "HKDF", false, ["deriveKey"]);
  const p = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(info) });
  return {
    mac: await crypto.subtle.deriveKey(p("vernot-ask-fingerprint-v1"), base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
    box: await crypto.subtle.deriveKey(p("vernot-ask-box-v1"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
  };
}

/** What OpenAI's agent tools get beside their arguments. */
export class Extra { constructor(readonly run: unknown, readonly details?: unknown) {} }
const CONFIG = ["callbacks", "configurable", "metadata", "tags", "runName", "runId", "recursionLimit", "maxConcurrency", "timeout", "signal", "store", "writer", "streamMode", "toolCall", "context", "state", "toolCallId", "interruptBefore", "interruptAfter", "outputKeys", "ls_structured_output"];
const isMcp = (x: unknown) => ["sendNotification", "sendRequest"].every((k) => typeof (x as Record<string, unknown> | null)?.[k] === "function");
/** What a framework passes for itself, known by its shape. Anything else is an argument: two calls that differ must look different. */
function isContext(x: unknown): boolean {
  if (x === undefined || x instanceof Extra) return true;
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>, keys = Object.keys(o), only = (known: string[]) => keys.every((k) => known.includes(k)), obj = (k: string) => typeof o[k] === "object" && o[k] !== null;
  return (typeof o.toolCallId === "string" && Array.isArray(o.messages)) // AI SDK
    || isMcp(o)
    || (typeof o.runId === "string" && Array.isArray(o.handlers)) || (("callbacks" in o || "configurable" in o) && only(CONFIG)) // LangChain
    || (obj("requestContext") && ("mastra" in o || "tracingContext" in o)) // Mastra
    || (o.constructor?.name === "RunContext" && "context" in o && "usage" in o) || (obj("toolCall") && only(["toolCall", "resumeState", "signal", "parentRunConfig"])) // OpenAI Agents
    || (obj("toolUseBlock") && "signal" in o && /tool_use$/.test(String((o.toolUseBlock as { type?: unknown }).type))) // Anthropic SDK
    || (keys.length > 0 && only(["signal", "abortSignal"]) && keys.some((k) => o[k] instanceof AbortSignal));
}
/** The call's own arguments, and what a framework added after them. */
export function split(args: unknown[]): { own: unknown[]; ctx: unknown[] } {
  let n = args.length; while (n > 1 && isContext(args[n - 1])) n--;
  if (n === 1 && isMcp(args[0])) n = 0; // a tool with no arguments gets only this
  return { own: args.slice(0, n), ctx: args.slice(n) };
}
/** The same context for a run after a yes: the request it came from is over, and so are its signals. */
export const lateContext = (ctx: unknown[]) => ctx.map((x) => {
  if (x instanceof Extra) return new Extra(x.run);
  const p = x && typeof x === "object" ? Object.getPrototypeOf(x) as unknown : undefined;
  return p === Object.prototype || p === null ? Object.fromEntries(Object.entries(x as object).filter(([k]) => k !== "signal" && k !== "abortSignal")) : x;
});
const THREAD = /^(thread_id|run_id|assistant_id|graph_id|checkpoint\w*|__pregel\w*|langgraph_(?!auth)\w*)$/;
/** What the program itself put into a framework's context, such as who is signed in. */
export function carried(ctx: unknown[]): unknown[] {
  const some = (x: unknown) => x !== undefined && x !== null && x !== "" && !(typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype && !Object.keys(x).length);
  return ctx.flatMap((x) => {
    const o = (x instanceof Extra ? x.run : x) as Record<string, unknown> | null | undefined;
    if (!o || typeof o !== "object") return [];
    const c = o.configurable, r = o.requestContext as { entries?: () => Iterable<[string, unknown]> } | undefined;
    return [
      o.context, o.experimental_context, o.authInfo, o.sessionId,
      c && typeof c === "object" ? Object.fromEntries(Object.entries(c).filter(([k]) => !THREAD.test(k))) : undefined,
      typeof r?.entries === "function" ? Object.fromEntries(r.entries()) : r,
    ].filter(some);
  });
}
/** Whether a function can see what comes after its `n` own arguments. When that can't be told, it can. */
export function seesMore(fn: (...a: never[]) => unknown, n: number): boolean {
  const s = Function.prototype.toString.call(fn), at = s.indexOf("("), arrow = s.indexOf("=>");
  if (fn.length > n || /\[native code\]|\barguments\b/.test(s)) return true;
  if (at < 0 || (arrow >= 0 && arrow < at)) return n < 1;
  let deep = 0, count = 0, some = false;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (`"'/\``.includes(c)) return true; // text or a comment could hold a bracket
    if ("([{".includes(c)) { some ||= deep > 0; deep++; } else if (")]}".includes(c)) { if (!--deep) return count + (some ? 1 : 0) > n; } else if (deep === 1 && c === ",") { if (some) count++; some = false; } else if (/\S/.test(c)) { some = true; if (deep === 1 && s.startsWith("...", i)) return true; }
  }
  return true;
}
/** The arguments as plain data, or null when they hold something that isn't (a function, a request). */
export function plain(args: unknown[]): unknown[] | null {
  try {
    const seen = new Set<object>();
    const ok = (x: unknown): boolean => {
      if (x === null || x === undefined || typeof x === "string" || typeof x === "boolean") return true;
      if (typeof x === "number") return Number.isFinite(x);
      if (typeof x !== "object" || seen.has(x as object)) return false;
      const p = Object.getPrototypeOf(x);
      if (!Array.isArray(x) && ((p !== Object.prototype && p !== null) || "$vernot" in x)) return false;
      seen.add(x as object); const r = Object.values(x as object).every(ok); seen.delete(x as object); return r;
    };
    const { own } = split(args);
    return own.every(ok) ? JSON.parse(JSON.stringify(own)) as unknown[] : null;
  } catch { return null; }
}

/** What else tells two calls apart. `mark`: the one function, object or signed in user it belongs to. `gaps`: places left out, which is not null. */
export interface Apart { who?: string; mark?: string; gaps?: number[] }
/** Numbers and text that JSON does not agree on between languages are written out. */
const spelled = (x: unknown): unknown => (typeof x === "number" && Number.isInteger(x) && !Number.isSafeInteger(x) ? { n: BigInt(x).toString() } : typeof x === "string" ? x.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`) : Array.isArray(x) ? x.map(spelled) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [spelled(k), spelled(v)])) : x);
/** The same call, for the same person, gives the same fingerprint, and nobody without the agent's key can test a guess against it. */
export async function fingerprint(mac: CryptoKey, tool: string, args: unknown[] | null, id: string, { who, mark, gaps }: Apart = {}): Promise<string> {
  let what = `${tool}\n${id}`;
  if (args) { const x = { tool, args, ...(who === undefined ? {} : { who }), ...(mark === undefined ? {} : { mark }), ...(gaps?.length ? { gaps } : {}) }; try { what = jcs(x); } catch { what = jcs(spelled(x)); } }
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", mac, utf8(what) as BufferSource)));
}

/** A call that waits, as only the agent can read it. `ctx`: a framework passed its own context too. */
export interface Boxed { args: unknown[]; ctx?: true; who?: string; asked?: string; gaps?: number[] }
export async function seal(box: CryptoKey, id: string, tool: string, what: Boxed): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(`${id}\n${tool}`) }, box, utf8(JSON.stringify(what))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64url(out);
}
/** Throws when the box was made by someone else, or for another call. Null: made by a Python program, with values only that can read. */
export async function open(box: CryptoKey, id: string, tool: string, sealed: string): Promise<Boxed | null> {
  const b = unb64url(sealed);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: utf8(`${id}\n${tool}`) }, box, b.slice(12));
  let other = false;
  const got = JSON.parse(new TextDecoder().decode(pt), (k, v) => { if (k === "$vernot") other = true; return v as unknown; }) as Boxed;
  return other ? null : got;
}

const HIDE = /pass(word|code|phrase)|secret|token|api[_-]?key|authorization|cookie|card[_-]?number|cvv|cvc|ssn/i;
const FIELDS = 40, VALUE = 2_000, ALL = 11_000;
export interface Words { title?: string; fields: { name: string; value: string; cut?: boolean }[]; more: number }
/** What a person reads before saying yes. Values that look like passwords or card numbers are left out. */
export function wordsOf(args: unknown[], title: string | null, who?: string): Words {
  // A Map or a stream would print as {}, which says something that isn't so.
  const blank = (x: unknown) => !!x && typeof x === "object" && !Array.isArray(x) && ![Object.prototype, null].includes(Object.getPrototypeOf(x)) && !Object.keys(x).length && typeof (x as { toJSON?: unknown }).toJSON !== "function";
  const { own } = split(args), first = own[0], one = own.length === 1 && first && typeof first === "object" && !Array.isArray(first) && !blank(first);
  const rows: [string, unknown][] = [...(who === undefined ? [] : [["for", who] as [string, unknown]]), ...(one ? Object.entries(first) : own.map((a, i): [string, unknown] => [`value ${i + 1}`, a]))];
  const fields: Words["fields"] = [];
  let left = ALL, more = 0;
  for (const [k, v] of rows) {
    if (v === undefined || typeof v === "function") continue;
    const name = cleanSummary(k.slice(0, 80)) ?? "value";
    let value: string;
    try { value = HIDE.test(k) ? "(hidden)" : blank(v) ? "(cannot be shown)" : typeof v === "string" ? v : JSON.stringify(v, (kk, x) => (kk && HIDE.test(kk) ? "(hidden)" : blank(x) ? "(cannot be shown)" : x as unknown), 1) ?? String(v); } catch { value = "(cannot be shown)"; }
    if (fields.length >= FIELDS || left < 100) { more++; continue; }
    value = hideCards(value);
    const most = Math.min(VALUE, left - name.length), cut = value.length > most;
    if (cut) value = value.slice(0, most);
    left -= value.length + name.length;
    fields.push({ name, value, ...(cut ? { cut } : {}) });
  }
  return { ...(title ? { title } : {}), fields, more };
}

/** 40, "40.00" and "$1,200.50" are amounts. Anything that could mean two things, such as "1.200", is not. */
export function readAmount(x: unknown): number | undefined {
  const text = typeof x === "string" && /^[ \t\r\n\u00a0]*[$€£¥]?[ \t\r\n\u00a0]*(\d+|\d{1,3}(,\d{3})+)(\.\d+)?[ \t\r\n\u00a0]*$/.test(x) && !/^[^\d]*[1-9]\d{0,2}\.\d{3}[^\d]*$/.test(x);
  const n = typeof x === "number" ? x : typeof x === "bigint" ? Number(x) : text ? Number(x.replace(/[^\d.]/g, "")) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : undefined;
}

/** `per` as [what the dashboard calls it, where it comes from]: "customer_id" and "customerId" are a customer. */
export function perOf(per: string | Record<string, unknown> | undefined): [string, unknown] | null {
  const [label, from] = typeof per === "string" ? [/^(to|email)$/i.test(per) ? "address" : per.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/ (id|name)$/i, ""), per] : Object.entries(per ?? {})[0] ?? ["", ""], l = nameOk(label.toLowerCase(), 40, "");
  return l ? [l, from] : null;
}
/** Who or what a call is for, as text: a name or a number, not a whole object. */
export const readPer = (x: unknown): string | undefined => { const s = typeof x === "string" || typeof x === "number" || typeof x === "bigint" ? String(x).trim() : ""; return s ? [...hideCards(s)].slice(0, 100).join("") : undefined; };

/** The key's line in a .env file that nobody loaded. */
export const keyInFile = (text: string) => /^[ \t]*(?:export[ \t]+)?(VERNOT_KEY[ \t]*=[ \t]*\S.*)$/m.exec(text)?.[1];
