/**
 * Verified key owners. A registry `owner` is an account id, not a checked organisation, so a
 * receiver that wants "this key speaks for acme.com" asks acme.com: the domain publishes the
 * key ids it stands behind at https://<domain>/.well-known/vernot-keys.json, and a key counts
 * as acme.com's only when that file lists it (with the same agent_id when the entry names one).
 *
 * File: { "domain": "acme.com", "keys": [{ "key_id": "<64 hex>", "agent_id": "planner" }] }
 */

export const OWNER_DOC_PATH = "/.well-known/vernot-keys.json";
const MAX_DOC_BYTES = 64 * 1024;
const MAX_KEYS = 1000;
/** Domains kept in one checker's cache; the oldest entry goes first. */
export const MAX_CACHED_DOMAINS = 1000;
const DEFAULT_CACHE_MS = 5 * 60 * 1000;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const KEY_ID_RE = /^[0-9a-f]{64}$/;

export interface OwnerDocEntry { key_id: string; agent_id?: string }
export interface OwnerDoc { domain: string; keys: OwnerDocEntry[] }

export type OwnerCheck =
  | { owner_verified: true; owner_domain: string }
  | { owner_verified: false; owner_domain: string; reason: "bad_domain" | "fetch_failed" | "bad_document" | "domain_mismatch" | "key_not_listed" | "agent_mismatch" };

export type OwnerFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Lowercased hostname, or null. No ports, paths, IP literals or single labels. */
export function normalizeOwnerDomain(d: unknown): string | null {
  if (typeof d !== "string") return null;
  const h = d.trim().toLowerCase().replace(/\.$/, "");
  return HOST_RE.test(h) ? h : null;
}

/** Builds the file a domain publishes. */
export function ownerDocument(domain: string, keys: OwnerDocEntry[]): OwnerDoc {
  const d = normalizeOwnerDomain(domain);
  if (!d) throw new Error("invalid domain");
  for (const k of keys) if (!KEY_ID_RE.test(k.key_id)) throw new Error("key_id must be 64 lowercase hex");
  return { domain: d, keys: keys.map((k) => (k.agent_id ? { key_id: k.key_id, agent_id: k.agent_id } : { key_id: k.key_id })) };
}

/** Strict parse; null on any shape error. */
export function parseOwnerDoc(text: string): OwnerDoc | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== "object") return null;
  const o = v as { domain?: unknown; keys?: unknown };
  const domain = normalizeOwnerDomain(o.domain);
  if (!domain || !Array.isArray(o.keys) || o.keys.length > MAX_KEYS) return null;
  const keys: OwnerDocEntry[] = [];
  for (const k of o.keys) {
    if (!k || typeof k !== "object") return null;
    const e = k as { key_id?: unknown; agent_id?: unknown };
    if (typeof e.key_id !== "string" || !KEY_ID_RE.test(e.key_id)) return null;
    if (e.agent_id !== undefined && typeof e.agent_id !== "string") return null;
    keys.push(e.agent_id === undefined ? { key_id: e.key_id } : { key_id: e.key_id, agent_id: e.agent_id });
  }
  return { domain, keys };
}

/** Matches a key against a parsed file for `domain`. */
export function matchOwnerDoc(doc: OwnerDoc | null, domain: string, key: { keyId: string; agentId?: string }): OwnerCheck {
  if (!doc) return { owner_verified: false, owner_domain: domain, reason: "bad_document" };
  if (doc.domain !== domain) return { owner_verified: false, owner_domain: domain, reason: "domain_mismatch" };
  const hit = doc.keys.find((k) => k.key_id === key.keyId);
  if (!hit) return { owner_verified: false, owner_domain: domain, reason: "key_not_listed" };
  if (hit.agent_id !== undefined && hit.agent_id !== key.agentId) return { owner_verified: false, owner_domain: domain, reason: "agent_mismatch" };
  return { owner_verified: true, owner_domain: domain };
}

/**
 * Fetches and caches domain files over HTTPS. Fails closed: a missing, slow, oversized,
 * redirected or malformed file never verifies an owner.
 */
export class OwnerDomainChecker {
  private cache = new Map<string, { doc: OwnerDoc | null; ok: boolean; at: number }>();
  constructor(private opts: { fetch?: OwnerFetch; cacheMs?: number; timeoutMs?: number; now?: () => number } = {}) {}

  async check(domain: string, key: { keyId: string; agentId?: string }): Promise<OwnerCheck> {
    const d = normalizeOwnerDomain(domain);
    if (!d) return { owner_verified: false, owner_domain: String(domain), reason: "bad_domain" };
    const got = await this.load(d);
    if (!got.ok) return { owner_verified: false, owner_domain: d, reason: "fetch_failed" };
    return matchOwnerDoc(got.doc, d, key);
  }

  /** Every key a domain lists, or null when its file can't be read or names another domain. */
  async keys(domain: string): Promise<OwnerDocEntry[] | null> {
    const d = normalizeOwnerDomain(domain), got = d ? await this.load(d) : null;
    return got?.ok && got.doc?.domain === d ? got.doc!.keys : null;
  }

  private async load(d: string): Promise<{ doc: OwnerDoc | null; ok: boolean }> {
    const now = (this.opts.now ?? Date.now)();
    const hit = this.cache.get(d);
    if (hit && now - hit.at < (this.opts.cacheMs ?? DEFAULT_CACHE_MS)) return hit;
    let entry: { doc: OwnerDoc | null; ok: boolean; at: number };
    try {
      const f = this.opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
      const res = await f(`https://${d}${OWNER_DOC_PATH}`, {
        method: "GET", redirect: "manual", headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 3000),
      });
      if (res.status !== 200) throw new Error("status");
      const buf = await readCapped(res, MAX_DOC_BYTES);
      entry = { doc: parseOwnerDoc(new TextDecoder().decode(buf)), ok: true, at: now };
    } catch {
      entry = { doc: null, ok: false, at: now };
    }
    // Failures are not cached, so a fixed file counts on the next check.
    if (entry.ok) {
      this.cache.delete(d);
      this.cache.set(d, entry);
      if (this.cache.size > MAX_CACHED_DOMAINS) this.cache.delete(this.cache.keys().next().value!);
    }
    return entry;
  }
}

/** Reads a body, stopping as soon as it passes `max` bytes instead of buffering all of it. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new Error("size");
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); throw new Error("size"); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
