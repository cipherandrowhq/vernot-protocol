/**
 * Signed checkpoints for the receipt log, in the C2SP tlog-checkpoint layout
 * (origin, tree size, base64 root hash, then extension lines) wrapped as a
 * C2SP signed note. The signature is ML-DSA-44 over the body with context
 * "vernot-checkpoint-v1". C2SP has no ML-DSA note key type yet, so the 4-byte
 * key hash is the first 4 bytes of log_id = SHA256(log public key).
 *
 * The one extension line, "vernot-time <timestamp>", is the log's clock when
 * it signed. An attestation in the tree is no later than that time.
 */
import { signWith, type MlDsa44KeySigner } from "../kms/mlDsaSigner";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";

export const CHECKPOINT_CONTEXT = new TextEncoder().encode("vernot-checkpoint-v1");
const ML_DSA44_SIG = 2420;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const te = new TextEncoder();

export interface Checkpoint {
  origin: string;
  size: number;
  root: Uint8Array;
  /** Log clock when signed (spec 4 timestamp form). */
  time: string;
}

const b64 = (b: Uint8Array): string => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const fromB64 = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) throw new Error("bad base64");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

export const logIdOf = (logPublicKey: Uint8Array): string => bytesToHex(sha256(logPublicKey));

export function checkpointBody(cp: Checkpoint): string {
  if (!cp.origin || /[\n\s]/.test(cp.origin)) throw new Error("checkpoint: origin must be one non-empty token");
  if (!Number.isSafeInteger(cp.size) || cp.size < 0) throw new Error("checkpoint: bad size");
  if (cp.root.length !== 32) throw new Error("checkpoint: root must be 32 bytes");
  if (!TS.test(cp.time)) throw new Error("checkpoint: bad time");
  return `${cp.origin}\n${cp.size}\n${b64(cp.root)}\nvernot-time ${cp.time}\n`;
}

/** Signs a checkpoint and returns the signed note text. */
export function signCheckpoint(cp: Checkpoint, logSecretKey: Uint8Array, logPublicKey: Uint8Array): string {
  const body = checkpointBody(cp);
  return signedNote(cp, body, ml_dsa44.sign(te.encode(body), logSecretKey, { context: CHECKPOINT_CONTEXT }), logPublicKey);
}

/** signCheckpoint through a key that may be remote (KMS/HSM). Same output. */
export async function signCheckpointWith(cp: Checkpoint, signer: MlDsa44KeySigner): Promise<string> {
  const body = checkpointBody(cp);
  return signedNote(cp, body, await signWith(signer, te.encode(body), CHECKPOINT_CONTEXT), signer.publicKey);
}

function signedNote(cp: Checkpoint, body: string, sig: Uint8Array, logPublicKey: Uint8Array): string {
  const keyHash = sha256(logPublicKey).slice(0, 4);
  const blob = new Uint8Array(4 + sig.length);
  blob.set(keyHash);
  blob.set(sig, 4);
  return `${body}\n— ${cp.origin} ${b64(blob)}\n`;
}

function parseBody(body: string): Checkpoint | null {
  const lines = body.split("\n");
  // body ends with "\n", so the last element is "".
  if (lines.length !== 5 || lines[4] !== "") return null;
  const [origin, sizeS, rootS, timeLine] = lines;
  if (!origin || /\s/.test(origin) || !/^(0|[1-9]\d*)$/.test(sizeS)) return null;
  const size = Number(sizeS);
  if (!Number.isSafeInteger(size)) return null;
  let root: Uint8Array;
  try { root = fromB64(rootS); } catch { return null; }
  if (root.length !== 32) return null;
  const m = /^vernot-time (\S+)$/.exec(timeLine);
  if (!m || !TS.test(m[1]) || !Number.isFinite(Date.parse(m[1]))) return null;
  return { origin, size, root, time: m[1] };
}

/**
 * Verifies a signed note against one log key and origin. Returns the checkpoint,
 * or null if the note is malformed, the origin differs, or no signature line by
 * this key verifies. Other signature lines (for example witnesses) are ignored.
 */
export function verifyCheckpoint(note: string, logPublicKey: Uint8Array, origin: string): Checkpoint | null {
  const split = note.indexOf("\n\n");
  if (split < 0) return null;
  const body = note.slice(0, split + 1);
  const cp = parseBody(body);
  if (!cp || cp.origin !== origin) return null;
  const sigLines = note.slice(split + 2).split("\n");
  if (sigLines.pop() !== "") return null;
  const keyHash = sha256(logPublicKey).slice(0, 4);
  for (const line of sigLines) {
    const m = /^— (\S+) ([A-Za-z0-9+/=]+)$/.exec(line);
    if (!m) return null;
    if (m[1] !== origin) continue;
    let blob: Uint8Array;
    try { blob = fromB64(m[2]); } catch { return null; }
    if (blob.length !== 4 + ML_DSA44_SIG) continue;
    if (blob[0] !== keyHash[0] || blob[1] !== keyHash[1] || blob[2] !== keyHash[2] || blob[3] !== keyHash[3]) continue;
    let ok = false;
    try { ok = ml_dsa44.verify(blob.slice(4), te.encode(body), logPublicKey, { context: CHECKPOINT_CONTEXT }); } catch { ok = false; }
    if (ok) return cp;
  }
  return null;
}
