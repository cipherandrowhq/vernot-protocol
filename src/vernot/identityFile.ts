/**
 * A signing key kept in a local file, made on first use (Node.js only). Same file as the
 * Python `load_or_create_identity`:
 *
 *   const me = await loadOrCreateIdentity();   // ~/.vernot/identity.json, or $VERNOT_HOME/identity.json
 *
 * The file holds the key's seed (mode 0600, folder 0700). For production keep the seed in a
 * secret store, or use kmsIdentity; this is the quick start.
 */
import { mkdirSync, openSync, readFileSync, writeSync, closeSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createIdentity, type VernotIdentity } from "./sdk";
import { bytesToHex, hexToBytes } from "./codebook";

const SEED_SIZE: Record<string, number> = { "ML-DSA-44": 32, "MLDSA44-Ed25519": 64 };

export function defaultIdentityPath(): string {
  return join(process.env.VERNOT_HOME || join(homedir(), ".vernot"), "identity.json");
}

async function load(path: string): Promise<VernotIdentity> {
  const d = JSON.parse(readFileSync(path, "utf8")) as { vernot_identity?: number; alg?: string; key_id?: string; seed?: string };
  const size = SEED_SIZE[d.alg ?? ""];
  if (d.vernot_identity !== 1 || !size || typeof d.seed !== "string" || !/^[0-9a-f]*$/.test(d.seed) || d.seed.length !== size * 2) {
    throw new Error(`${path}: not a VERNOT identity file`);
  }
  const id = await createIdentity({ hybrid: d.alg === "MLDSA44-Ed25519", seed: hexToBytes(d.seed) });
  if (d.key_id && d.key_id !== id.keyId) throw new Error(`${path}: key_id does not match the seed`);
  return id;
}

/** The identity in `path`, made and saved there on first use. `hybrid` only applies when it is made. */
export async function loadOrCreateIdentity(path = defaultIdentityPath(), opts: { hybrid?: boolean } = {}): Promise<VernotIdentity> {
  if (existsSync(path)) return load(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const seed = crypto.getRandomValues(new Uint8Array(opts.hybrid ? 64 : 32));
  const id = await createIdentity({ hybrid: opts.hybrid, seed });
  let fd: number;
  try { fd = openSync(path, "wx", 0o600); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return load(path); // another process made it first
    throw e;
  }
  try { writeSync(fd, JSON.stringify({ vernot_identity: 1, alg: id.alg, key_id: id.keyId, seed: bytesToHex(seed) })); } finally { closeSync(fd); }
  return id;
}
