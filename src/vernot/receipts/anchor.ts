/**
 * Public timestamp anchoring of VERNOT log checkpoints (audit PRO-04, John 4 Dec 2026).
 *
 * Every hour the service hashes one anchor statement holding the current signed
 * checkpoint of the receipt log and of the revocation feed, and sends the
 * SHA-256 to two RFC 3161 time-stamp authorities and to OpenTimestamps
 * calendars (Bitcoin). The tokens and the .ots proof are stored and served.
 *
 * What this gives a verifier: a checkpoint that outside parties dated, so the
 * operator cannot later rewrite history before it or backdate a fork, and a
 * client that holds a newer checkpoint can demand a consistency proof from
 * the anchored one. What it does not give: TSAs do not publish what they
 * stamp, so two forks anchored in the same hour are not caught by anchoring
 * alone. Independent witnesses close that: receipts/witness.ts adds their cosignatures to the
 * anchored receipt log checkpoint when VERNOT_WITNESSES is set (docs/launch/WITNESSES.md).
 */
import { jcs } from "../jcs";
import { verifyCheckpoint, type Checkpoint } from "./checkpoint";
import { verifyConsistency } from "./merkle";
import { buildTimeStampReq, verifyTimeStamp, type ExtraSig, type TsaToken } from "./rfc3161";
import { postToRekor, verifyRekorEntry, REKOR_KEYS, REKOR_PUBLIC, type RekorEntry } from "./rekor";

export const ANCHOR_TYPE = "vernot-anchor-v1";
/** Anchors are made hourly; a client accepts one up to this old. */
export const ANCHOR_MAX_AGE_MS = 2 * 3600_000;
/** Size caps for a stored record's parts (R3U-05). */
const MAX_TOKEN_BYTES = 65_536, MAX_CHECKPOINTS = 8;
export const MAX_OTS_BYTES = 16_384, MAX_TSA = 4;

/** RFC 3161 TSAs used by default. A pin is the SHA-256 of an SPKI: the signer's or its issuing CA's. */
export const DEFAULT_TSAS = [
  { name: "freetsa", url: "https://freetsa.org/tsr" },
  { name: "digicert", url: "http://timestamp.digicert.com" },
] as const;
/** Spare TSA, used when one default fails. */
export const BACKUP_TSAS = [{ name: "sectigo", url: "http://timestamp.sectigo.com" }] as const;

/** Pinned keys, read from the live services on 4 Dec 2026. Add the new CA before a TSA rotates it. */
export const DEFAULT_TSA_PINS: ReadonlyArray<{ name: string; spki_sha256: string }> = [
  { name: "freetsa root CA", spki_sha256: "52c54ba340885605314daa1857c8763b94087d05c636092938d4e2d1818e99b5" },
  { name: "DigiCert Trusted G4 TimeStamping RSA4096 SHA256 2025 CA1", spki_sha256: "6806f8c7f9c356a294a28796c4db6425d132ca877bf4fded0c2bb00e38807c28" },
  { name: "Sectigo Public Time Stamping CA R41", spki_sha256: "c42aa59c36d8b8f98a47939a22330ac964101cab91a2566c32d06a8214ce4465" },
];

export const DEFAULT_OTS_CALENDARS = [
  "https://a.pool.opentimestamps.org",
  "https://b.pool.opentimestamps.org",
] as const;

export interface AnchorStatement { type: typeof ANCHOR_TYPE; checkpoints: string[] }

export interface AnchorRecord {
  statement: AnchorStatement;
  /** Hex SHA-256 of JCS(statement): what the TSAs and calendars stamped. */
  digest: string;
  tsa: Array<{ name: string; url: string; nonce: string; token: string }>;
  /** Base64 .ots file (OpenTimestamps), pending until a calendar reaches Bitcoin. Upgrade with `ots upgrade`. */
  ots: string | null;
  /** The statement's entry in the Sigstore Rekor public log, signed by the anchor key; null if Rekor was down. */
  rekor?: RekorEntry | null;
  created_at: string;
}

const te = new TextEncoder();
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); // throws on bad base64; callers catch

export async function anchorDigest(st: AnchorStatement): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(jcs(st))));
}

// ── OpenTimestamps ────────────────────────────────────────────────────────────

export const OTS_MAGIC = new Uint8Array([
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00,
  0x00, 0x50, 0x72, 0x6f, 0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
]);
export const OTS_PENDING = "83dfe30d2ef90c8e";
export const OTS_BITCOIN = "0588960d73d71901";

/** Detached .ots file over `digest` from calendar responses (each a serialized timestamp). */
export function buildOtsFile(digest: Uint8Array, calendarResponses: Uint8Array[]): Uint8Array {
  if (!calendarResponses.length) throw new Error("ots: no calendar responses");
  const parts: number[] = [...OTS_MAGIC, 0x01, 0x08, ...digest];
  calendarResponses.forEach((r, i) => { if (i < calendarResponses.length - 1) parts.push(0xff); parts.push(...r); });
  return new Uint8Array(parts);
}

export interface OtsSummary { pending: string[]; bitcoin: number[] }

/**
 * Checks a .ots file is over `digest` and walks it, recomputing each commitment
 * (sha256, append, prepend only). Returns the attestations found. A Bitcoin
 * attestation still has to be checked against the block header (`ots verify`).
 */
export async function readOtsFile(file: Uint8Array, digest: Uint8Array): Promise<OtsSummary> {
  let p = 0;
  const need = (n: number) => { if (p + n > file.length) throw new Error("ots: truncated"); };
  const byte = () => { need(1); return file[p++]; };
  const varuint = () => { let v = 0, s = 1, b; do { b = byte(); v += (b & 0x7f) * s; s *= 128; } while (b & 0x80 && s < 2 ** 49); return v; };
  const bytes = (n: number) => { need(n); const out = file.subarray(p, p + n); p += n; return out; };
  if (!OTS_MAGIC.every((x, i) => file[i] === x)) throw new Error("ots: bad magic");
  p = OTS_MAGIC.length;
  if (varuint() !== 1 || byte() !== 0x08) throw new Error("ots: need version 1 and sha256");
  if (hex(bytes(32)) !== hex(digest)) throw new Error("ots: wrong digest");
  const out: OtsSummary = { pending: [], bitcoin: [] };
  let steps = 0;
  const walk = async (msg: Uint8Array, depth: number): Promise<void> => {
    if (depth > 256 || ++steps > 10_000) throw new Error("ots: too deep");
    for (;;) {
      const tag = byte();
      if (tag === 0xff) { await step(msg, byte(), depth); continue; }
      await step(msg, tag, depth);
      return;
    }
  };
  const step = async (msg: Uint8Array, tag: number, depth: number): Promise<void> => {
    if (tag === 0x00) {
      const kind = hex(bytes(8));
      const payload = bytes(varuint());
      if (kind === OTS_PENDING) out.pending.push(new TextDecoder().decode(payload.subarray(1)));
      else if (kind === OTS_BITCOIN) { let h = 0, s = 1, i = 0, b; do { b = payload[i++]; h += (b & 0x7f) * s; s *= 128; } while (b & 0x80); out.bitcoin.push(h); }
      return;
    }
    let next: Uint8Array;
    if (tag === 0x08) next = new Uint8Array(await crypto.subtle.digest("SHA-256", msg as BufferSource));
    else if (tag === 0xf0 || tag === 0xf1) {
      const arg = bytes(varuint());
      next = tag === 0xf0 ? new Uint8Array([...msg, ...arg]) : new Uint8Array([...arg, ...msg]);
    } else throw new Error(`ots: unsupported op 0x${tag.toString(16)}`);
    await walk(next, depth + 1);
  };
  await walk(digest, 0);
  if (p !== file.length) throw new Error("ots: trailing bytes");
  return out;
}

// ── Making an anchor ──────────────────────────────────────────────────────────

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface AnchorConfig {
  tsas?: ReadonlyArray<{ name: string; url: string }>;
  backupTsas?: ReadonlyArray<{ name: string; url: string }>;
  pins?: string[];
  calendars?: readonly string[];
  fetch?: Fetcher;
  now?: () => number;
  /** Test hook: request nonce. Default 8 random bytes. */
  nonce?: () => Uint8Array;
  /** Anchor key (rekor.ts importAnchorKey); without it nothing is posted to Rekor. */
  anchorKey?: { sign: (d: Uint8Array) => Promise<Uint8Array>; spki: Uint8Array };
  rekorBase?: string;
  /** Checks token signatures Web Crypto can't, such as ML-DSA (selfAnchor.ts pqTokenSig). */
  extraSig?: ExtraSig;
}

const TIMEOUT_MS = 15_000;

async function post(f: Fetcher, url: string, body: Uint8Array, type: string, accept: string): Promise<Uint8Array | null> {
  try {
    const r = await f(url, { method: "POST", body: body as BodyInit, headers: { "Content-Type": type, Accept: accept }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return null;
    const b = new Uint8Array(await r.arrayBuffer());
    return b.length > 0 && b.length <= 65_536 ? b : null;
  } catch { return null; }
}

/**
 * Stamps the statement with two TSAs (falling back to the spares) and the OTS calendars.
 * Each TSA token is verified before it is kept. Throws if fewer than two TSAs answer.
 */
/** The anchor store returns at most this many records a call (SqlAnchorStore.list). */
export const ANCHOR_PAGE = 48;

/** True when the record holds a checkpoint of the log with this origin (the note's first line). Not a signature check. */
export function anchorHolds(rec: { statement?: { checkpoints?: unknown } } | null | undefined, origin: string): boolean {
  const cps = rec?.statement?.checkpoints;
  return origin !== "" && Array.isArray(cps) && cps.some((n) => typeof n === "string" && n.split("\n")[0] === origin);
}

/**
 * created_at of the newest of these records (newest first) that holds the log with this origin. When none
 * does, the oldest one's: that log's last anchor is at least that old, so a stale check still fires.
 */
export function latestAnchorAt(recs: Array<{ created_at?: unknown; statement?: { checkpoints?: unknown } }>, origin: string): string | null {
  const at = (recs.find((r) => anchorHolds(r, origin)) ?? recs[recs.length - 1])?.created_at;
  return typeof at === "string" ? at : null;
}

/**
 * Newest first, the records that hold a checkpoint of the log with this origin: at most `limit`, walking at
 * most `scanMax` stored records. next_before is the id to continue from, or null at the end of the records.
 */
export async function anchorsHolding(
  list: (limit: number, before?: number) => Promise<Array<{ id: number; record: string }>>,
  origin: string, limit: number, before?: number, scanMax = 480,
): Promise<{ anchors: Array<Record<string, unknown>>; next_before: number | null }> {
  const anchors: Array<Record<string, unknown>> = [];
  let walked = 0;
  for (;;) {
    const page = await list(ANCHOR_PAGE, before);
    for (const r of page) {
      walked++; before = r.id;
      const rec = JSON.parse(r.record) as AnchorRecord;
      if (anchorHolds(rec, origin)) anchors.push({ id: r.id, ...rec });
      if (anchors.length >= limit || walked >= scanMax) return { anchors, next_before: r.id };
    }
    if (page.length < ANCHOR_PAGE) return { anchors, next_before: null };
  }
}

/** What outside services said about one digest: RFC 3161 tokens and a .ots file. */
export interface DigestStamps { tsa: AnchorRecord["tsa"]; ots: string | null }

/** Asks TSAs in order until `want` of them answered with a token that verifies, each under its own pinned key. */
export async function stampWithTsas(digest: Uint8Array, cfg: AnchorConfig = {}, want = 2): Promise<DigestStamps["tsa"]> {
  const f = cfg.fetch ?? ((u, i) => fetch(u, i));
  const pins = cfg.pins ?? DEFAULT_TSA_PINS.map((p) => p.spki_sha256);
  const tsa: DigestStamps["tsa"] = [];
  const seenPins = new Set<string>();
  for (const t of [...(cfg.tsas ?? DEFAULT_TSAS), ...(cfg.backupTsas ?? BACKUP_TSAS)]) {
    if (tsa.length >= want) break;
    const nonce = cfg.nonce ? cfg.nonce() : crypto.getRandomValues(new Uint8Array(8));
    nonce[0] |= 0x01;
    const resp = await post(f, t.url, buildTimeStampReq(digest, nonce), "application/timestamp-query", "application/timestamp-reply");
    if (!resp) continue;
    try {
      const ok = await verifyTimeStamp(resp, digest, pins, nonce, cfg.extraSig);
      if (seenPins.has(ok.anchor_spki_sha256)) continue;
      seenPins.add(ok.anchor_spki_sha256);
      tsa.push({ name: t.name, url: t.url, nonce: hex(nonce), token: b64(resp) });
    } catch { /* a bad token is dropped, the next TSA is tried */ }
  }
  return tsa;
}

/** Sends the digest to the OpenTimestamps calendars. Base64 .ots file, or null when none answered. */
export async function stampWithCalendars(digest: Uint8Array, cfg: AnchorConfig = {}): Promise<string | null> {
  const f = cfg.fetch ?? ((u, i) => fetch(u, i));
  const cal: Uint8Array[] = [];
  for (const c of cfg.calendars ?? DEFAULT_OTS_CALENDARS) {
    const r = await post(f, `${c}/digest`, digest, "application/octet-stream", "application/vnd.opentimestamps.v1");
    if (!r) continue;
    // Keep each calendar's answer only if it parses on its own, so one bad answer does not drop the others.
    try { await readOtsFile(buildOtsFile(digest, [r]), digest); cal.push(r); } catch { /* dropped */ }
  }
  return cal.length ? b64(buildOtsFile(digest, cal)) : null;
}

export async function makeAnchor(st: AnchorStatement, cfg: AnchorConfig = {}): Promise<AnchorRecord> {
  const digest = await anchorDigest(st);
  const tsa = await stampWithTsas(digest, cfg);
  if (tsa.length < 2) throw new Error("anchor: fewer than two TSAs answered");
  const ots = await stampWithCalendars(digest, cfg);
  let rekor: RekorEntry | null = null;
  if (cfg.anchorKey) {
    try { rekor = await postToRekor(te.encode(jcs(st)), cfg.anchorKey, { base: cfg.rekorBase, fetch: cfg.fetch ?? ((u, i) => fetch(u, i)) }); } catch { rekor = null; }
  }
  return { statement: st, digest: hex(digest), tsa, ots, rekor, created_at: new Date((cfg.now ?? Date.now)()).toISOString() };
}

// ── Verifying an anchor ───────────────────────────────────────────────────────

export interface AnchorCheck {
  ok: boolean;
  reason?: string;
  /** Earliest TSA time: the statement existed by then. */
  anchored_at?: string;
  tsa?: TsaToken[];
  ots?: OtsSummary | null;
}

/** The tokens in `list` that verify over `digest` under distinct pins. Bad ones are left out; never throws. */
export async function goodTokens(list: unknown[], digest: Uint8Array, pins: string[], extraSig?: ExtraSig): Promise<TsaToken[]> {
  const good: TsaToken[] = [];
  const anchors = new Set<string>();
  for (const t of list as Array<Partial<AnchorRecord["tsa"][number]> | null>) {
    try {
      if (typeof t?.token !== "string" || typeof t?.nonce !== "string" || !/^[0-9a-f]{2,64}$/.test(t.nonce)) continue;
      const tok = unb64(t.token);
      if (tok.length > MAX_TOKEN_BYTES) continue;
      const v = await verifyTimeStamp(tok, digest, pins, unhex(t.nonce), extraSig);
      if (anchors.has(v.anchor_spki_sha256)) continue;
      anchors.add(v.anchor_spki_sha256);
      good.push(v);
    } catch { /* a bad token does not count */ }
  }
  return good;
}

/** Verifies digest, at least `minTsa` TSA tokens under distinct pins, and the .ots file if present. */
export interface RekorTrust { anchorSpki: Uint8Array; rekorKey?: string }

export async function verifyAnchor(rec: AnchorRecord, pins: string[] = DEFAULT_TSA_PINS.map((p) => p.spki_sha256), minTsa = 2, rekor?: RekorTrust): Promise<AnchorCheck> {
  // Never throws on a malformed record (R3U-04).
  const st = rec?.statement;
  if (st?.type !== ANCHOR_TYPE || !Array.isArray(st.checkpoints) || st.checkpoints.length > MAX_CHECKPOINTS
    || !st.checkpoints.every((c) => typeof c === "string")) return { ok: false, reason: "bad_statement" };
  if (!Array.isArray(rec.tsa) || rec.tsa.length > MAX_TSA) return { ok: false, reason: "bad_tsa_list" };
  const digest = await anchorDigest(st);
  if (hex(digest) !== rec.digest) return { ok: false, reason: "wrong_digest" };
  const good = await goodTokens(rec.tsa, digest, pins);
  if (good.length < minTsa) return { ok: false, reason: "too_few_tsa", tsa: good };
  let ots: OtsSummary | null = null;
  if (rec.ots != null) {
    try {
      if (typeof rec.ots !== "string") throw new Error("ots: not a string");
      const f = unb64(rec.ots);
      if (f.length > MAX_OTS_BYTES) throw new Error("ots: too large");
      ots = await readOtsFile(f, digest);
    } catch { return { ok: false, reason: "bad_ots", tsa: good }; }
  }
  // With a pinned anchor key the record must be in Rekor: that is what makes a second fork visible.
  if (rekor) {
    if (!rec.rekor) return { ok: false, reason: "not_in_rekor", tsa: good };
    const r = await verifyRekorEntry(rec.rekor, rekor.anchorSpki, { rekorKey: rekor.rekorKey, artifact: te.encode(jcs(st)) });
    if (!r.ok) return { ok: false, reason: `rekor_${r.reason}`, tsa: good };
  }
  const anchored_at = good.map((g) => g.genTime).sort()[0];
  return { ok: true, anchored_at, tsa: good, ots };
}

/** Every checkpoint in an anchor for one log, verified under that log's key. More than one that disagree = fork. */
export function anchoredCheckpoints(rec: AnchorRecord, logPk: Uint8Array, origin: string): Checkpoint[] {
  const out: Checkpoint[] = [];
  for (const note of rec?.statement?.checkpoints ?? []) {
    try { const cp = verifyCheckpoint(note, logPk, origin); if (cp) out.push(cp); } catch { /* not this log */ }
  }
  return out;
}

/** The checkpoint in an anchor for one log, or null (also null when two disagree). */
export function anchoredCheckpoint(rec: AnchorRecord, logPk: Uint8Array, origin: string): Checkpoint | null {
  const cps = anchoredCheckpoints(rec, logPk, origin);
  if (!cps.length) return null;
  return cps.every((c) => c.size === cps[0].size && hex(c.root) === hex(cps[0].root)) ? cps[0] : null;
}

/**
 * Fork check: a checkpoint a client holds must extend (or equal) the anchored one.
 * `proof` is a consistency proof from anchored.size to held.size.
 * A failure is evidence of a fork: two log-signed checkpoints, one dated by outside TSAs.
 */
export function consistentWithAnchor(anchored: Checkpoint, held: Checkpoint, proof: Uint8Array[]): boolean {
  if (held.size < anchored.size) return false;
  if (held.size === anchored.size) return hex(held.root) === hex(anchored.root);
  if (anchored.size === 0) return true;
  return verifyConsistency(anchored.size, held.size, anchored.root, held.root, proof);
}

// ── Rekor audit: every anchor the key ever signed must be published and agree ──

export interface RekorAudit { ok: boolean; reason?: string; entries?: number }

/**
 * Split-view check (PRO-04). `entries` are every Rekor entry for the anchor key since `since`
 * (rekorEntriesForKey, or a monitor's own scan); `anchors` the records the operator serves.
 * Fails when an entry under the anchor key does not verify (R3V-03), when Rekor holds an anchor
 * the operator did not publish, or when the published anchors of one log do not form one
 * history: sizes in Rekor time order must grow with a valid consistency proof between each
 * pair, from `consistency` (R3V-01). Without `consistency`, anchors of different sizes fail.
 */
export async function auditRekorWindow(p: {
  entries: RekorEntry[]; anchors: AnchorRecord[]; trust: RekorTrust;
  logs: Array<{ publicKey: Uint8Array; origin: string }>;
  consistency?: (origin: string, fromSize: number, toSize: number) => Promise<string[]>;
  /** Unix seconds; entries integrated before this are not audited. */
  since?: number;
}): Promise<RekorAudit> {
  const byDigest = new Map<string, AnchorRecord>();
  for (const a of p.anchors) if (a?.digest) byDigest.set(a.digest, a);
  const seen: Array<{ t: number; i: number; rec: AnchorRecord }> = [];
  const uuids = new Set<string>();
  for (const e of p.entries) {
    if (typeof e?.uuid !== "string" || uuids.has(e.uuid.slice(-64))) continue;
    uuids.add(e.uuid.slice(-64));
    const v = await verifyRekorEntry(e, p.trust.anchorSpki, { rekorKey: p.trust.rekorKey });
    if (!v.ok) {
      if (v.reason === "other_key") continue; // another signer's entry: not ours
      return { ok: false, reason: "bad_entry" };
    }
    if (p.since !== undefined && v.integratedTime! < p.since) continue;
    const rec = byDigest.get(v.digest!);
    if (!rec || hex(await anchorDigest(rec.statement)) !== v.digest) return { ok: false, reason: "unpublished_anchor" };
    seen.push({ t: v.integratedTime!, i: e.logIndex, rec });
  }
  seen.sort((a, b) => a.t - b.t || a.i - b.i);
  for (const l of p.logs) {
    let prev: Checkpoint | null = null;
    for (const { rec } of seen) {
      const cps = anchoredCheckpoints(rec, l.publicKey, l.origin);
      if (cps.length > 1 && !cps.every((c) => c.size === cps[0].size && hex(c.root) === hex(cps[0].root))) return { ok: false, reason: "fork" };
      const cp = cps[0];
      if (!cp) continue;
      if (prev) {
        if (cp.size < prev.size) return { ok: false, reason: "fork" };
        if (cp.size === prev.size) { if (hex(cp.root) !== hex(prev.root)) return { ok: false, reason: "fork" }; }
        else if (prev.size > 0) {
          if (!p.consistency) return { ok: false, reason: "needs_consistency" };
          let proof: Uint8Array[];
          try { proof = (await p.consistency(l.origin, prev.size, cp.size)).map(unhex); } catch { return { ok: false, reason: "needs_consistency" }; }
          if (!verifyConsistency(prev.size, cp.size, prev.root, cp.root, proof)) return { ok: false, reason: "fork" };
        }
      }
      prev = cp;
    }
  }
  return { ok: true, entries: seen.length };
}

export { REKOR_KEYS, REKOR_PUBLIC };
