/**
 * Use reports for `once` and `budget` caveats (spec 12.8.3). The receiver's gateway keeps the
 * count (spec 12.8.2), so the company that issued a grant cannot see how much of a budget is used.
 * A receiver MAY sign what its ledger holds for one grant and send it to a registry, which keeps
 * the latest report from each receiver key and shows it to the issuer's team. A report is that
 * receiver's word, signed: it never changes what the receiver accepts, and the issuer reads it
 * with the reporter's name beside it.
 *
 *   const ledger = reportingLedger(new SqlGrantLedger(db), { signer: gatewayIdentity, baseUrl: "https://api.vernot.dev" });
 *   // after each accepted use, at most once a minute per grant (and at once when a budget runs out):
 *   //   POST {baseUrl}/api/vernot/grant-usage   body: a GrantUsageReport
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { jcs } from "./jcs";
import { b64url } from "./mcpEnvelope";
import { bytesToHex } from "./codebook";
import { signWithContext, verifyWithContext, type GrantLedger, type LedgerEntry } from "./delegation";
import { resolveKey, type KeyRecord, type KeyResolver } from "./verifier";
import type { VernotIdentity } from "./sdk";

const te = new TextEncoder();
export const GRANT_USAGE_CONTEXT = te.encode("vernot-grant-usage-v1");
export const GRANT_USAGE_PATH = "/api/vernot/grant-usage";
/** Caveats one report may carry (a grant has at most 16 in practice; this bounds the body). */
export const USAGE_MAX_CAVEATS = 32;

const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX64 = /^[0-9a-f]{64}$/;
const okTs = (v: unknown): v is string => typeof v === "string" && TS_RE.test(v) && Number.isFinite(Date.parse(v));
const okNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e15;

/** What the receiver's ledger holds for one caveat of the grant. */
export interface CaveatUse {
  /** Index of the caveat in the grant's `caveats`. */
  caveat: number;
  kind: "once" | "budget";
  /** once: 0 or 1. budget: the sum of the field over accepted actions. */
  used: number;
  /** budget only: the caveat's `value`. */
  limit?: number;
}

export interface GrantUsageReport {
  vernot_grant_usage: 1;
  /** key_id of the grant's issuer. */
  issuer: string;
  grant_id: string;
  /** key_id of the receiver key that signs: the gateway that keeps the count. */
  reporter: string;
  uses: CaveatUse[];
  /** The reporter's time. A registry keeps the report with the latest `at` per reporter. */
  at: string;
  /** base64url signature by `reporter` over the JCS text of every other member, context vernot-grant-usage-v1. */
  sig: string;
}

const reportBytes = (r: Omit<GrantUsageReport, "sig">) => {
  const { sig: _drop, ...rest } = r as GrantUsageReport;
  return te.encode(jcs(rest));
};

export function usageShapeProblem(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "not an object";
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["vernot_grant_usage", "issuer", "grant_id", "reporter", "uses", "at", "sig"].includes(k)) return `unknown field ${k}`;
  if (o.vernot_grant_usage !== 1) return "vernot_grant_usage must be 1";
  if (typeof o.issuer !== "string" || !HEX64.test(o.issuer)) return "bad issuer";
  if (typeof o.grant_id !== "string" || o.grant_id.length < 1 || o.grant_id.length > 128) return "bad grant_id";
  if (typeof o.reporter !== "string" || !HEX64.test(o.reporter)) return "bad reporter";
  if (!Array.isArray(o.uses) || o.uses.length < 1 || o.uses.length > USAGE_MAX_CAVEATS) return `uses: 1 to ${USAGE_MAX_CAVEATS} entries`;
  const seen = new Set<number>();
  for (const u of o.uses as unknown[]) {
    if (!u || typeof u !== "object" || Array.isArray(u)) return "bad use";
    const x = u as Record<string, unknown>;
    for (const k of Object.keys(x)) if (!["caveat", "kind", "used", "limit"].includes(k)) return `unknown use field ${k}`;
    if (!Number.isInteger(x.caveat) || (x.caveat as number) < 0 || (x.caveat as number) > 255 || seen.has(x.caveat as number)) return "bad use caveat";
    seen.add(x.caveat as number);
    if (x.kind === "once") { if ((x.used !== 0 && x.used !== 1) || x.limit !== undefined) return "bad once use"; }
    else if (x.kind === "budget") { if (!okNum(x.used) || !okNum(x.limit)) return "bad budget use"; }
    else return "bad use kind";
  }
  if (!okTs(o.at)) return "bad at";
  if (typeof o.sig !== "string" || o.sig.length > 8192) return "bad sig";
  return null;
}

/** Signs a use report for one grant with the receiver's identity. */
export async function signGrantUsage(signer: VernotIdentity, p: { issuer: string; grant_id: string; uses: CaveatUse[]; now?: () => number }): Promise<GrantUsageReport> {
  const body: Omit<GrantUsageReport, "sig"> = {
    vernot_grant_usage: 1, issuer: p.issuer, grant_id: p.grant_id, reporter: signer.keyId,
    uses: [...p.uses].sort((a, b) => a.caveat - b.caveat), at: new Date((p.now ?? Date.now)()).toISOString(),
  };
  const problem = usageShapeProblem({ ...body, sig: "" });
  if (problem) throw new TypeError(`signGrantUsage: ${problem}`);
  return { ...body, sig: b64url(await signWithContext(signer, reportBytes(body), GRANT_USAGE_CONTEXT)) };
}

/** Checks a report: well formed, the reporter key resolves to a record that is really that key, is not revoked, and signed it. */
export async function verifyGrantUsage(v: unknown, resolver: KeyResolver):
  Promise<{ ok: true; report: GrantUsageReport; record: KeyRecord } | { ok: false; reason: "invalid" | "unknown_key" | "bad_signature" | "unavailable"; detail?: string }> {
  const problem = usageShapeProblem(v);
  if (problem) return { ok: false, reason: "invalid", detail: problem };
  const r = v as GrantUsageReport;
  const rec = await resolveKey(resolver, r.reporter);
  if (rec === "unavailable") return { ok: false, reason: "unavailable" };
  if (!rec || rec.key_id !== r.reporter || bytesToHex(sha256(rec.public_key)) !== r.reporter) return { ok: false, reason: "unknown_key" };
  if (rec.revoked_at) return { ok: false, reason: "unknown_key", detail: "reporter key is revoked" };
  if (!verifyWithContext(rec, r.sig, reportBytes(r), GRANT_USAGE_CONTEXT)) return { ok: false, reason: "bad_signature" };
  return { ok: true, report: r, record: rec };
}

export interface ReportingOptions {
  signer: VernotIdentity;
  /** Registry base, for example https://api.vernot.dev. Must be https (http only for localhost). */
  baseUrl: string;
  /** Least time between two reports for one grant. Default 60 s. A budget that runs out is reported at once. */
  minIntervalMs?: number;
  now?: () => number;
  fetch?: typeof fetch;
  /** Keeps a report alive after the response (Workers: ctx.waitUntil). Default: the promise is left to run. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Told when a report could not be sent. Reports never change what the gateway accepts. */
  onError?: (e: unknown) => void;
}

/**
 * Wraps a ledger so that, after each accepted use, the receiver reports what it holds for that
 * grant. Needs a ledger that can say a count (`used`) and entries that name their grant (every
 * entry checkMessageDelegation makes does). Never awaited by reserve: a registry that is down
 * slows nothing and refuses nothing.
 */
export function reportingLedger(inner: GrantLedger, o: ReportingOptions): GrantLedger {
  const base = o.baseUrl.replace(/\/+$/, "");
  if (!/^https:\/\//.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new TypeError("reportingLedger: baseUrl must be https");
  if (!inner.used) throw new TypeError("reportingLedger: the ledger must support used()");
  const now = o.now ?? Date.now, gap = o.minIntervalMs ?? 60_000, doFetch = o.fetch ?? fetch;
  const last = new Map<string, number>();
  // Each grant's caveats seen so far, so a report carries all of them, not only the ones this action used.
  const known = new Map<string, Map<number, LedgerEntry>>();
  const sentFull = new Map<string, Set<number>>();

  // Reads the counts, then sends unless this grant was reported within `gap` and nothing just ran out.
  const report = async (issuer: string, grantId: string, entries: LedgerEntry[], t: number) => {
    const id = `${issuer}/${grantId}`;
    const uses: CaveatUse[] = [];
    for (const e of entries) {
      const used = await inner.used!(e.key);
      uses.push(e.kind === "once" ? { caveat: e.caveat!, kind: "once", used: used > 0 ? 1 : 0 } : { caveat: e.caveat!, kind: "budget", used, limit: e.limit });
    }
    // A budget that is now full, or a once now spent, goes out at once: that is the moment the issuer cares about.
    const full = uses.some((u) => (u.kind === "once" && u.used === 1 && !(sentFull.get(id)?.has(u.caveat))) || (u.kind === "budget" && u.used >= u.limit! && !(sentFull.get(id)?.has(u.caveat))));
    if (!full && t - (last.get(id) ?? -Infinity) < gap) return;
    last.set(id, t);
    const s = sentFull.get(id) ?? new Set<number>();
    for (const u of uses) if (u.kind === "once" ? u.used === 1 : u.used >= u.limit!) s.add(u.caveat);
    sentFull.set(id, s);
    const body = await signGrantUsage(o.signer, { issuer, grant_id: grantId, uses, now });
    const res = await doFetch(base + GRANT_USAGE_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`grant usage report: ${res.status}`);
  };

  return {
    used: (k) => inner.used!(k),
    async reserve(entries) {
      const r = await inner.reserve(entries);
      if (r !== "ok") return r;
      const t = now();
      for (const e of entries) {
        if (!e.grant || e.caveat === undefined) continue;
        const id = `${e.grant.issuer}/${e.grant.id}`;
        const m = known.get(id) ?? new Map<number, LedgerEntry>();
        m.set(e.caveat, e);
        known.set(id, m);
      }
      const touched = new Set(entries.filter((e) => e.grant && e.caveat !== undefined).map((e) => `${e.grant!.issuer}/${e.grant!.id}`));
      for (const id of touched) {
        const all = [...known.get(id)!.values()];
        const p = report(all[0].grant!.issuer, all[0].grant!.id, all, t).catch((e) => o.onError?.(e));
        o.waitUntil?.(p);
      }
      // Forget grants that have ended, so a long running gateway does not grow.
      for (const [id, m] of known) if ([...m.values()].every((e) => e.expiresAt <= t)) { known.delete(id); last.delete(id); sentFull.delete(id); }
      return r;
    },
  };
}
