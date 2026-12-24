// SPDX-License-Identifier: Apache-2.0
/**
 * vernot registry: run your own key registry and revocation feed (spec 12.2 to 12.4), no hosted
 * service needed. It answers the same routes as the hosted registry, so SignedRegistryResolver,
 * RevocationFeedClient, `vernot snapshot pull` (VERNOT_API_URL) and `vernot verify --snapshot`
 * work against it.
 *
 *   vernot registry init     --dir <d> --owner <example.com> [--origin <example.com/revocations>]
 *   vernot registry add      --dir <d> --public-key <file|base64> --agent <id> [--algorithm ML-DSA-44] [--days 180]
 *   vernot registry rotate   <old_key_id> --dir <d> --public-key <file|base64> [--overlap-days 7]
 *   vernot registry revoke   <key_id> --dir <d> [--compromised-since <ISO time>] [--reason superseded|compromised]
 *   vernot registry list     --dir <d> [--json]
 *   vernot registry snapshot --dir <d> --out <snapshot.json>
 *   vernot registry serve    --dir <d> [--port 8787] [--host 127.0.0.1]
 *
 * Run it as `vernot registry ...`, or straight from a checkout: `npx tsx src/vernot/selfRegistryCli.ts init ...`.
 *
 * <d>/registry.json is the state (public). <d>/registry-keys.json holds the two signing seeds
 * (secret, written with mode 600): back it up and never commit it. Losing it means a new registry
 * key, which every verifier must pin again.
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, openSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { SelfRegistry, SelfRegistryError, type SelfRegistryState, type SelfRegistryKeys } from "./selfRegistry";
import type { KeyAlgorithm } from "./registrationProof";
import type { RevocationReason } from "./registryTypes";

export interface Io { out: (s: string) => void; err: (s: string) => void }

const USAGE = `usage:
  vernot registry init     --dir <d> --owner <example.com> [--origin <example.com/revocations>]
  vernot registry add      --dir <d> --public-key <file|base64> --agent <id> [--algorithm ML-DSA-44] [--days 180]
  vernot registry rotate   <old_key_id> --dir <d> --public-key <file|base64> [--overlap-days 7]
  vernot registry revoke   <key_id> --dir <d> [--compromised-since <ISO time>] [--reason superseded|compromised]
  vernot registry list     --dir <d> [--json]
  vernot registry snapshot --dir <d> --out <snapshot.json>
  vernot registry serve    --dir <d> [--port 8787] [--host 127.0.0.1]`;

const VALUE = new Set(["dir", "owner", "origin", "public-key", "agent", "algorithm", "days", "overlap-days", "compromised-since", "reason", "out", "port", "host"]);
const ALLOWED: Record<string, string[]> = {
  init: ["dir", "owner", "origin"],
  add: ["dir", "public-key", "agent", "algorithm", "days"],
  rotate: ["dir", "public-key", "overlap-days", "algorithm", "days"],
  revoke: ["dir", "compromised-since", "reason"],
  list: ["dir", "json"],
  snapshot: ["dir", "out"],
  serve: ["dir", "port", "host"],
};
const ALGS: KeyAlgorithm[] = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87", "MLDSA44-Ed25519", "X-Wing"];

export interface RegistryDeps {
  /** Clock for tests. */
  now?: () => number;
  /** Called by `serve` with the running server, so tests can close it. */
  onListen?: (close: () => void, port: number) => void;
}

const statePath = (dir: string) => join(dir, "registry.json");
const keysPath = (dir: string) => join(dir, "registry-keys.json");

/** Writes through a temp file and rename, so a crash never leaves half a state file. */
function writeAtomic(path: string, text: string, mode = 0o644) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

function load(dir: string, now?: () => number): SelfRegistry {
  if (!existsSync(statePath(dir)) || !existsSync(keysPath(dir))) throw new SelfRegistryError("not_found", `no registry in ${dir}; run vernot registry init first`);
  const state = JSON.parse(readFileSync(statePath(dir), "utf8")) as SelfRegistryState;
  let keys: SelfRegistryKeys;
  try { keys = JSON.parse(readFileSync(keysPath(dir), "utf8")) as SelfRegistryKeys; } catch { throw new Error(`${keysPath(dir)}: not a registry key file`); } // the parser's error quotes the secret keys
  return new SelfRegistry(state, keys, now);
}
const save = (dir: string, reg: SelfRegistry) => writeAtomic(statePath(dir), JSON.stringify(reg.state, null, 2) + "\n");

/** A public key from a file (raw bytes, or base64 text) or from base64 / base64url given inline. */
function readPublicKey(v: string): Uint8Array {
  let text = v;
  if (existsSync(v)) {
    const raw = readFileSync(v);
    const asText = raw.toString("utf8").trim();
    if (!/^[A-Za-z0-9+/_=-]+$/.test(asText)) return new Uint8Array(raw);
    text = asText;
  }
  const s = text.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+=*$/.test(s)) throw new SelfRegistryError("invalid_request", "--public-key must be a file or base64");
  return Uint8Array.from(Buffer.from(s, "base64"));
}

function parse(argv: string[]): { pos: string[]; flags: Record<string, string | true> } | string {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    const name = a.slice(2);
    if (name === "json" || name === "help") { flags[name] = true; continue; }
    if (!VALUE.has(name)) return `unknown option --${name}`;
    const v = argv[++i];
    if (v === undefined || v.startsWith("--")) return `--${name} needs a value`;
    flags[name] = v;
  }
  return { pos, flags };
}

const num = (v: string | true | undefined, name: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (typeof v !== "string" || !Number.isFinite(n)) throw new SelfRegistryError("invalid_request", `--${name} must be a number`);
  return n;
};

export async function registryCommand(argv: string[], io: Io, deps: RegistryDeps = {}): Promise<number> {
  const p = parse(argv);
  if (typeof p === "string") { io.err(`${p}\n${USAGE}`); return 2; }
  const [sub, target] = p.pos;
  if (!sub || p.flags.help || !ALLOWED[sub]) { io.err(USAGE); return 2; }
  const bad = Object.keys(p.flags).find((f) => !ALLOWED[sub].includes(f));
  if (bad) { io.err(`unknown option --${bad} for registry ${sub}\n${USAGE}`); return 2; }
  const dir = p.flags.dir;
  if (typeof dir !== "string") { io.err(`--dir is required\n${USAGE}`); return 2; }
  const needsTarget = sub === "rotate" || sub === "revoke";
  if (needsTarget !== Boolean(target) || p.pos.length > (needsTarget ? 2 : 1)) { io.err(USAGE); return 2; }
  if (needsTarget && !/^[0-9a-f]{64}$/.test(target)) { io.err("key_id must be 64 lowercase hex characters"); return 2; }

  try {
    if (sub === "init") {
      const owner = p.flags.owner;
      if (typeof owner !== "string") { io.err("--owner is required (your domain or organisation)"); return 2; }
      const origin = typeof p.flags.origin === "string" ? p.flags.origin : `${owner}/revocations`;
      if (existsSync(statePath(dir)) || existsSync(keysPath(dir))) { io.err(`${dir} already holds a registry`); return 2; }
      const { state, keys } = SelfRegistry.create(owner, origin);
      mkdirSync(dir, { recursive: true });
      const fd = openSync(keysPath(dir), "wx", 0o600);
      try { writeSync(fd, JSON.stringify(keys, null, 2) + "\n"); } finally { closeSync(fd); }
      writeAtomic(statePath(dir), JSON.stringify(state, null, 2) + "\n");
      const reg = new SelfRegistry(state, keys, deps.now);
      io.out(`registry made in ${dir}. Keep registry-keys.json secret and backed up.`);
      io.out("Pin these in every verifier's trust.json:");
      io.out(JSON.stringify(reg.trustKeys(), null, 2));
      return 0;
    }

    const reg = load(dir, deps.now);
    if (sub === "add" || sub === "rotate") {
      if (typeof p.flags["public-key"] !== "string") { io.err("--public-key is required"); return 2; }
      const alg = p.flags.algorithm;
      if (alg !== undefined && !ALGS.includes(alg as KeyAlgorithm)) { io.err(`--algorithm is one of ${ALGS.join(", ")}`); return 2; }
      const base = { public_key: readPublicKey(p.flags["public-key"]), ...(alg ? { algorithm: alg as KeyAlgorithm } : {}), lifetime_days: num(p.flags.days, "days") };
      if (sub === "add") {
        if (typeof p.flags.agent !== "string") { io.err("--agent is required"); return 2; }
        const r = await reg.add({ ...base, agent_id: p.flags.agent });
        save(dir, reg);
        io.out(`added ${r.key_id} for ${r.agent_id}, expires ${r.expires_at}`);
      } else {
        const r = await reg.rotate(target, { ...base, overlap_days: num(p.flags["overlap-days"], "overlap-days") });
        save(dir, reg);
        io.out(`added ${r.added.key_id} for ${r.added.agent_id}; ${r.old.key_id} now expires ${r.old.expires_at}`);
        io.out("The old key is not revoked. If it was stolen, also run: vernot registry revoke " + r.old.key_id + " --reason compromised");
      }
      return 0;
    }
    if (sub === "revoke") {
      const reason = p.flags.reason;
      if (reason !== undefined && reason !== "superseded" && reason !== "compromised") { io.err("--reason is superseded or compromised"); return 2; }
      const cs = p.flags["compromised-since"];
      const r = await reg.revoke(target, { ...(typeof cs === "string" ? { compromised_since: cs } : {}), ...(reason ? { reason: reason as RevocationReason } : {}) });
      save(dir, reg);
      io.out(r.logged
        ? `revoked ${target}: not trusted for signatures from ${r.record.compromised_since} on. Logged in the revocation feed.`
        : `${target} was already revoked with that time or an earlier one; nothing changed.`);
      return 0;
    }
    if (sub === "list") {
      const recs = reg.list();
      if (p.flags.json) { io.out(JSON.stringify(recs, null, 2)); return 0; }
      if (recs.length === 0) io.out("no keys");
      for (const r of recs) io.out(`${r.key_id}  ${r.agent_id}  ${r.algorithm}  ${r.revoked_at ? `revoked ${r.revoked_at}` : `expires ${r.expires_at}`}`);
      return 0;
    }
    if (sub === "snapshot") {
      const out = p.flags.out;
      if (typeof out !== "string") { io.err("--out is required"); return 2; }
      if (existsSync(out)) { io.err(`${out} already exists; pass another --out`); return 2; }
      const snap = await reg.snapshot();
      writeAtomic(out, JSON.stringify(snap, null, 2) + "\n");
      io.out(`saved snapshot: ${snap.signers.length} signer records, ${reg.state.feed.length} revocations: ${out}`);
      return 0;
    }
    // serve: reads the state on each request, so `revoke` in another terminal takes effect at once.
    const port = num(p.flags.port, "port") ?? 8787;
    const host = typeof p.flags.host === "string" ? p.flags.host : "127.0.0.1";
    await new Promise<void>((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          const live = load(dir, deps.now);
          const r = (await live.handle(new Request(`http://${host}${req.url ?? "/"}`, { method: req.method }))) ?? new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
          res.writeHead(r.status, Object.fromEntries(r.headers));
          res.end(Buffer.from(await r.arrayBuffer()));
        } catch {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end('{"error":"internal_error"}');
        }
      });
      server.on("error", reject);
      server.listen(port, host, () => {
        const addr = server.address();
        const bound = typeof addr === "object" && addr ? addr.port : port;
        io.out(`serving ${dir} on http://${host}:${bound} (put it behind HTTPS before others use it)`);
        deps.onListen?.(() => server.close(() => resolve()), bound);
      });
    });
    return 0;
  } catch (e) {
    if (e instanceof SelfRegistryError) { io.err(e.message); return e.code === "not_found" ? 1 : 2; }
    io.err(`registry ${sub} failed: ${(e as Error).message}`);
    return 1;
  }
}

// Run when called as a program (npx tsx src/vernot/selfRegistryCli.ts ...), not when imported.
if (typeof process !== "undefined" && process.argv[1] && /selfRegistryCli(\.ts|\.js|\.mjs)?$/.test(process.argv[1])) {
  registryCommand(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s) })
    .then((code) => { if (code !== 0 || !process.argv.includes("serve")) process.exit(code); }, (e) => { console.error(e); process.exit(2); });
}
