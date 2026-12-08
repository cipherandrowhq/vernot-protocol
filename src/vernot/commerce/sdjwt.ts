/**
 * SD-JWT (RFC 9901) and AP2 delegation chains (draft-gco-oauth-delegate-sd-jwt):
 * parsing, the binding hashes, disclosure resolution and the signature walk.
 *
 * Scope: integrity only. Every hop's signature, every hop's binding to the one before,
 * every disclosure accounted for. Whether a closed mandate satisfies its open mandate's
 * constraints is the merchant's and credential provider's call under AP2; VERNOT records
 * what was presented and that it verified.
 */
import { fromB64url, hashAscii, parseCompactJws, verifyJws, type Jwk, type JwsVerdict } from "./jose";

const td = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface SdToken {
  issuerJwt: string;
  disclosures: string[];
  kbJwt: string | null;
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
}

/** Parses one compact SD-JWT: `<jwt>~<d1>~...~` or with a trailing KB-JWT. */
export function parseSdToken(token: string): SdToken {
  if (!token.includes("~") || token.startsWith("~")) throw new Error("invalid_message: not an SD-JWT");
  const parts = token.split("~");
  const issuerJwt = parts[0];
  const disclosures = parts.slice(1, -1);
  if (disclosures.some((d) => d === "")) throw new Error("invalid_message: empty disclosure");
  const last = parts[parts.length - 1];
  const kbJwt = last === "" ? null : last;
  if (kbJwt !== null && kbJwt.split(".").length !== 3) throw new Error("invalid_message: bad KB-JWT");
  const jws = parseCompactJws(issuerJwt);
  return { issuerJwt, disclosures, kbJwt, header: jws.header, payload: jws.payload! };
}

/** The SD-JWT without any KB-JWT, as hashed for `sd_hash`. */
export const sdJwtForm = (t: SdToken): string => `${t.issuerJwt}~${t.disclosures.map((d) => `${d}~`).join("")}`;
export const sdHash = (t: SdToken): string => hashAscii(sdJwtForm(t), t.payload._sd_alg);
export const issuerJwtHash = (t: SdToken): string => hashAscii(t.issuerJwt, t.payload._sd_alg);
export const disclosureDigest = (d: string, sdAlg: unknown): string => hashAscii(d, sdAlg);

/** Splits an AP2 presentation (tokens joined by `~~`) into its hops, root first. */
export function splitChain(presentation: string): SdToken[] {
  const segs = presentation.split("~~");
  if (segs.some((s) => s === "")) throw new Error("invalid_message: empty hop");
  // Joining drops each inner token's trailing "~"; put it back so every hop parses alike.
  return segs.map((s, i) => parseSdToken(i < segs.length - 1 || !s.includes("~") ? `${s}~` : s));
}

type Disc = { digest: string; name: string | null; value: unknown };

function decodeDisclosures(t: SdToken): Map<string, Disc> {
  const m = new Map<string, Disc>();
  for (const d of t.disclosures) {
    let arr: unknown;
    try { arr = JSON.parse(td.decode(fromB64url(d))); } catch { throw new Error("invalid_message: disclosure is not JSON"); }
    if (!Array.isArray(arr) || (arr.length !== 2 && arr.length !== 3) || typeof arr[0] !== "string") throw new Error("invalid_message: bad disclosure");
    if (arr.length === 3 && (typeof arr[1] !== "string" || arr[1] === "_sd" || arr[1] === "...")) throw new Error("invalid_message: bad disclosure name");
    const digest = disclosureDigest(d, t.payload._sd_alg);
    if (m.has(digest)) throw new Error("invalid_message: duplicate disclosure");
    m.set(digest, { digest, name: arr.length === 3 ? arr[1] : null, value: arr.length === 3 ? arr[2] : arr[1] });
  }
  return m;
}

/**
 * The claims with every presented disclosure put in place. Each disclosure must be
 * referenced exactly once (from `_sd`, a `{"...": d}` array element, or a digest string in
 * `delegate_payload`), so nothing can be slipped in beside the signed payload.
 */
export function resolveClaims(t: SdToken): Record<string, unknown> {
  const discs = decodeDisclosures(t);
  const used = new Set<string>();
  const take = (d: string): Disc | null => {
    const x = discs.get(d);
    if (!x) return null;
    if (used.has(d)) throw new Error("invalid_message: disclosure referenced twice");
    used.add(d);
    return x;
  };
  const walk = (v: unknown, inDelegate = false): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const el of v) {
        if (el && typeof el === "object" && !Array.isArray(el) && Object.keys(el).length === 1 && typeof (el as Record<string, unknown>)["..."] === "string") {
          const x = take((el as Record<string, string>)["..."]);
          if (x) { if (x.name !== null) throw new Error("invalid_message: object disclosure in array"); out.push(walk(x.value)); }
          continue;
        }
        if (inDelegate && typeof el === "string" && discs.has(el)) {
          const x = take(el)!;
          out.push(walk(x.value));
          continue;
        }
        out.push(walk(el));
      }
      return out;
    }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(o)) {
        if (k === "_sd" || k === "_sd_alg") continue;
        out[k] = walk(val, k === "delegate_payload");
      }
      if (Array.isArray(o._sd)) {
        for (const d of o._sd) {
          if (typeof d !== "string") throw new Error("invalid_message: bad _sd");
          const x = take(d);
          if (!x) continue; // undisclosed or decoy
          if (x.name === null) throw new Error("invalid_message: array disclosure in _sd");
          if (x.name in out) throw new Error("invalid_message: disclosed name clashes");
          out[x.name] = walk(x.value);
        }
      }
      return out;
    }
    return v;
  };
  const claims = walk(t.payload) as Record<string, unknown>;
  if (used.size !== discs.size) throw new Error("invalid_message: unreferenced disclosure");
  return claims;
}

/** Objects a hop carries: its own claims and each `delegate_payload` item (AP2 puts mandates there). */
export function hopObjects(claims: Record<string, unknown>): Record<string, unknown>[] {
  const items = Array.isArray(claims.delegate_payload)
    ? claims.delegate_payload.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x))
    : [];
  return [claims, ...items];
}

function cnfJwk(claims: Record<string, unknown>): Jwk | null {
  for (const o of hopObjects(claims)) {
    const c = o.cnf as { jwk?: Jwk } | undefined;
    if (c && typeof c === "object" && c.jwk && typeof c.jwk === "object") return c.jwk;
  }
  return null;
}

export interface VerifiedHop {
  token: SdToken;
  claims: Record<string, unknown>;
  sig: Extract<JwsVerdict, { ok: true }>;
  sdHash: string;
  issuerJwtHash: string;
}

export type ChainVerdict =
  | { ok: true; hops: VerifiedHop[] }
  | { ok: false; hop: number; reason: string };

export interface ChainOptions {
  /** JWS algorithms the protocol allows. AP2 v0.2 examples use ES256. */
  allowedAlgs: readonly string[];
  /** Key for the root hop (from x5c, a trust list or the issuer's metadata). */
  rootKey: (header: Record<string, unknown>, payload: Record<string, unknown>) => Promise<Jwk | null> | Jwk | null;
  /** Unix seconds. Checks exp and iat on every hop and item. Omit to skip time checks (archive). */
  now?: number;
  clockSkew?: number;
}

/** Walks the chain: root key, then each hop signed by the previous hop's `cnf.jwk` and bound to it by hash. */
export async function verifyChain(presentation: string, o: ChainOptions): Promise<ChainVerdict> {
  let tokens: SdToken[];
  try { tokens = splitChain(presentation); } catch (e) { return { ok: false, hop: 0, reason: (e as Error).message }; }
  const hops: VerifiedHop[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    try {
      const prev = hops[i - 1];
      if (t.kbJwt !== null && i < tokens.length - 1) return { ok: false, hop: i, reason: "invalid_message: KB-JWT inside chain" };
      const resolve = i === 0 ? () => o.rootKey(t.header, t.payload) : () => cnfJwk(prev.claims);
      const v = await verifyJws(parseCompactJws(t.issuerJwt), o.allowedAlgs, resolve);
      if (!v.ok) return { ok: false, hop: i, reason: v.reason };
      if (i > 0) {
        const hasSd = "sd_hash" in t.payload, hasIss = "issuer_jwt_hash" in t.payload;
        if (hasSd === hasIss) return { ok: false, hop: i, reason: "binding_missing" };
        const want = hasSd ? prev.sdHash : prev.issuerJwtHash;
        if ((hasSd ? t.payload.sd_hash : t.payload.issuer_jwt_hash) !== want) return { ok: false, hop: i, reason: "binding_mismatch" };
      }
      const claims = resolveClaims(t);
      if (o.now !== undefined) {
        const skew = o.clockSkew ?? 60;
        for (const x of hopObjects(claims)) {
          if (typeof x.exp === "number" && o.now > x.exp + skew) return { ok: false, hop: i, reason: "expired" };
          if (typeof x.iat === "number" && x.iat > o.now + skew) return { ok: false, hop: i, reason: "not_yet_valid" };
        }
      }
      hops.push({ token: t, claims, sig: v, sdHash: sdHash(t), issuerJwtHash: issuerJwtHash(t) });
    } catch (e) {
      void e;
      return { ok: false, hop: i, reason: "invalid_message" };
    }
  }
  return { ok: true, hops };
}
