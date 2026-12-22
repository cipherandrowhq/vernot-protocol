/**
 * Self-run anchoring: date any file with outside services from your own machine (vernot anchor).
 *
 * Only the file's SHA-256 leaves the machine. It goes to RFC 3161 time-stamp authorities, which sign
 * "this digest existed at this time", and to OpenTimestamps calendars, which put it in a Bitcoin block.
 * The two rest on different things: a token on the authority's signature key, which may be RSA, and the
 * Bitcoin proof on hashes alone, so it stays good even if that kind of signature is broken one day.
 *
 * What a record shows: a file with this digest existed by then. Not who made it, and not that it is true.
 */
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import * as slh from "@noble/post-quantum/slh-dsa.js";
import {
  BACKUP_TSAS, DEFAULT_TSAS, DEFAULT_TSA_PINS, MAX_OTS_BYTES, MAX_TSA, OTS_BITCOIN, OTS_MAGIC, OTS_PENDING, goodTokens, readOtsFile, stampWithCalendars, stampWithTsas,
  type AnchorConfig, type DigestStamps, type Fetcher,
} from "./receipts/anchor";
import { body, der, kids, oid, parseCert, type ExtraSig, type TsaToken } from "./receipts/rfc3161";

export const FILE_ANCHOR_VERSION = 1;
export const FILE_ANCHOR_SUFFIX = ".anchor.json";

export interface FileAnchor extends DigestStamps {
  vernot_file_anchor: typeof FILE_ANCHOR_VERSION;
  /** The file's name when it was anchored. A label only: nothing outside signed it. */
  name: string;
  size: number;
  /** Hex SHA-256 of the file: what the outside services stamped. */
  sha256: string;
  /** This machine's clock. The dated claim is in the tokens. */
  created_at: string;
}

export class FileAnchorError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "FileAnchorError"; }
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** A file's fingerprint, for one too big to hold in memory: hash it as a stream and pass this. */
export interface FileFingerprint { sha256: string; size: number }
const fingerprint = async (d: Uint8Array | FileFingerprint): Promise<FileFingerprint> => (d instanceof Uint8Array ? { sha256: hex(await sha256(d)), size: d.length } : { sha256: d.sha256.toLowerCase(), size: d.size });
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));

// ── Post-quantum token signatures ─────────────────────────────────────────────

type Verifier = { verify: (sig: Uint8Array, msg: Uint8Array, pk: Uint8Array) => boolean };
const NIST_SIG = "2.16.840.1.101.3.4.3.";
/** NIST signature OIDs: ML-DSA (RFC 9882) and SLH-DSA (RFC 9814), pure mode with no context. */
const PQ: Record<string, Verifier> = Object.fromEntries(([
  [17, ml_dsa44], [18, ml_dsa65], [19, ml_dsa87],
  [20, slh.slh_dsa_sha2_128s], [21, slh.slh_dsa_sha2_128f], [22, slh.slh_dsa_sha2_192s], [23, slh.slh_dsa_sha2_192f], [24, slh.slh_dsa_sha2_256s], [25, slh.slh_dsa_sha2_256f],
  [26, slh.slh_dsa_shake_128s], [27, slh.slh_dsa_shake_128f], [28, slh.slh_dsa_shake_192s], [29, slh.slh_dsa_shake_192f], [30, slh.slh_dsa_shake_256s], [31, slh.slh_dsa_shake_256f],
] as Array<[number, Verifier]>).map(([n, v]) => [NIST_SIG + n, v]));

/** Checks ML-DSA and SLH-DSA token signatures. The key must be of the same algorithm as the signature. */
export const pqTokenSig: ExtraSig = (spki, sigAlg, data, sig) => {
  const v = PQ[sigAlg];
  if (!v) return null;
  const [alg, bits] = kids(spki, der(spki));
  if (oid(spki, kids(spki, alg)[0]) !== sigAlg) return false;
  return v.verify(sig, data, body(spki, bits).slice(1));
};

/** The pin for a time-stamp authority's certificate (PEM or DER): the SHA-256 of its public key. */
export async function tsaPin(cert: Uint8Array): Promise<string> {
  const pem = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(new TextDecoder().decode(cert));
  try { return hex(await sha256(parseCert(pem ? unb64(pem[1].replace(/\s+/g, "")) : cert).spki)); } catch { throw new FileAnchorError("bad_cert", "that is not an X.509 certificate"); }
}

// ── Making a record ───────────────────────────────────────────────────────────

export interface FileAnchorOptions {
  /** Your own time-stamp authorities, asked before the defaults. Each needs its certificate's pin in `pins`. */
  tsas?: ReadonlyArray<{ name: string; url: string }>;
  /** Extra pins, from tsaPin(), added to the built-in ones. */
  pins?: string[];
  calendars?: readonly string[];
  fetch?: Fetcher;
  now?: () => number;
  nonce?: () => Uint8Array;
}

const pinsWith = (extra: string[] = []) => [...DEFAULT_TSA_PINS.map((p) => p.spki_sha256), ...extra.map((p) => p.toLowerCase())];

/**
 * Dates one file: up to two time-stamp authorities, and always the OpenTimestamps calendars.
 * Throws when no authority answered. `ots: null` means no calendar did: run it again later.
 */
export async function anchorFile(name: string, data: Uint8Array | FileFingerprint, o: FileAnchorOptions = {}): Promise<FileAnchor> {
  const fp = await fingerprint(data);
  if (!/^[0-9a-f]{64}$/.test(fp.sha256)) throw new FileAnchorError("bad_digest", "sha256 must be 64 hex characters");
  const digest = unhex(fp.sha256);
  const cfg: AnchorConfig = {
    tsas: [...(o.tsas ?? []), ...DEFAULT_TSAS], backupTsas: BACKUP_TSAS, pins: pinsWith(o.pins), extraSig: pqTokenSig,
    ...(o.calendars ? { calendars: o.calendars } : {}), ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.nonce ? { nonce: o.nonce } : {}),
  };
  const [tsa, ots] = await Promise.all([stampWithTsas(digest, cfg), stampWithCalendars(digest, cfg)]);
  if (!tsa.length) throw new FileAnchorError("no_tsa", "no time-stamp authority gave a token that verifies; check the network and try again");
  if (o.tsas?.length && !o.tsas.some((t) => tsa.some((x) => x.url === t.url))) {
    throw new FileAnchorError("own_tsa_failed", `${o.tsas[0].url} gave no token that verifies under the certificate you gave`);
  }
  return { vernot_file_anchor: FILE_ANCHOR_VERSION, name, size: fp.size, sha256: fp.sha256, tsa, ots, created_at: new Date((o.now ?? Date.now)()).toISOString() };
}

// ── Checking a record ─────────────────────────────────────────────────────────

export interface BitcoinBlock { height: number; merkle_root: string }
export type FileAnchorReason = "bad_record" | "wrong_file" | "too_few_tsa" | "bad_ots";
export interface FileAnchorCheck {
  ok: boolean;
  reason?: FileAnchorReason;
  /** The file existed by this time: the earliest trusted token. */
  existed_by?: string;
  tokens: TsaToken[];
  /**
   * none: no Bitcoin proof. pending: a calendar has it. in_block: the file's digest leads to `merkle_root`,
   * which must equal the Merkle root of the block at `height`; any block explorer or your own node shows it.
   * That comparison is not made here, so `checked` is always false.
   */
  bitcoin: { state: "none" | "pending"; blocks: BitcoinBlock[] } | { state: "in_block"; blocks: BitcoinBlock[]; checked: false };
}

export const FILE_ANCHOR_REASONS: Record<FileAnchorReason, string> = {
  bad_record: "this is not a VERNOT file anchor",
  wrong_file: "the file is not the one that was anchored: it has a different fingerprint",
  too_few_tsa: "too few time-stamp tokens from authorities you trust",
  bad_ots: "the Bitcoin proof is broken or for another file",
};

/** Offline. Trusts the built-in authorities plus `pins`; never a key or address named by the record. */
export async function checkFileAnchor(rec: unknown, data: Uint8Array | FileFingerprint, o: { pins?: string[]; minTsa?: number } = {}): Promise<FileAnchorCheck> {
  const r = rec as Partial<FileAnchor> | null;
  const res: FileAnchorCheck = { ok: false, tokens: [], bitcoin: { state: "none", blocks: [] } };
  if (r?.vernot_file_anchor !== FILE_ANCHOR_VERSION || typeof r.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(r.sha256)
    || !Array.isArray(r.tsa) || r.tsa.length > MAX_TSA || !(r.ots === null || typeof r.ots === "string")) return { ...res, reason: "bad_record" };
  if ((await fingerprint(data)).sha256 !== r.sha256) return { ...res, reason: "wrong_file" };
  const digest = unhex(r.sha256);
  res.tokens = await goodTokens(r.tsa, digest, pinsWith(o.pins), pqTokenSig);
  if (res.tokens.length < Math.max(1, o.minTsa ?? 1)) return { ...res, reason: "too_few_tsa" };
  if (r.ots !== null) {
    try {
      const f = unb64(r.ots);
      if (f.length > MAX_OTS_BYTES) throw new Error("ots: too large");
      const s = await readOtsFile(f, digest);
      if (s.bitcoin.length) res.bitcoin = { state: "in_block", blocks: blocksOf(await parseTree(f.subarray(OTS_HEAD), digest)).sort((a, b) => a.height - b.height), checked: false };
      else if (s.pending.length) res.bitcoin = { state: "pending", blocks: [] };
    } catch { return { ...res, reason: "bad_ots" }; }
  }
  return { ...res, ok: true, existed_by: res.tokens.map((t) => t.genTime).sort()[0] };
}

// ── Finishing the Bitcoin proof ───────────────────────────────────────────────

/** A timestamp tree: statements about `msg`, and operations leading to further messages. */
interface OtsNode { msg: Uint8Array; notes: Uint8Array[]; ops: Array<{ op: Uint8Array; next: OtsNode }> }

/** Magic, version, the sha256 tag and the digest come before the tree. */
const OTS_HEAD = OTS_MAGIC.length + 2 + 32;

/** The Bitcoin blocks a tree leads to. Bitcoin writes hashes byte-reversed. */
function blocksOf(n: OtsNode): BitcoinBlock[] {
  const here = n.notes.filter((x) => hex(x.subarray(1, 9)) === OTS_BITCOIN).map((x) => {
    let height = 0, s = 1;
    for (const b of x.subarray(10)) { height += (b & 0x7f) * s; s *= 128; }
    return { height, merkle_root: hex(n.msg.slice().reverse()) };
  });
  return [...here, ...n.ops.flatMap((o) => blocksOf(o.next))];
}

async function parseTree(b: Uint8Array, start: Uint8Array): Promise<OtsNode> {
  let p = 0, steps = 0;
  const byte = () => { if (p >= b.length) throw new Error("ots: truncated"); return b[p++]; };
  const varuint = () => { let v = 0, s = 1, x; do { x = byte(); v += (x & 0x7f) * s; s *= 128; } while (x & 0x80 && s < 2 ** 49); return v; };
  const skip = (n: number) => { if (p + n > b.length) throw new Error("ots: truncated"); p += n; };
  const node = async (msg: Uint8Array, depth: number): Promise<OtsNode> => {
    if (depth > 256 || ++steps > 10_000) throw new Error("ots: too deep");
    const n: OtsNode = { msg, notes: [], ops: [] };
    for (let more = true; more; ) {
      let tag = byte();
      more = tag === 0xff;
      if (more) tag = byte();
      const from = p - 1;
      if (tag === 0x00) { skip(8); skip(varuint()); n.notes.push(b.slice(from, p)); continue; }
      let next: Uint8Array;
      if (tag === 0x08) next = await sha256(msg);
      else if (tag === 0xf0 || tag === 0xf1) {
        const len = varuint(), at = p;
        skip(len);
        const arg = b.subarray(at, p);
        next = tag === 0xf0 ? new Uint8Array([...msg, ...arg]) : new Uint8Array([...arg, ...msg]);
      } else throw new Error(`ots: unsupported op 0x${tag.toString(16)}`);
      const op = b.slice(from, p);
      n.ops.push({ op, next: await node(next, depth + 1) });
    }
    return n;
  };
  const root = await node(start, 0);
  if (p !== b.length) throw new Error("ots: trailing bytes");
  return root;
}

function writeTree(n: OtsNode): number[] {
  const items = [...n.notes.map((x) => [...x]), ...n.ops.map((o) => [...o.op, ...writeTree(o.next)])];
  return items.flatMap((x, i) => (i < items.length - 1 ? [0xff, ...x] : x));
}

/** Calendars asked when finishing a proof. A record names its own calendar, so an unknown host is never called. */
const CALENDAR_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(opentimestamps\.org|eternitywall\.com|catallaxy\.com)$/;

/**
 * Asks the calendars for the finished Bitcoin proof, usually ready some hours after anchoring, and puts it
 * in the record so it no longer needs the calendar. Returns the record unchanged when nothing is ready yet.
 */
export async function finishFileAnchor(rec: FileAnchor, o: { fetch?: Fetcher } = {}): Promise<{ record: FileAnchor; finished: number; waiting: number }> {
  if (rec.ots === null) return { record: rec, finished: 0, waiting: 0 };
  const f = o.fetch ?? ((u, i) => fetch(u, i));
  const file = unb64(rec.ots), digest = unhex(rec.sha256);
  await readOtsFile(file, digest);
  const root = await parseTree(file.subarray(OTS_HEAD), digest);
  let finished = 0, waiting = 0;
  const visit = async (n: OtsNode): Promise<void> => {
    for (const c of n.ops) await visit(c.next);
    for (const note of [...n.notes]) {
      if (hex(note.subarray(1, 9)) !== OTS_PENDING) continue;
      // Payload: its length, then the length-prefixed calendar address.
      const uri = new TextDecoder().decode(note.subarray(11));
      let got: OtsNode | null = null;
      if (CALENDAR_HOSTS.test(uri)) {
        try {
          const r = await f(`${uri}/timestamp/${hex(n.msg)}`, { headers: { Accept: "application/vnd.opentimestamps.v1" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
          if (r.ok) {
            const b = new Uint8Array(await r.arrayBuffer());
            if (b.length && b.length <= MAX_OTS_BYTES) got = await parseTree(b, n.msg);
          }
        } catch { got = null; }
      }
      if (!got || !blocksOf(got).length) { waiting++; continue; }
      n.notes.splice(n.notes.indexOf(note), 1, ...got.notes);
      n.ops.push(...got.ops);
      finished++;
    }
  };
  await visit(root);
  if (!finished) return { record: rec, finished, waiting };
  const out = new Uint8Array([...file.subarray(0, OTS_HEAD), ...writeTree(root)]);
  await readOtsFile(out, digest);
  return { record: { ...rec, ots: b64(out) }, finished, waiting };
}
