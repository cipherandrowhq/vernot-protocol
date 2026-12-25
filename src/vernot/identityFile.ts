/**
 * A signing key kept in a local file, made on first use (Node.js only). Same file as the
 * Python `load_or_create_identity`:
 *
 *   const me = await loadOrCreateIdentity();   // ~/.vernot/identity.json, or $VERNOT_HOME/identity.json
 *
 * The file holds the key's seed (mode 0600, folder 0700). For production keep the seed in a
 * secret store, or use kmsIdentity; this is the quick start.
 */
import type * as Fs from "node:fs";
import type * as Os from "node:os";
import type * as Path from "node:path";
import { createIdentity, type VernotIdentity } from "./sdk";
import { isHigherSig, type HigherSig } from "./mlDsaLevels";
import { bytesToHex, hexToBytes } from "./codebook";

// Node built-ins are fetched at call time, not imported, so the SDK bundles for browsers and edge
// runtimes; only these two functions need Node.
function node(): { fs: typeof Fs; os: typeof Os; path: typeof Path } {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) throw new Error("loadOrCreateIdentity needs Node.js 20.16 or later; elsewhere use createIdentity or kmsIdentity");
  return { fs: get("node:fs") as typeof Fs, os: get("node:os") as typeof Os, path: get("node:path") as typeof Path };
}

/** Seed bytes per algorithm. ML-DSA (FIPS 204) keygen takes a 32 byte seed at every level. */
const SEED_SIZE: Record<string, number> = { "ML-DSA-44": 32, "ML-DSA-65": 32, "ML-DSA-87": 32, "SLH-DSA-SHAKE-128f": 48, "MLDSA44-Ed25519": 64 };

export function defaultIdentityPath(): string {
  const { os, path } = node();
  return path.join(process.env.VERNOT_HOME || path.join(os.homedir(), ".vernot"), "identity.json");
}

async function load(path: string): Promise<VernotIdentity> {
  const text = node().fs.readFileSync(path, "utf8");
  let d: { vernot_identity?: number; alg?: string; key_id?: string; seed?: string } = {};
  try { d = JSON.parse(text) ?? {}; } catch { /* the parser's own error prints the file's text, and the seed with it */ }
  const size = SEED_SIZE[d.alg ?? ""];
  if (d.vernot_identity !== 1 || !size || typeof d.seed !== "string" || !/^[0-9a-f]*$/.test(d.seed) || d.seed.length !== size * 2) {
    throw new Error(`${path}: not a VERNOT identity file`);
  }
  const higher = isHigherSig(d.alg) ? { alg: d.alg } : {};
  const id = await createIdentity({ hybrid: d.alg === "MLDSA44-Ed25519", seed: hexToBytes(d.seed), ...higher });
  if (d.key_id && d.key_id !== id.keyId) throw new Error(`${path}: key_id does not match the seed`);
  return id;
}

/**
 * The identity in `path`, made and saved there on first use. `hybrid` and `alg` only apply when it is
 * made: `alg: "ML-DSA-65" | "ML-DSA-87" | "SLH-DSA-SHAKE-128f"` makes an optional higher-level or hash-based key (spec 8.8, 8.9).
 */
export async function loadOrCreateIdentity(path = defaultIdentityPath(), opts: { hybrid?: boolean; alg?: HigherSig } = {}): Promise<VernotIdentity> {
  const { fs, path: p } = node();
  if (await written(path)) return load(path);
  const empty = sizeOf(path) === 0; // and stayed so while written() watched: a crash while an older version wrote it
  fs.mkdirSync(p.dirname(path), { recursive: true, mode: 0o700 });
  const seed = crypto.getRandomValues(new Uint8Array(opts.hybrid ? 64 : opts.alg === "SLH-DSA-SHAKE-128f" ? 48 : 32));
  const id = await createIdentity({ hybrid: opts.hybrid, seed, ...(opts.alg ? { alg: opts.alg } : {}) });
  const body = JSON.stringify({ vernot_identity: 1, alg: id.alg, key_id: id.keyId, seed: bytesToHex(seed) });
  const tmp = `${path}.${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}.tmp`;
  const exists = (e: unknown) => (e as NodeJS.ErrnoException).code === "EEXIST";
  try {
    writeNew(tmp, body);
    if (empty && sizeOf(path) === 0) { fs.renameSync(tmp, path); return load(path); }
    try { fs.linkSync(tmp, path); } catch (e) { // whole or not there at all, and never over another process's key
      // Without hard links on this filesystem, written in place.
      if (!exists(e)) try { writeNew(path, body); } catch (e2) { if (!exists(e2)) throw e2; }
      await written(path); // another process may still be writing its own
    }
  } finally { fs.rmSync(tmp, { force: true }); }
  return load(path); // what is there, so processes that start together agree
}

function writeNew(path: string, body: string): void {
  const { fs } = node();
  const fd = fs.openSync(path, "wx", 0o600);
  try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function sizeOf(path: string): number | undefined {
  return node().fs.statSync(path, { throwIfNoEntry: false })?.size;
}

/** True when the file holds something. An empty one gets half a second: another process may be writing it. */
async function written(path: string): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    const size = sizeOf(path);
    if (size === undefined) return false;
    if (size > 0) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
