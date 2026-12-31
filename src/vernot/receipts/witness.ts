/**
 * Outside witnesses for receipt log checkpoints (C2SP tlog-witness, tlog-cosignature, signed-note).
 *
 * A witness keeps the last checkpoint it cosigned for a log and cosigns a new one only with a
 * consistency proof from it. A client that requires cosignatures from several independent
 * witnesses cannot be shown a forked log unless those witnesses are in on it, which closes the gap
 * time-stamping alone leaves (anchor.ts: two forks anchored in the same hour).
 *
 * Public witnesses verify the log's signature with a C2SP note key type. None exists for ML-DSA
 * log keys yet, so witnesses get the checkpoint signed by a separate Ed25519 log key (witnessNote).
 * That key only lets witnesses track the log: VERNOT verifiers still require the ML-DSA line
 * (checkpoint.ts verifyCheckpoint), so a stolen Ed25519 key cannot forge a checkpoint for them.
 * It could make witnesses cosign a fork, which a client sees as a split view; keep it as safe.
 *
 * Cosignatures accepted: Ed25519 (type 0x04) and ML-DSA-44 (type 0x06), checkpoint form.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";

const te = new TextEncoder();
export const b64 = (b: Uint8Array): string => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const fromB64 = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) throw new Error("bad base64");
  const out = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  // Canonical only (signed-note): non-zero trailing bits would give one value many spellings.
  if (b64(out) !== s) throw new Error("bad base64");
  return out;
};
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u64 = (n: number): Uint8Array => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; };

/** C2SP signed-note signature types used here. */
export const SIG_ED25519 = 0x01, SIG_COSIG_ED25519 = 0x04, SIG_COSIG_MLDSA44 = 0x06;
const MLDSA44_SIG = 2420;

/** Key ID = SHA-256(name || 0x0A || type || public key)[:4] (c2sp.org/signed-note). */
export function noteKeyId(name: string, type: number, publicKey: Uint8Array): Uint8Array {
  return sha256(cat(te.encode(name), new Uint8Array([0x0a, type]), publicKey)).slice(0, 4);
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The log's Ed25519 verifier key as witness operators configure it: name+hex(keyid)+base64(0x01||pk). */
export function logVerifierKey(origin: string, ed25519PublicKey: Uint8Array): string {
  return `${origin}+${hex(noteKeyId(origin, SIG_ED25519, ed25519PublicKey))}+${b64(cat(new Uint8Array([SIG_ED25519]), ed25519PublicKey))}`;
}

export function splitNote(note: string): { body: string; sigs: string[] } | null {
  const i = note.indexOf("\n\n");
  if (i < 0 || !note.endsWith("\n")) return null;
  const sigs = note.slice(i + 2).split("\n");
  sigs.pop();
  if (sigs.length === 0 || sigs.some((l) => !/^— \S+ [A-Za-z0-9+/=]+$/.test(l))) return null;
  return { body: note.slice(0, i + 1), sigs };
}

/** The first line of a checkpoint body: its origin. */
const originOf = (body: string) => body.slice(0, body.indexOf("\n"));

/**
 * The note a witness is sent: the checkpoint's origin, size and root with no extension lines,
 * signed by the log's Ed25519 key (type 0x01). ML-DSA-44 cosigners refuse checkpoints with
 * extension lines, and VERNOT's own body has one ("vernot-time"), so witnesses get this form.
 * A cosignature names origin, size and root, so it applies to the full VERNOT note as well.
 */
export function witnessNote(note: string, ed25519Seed: Uint8Array): string {
  const n = splitNote(note);
  const f = n && bodyFields(n.body);
  if (!f) throw new Error("witness: not a signed checkpoint");
  const body = `${f.lines.slice(0, 3).join("\n")}\n`;
  const pk = ed25519.getPublicKey(ed25519Seed);
  const sig = ed25519.sign(te.encode(body), ed25519Seed);
  return `${body}\n— ${f.origin} ${b64(cat(noteKeyId(f.origin, SIG_ED25519, pk), sig))}\n`;
}

/** A witness this log asks for cosignatures, and that clients may trust. */
export interface Witness {
  /** Cosigner name, for example "witness.example/w1". */
  name: string;
  /** SIG_COSIG_ED25519 or SIG_COSIG_MLDSA44. */
  type: number;
  publicKey: Uint8Array;
  /** Submission prefix; add-checkpoint is POSTed to `${url}/add-checkpoint`. */
  url?: string;
}

/** Parses a C2SP verifier key "name+hex(keyid)+base64(type||pk)" for a cosigner. */
export function parseWitnessKey(vkey: string, url?: string): Witness {
  const m = /^([^+\s]+)\+([0-9a-f]{8})\+([A-Za-z0-9+/=]+)$/.exec(vkey);
  if (!m) throw new Error("witness: bad verifier key");
  const raw = fromB64(m[3]);
  const type = raw[0], publicKey = raw.slice(1);
  if (type === SIG_COSIG_ED25519 ? publicKey.length !== 32 : type === SIG_COSIG_MLDSA44 ? publicKey.length !== 1312 : true) {
    throw new Error("witness: unsupported key type or length");
  }
  if (te.encode(m[1]).length > 255) throw new Error("witness: name longer than 255 bytes");
  if (hex(noteKeyId(m[1], type, publicKey)) !== m[2]) throw new Error("witness: key id does not match");
  return { name: m[1], type, publicKey, ...(url ? { url } : {}) };
}

/** Message a type 0x04 cosignature signs: "cosignature/v1", "time <t>", then the body lines. */
export function ed25519CosigMessage(body: string, time: number): Uint8Array {
  return te.encode(`cosignature/v1\ntime ${time}\n${body}`);
}

/** CosignedSubtree for a checkpoint cosignature (start 0, end size). */
function mldsaCosigMessage(name: string, origin: string, time: number, size: number, root: Uint8Array): Uint8Array {
  const n = te.encode(name), o = te.encode(origin);
  if (n.length === 0 || n.length > 255 || o.length === 0 || o.length > 255) throw new Error("witness: name or origin length");
  return cat(te.encode("subtree/v1\n\0"), new Uint8Array([n.length]), n, u64(time), new Uint8Array([o.length]), o, u64(0), u64(size), root);
}

/** origin, size and root of a checkpoint body. */
export function bodyFields(body: string): { origin: string; size: number; root: Uint8Array; lines: string[] } | null {
  const lines = body.split("\n");
  lines.pop();
  if (lines.length < 3 || !/^(0|[1-9]\d*)$/.test(lines[1])) return null;
  let root: Uint8Array;
  try { root = fromB64(lines[2]); } catch { return null; }
  if (root.length !== 32 || !Number.isSafeInteger(Number(lines[1]))) return null;
  return { origin: lines[0], size: Number(lines[1]), root, lines };
}

/** A verified cosignature: who, and when it says it saw the checkpoint (POSIX seconds). */
export interface Cosignature { witness: string; time: number }

/** Checks one note signature line as a cosignature from `w` over `body`. */
function checkCosig(line: string, body: string, w: Witness): Cosignature | null {
  const m = /^— (\S+) ([A-Za-z0-9+/=]+)$/.exec(line);
  if (!m || m[1] !== w.name) return null;
  let blob: Uint8Array;
  try { blob = fromB64(m[2]); } catch { return null; }
  const id = noteKeyId(w.name, w.type, w.publicKey);
  if (blob.length < 12 || blob[0] !== id[0] || blob[1] !== id[1] || blob[2] !== id[2] || blob[3] !== id[3]) return null;
  const tsBig = new DataView(blob.buffer, blob.byteOffset + 4, 8).getBigUint64(0);
  if (tsBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const time = Number(tsBig);
  if (time === 0) return null; // timestamp 0 marks a subtree signature, not a checkpoint cosignature
  const sig = blob.slice(12);
  const f = bodyFields(body);
  if (!f) return null;
  try {
    if (w.type === SIG_COSIG_ED25519) {
      if (sig.length !== 64) return null;
      // Extension lines are optional input to a 0x04 cosignature: accept with them or without.
      const plain = `${f.lines.slice(0, 3).join("\n")}\n`;
      const ok = ed25519.verify(sig, ed25519CosigMessage(body, time), w.publicKey)
        || (plain !== body && ed25519.verify(sig, ed25519CosigMessage(plain, time), w.publicKey));
      return ok ? { witness: w.name, time } : null;
    }
    if (w.type === SIG_COSIG_MLDSA44) {
      if (sig.length !== MLDSA44_SIG) return null;
      return ml_dsa44.verify(sig, mldsaCosigMessage(w.name, f.origin, time, f.size, f.root), w.publicKey) ? { witness: w.name, time } : null;
    }
  } catch { return null; }
  return null;
}

/** Valid cosignatures on a note from the given witnesses, at most one per witness. */
export function cosignatures(note: string, witnesses: Witness[], opts: { nowSeconds?: number; maxSkewSeconds?: number } = {}): Cosignature[] {
  const n = splitNote(note);
  if (!n) return [];
  const out: Cosignature[] = [];
  for (const w of witnesses) {
    for (const line of n.sigs) {
      const c = checkCosig(line, n.body, w);
      if (!c) continue;
      // A cosignature from the future is not evidence of anything yet.
      if (opts.nowSeconds !== undefined && c.time > opts.nowSeconds + (opts.maxSkewSeconds ?? 300)) continue;
      out.push(c);
      break;
    }
  }
  return out;
}

/**
 * True when at least `quorum` distinct witnesses from `witnesses` cosigned the note. Check the
 * log's own signature separately (checkpoint.ts verifyCheckpoint); this checks only witnesses.
 * Cosignatures are extra evidence: they never replace the log's ML-DSA-44 signature (spec 15.8).
 */
export function meetsWitnessQuorum(note: string, witnesses: Witness[], quorum: number, nowSeconds?: number): boolean {
  if (!(Number.isInteger(quorum) && quorum >= 1)) throw new RangeError("witness: quorum must be a whole number >= 1");
  const names = new Set(witnesses.map((w) => w.name));
  if (names.size !== witnesses.length) throw new Error("witness: duplicate witness name");
  // The Ed25519 cosignature message does not name the cosigner, so a shared key would count twice.
  const keys = new Set(witnesses.map((w) => `${w.type}:${hex(w.publicKey)}`));
  if (keys.size !== witnesses.length) throw new Error("witness: two witnesses share a key");
  return cosignatures(note, witnesses, { nowSeconds }).length >= quorum;
}

export type WitnessResult =
  | { ok: true; witness: string; lines: string[] }
  | { ok: false; witness: string; reason: "conflict" | "unknown_log" | "forbidden" | "bad_proof" | "bad_request" | "bad_reply" | "unreachable" | "proof_error" | "too_large" | "http_error"; status?: number };

/** Largest witness reply read, and most lines checked (a reply carries one or two cosignatures). */
const MAX_REPLY_BYTES = 64 * 1024, MAX_REPLY_LINES = 16;

/** The body as text, or null past `max` bytes. Reading stops there, so a huge reply costs nothing. */
async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) { void reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
  } catch { return ""; }
  return new TextDecoder().decode(cat(...parts));
}

/** Builds an add-checkpoint request body (c2sp.org/tlog-witness). */
export function addCheckpointBody(oldSize: number, proof: string[], note: string): string {
  if (!Number.isSafeInteger(oldSize) || oldSize < 0) throw new RangeError("witness: bad old size");
  if (proof.length > 63) throw new RangeError("witness: proof too long");
  return `old ${oldSize}\n${proof.map((p) => `${p}\n`).join("")}\n${note}`;
}

/**
 * Asks one witness to cosign. `proofFrom(n)` returns the base64 (standard, padded) consistency proof
 * from size n to this checkpoint. Starts from `old`, the size the witness last signed if known; on 409
 * retries once from the size the witness reports, and once after a 5xx. Never retries a 429: witnesses
 * allow a set number of asks a day (qpd 24 for us), so another ask costs a later hour its signature.
 * Returns the witness's verified cosignature lines.
 */
export async function requestCosignature(
  w: Witness, note: string, proofFrom: (oldSize: number) => Promise<string[]>, doFetch: typeof fetch = fetch, retryMs = RETRY_MS, old = 0,
): Promise<WitnessResult> {
  const seen = { old };
  const first = await askOnce(w, note, proofFrom, doFetch, seen);
  // A 5xx is usually a moment's trouble at the operator: ask once more before going without this witness.
  if (first.ok || first.reason !== "http_error" || (first.status ?? 0) < 500) return first;
  await new Promise((r) => setTimeout(r, retryMs));
  return askOnce(w, note, proofFrom, doFetch, seen);
}

const RETRY_MS = 2_000;

/**
 * The size each witness last signed, from this log's earlier checkpoints (newest first). Asking from that
 * size takes one request; asking from 0 takes two, because the witness first answers 409 with its size.
 */
export function lastSignedSizes(past: string[], origin: string, witnesses: Witness[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const note of past) {
    const n = splitNote(note);
    const f = n && bodyFields(n.body);
    if (!f || f.origin !== origin) continue;
    const left = witnesses.filter((w) => !out.has(w.name));
    if (!left.length) break;
    for (const c of cosignatures(note, left)) out.set(c.witness, f.size);
  }
  return out;
}

/** `seen.old`: the witness's log size, updated when it reports another one. */
async function askOnce(
  w: Witness, note: string, proofFrom: (oldSize: number) => Promise<string[]>, doFetch: typeof fetch, seen: { old: number },
): Promise<WitnessResult> {
  if (!w.url) return { ok: false, witness: w.name, reason: "bad_request" };
  const n = splitNote(note);
  const f = n && bodyFields(n.body);
  if (!n || !f) return { ok: false, witness: w.name, reason: "bad_request" };
  let old = seen.old <= f.size ? seen.old : 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    let proof: string[];
    try { proof = old === 0 ? [] : await proofFrom(old); } catch { return { ok: false, witness: w.name, reason: "proof_error" }; }
    let res: Response;
    try {
      res = await doFetch(`${w.url.replace(/\/$/, "")}/add-checkpoint`, {
        method: "POST", body: addCheckpointBody(old, proof, note), redirect: "manual", signal: AbortSignal.timeout(10_000),
      });
    } catch { return { ok: false, witness: w.name, reason: "unreachable" }; }
    const text = await readCapped(res, MAX_REPLY_BYTES);
    if (text === null) return { ok: false, witness: w.name, reason: "too_large", status: res.status };
    if (res.status === 409 && attempt === 0) {
      const m = /^(0|[1-9]\d*)\n$/.exec(text.slice(0, 32));
      const size = m ? Number(m[1]) : NaN;
      if (!Number.isSafeInteger(size) || size > f.size) return { ok: false, witness: w.name, reason: "conflict", status: 409 };
      old = seen.old = size;
      continue;
    }
    if (res.status === 200) {
      const lines = text.split("\n").filter((l) => l !== "");
      if (lines.length > MAX_REPLY_LINES) return { ok: false, witness: w.name, reason: "bad_reply", status: 200 };
      // One line per witness: only one ever counts, and extra lines would bloat the anchor.
      const good = lines.find((l) => checkCosig(l, n.body, w));
      return good ? { ok: true, witness: w.name, lines: [good] } : { ok: false, witness: w.name, reason: "bad_reply", status: 200 };
    }
    const reason = res.status === 404 ? "unknown_log" : res.status === 403 ? "forbidden" : res.status === 422 ? "bad_proof"
      : res.status === 400 ? "bad_request" : res.status === 409 ? "conflict" : "http_error";
    return { ok: false, witness: w.name, reason, status: res.status };
  }
  return { ok: false, witness: w.name, reason: "conflict", status: 409 };
}

/** The note with the given cosignature lines appended (each line once). */
export function withCosignatures(note: string, lines: string[]): string {
  const have = new Set(note.split("\n"));
  return note + lines.filter((l) => !have.has(l) && (have.add(l), true)).map((l) => `${l}\n`).join("");
}

/**
 * Asks every witness in parallel (sending witnessNote) and returns the full VERNOT note with every
 * valid cosignature appended, plus each witness's result. `sizes`: see lastSignedSizes.
 */
export async function cosignCheckpoint(
  note: string, ed25519Seed: Uint8Array, witnesses: Witness[], proofFrom: (oldSize: number) => Promise<string[]>, doFetch: typeof fetch = fetch, retryMs = RETRY_MS, sizes: Map<string, number> = new Map(),
): Promise<{ note: string; results: WitnessResult[] }> {
  const sent = witnessNote(note, ed25519Seed);
  const results = await Promise.all(witnesses.filter((w) => w.url).map((w) => requestCosignature(w, sent, proofFrom, doFetch, retryMs, sizes.get(w.name) ?? 0)));
  const body = splitNote(note)!.body;
  // Keep only lines that verify against the full note too (they name the same origin, size and root).
  const lines = results.flatMap((r) => {
    const w = r.ok ? witnesses.find((x) => x.name === r.witness) : undefined;
    const line = r.ok && w ? r.lines.find((l) => checkCosig(l, body, w)) : undefined;
    return line ? [line] : [];
  });
  return { note: withCosignatures(note, lines), results };
}
