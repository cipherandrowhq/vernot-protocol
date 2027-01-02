// SPDX-License-Identifier: Apache-2.0
/**
 * Gateway doctor: a self check for the open VERNOT gateway that a customer, or their coding agent,
 * runs to find what is wrong with a setup and how to fix it. Each check names the values it saw
 * (paths, URLs, key ids, HTTP codes) and, when it is not a pass, the exact fix: a command, a
 * setting, or a docs link.
 *
 * Used by `node gateway.mjs doctor` and by the running gateway's GET /v1/doctor. Everything that
 * touches the machine (files, network, clock) comes in through `DoctorDeps`, so tests can fake it.
 * Secrets (the local token, the API key, the key file) never appear in a report: they are masked.
 */
import { sqliteInMemory } from "./sqliteName";
import { checkGatewayConfig, type GatewayRoute } from "./gateway";
import { createIdentity, freshId, vernot, type VernotIdentity } from "../sdk";
import { fromB64url, jcs, signedContent } from "../mcpEnvelope";
import { blindDigestHex, blindStampRequest, parseBlindRequest } from "../receipts/blind";
import { bytesToHex, hexToBytes } from "../codebook";
import { VernotMcpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { vernotFetch } from "../wrap/a2a";

/** The gateway release doctor reports (kit/vernot-gateway/package.json "version"). */
export const GATEWAY_VERSION = "0.2.0";

export type DoctorStatus = "pass" | "fail" | "warn" | "skip";
export interface DoctorFix { text: string; command?: string; env?: Record<string, string>; docs?: string }
export interface DoctorCheck { id: string; title: string; status: DoctorStatus; detail: string; fix: DoctorFix | null }
export interface DoctorReport {
  vernot_doctor: 1;
  at: string;
  gateway: { key_id: string | null; name: string | null; version: string };
  ok: boolean;
  counts: { pass: number; fail: number; warn: number; skip: number };
  checks: DoctorCheck[];
}

/** Check ids, in report order. Stable: UIs and coding agents key on them. */
export const DOCTOR_CHECK_IDS = [
  "config", "key", "token", "running", "cloud_url", "cloud_key_and_registration", "stamp_mode",
  "inbound_refusals", "peers", "replay_state", "sidecar_health",
] as const;

export const DOCS = {
  readme: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md",
  run: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md#run-it",
  stamping: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md#stamping-vernot-cloud-receipts",
  routes: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md#routes",
  limits: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md#limits",
  kms: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/README.md#key-in-aws-kms-instead-of-a-file",
  pilot: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/PILOT.md",
  pilotStart: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/PILOT.md#4-run-them-with-stamping",
  pilotCheck: "https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-gateway/PILOT.md#5-check-it",
  apiKeys: "https://dash.vernot.dev/account/#keys",
  gateways: "https://dash.vernot.dev/account/#gateways",
  billing: "https://dash.vernot.dev/account/#billing",
  sidecar: "https://cipherandrow.com/agent-controls/get-the-sidecar.html",
} as const;

/** How long a queued stamp may wait before doctor warns about it. */
export const QUEUE_WARN_MS = 15 * 60_000;
/** The route label the test stamp carries, so the dashboard shows it as doctor's. */
export const DOCTOR_STAMP_ROUTE = "doctor";

export type NetErrorKind = "dns" | "refused" | "timeout" | "tls" | "reset" | "unreachable" | "other";
export type ProbeResult = { ok: true; ms: number; address?: string } | { ok: false; kind: NetErrorKind; code?: string; message: string };

export interface DoctorFileStat { mode: number; mtimeMs: number }

export interface DoctorDeps {
  /** Outbound HTTP: VERNOT Cloud and peer gateways. */
  fetch: typeof fetch;
  /** The gateway being checked. Default: fetch(<url><path>). In process: the handler itself. */
  gateway?: (path: string, init?: RequestInit) => Promise<Response>;
  /** Throws an error with `code` (ENOENT, EACCES...) like node:fs. */
  readFile(path: string): string;
  stat(path: string): DoctorFileStat;
  readdir(path: string): string[];
  /** DNS, then TCP (and TLS for https) to the URL's host. */
  probe(url: URL, timeoutMs: number): Promise<ProbeResult>;
  now(): number;
  /** False where file modes mean nothing (Windows). Default true. */
  checkFileMode?: boolean;
  /** The gateway's own identity, when doctor runs inside it (needed for a KMS key). */
  identity?: VernotIdentity;
  /** Set when doctor runs inside the gateway: what the running handler reports about itself. */
  inProcess?: {
    keyId: string;
    routes: number;
    replayState: "memory" | "shared";
    stamping: { mode: string; blind: boolean; queue: "file" | "memory" } | null;
  };
}

export interface DoctorOptions {
  /** The gateway's environment (VERNOT_GATEWAY_*, PORT...). */
  env: Record<string, string | undefined>;
  /** Where the gateway answers. Default http://localhost:<PORT or 8787>. */
  url?: string;
  /** Send one real test stamp (default true). */
  stamp?: boolean;
}

interface PeerEntry { key_id?: unknown; public_key?: unknown }
interface Ctx {
  env: Record<string, string | undefined>;
  deps: DoctorDeps;
  url: string;
  gw: (path: string, init?: RequestInit) => Promise<Response>;
  cfgPath?: string;
  cfg: Record<string, unknown> | null;
  routes: GatewayRoute[];
  peers: PeerEntry[];
  keyFile?: string;
  keyId: string | null;
  identity: VernotIdentity | null;
  secrets: string[];
  running: { ok: boolean; keyId?: string; routes?: number };
  cloudReachable: boolean;
}

const HEX64 = /^[0-9a-f]{64}$/;
const LOCAL_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1|host\.docker\.internal)$/i;

/** A secret shown only by its last 4 characters (nothing for short ones). */
export function maskSecret(s: string): string {
  return s.length >= 12 ? `****${s.slice(-4)}` : "****";
}

const short = (k: string) => (k.length > 16 ? `${k.slice(0, 16)}...` : k);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Quotes a path for a POSIX shell when it needs it. */
export const shellQuote = (s: string) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const errCode = (e: unknown) => (e as { code?: string })?.code ?? "";
const minutes = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : ms < 2 * 3600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3600_000).toFixed(1)} h`);

/** What kind of network failure an error from fetch (undici) or node:net is. */
export function classifyNetError(e: unknown): { kind: NetErrorKind; code?: string; message: string } {
  const err = e as { name?: string; code?: string; message?: string; cause?: { code?: string; message?: string; name?: string } };
  const code = err?.cause?.code ?? err?.code;
  const message = err?.cause?.message ?? err?.message ?? String(e);
  if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.cause?.name === "ConnectTimeoutError" || code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return { kind: "timeout", code, message };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME" || code === "EAI_NODATA") return { kind: "dns", code, message };
  if (code === "ECONNREFUSED") return { kind: "refused", code, message };
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET" || code === "EPIPE") return { kind: "reset", code, message };
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "EADDRNOTAVAIL") return { kind: "unreachable", code, message };
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|HOSTNAME_MISMATCH|ERR_TLS/i.test(code ?? "") || /certificate|TLS|SSL/i.test(message)) return { kind: "tls", code, message };
  return { kind: "other", code, message };
}

/** One plain sentence for a network failure to `where`. */
export function describeNetError(kind: NetErrorKind, where: string, code?: string): string {
  const c = code ? ` (${code})` : "";
  switch (kind) {
    case "dns": return `DNS lookup failed for ${where}${c}: the host name does not resolve from here`;
    case "refused": return `connection refused by ${where}${c}: nothing listens on that port`;
    case "timeout": return `no answer from ${where} in time${c}: a firewall, proxy or wrong address`;
    case "tls": return `TLS handshake with ${where} failed${c}`;
    case "reset": return `${where} dropped the connection${c}`;
    case "unreachable": return `no route to ${where}${c}`;
    default: return `could not reach ${where}${c}`;
  }
}

const withTimeout = (ms: number): AbortSignal => AbortSignal.timeout(ms);
const sha256Hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try { const v = await res.json(); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

// ─── checks ──────────────────────────────────────────────────────────────────

type Out = Omit<DoctorCheck, "id" | "title">;
const pass = (detail: string): Out => ({ status: "pass", detail, fix: null });
const fail = (detail: string, fix: DoctorFix): Out => ({ status: "fail", detail, fix });
const warn = (detail: string, fix: DoctorFix | null): Out => ({ status: "warn", detail, fix });
const skip = (detail: string, fix: DoctorFix | null = null): Out => ({ status: "skip", detail, fix });

const TITLES: Record<(typeof DOCTOR_CHECK_IDS)[number], string> = {
  config: "Config file",
  key: "Signing key",
  token: "Local token",
  running: "Gateway running",
  cloud_url: "VERNOT Cloud reachable",
  cloud_key_and_registration: "Cloud API key and key registration",
  stamp_mode: "Stamp mode and retry queue",
  inbound_refusals: "Inbound routes refuse bad traffic",
  peers: "Peer gateways",
  replay_state: "Replay state",
  sidecar_health: "Health charts",
};

async function checkConfig(c: Ctx): Promise<Out> {
  const path = c.env.VERNOT_GATEWAY_CONFIG;
  if (!path) {
    return fail("VERNOT_GATEWAY_CONFIG is not set, so the gateway has no routes and will not start.", {
      text: "Point VERNOT_GATEWAY_CONFIG at your config file (shape: examples/gateway.json).",
      env: { VERNOT_GATEWAY_CONFIG: "/etc/vernot/gateway.json" }, docs: DOCS.run,
    });
  }
  c.cfgPath = path;
  let text: string;
  try { text = c.deps.readFile(path); } catch (e) {
    if (errCode(e) === "EACCES") return fail(`${path}: permission denied, this user cannot read it.`, { text: `Let the gateway's user read the config file (it holds no secrets).`, command: `chmod 644 ${shellQuote(path)}` });
    if (errCode(e) === "EISDIR") return fail(`${path} is a folder, not a file.`, { text: "Set VERNOT_GATEWAY_CONFIG to the JSON file itself.", env: { VERNOT_GATEWAY_CONFIG: `${path.replace(/\/$/, "")}/gateway.json` } });
    return fail(`${path}: no such file.`, {
      text: `Create the config file, or fix the path. In Docker, mount it: -v "$PWD/gateway.json:${path}:ro".`,
      env: { VERNOT_GATEWAY_CONFIG: path }, docs: DOCS.run,
    });
  }
  let cfg: unknown;
  try { cfg = JSON.parse(text); } catch (e) {
    return fail(`${path} is not valid JSON: ${(e as Error).message}.`, {
      text: "Fix the JSON at the place the error names (a missing comma or quote is the usual cause). This command prints the same error:",
      command: `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' ${shellQuote(path)}`,
    });
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return fail(`${path} must hold one JSON object with "routes" and "peers".`, { text: "Start from examples/gateway.json.", docs: DOCS.run });
  c.cfg = cfg as Record<string, unknown>;
  const routes = c.cfg.routes ?? [], peers = c.cfg.peers ?? [];
  if (!Array.isArray(routes)) return fail(`${path}: "routes" must be a list.`, { text: `Make "routes" a JSON list of route objects.`, docs: DOCS.routes });
  if (!Array.isArray(peers)) return fail(`${path}: "peers" must be a list.`, { text: `Make "peers" a JSON list of peer entries (the "peer" part of your partner's keygen output).`, docs: DOCS.run });
  c.routes = routes as GatewayRoute[];
  c.peers = peers as PeerEntry[];
  // "local:<name>" is a tool the config runs as a command (localTools), not an address to check here.
  const run = c.cfg.localTools as Record<string, { command?: unknown }> | undefined;
  const isRun = (u: unknown) => typeof u === "string" && u.startsWith("local:") && !!run && Object.prototype.hasOwnProperty.call(run, u.slice(6)) && typeof run[u.slice(6)]?.command === "string";
  const routed = c.routes.map((r) => (isRun(r?.url) ? { ...r, url: "http://127.0.0.1/" } : r));
  // The gateway's own validation, so the message is the one it prints when it refuses to start.
  try {
    checkGatewayConfig({ identity: undefined as unknown as VernotIdentity, peers: [], routes: routed, format: c.cfg.format as "binary" | "json" | undefined, stamp: c.env.VERNOT_GATEWAY_STAMP_URL ? {} as never : undefined });
  } catch (e) {
    return fail(`${path}: ${(e as Error).message}. The gateway refuses to start with this config.`, { text: "Fix that route in the config file, then restart the gateway.", docs: DOCS.routes });
  }
  for (const [i, p] of c.peers.entries()) {
    if (!p || typeof p !== "object" || typeof p.key_id !== "string" || !HEX64.test(p.key_id)) {
      return fail(`${path}: peers[${i}] has no valid key_id (64 hex characters).`, { text: "Paste the whole \"peer\" entry from your partner's keygen output.", docs: DOCS.run });
    }
    let pk: Uint8Array;
    try { pk = fromB64url(String(p.public_key ?? "")); } catch { pk = new Uint8Array(0); }
    if (pk.length !== 1312) {
      return fail(`${path}: peers[${i}] (key_id ${short(p.key_id)}) has no valid public_key (base64url ML-DSA-44, 1312 bytes; got ${pk.length}).`, { text: "Paste the whole \"peer\" entry from your partner's keygen output, without line breaks.", docs: DOCS.run });
    }
    if (await sha256Hex(pk) !== p.key_id) {
      return fail(`${path}: peers[${i}] key_id ${p.key_id} does not match its public_key (the entry was edited or mixed with another).`, { text: "Paste your partner's whole \"peer\" entry again, unchanged.", docs: DOCS.run });
    }
  }
  const listed = new Set(c.peers.map((p) => p.key_id as string));
  const missing = c.routes.filter((r) => r.direction === "out" && !r.local && !listed.has(r.peer!));
  if (missing.length) {
    const r = missing[0];
    return fail(`${path}: route out/${r.name} sends to peer ${r.peer}, but that key_id is not in "peers", so its answers cannot be checked and every call fails.`, {
      text: `Add your partner's "peer" entry (from their keygen output) to "peers", with key_id ${r.peer}.`, docs: DOCS.run,
    });
  }
  const notes: string[] = [];
  let out: Out | null = null;
  for (const r of c.routes) {
    if (r.direction !== "out" || r.local || !r.url) continue;
    const u = new URL(r.url);
    if (u.protocol === "http:" && !LOCAL_HOSTS.test(u.hostname)) {
      notes.push(`out/${r.name} sends to ${r.url} over plain http`);
      out ??= warn("", { text: `Signed is not encrypted: put TLS in front of the peer and use an https URL, for example https://${u.host}${u.pathname}.`, docs: DOCS.readme });
    }
  }
  const names = c.routes.map((r) => `${r.direction}/${r.name} (${r.kind})`).join(", ") || "none";
  const summary = `${path}: ${plural(c.routes.length, "route")} [${names}], ${plural(c.peers.length, "peer")}.`;
  if (out) return { ...out, detail: `${summary} ${notes.join("; ")}: anyone on the path can read the body.` };
  return pass(summary);
}

async function checkKey(c: Ctx): Promise<Out> {
  const env = c.env;
  if (env.VERNOT_GATEWAY_KMS_KEY_ID) {
    const missing = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"].filter((n) => !env[n]);
    if (!env.AWS_REGION && !env.AWS_DEFAULT_REGION) missing.unshift("AWS_REGION");
    if (missing.length) return fail(`The key is in AWS KMS (VERNOT_GATEWAY_KMS_KEY_ID is set) but ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set: the gateway will not start.`, { text: "Set the AWS settings for the KMS key.", env: Object.fromEntries(missing.map((n) => [n, n === "AWS_REGION" ? "us-east-1" : "<value>"])), docs: DOCS.kms });
    if (c.identity) c.keyId = c.identity.keyId;
    return pass(`The key is in AWS KMS (${short(env.VERNOT_GATEWAY_KMS_KEY_ID)})${c.keyId ? `, key_id ${short(c.keyId)}` : ""}: the secret key never leaves it.`);
  }
  const file = env.VERNOT_GATEWAY_KEY_FILE;
  if (!file) {
    if (c.identity) { c.keyId = c.identity.keyId; return pass(`The gateway signs with key_id ${short(c.keyId)} (no key file in its environment).`); }
    return fail("VERNOT_GATEWAY_KEY_FILE is not set (and no KMS key): the gateway has nothing to sign with and will not start.", {
      text: "Make a key file once, register it on the Gateways page, and point VERNOT_GATEWAY_KEY_FILE at it.",
      command: "node gateway.mjs keygen keys/gateway.key", env: { VERNOT_GATEWAY_KEY_FILE: "keys/gateway.key" }, docs: DOCS.run,
    });
  }
  c.keyFile = file;
  let text: string;
  try { text = c.deps.readFile(file); } catch (e) {
    if (errCode(e) === "EACCES") {
      return fail(`${file}: permission denied, this user cannot read the key file.`, {
        text: `Run the gateway as the user that owns the key file (Docker: --user "$(id -u):$(id -g)"), or give the file to this user.`,
        command: `sudo chown "$(id -u):$(id -g)" ${shellQuote(file)}`, docs: DOCS.run,
      });
    }
    return fail(`${file}: no such file.`, {
      text: "Fix the path, or make a new key (a new key must be registered again on the Gateways page, and your partners need its new peer entry).",
      command: `node gateway.mjs keygen ${shellQuote(file)}`, docs: DOCS.run,
    });
  }
  let k: { alg?: unknown; key_id?: unknown; public_key?: unknown; secret_key?: unknown; vernot_identity?: unknown; seed?: unknown };
  try { k = JSON.parse(text) as typeof k; } catch { return fail(`${file} is not a key file (not JSON).`, { text: "Point VERNOT_GATEWAY_KEY_FILE at the file keygen wrote, not at the keygen output.", command: `node gateway.mjs keygen ${shellQuote(file + ".new")}` }); }
  if (typeof k.secret_key === "string") c.secrets.push(k.secret_key);
  if (k.alg !== "ML-DSA-44") return fail(`${file}: alg is ${JSON.stringify(k.alg)}; only ML-DSA-44 keys are supported.`, { text: "Make a new key with keygen.", command: `node gateway.mjs keygen ${shellQuote(file + ".new")}` });
  let pk: Uint8Array, sk: Uint8Array;
  try {
    // A file from setup or the SDK holds the key's seed; one from keygen holds the pair.
    if (k.vernot_identity === 1) { c.secrets.push(String(k.seed)); ({ publicKey: pk, secretKey: sk } = await createIdentity({ seed: hexToBytes(String(k.seed)) }) as { publicKey: Uint8Array; secretKey: Uint8Array }); }
    else { pk = fromB64url(String(k.public_key)); sk = fromB64url(String(k.secret_key)); }
  } catch { pk = sk = new Uint8Array(0); }
  const derived = pk.length ? await sha256Hex(pk) : "";
  if (pk.length !== 1312 || !sk.length || derived !== k.key_id) {
    return fail(`${file} is damaged: its key_id does not match its public key, or a key is missing.`, { text: "Restore the key file from a backup, or make a new key and register it again.", command: `node gateway.mjs keygen ${shellQuote(file + ".new")}` });
  }
  c.keyId = derived;
  c.identity ??= { alg: "ML-DSA-44", keyId: derived, publicKey: pk, secretKey: sk };
  let mode = "";
  let out: Out | null = null;
  if (c.deps.checkFileMode !== false) {
    try {
      const m = c.deps.stat(file).mode & 0o777;
      mode = `, mode 0${m.toString(8).padStart(3, "0")}`;
      const fix = { text: "Only the gateway's user should read the secret key.", command: `chmod 600 ${shellQuote(file)}` };
      if (m & 0o004) out = fail(`${file} is readable by every user on this machine (mode 0${m.toString(8)}): it holds the secret key.`, fix);
      else if (m & 0o040) out = warn(`${file} is readable by its group (mode 0${m.toString(8)}): it holds the secret key.`, fix);
    } catch { /* read worked; mode unknown */ }
  }
  if (out) return out;
  // One gateway in front of its own tools calls itself on purpose: an out route to its own key, and an in route that takes it.
  const itself = c.routes.some((r) => r.direction === "out" && r.peer === derived) && c.routes.some((r) => r.direction === "in" && r.allow?.includes(derived));
  if (!itself && c.peers.some((p) => p.key_id === derived)) {
    return warn(`This gateway's own key_id ${short(derived)} is listed under "peers" in ${c.cfgPath}. Usually that means your own peer entry was pasted instead of your partner's.`, {
      text: "Put your partner's peer entry (from their keygen output) under peers, and send yours to them.", docs: DOCS.run,
    });
  }
  return pass(`${file}: key_id ${derived} (ML-DSA-44)${mode}.`);
}

function tokenFix(): DoctorFix {
  return { text: "Set a long random local token, and give the same value to your own services that call /out.", command: "openssl rand -hex 32", env: { VERNOT_GATEWAY_TOKEN: "<output of openssl rand -hex 32>" }, docs: DOCS.run };
}

async function checkToken(c: Ctx): Promise<Out> {
  const t = c.env.VERNOT_GATEWAY_TOKEN, s = c.env.VERNOT_GATEWAY_SIGN_TOKEN || undefined;
  if (!t) return fail("VERNOT_GATEWAY_TOKEN is not set: /out/*, /v1/verify and /v1/receipts answer 503 local_token_not_set.", tokenFix());
  if (s !== undefined && s.length < 16) return fail(`VERNOT_GATEWAY_SIGN_TOKEN is ${s.length} characters (${maskSecret(s)}): the gateway needs at least 16 and will not start.`, { text: "Make a separate, long operator token for /v1/sign.", command: "openssl rand -hex 32", env: { VERNOT_GATEWAY_SIGN_TOKEN: "<output of openssl rand -hex 32>" } });
  if (s !== undefined && s === t) return fail("VERNOT_GATEWAY_SIGN_TOKEN is the same as VERNOT_GATEWAY_TOKEN: the gateway will not start, because then any app that calls /out could sign anything.", { text: "Give /v1/sign its own token.", command: "openssl rand -hex 32", env: { VERNOT_GATEWAY_SIGN_TOKEN: "<a second output of openssl rand -hex 32>" } });
  const shown = `set (${t.length} characters, ${maskSecret(t)})`;
  if (c.running.ok && !c.deps.inProcess) {
    try {
      const r = await c.gw(`/v1/receipts/${"0".repeat(64)}`, { headers: { authorization: `Bearer ${t}` }, signal: withTimeout(5000) });
      const b = await readJson(r);
      if (r.status === 401) return fail(`VERNOT_GATEWAY_TOKEN is ${shown}, but the gateway at ${c.url} refuses it (401 unauthorized): it was started with another token.`, { text: "Run doctor with the token the gateway was started with, or restart the gateway with this one. Your services must send the same token.", docs: DOCS.run });
      if (r.status === 503 && b?.error === "local_token_not_set") return fail(`The gateway at ${c.url} was started without VERNOT_GATEWAY_TOKEN, so /out/* answers 503.`, { ...tokenFix(), text: "Restart the gateway with VERNOT_GATEWAY_TOKEN set (the same value your services send)." });
    } catch { /* the running check reports reachability */ }
  }
  if (t.length < 32) return warn(`VERNOT_GATEWAY_TOKEN is ${shown}: use at least 32 random characters.`, tokenFix());
  return pass(`VERNOT_GATEWAY_TOKEN is ${shown}${c.running.ok && !c.deps.inProcess ? " and the running gateway accepts it" : ""}.`);
}

async function checkRunning(c: Ctx): Promise<Out> {
  if (c.deps.inProcess) {
    c.running = { ok: true, keyId: c.deps.inProcess.keyId, routes: c.deps.inProcess.routes };
    c.keyId ??= c.deps.inProcess.keyId;
    if (c.keyId && c.keyId !== c.deps.inProcess.keyId) {
      return fail(`This gateway signs as ${c.deps.inProcess.keyId}, but VERNOT_GATEWAY_KEY_FILE now holds ${c.keyId}: the file changed after start.`, { text: "Restart the gateway to load the key file, or put the old key file back." });
    }
    return pass(`Answering in this process, key_id ${short(c.deps.inProcess.keyId)}, ${plural(c.deps.inProcess.routes, "route")}.`);
  }
  const startFix: DoctorFix = {
    text: `Start the gateway (PILOT.md Part 2 step 4), or pass --url with the address it listens on. In Docker, check that the container runs and read its log (docker logs <name>).`,
    command: "docker ps --filter ancestor=vernot-gateway", docs: DOCS.pilotStart,
  };
  let res: Response;
  try { res = await c.gw("/.well-known/vernot-gateway", { signal: withTimeout(5000) }); } catch (e) {
    const n = classifyNetError(e);
    return fail(`Nothing answers at ${c.url}: ${describeNetError(n.kind, new URL(c.url).host, n.code)}.`, startFix);
  }
  const b = await readJson(res);
  if (res.status !== 200 || typeof b?.key_id !== "string") {
    return fail(`Something answers at ${c.url} (HTTP ${res.status}), but it is not a VERNOT gateway: GET /.well-known/vernot-gateway gave no key_id.`, { ...startFix, text: "Point --url at the gateway itself, not at a proxy or at your service." });
  }
  c.running = { ok: true, keyId: b.key_id };
  if (c.keyId && b.key_id !== c.keyId) {
    return fail(`The gateway at ${c.url} signs as ${b.key_id}, but ${c.keyFile ?? "your key"} holds ${c.keyId}.`, {
      text: "Restart the gateway with this key file (VERNOT_GATEWAY_KEY_FILE), or run doctor with the key file and --url of the same gateway.", docs: DOCS.pilotStart,
    });
  }
  c.keyId ??= b.key_id;
  try {
    const h = await readJson(await c.gw("/healthz", { signal: withTimeout(5000) }));
    if (typeof h?.routes === "number") {
      c.running.routes = h.routes;
      if (c.cfg && h.routes !== c.routes.length) {
        return warn(`The gateway at ${c.url} runs with ${plural(h.routes, "route")}, but ${c.cfgPath} has ${c.routes.length}: it was started with another config, or before the last edit.`, {
          text: "Restart the gateway to load the config file (docker restart <name>, or stop and start it).", docs: DOCS.pilotStart,
        });
      }
    }
  } catch { /* /healthz is optional here */ }
  return pass(`${c.url} answers as key_id ${short(b.key_id)}${c.keyFile ? ", the same key as the key file" : ""}.`);
}

function stampUrlOf(c: Ctx): { url?: URL; error?: Out } {
  const raw = c.env.VERNOT_GATEWAY_STAMP_URL;
  if (!raw) return {};
  let u: URL;
  try { u = new URL(raw); } catch {
    return { error: fail(`VERNOT_GATEWAY_STAMP_URL=${raw} is not a URL: the gateway will not start.`, { text: "Set the full stamp endpoint.", env: { VERNOT_GATEWAY_STAMP_URL: "https://<vernot cloud>/v1/stamp" }, docs: DOCS.stamping }) };
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) {
    return { error: fail(`VERNOT_GATEWAY_STAMP_URL=${raw} must be https (http only for localhost): the gateway will not start.`, { text: "Use the https stamp URL.", env: { VERNOT_GATEWAY_STAMP_URL: raw.replace(/^http:/, "https:") }, docs: DOCS.stamping }) };
  }
  return { url: u };
}

async function checkCloudUrl(c: Ctx): Promise<Out> {
  if (!c.env.VERNOT_GATEWAY_STAMP_URL) {
    return skip("Stamping is off (VERNOT_GATEWAY_STAMP_URL is not set): messages are signed but get no receipts.", {
      text: "To get receipts, set the stamp URL and an API key from the dashboard, then restart the gateway.",
      env: { VERNOT_GATEWAY_STAMP_URL: "https://<vernot cloud>/v1/stamp", VERNOT_GATEWAY_STAMP_KEY: "<API key from the dashboard>" }, docs: DOCS.apiKeys,
    });
  }
  const { url: u, error } = stampUrlOf(c);
  if (error) return error;
  const where = `${u!.hostname}:${u!.port || (u!.protocol === "https:" ? 443 : 80)}`;
  const p = await c.deps.probe(u!, 5000);
  if (!p.ok) {
    const fixes: Record<NetErrorKind, DoctorFix> = {
      dns: { text: `Check the host name in VERNOT_GATEWAY_STAMP_URL. In a container, check that it can resolve names (its DNS settings).`, command: `nslookup ${u!.hostname}` },
      refused: { text: `Check the host and port in VERNOT_GATEWAY_STAMP_URL. If they are right, the service is down or a firewall rejects the connection.`, command: `curl -sS -o /dev/null -w "%{http_code}\\n" ${u!.origin}/` },
      timeout: { text: `Allow outbound connections to ${where} from this machine or container (firewall, security group, egress proxy).`, command: `curl -sS --max-time 10 -o /dev/null -w "%{http_code}\\n" ${u!.origin}/` },
      tls: { text: "If a proxy on your network inspects TLS, give Node its CA certificate. Otherwise check the machine's clock and CA store.", env: { NODE_EXTRA_CA_CERTS: "/path/to/proxy-ca.pem" } },
      reset: { text: `A proxy or firewall closes connections to ${where}. Allow outbound HTTPS to it.`, command: `curl -sSv -o /dev/null ${u!.origin}/` },
      unreachable: { text: `This machine has no network route to ${where}. Check its network and any VPN.`, command: `curl -sSv -o /dev/null ${u!.origin}/` },
      other: { text: `Check the network path to ${where}.`, command: `curl -sSv -o /dev/null ${u!.origin}/` },
    };
    return fail(`Stamping to ${u!.href}: ${describeNetError(p.kind, where, p.code)}. In best_effort mode stamps queue; in required mode calls fail with 502 stamp_failed.`, { ...fixes[p.kind], docs: DOCS.stamping });
  }
  c.cloudReachable = true;
  if (!/\/v1\/stamp\/?$/.test(u!.pathname)) {
    return warn(`${u!.href} is reachable, but its path is ${u!.pathname}; the stamp endpoint is /v1/stamp.`, { text: "Use the full stamp endpoint.", env: { VERNOT_GATEWAY_STAMP_URL: `${u!.origin}/v1/stamp` }, docs: DOCS.stamping });
  }
  return pass(`${u!.href}: DNS${u!.protocol === "https:" ? ", TCP and TLS" : " and TCP"} reached ${where}${p.address && p.address !== u!.hostname ? ` (${p.address})` : ""} in ${p.ms} ms.`);
}

function registerFix(c: Ctx, name: string): DoctorFix {
  return {
    text: `Register this gateway's key on the same account as the API key: print the registration, then paste it on the dashboard Gateways page (copy your owner id from that page).`,
    command: `node gateway.mjs register ${shellQuote(c.keyFile ?? "<key file>")} <owner id> gateway:${name}`, docs: DOCS.gateways,
  };
}

async function checkCloudStamp(c: Ctx, wantStamp: boolean, name: string): Promise<Out> {
  if (!c.env.VERNOT_GATEWAY_STAMP_URL) return skip("Stamping is off, so there is nothing to check.");
  const key = c.env.VERNOT_GATEWAY_STAMP_KEY;
  if (!key) {
    return fail("VERNOT_GATEWAY_STAMP_URL is set but VERNOT_GATEWAY_STAMP_KEY is not: the gateway will not start.", {
      text: "Make an API key on the dashboard API keys page and set it.", env: { VERNOT_GATEWAY_STAMP_KEY: "<API key from the dashboard>" }, docs: DOCS.apiKeys,
    });
  }
  const { url: u, error } = stampUrlOf(c);
  if (error || !u) return skip("The stamp URL is not usable (see cloud_url).");
  if (!c.cloudReachable) return skip("VERNOT Cloud cannot be reached (see cloud_url), so the API key and registration were not checked.");
  if (!wantStamp) return skip(`Skipped (--no-stamp): no test stamp was sent, so API key ${maskSecret(key)} and the registration of key_id ${c.keyId ? short(c.keyId) : "(unknown)"} were not checked.`);
  const id = c.identity;
  if (!id) {
    return skip("The signing key is not in a file here (KMS), so doctor cannot sign a test message. Run it inside the gateway: GET /v1/doctor with the local token.", { text: "Ask the running gateway for its report.", command: `curl -s -H "authorization: Bearer $VERNOT_GATEWAY_TOKEN" ${c.url}/v1/doctor` });
  }
  const keyShown = maskSecret(key);
  // A small message signed by the gateway's key, to itself, stamped blind: one stamp from the allowance.
  let send: Uint8Array, expect: string, idem: string;
  try {
    const v = vernot({ identity: id, peers: [], format: "binary" });
    const env = await v.sign({ id: freshId("msg"), type: "agent_message", content: "vernot gateway doctor self test", confidence: null, metadata: { vernot_doctor: "1" }, timestamp: new Date(c.deps.now()).toISOString(), signature: "" }, id.keyId);
    const wire = fromB64url((env as { wire: string }).wire);
    send = blindStampRequest(wire, id.publicKey);
    const mu = parseBlindRequest(send).mu;
    expect = blindDigestHex(mu);
    idem = bytesToHex(mu);
  } catch (e) {
    return fail(`Could not sign a test message with key_id ${short(id.keyId)}: ${(e as Error).message}.`, { text: "Check the signing key (see the key check).", docs: DOCS.run });
  }
  const usesOne = "The test uses 1 stamp from your allowance.";
  let res: Response;
  try {
    res = await c.deps.fetch(u.href, {
      method: "POST", body: send,
      headers: { "content-type": "application/octet-stream", "x-api-key": key, "idempotency-key": idem, "vernot-route": DOCTOR_STAMP_ROUTE },
      signal: withTimeout(10_000),
    });
  } catch (e) {
    const n = classifyNetError(e);
    return fail(`The test stamp to ${u.href} did not get an answer: ${describeNetError(n.kind, u.host, n.code)}.`, { text: "Fix the network path to VERNOT Cloud (see cloud_url), then run doctor again.", docs: DOCS.stamping });
  }
  const b = (await readJson(res)) ?? {};
  const code = typeof b.error === "string" ? b.error : typeof b.reject_reason === "string" ? b.reject_reason : "";
  const msg = typeof b.message === "string" ? ` ${b.message}` : "";
  const said = `HTTP ${res.status}${code ? ` ${code}` : ""}${msg ? `:${msg}` : ""}`;
  const receipt = b.receipt as { attestation?: { message_sha256?: string; log_index?: number } } | undefined;
  if (res.status === 200 && b.stamped === true && receipt) {
    if (receipt.attestation?.message_sha256 !== expect) {
      return fail(`VERNOT Cloud answered with a receipt for another message (receipt_mismatch). ${usesOne}`, { text: "Check that VERNOT_GATEWAY_STAMP_URL is the VERNOT Cloud stamp endpoint, not a proxy or another service.", docs: DOCS.stamping });
    }
    // Every message this gateway signs carries this machine's time, and partners refuse one that is far off.
    const off = c.deps.now() - Date.parse(res.headers.get("date") ?? "");
    if (Math.abs(off) >= 2 * 60_000) {
      return (off > 0 || off <= -5 * 60_000 ? fail : warn)(`The test stamp worked, but this machine's clock is about ${minutes(Math.abs(off))} ${off > 0 ? "fast" : "slow"} (VERNOT Cloud answered at ${new Date(c.deps.now() - off).toISOString()}). By default partners refuse messages signed over 5 minutes ago or 30 seconds in the future. ${usesOne}`, { text: "Turn on time sync on this machine (a container uses its host's clock), then run doctor again.", command: "date -u" });
    }
    return pass(`Test stamp signed by key_id ${short(id.keyId)} was stamped (log index ${receipt.attestation?.log_index ?? "?"}): API key ${keyShown} works and this key is registered on its account. ${usesOne}`);
  }
  const reg = registerFix(c, name);
  if (res.status === 401) {
    return fail(`VERNOT Cloud refused API key ${keyShown} (${said}): the key is wrong, revoked or from another environment.`, {
      text: "Make a new API key on the dashboard API keys page, set it, and restart the gateway.", env: { VERNOT_GATEWAY_STAMP_KEY: "<new API key>" }, docs: DOCS.apiKeys,
    });
  }
  if (res.status === 422) {
    if (code === "key_unknown" || code === "key_not_registered") return fail(`This gateway's key_id ${id.keyId} is not registered on the account of API key ${keyShown} (${said}). Nothing was stamped.`, reg);
    if (code === "key_revoked" || code === "key_expired") return fail(`This gateway's key_id ${id.keyId} is ${code === "key_revoked" ? "revoked" : "expired"} on the account (${said}).`, { text: "Make a new key, register it on the Gateways page, and send partners its new peer entry.", command: `node gateway.mjs keygen ${shellQuote((c.keyFile ?? "keys/gateway.key") + ".new")}`, docs: DOCS.gateways });
    if (code === "stale") return fail(`VERNOT Cloud says the test message is too old (${said}): this machine's clock is off.`, { text: "Sync the clock (NTP), then run doctor again.", command: "date -u" });
    if (code === "stamp_rule") return fail(`One of your account's stamp rules refused the test stamp (${said}).`, { text: "Change the stamp rule on the dashboard Security page, or run doctor with --no-stamp.", docs: "https://dash.vernot.dev/account/#security" });
    return fail(`VERNOT Cloud refused the test stamp (${said}).`, { text: `Look up "${code || "rejected"}" in the error codes.`, docs: "https://vernot.dev/errors.html" });
  }
  if (res.status === 403) {
    if (code === "forbidden" || code === "key_unknown") return fail(`This gateway's key_id ${id.keyId} is not registered on the account of API key ${keyShown} (${said}).`, reg);
    if (code === "account_paused") return fail(`Stamps are paused on this account (${said}). Signing and verifying still work.`, { text: "Write to support to resume stamps; the dashboard shows the account state.", docs: DOCS.billing });
    if (code === "sandbox_ended") return fail(`The sandbox account has ended (${said}).`, { text: "Write to support to extend it, or move to a plan.", docs: DOCS.billing });
    if (code === "full_required") return fail(`This account accepts full stamps only, but the gateway sends blind ones (${said}).`, { text: "Send full stamps, or let an owner allow blind stamps on the Security page.", env: { VERNOT_GATEWAY_STAMP_BLIND: "0" } });
    return fail(`VERNOT Cloud refused the test stamp (${said}).`, { text: `Look up "${code || "http_403"}" in the error codes.`, docs: "https://vernot.dev/errors.html" });
  }
  if (res.status === 402) {
    if (code === "monthly_cap_reached") return fail(`The account has used its stamps for this month (${said}). A sandbox stamps up to 10,000 a month and 60 a minute. Required mode answers 502 until the month turns; best_effort keeps traffic flowing without receipts.`, { text: "Upgrade the plan on the dashboard Billing page, or wait for next month.", docs: DOCS.billing });
    return fail(`VERNOT Cloud needs a payment before it stamps (${said}).`, { text: "Update the card on the dashboard Billing page.", docs: DOCS.billing });
  }
  if (res.status === 429) {
    const ra = res.headers.get("retry-after");
    return warn(`VERNOT Cloud is rate limiting this account (${said}). A sandbox stamps up to 60 a minute and 10,000 a month; each call through a gateway pair is about two stamps. Best_effort queues the rest; required answers 502.`, { text: `Run doctor again in ${ra ? `${ra} s` : "a minute"}, or send fewer calls a minute. Higher plans stamp more.`, docs: DOCS.billing });
  }
  if (res.status === 404) return fail(`${u.href} answered 404: there is no stamp endpoint at that path.`, { text: "Use the full stamp endpoint, ending in /v1/stamp.", env: { VERNOT_GATEWAY_STAMP_URL: `${u.origin}/v1/stamp` }, docs: DOCS.stamping });
  if (res.status >= 500) return warn(`VERNOT Cloud is busy or down (${said}). Best_effort stamps queue and retry; required calls answer 502 stamp_failed.`, { text: "Run doctor again in a few minutes.", docs: DOCS.stamping });
  return fail(`VERNOT Cloud refused the test stamp (${said}).`, { text: `Look up "${code || `http_${res.status}`}" in the error codes.`, docs: "https://vernot.dev/errors.html" });
}

function checkStampMode(c: Ctx): Out {
  if (!c.env.VERNOT_GATEWAY_STAMP_URL) return skip("Stamping is off.");
  const mode = c.env.VERNOT_GATEWAY_STAMP_MODE ?? "best_effort";
  if (mode !== "best_effort" && mode !== "required") {
    return fail(`VERNOT_GATEWAY_STAMP_MODE=${mode}: must be best_effort or required. The gateway will not start.`, { text: "best_effort never holds traffic; required refuses to send what it cannot stamp.", env: { VERNOT_GATEWAY_STAMP_MODE: "best_effort" }, docs: DOCS.stamping });
  }
  const blindEnv = c.env.VERNOT_GATEWAY_STAMP_BLIND;
  const blind = blindEnv === undefined || !/^(0|false)$/.test(blindEnv);
  const how = `${mode}, ${blind ? "blind (no content leaves the gateway)" : "full stamps (the account must allow them)"}`;
  const knob = c.env.VERNOT_GATEWAY_STAMP_RETRY_BASE_MS;
  if (knob !== undefined) {
    return warn(`${how}; VERNOT_GATEWAY_STAMP_RETRY_BASE_MS=${knob} is set. It is a test knob that speeds up retries.`, { text: "Remove VERNOT_GATEWAY_STAMP_RETRY_BASE_MS in production (default 15000).", docs: DOCS.stamping });
  }
  if (mode === "required") return pass(`${how}: the gateway waits for each receipt and refuses to send what it cannot stamp (502 stamp_failed). Nothing is queued.`);
  const dir = c.env.VERNOT_GATEWAY_RECEIPT_DIR;
  if (!dir) {
    return warn(`${how}; the retry queue is in memory: stamps queued during an outage are lost on restart, and receipts too.`, {
      text: "Keep receipts and the retry queue on disk (in Docker, mount a folder there).", env: { VERNOT_GATEWAY_RECEIPT_DIR: "/receipts" }, docs: DOCS.stamping,
    });
  }
  const q = `${dir.replace(/\/$/, "")}/queue`;
  let names: string[] = [];
  try { names = c.deps.readdir(q).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)); } catch { names = []; }
  const now = c.deps.now();
  const items = names.map((n) => {
    let it: { queued_at?: string; last_error?: string; attempts?: number } = {};
    try { it = JSON.parse(c.deps.readFile(`${q}/${n}`)) as typeof it; } catch { /* use the file time */ }
    let at = Date.parse(it.queued_at ?? "");
    if (!Number.isFinite(at)) { try { at = c.deps.stat(`${q}/${n}`).mtimeMs; } catch { at = now; } }
    return { age: now - at, error: it.last_error ?? "unknown", attempts: it.attempts ?? 0 };
  });
  const old = items.filter((i) => i.age > QUEUE_WARN_MS).sort((a, b) => b.age - a.age);
  if (old.length) {
    const o = old[0];
    const errs = [...new Set(old.map((i) => i.error))].join(", ");
    return warn(`${how}; ${plural(old.length, "stamp")} in ${q} waited over 15 min (oldest ${minutes(o.age)}, ${plural(o.attempts, "try", "tries")}, last error ${errs}). Their messages went out; only the receipts are late.`, {
      text: /unreachable|unavailable|busy|rate_limited|timeout/.test(errs)
        ? "VERNOT Cloud was not reachable or busy: fix cloud_url first. The gateway retries on its own (15 s, doubling, at most 15 min apart), so the queue drains within about 15 min once Cloud answers. Restarting the gateway retries due entries at once."
        : "See the cloud_key_and_registration check: Cloud refuses these stamps. The gateway retries on its own once the cause is fixed.",
      docs: DOCS.pilotCheck,
    });
  }
  return pass(`${how}; retry queue on disk at ${q} (${plural(items.length, "stamp")} waiting${items.length ? `, oldest ${minutes(Math.max(...items.map((i) => i.age)))}` : ""}).`);
}

type ProbeOutcome = { refused: true; status: number; reason: string } | { refused: false; status: number; reason: string };

/** A JSON-RPC answer refused by the gateway carries error.data.vernot. */
function rpcOutcome(status: number, b: Record<string, unknown> | null): ProbeOutcome {
  const err = b?.error as { data?: { vernot?: unknown } } | string | undefined;
  if (typeof err === "string") return { refused: status >= 400, status, reason: err };
  const reason = err?.data?.vernot;
  if (typeof reason === "string") return { refused: true, status, reason };
  if (status >= 400) return { refused: true, status, reason: `http_${status}` };
  return { refused: false, status, reason: b?.result !== undefined ? "result" : err ? "upstream_error" : "answered" };
}

async function probeIn(c: Ctx, r: GatewayRoute, gwKey: string): Promise<{ unsigned: ProbeOutcome; forged: ProbeOutcome }> {
  const path = `/in/${r.name}`;
  const post = async (body: string, headers: Record<string, string> = {}) => {
    const res = await c.gw(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body, signal: withTimeout(10_000) });
    return { status: res.status, body: await readJson(res) };
  };
  // A key nobody registered: the gateway must not know it.
  const evil = await createIdentity();
  const probe = { vernot_doctor: "probe" };
  if (r.kind === "json") {
    const u = await post(JSON.stringify({ body: probe }));
    const unsigned: ProbeOutcome = u.status >= 200 && u.status < 300
      ? { refused: false, status: u.status, reason: "accepted" } : { refused: true, status: u.status, reason: String(u.body?.error ?? `http_${u.status}`) };
    const env = await vernot({ identity: evil, peers: [] }).sign({ id: freshId("req"), type: "task_request", content: await signedContent(jcs(probe)), confidence: null, metadata: { vernot_route: r.name }, timestamp: new Date(c.deps.now()).toISOString(), signature: "" }, gwKey);
    const f = await post(JSON.stringify({ vernot: env, body: probe }));
    const forged: ProbeOutcome = f.status >= 200 && f.status < 300
      ? { refused: false, status: f.status, reason: "accepted" } : { refused: true, status: f.status, reason: String(f.body?.error ?? `http_${f.status}`) };
    return { unsigned, forged };
  }
  if (r.kind === "mcp") {
    const call: JsonRpcMessage = { jsonrpc: "2.0", id: "vernot-doctor-1", method: "tools/call", params: { name: "vernot_doctor_probe", arguments: {} } };
    const u = await post(JSON.stringify(call));
    let signed: JsonRpcMessage | null = null;
    const w = new VernotMcpTransport({ start: async () => {}, close: async () => {}, send: async (x) => { signed = x; } }, { identity: evil, peers: [], to: gwKey });
    await w.send({ ...call, id: "vernot-doctor-2" });
    const f = await post(JSON.stringify(signed));
    return { unsigned: rpcOutcome(u.status, u.body), forged: rpcOutcome(f.status, f.body) };
  }
  const send = (id: string): JsonRpcMessage => ({ jsonrpc: "2.0", id, method: "message/send", params: { message: { kind: "message", role: "user", messageId: freshId("doctor"), parts: [{ kind: "text", text: "vernot doctor probe" }] } } });
  const u = await post(JSON.stringify(send("vernot-doctor-1")));
  let f: { status: number; body: Record<string, unknown> | null } = { status: 0, body: null };
  const signedFetch = vernotFetch({ identity: evil, peers: [], to: gwKey }, (async (_input: unknown, init?: RequestInit) => {
    const res = await c.gw(path, { method: "POST", headers: init?.headers as Record<string, string>, body: init?.body as string, signal: withTimeout(10_000) });
    f = { status: res.status, body: await readJson(res.clone()) };
    return res;
  }) as typeof fetch);
  try { await signedFetch(`http://gateway${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(send("vernot-doctor-2")) }); } catch { /* the answer is checked from what came back */ }
  return { unsigned: rpcOutcome(u.status, u.body), forged: rpcOutcome(f.status, f.body) };
}

async function checkInbound(c: Ctx): Promise<Out> {
  const ins = c.routes.filter((r) => r.direction === "in");
  if (!ins.length) return skip("No in routes in the config: this gateway takes no inbound traffic.");
  if (!c.running.ok) return skip("The gateway is not running (see running), so its in routes were not tried.");
  const gwKey = c.running.keyId ?? c.keyId;
  if (!gwKey) return skip("The gateway's key_id is unknown, so a forged message could not be built.");
  const parts: string[] = [], accepted: string[] = [], odd: string[] = [];
  for (const r of ins) {
    let o: { unsigned: ProbeOutcome; forged: ProbeOutcome };
    try { o = await probeIn(c, r, gwKey); } catch (e) {
      const n = classifyNetError(e);
      odd.push(`in/${r.name}: ${describeNetError(n.kind, c.url, n.code)}`);
      continue;
    }
    const show = (p: ProbeOutcome) => `${p.status} ${p.reason}`;
    parts.push(`in/${r.name} (${r.kind}): unsigned ${show(o.unsigned)}, forged ${show(o.forged)}`);
    if (!o.unsigned.refused) accepted.push(`in/${r.name} accepted an unsigned request (HTTP ${o.unsigned.status})`);
    if (!o.forged.refused) accepted.push(`in/${r.name} accepted a request signed by an unknown key (HTTP ${o.forged.status})`);
    if (o.unsigned.reason === "no_such_route" || o.forged.reason === "no_such_route") odd.push(`in/${r.name} is not a route on the running gateway (404 no_such_route)`);
    else if (r.kind === "json" && o.unsigned.refused && !(o.unsigned.status === 401 && o.unsigned.reason === "signature_required")) odd.push(`in/${r.name} refused unsigned traffic with ${show(o.unsigned)} instead of 401 signature_required`);
  }
  const refuse = `node kit/vernot-gateway/pilot/refuse.mjs --listen 8790 --to ${c.url} --once`;
  if (accepted.length) {
    return fail(`${accepted.join("; ")}. Anyone who can reach it can call the service behind it. ${parts.join("; ")}.`, {
      text: "Stop exposing that route until it refuses. Check that --url and your proxy send /in/* to this VERNOT gateway and not straight to your service, and that no plugin admits unsigned calls. Then run the full tamper and replay test.",
      command: refuse, docs: DOCS.pilotCheck,
    });
  }
  if (odd.length) {
    return warn(`${odd.join("; ")}.${parts.length ? ` ${parts.join("; ")}.` : ""}`, { text: "Restart the gateway so it runs the config file doctor read, then run doctor again.", docs: DOCS.pilotCheck });
  }
  return pass(`${parts.join("; ")}. Nothing reached your services. For tamper and replay too, run pilot/refuse.mjs (PILOT.md step 5).`);
}

async function checkPeers(c: Ctx): Promise<Out> {
  const outs = c.routes.filter((r) => r.direction === "out" && !r.local && r.url);
  if (!outs.length) return skip("No out routes in the config: this gateway calls no peers.");
  const byOrigin = new Map<string, GatewayRoute[]>();
  for (const r of outs) { const o = new URL(r.url).origin; byOrigin.set(o, [...(byOrigin.get(o) ?? []), r]); }
  const ok: string[] = [], bad: string[] = [];
  let fix: DoctorFix | null = null;
  for (const [origin, rs] of byOrigin) {
    const names = rs.map((r) => `out/${r.name}`).join(", ");
    let res: Response;
    try { res = await c.deps.fetch(`${origin}/.well-known/vernot-gateway`, { signal: withTimeout(5000) }); } catch (e) {
      const n = classifyNetError(e);
      bad.push(`${names}: ${describeNetError(n.kind, origin, n.code)}`);
      fix ??= { text: "Check the route url and that your partner's gateway is up. From inside Docker, the host machine is host.docker.internal, not localhost.", command: `curl -sS ${origin}/.well-known/vernot-gateway`, docs: DOCS.routes };
      continue;
    }
    const b = await readJson(res);
    if (res.status !== 200 || typeof b?.key_id !== "string") {
      bad.push(`${names}: ${origin} answers HTTP ${res.status} with no key_id at /.well-known/vernot-gateway (a proxy that passes only /in/*, or not a gateway)`);
      fix ??= { text: "If a proxy sits in front of the peer, let GET /.well-known/vernot-gateway through. Otherwise check the route url.", command: `curl -sS ${origin}/.well-known/vernot-gateway`, docs: DOCS.routes };
      continue;
    }
    const wrong = rs.filter((r) => r.peer !== b.key_id);
    if (wrong.length) {
      bad.push(`${wrong.map((r) => `out/${r.name}`).join(", ")}: the gateway at ${origin} signs as ${b.key_id}, but the route's peer is ${wrong[0].peer}`);
      fix ??= { text: "Ask your partner for their current peer entry (keygen output). Put its key_id in the route's \"peer\" and the entry in \"peers\", then restart.", docs: DOCS.run };
      continue;
    }
    ok.push(`${names}: ${origin} is ${short(b.key_id)}`);
  }
  if (bad.length) return warn(`${bad.join("; ")}.${ok.length ? ` OK: ${ok.join("; ")}.` : ""}`, fix);
  return pass(`${ok.join("; ")}, as configured.`);
}

function checkReplay(c: Ctx): Out {
  const state = c.deps.inProcess?.replayState ?? (c.cfg && c.cfg.state !== undefined && !sqliteInMemory((c.cfg.state as { sqlite?: unknown } | null)?.sqlite) ? "shared" : "memory");
  if (state === "memory" && !c.deps.inProcess && c.cfg?.state === undefined && ["guard", "firewall", "undo", "control"].some((k) => c.cfg && k in c.cfg)) return pass("Replay state is saved in a file beside the config if the gateway can write there (its start line says so), for one gateway. For two or more behind a load balancer, set \"state\" to a Postgres they share.");
  if (state === "shared") return pass("Replay state is shared, so several replicas refuse a replayed message alike.");
  return warn("Replay state is in memory, in this process only. That is right for ONE replica; behind a load balancer with two or more, a message one replica accepted would pass another.", {
    text: "Run one replica. For several, use the agent controls build with a shared state (SQLite or Postgres).", docs: DOCS.limits,
  });
}

function checkSidecar(c: Ctx): Out {
  const cloud = c.cfg?.cloud;
  if (cloud === undefined && ["guard", "rules", "firewall", "undo", "control"].some((k) => c.cfg && k in c.cfg)) {
    return skip("This gateway is not linked to VERNOT Cloud, so the dashboard has no charts for it. Its controls work without the link.", { text: "To see it on the dashboard, add the \"cloud\" block from the dashboard's agent controls page.", docs: DOCS.sidecar });
  }
  if (cloud === undefined) {
    return skip("Open gateway: health charts need the agent controls sidecar", { text: "Gateway health charts on the dashboard (refusals, queue depth, per route counts) come from the agent controls sidecar, which reports to VERNOT Cloud.", docs: DOCS.sidecar });
  }
  const o = cloud as { url?: unknown; gatewayId?: unknown };
  if (!o || typeof o !== "object" || typeof o.url !== "string" || typeof o.gatewayId !== "string") {
    return fail(`"cloud" in ${c.cfgPath} needs "url" and "gatewayId" (strings).`, { text: "Copy the cloud block from the dashboard's agent controls page.", docs: DOCS.sidecar });
  }
  if (!c.env.VERNOT_CLOUD_API_KEY) return fail(`"cloud" is configured (gateway ${o.gatewayId}) but VERNOT_CLOUD_API_KEY is not set, so the sidecar cannot report.`, { text: "Set the Cloud API key in the environment (it is never read from the file).", env: { VERNOT_CLOUD_API_KEY: "<API key from the dashboard>" }, docs: DOCS.apiKeys });
  return pass(`Reporting to ${o.url} as gateway ${o.gatewayId}, API key ${maskSecret(c.env.VERNOT_CLOUD_API_KEY)}.`);
}

// ─── report ──────────────────────────────────────────────────────────────────

const LIMITS = { detail: 1000, title: 120, text: 500, command: 500, env: 300 };
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/** Replaces every secret in every string of the report by its masked form. */
function scrub<T>(v: T, secrets: string[]): T {
  const list = [...new Set(secrets.filter((s) => s && s.length >= 8))].sort((a, b) => b.length - a.length);
  const fix = (s: string) => list.reduce((acc, sec) => acc.split(sec).join(maskSecret(sec)), s);
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") return fix(x);
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v) as T;
}

/** Runs every check once and returns the report. Never throws for a bad setup: that is a failed check. */
export async function runDoctor(opts: DoctorOptions, deps: DoctorDeps): Promise<DoctorReport> {
  const env = opts.env;
  const url = (opts.url ?? `http://localhost:${env.PORT || 8787}`).replace(/\/+$/, "");
  const c: Ctx = {
    env, deps, url, cfg: null, routes: [], peers: [], keyId: null, identity: deps.identity ?? null,
    gw: deps.gateway ?? ((path, init) => deps.fetch(`${url}${path}`, init)),
    secrets: [env.VERNOT_GATEWAY_TOKEN, env.VERNOT_GATEWAY_SIGN_TOKEN, env.VERNOT_GATEWAY_STAMP_KEY, env.VERNOT_CLOUD_API_KEY, env.AWS_SECRET_ACCESS_KEY, env.AWS_SESSION_TOKEN].filter((s): s is string => !!s),
    running: { ok: false }, cloudReachable: false,
  };
  const results = new Map<string, Out>();
  const guard = async (id: string, f: () => Out | Promise<Out>) => {
    try { results.set(id, await f()); } catch (e) {
      results.set(id, fail(`doctor could not run this check: ${(e as Error)?.message ?? String(e)}.`, { text: "Run doctor again; if it repeats, report it with this line.", docs: DOCS.readme }));
    }
  };
  await guard("config", () => checkConfig(c));
  await guard("key", () => checkKey(c));
  await guard("running", () => checkRunning(c));
  await guard("token", () => checkToken(c));
  await guard("cloud_url", () => checkCloudUrl(c));
  const cfgName = typeof c.cfg?.name === "string" && c.cfg.name ? c.cfg.name : env.VERNOT_GATEWAY_NAME || null;
  await guard("cloud_key_and_registration", () => checkCloudStamp(c, opts.stamp !== false, (cfgName ?? "edge-1").replace(/[^A-Za-z0-9._:@/-]/g, "-")));
  await guard("stamp_mode", () => checkStampMode(c));
  await guard("inbound_refusals", () => checkInbound(c));
  await guard("peers", () => checkPeers(c));
  await guard("replay_state", () => checkReplay(c));
  await guard("sidecar_health", () => checkSidecar(c));
  const checks: DoctorCheck[] = DOCTOR_CHECK_IDS.map((id) => {
    const o = results.get(id)!;
    const fix = o.fix && {
      text: clip(o.fix.text, LIMITS.text),
      ...(o.fix.command ? { command: clip(o.fix.command, LIMITS.command) } : {}),
      ...(o.fix.env ? { env: Object.fromEntries(Object.entries(o.fix.env).map(([k, v]) => [k, clip(v, LIMITS.env)])) } : {}),
      ...(o.fix.docs ? { docs: o.fix.docs } : {}),
    };
    return { id, title: TITLES[id], status: o.status, detail: clip(o.detail, LIMITS.detail), fix };
  });
  const counts = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const ch of checks) counts[ch.status]++;
  const report: DoctorReport = {
    vernot_doctor: 1, at: new Date(deps.now()).toISOString(),
    gateway: { key_id: c.keyId ?? c.running.keyId ?? null, name: cfgName ? clip(cfgName, 128) : null, version: GATEWAY_VERSION },
    ok: counts.fail === 0, counts, checks,
  };
  return scrub(report, c.secrets);
}

/** The plain text form: one line per check, fix lines under each non pass, a one line summary. */
export function formatDoctor(r: DoctorReport, notes: string[] = []): string {
  const lines: string[] = [];
  for (const ch of r.checks) {
    lines.push(`${ch.status.toUpperCase().padEnd(4)}  ${ch.title}: ${ch.detail}`);
    if (ch.status !== "pass" && ch.fix) {
      lines.push(`      fix: ${ch.fix.text}`);
      if (ch.fix.command) lines.push(`      run: ${ch.fix.command}`);
      for (const [k, v] of Object.entries(ch.fix.env ?? {})) lines.push(`      set: ${k}=${v}`);
      if (ch.fix.docs) lines.push(`      docs: ${ch.fix.docs}`);
    }
  }
  lines.push(...notes);
  const { pass: p, fail: f, warn: w, skip: s } = r.counts;
  lines.push(`${p} pass, ${f} fail, ${w} warn, ${s} skip: ${f ? "fix the FAIL lines above and run doctor again." : w ? "no failures; read the WARN lines." : "all good."}`);
  return lines.join("\n") + "\n";
}

export type ShareResult = { sent: true } | { sent: false; reason: "no_api_key" | "not_available" | "unreachable" | string };

/**
 * Sends the report to VERNOT Cloud (POST <stamp base>/v1/gateway/doctor) for the dashboard's
 * Gateways page. Needs the stamp URL and API key. Never throws; a 404 (Cloud without this
 * endpoint) is a quiet "not_available".
 */
export async function shareDoctorReport(report: DoctorReport, env: Record<string, string | undefined>, doFetch: typeof fetch): Promise<ShareResult> {
  const key = env.VERNOT_GATEWAY_STAMP_KEY, raw = env.VERNOT_GATEWAY_STAMP_URL;
  if (!key || !raw) return { sent: false, reason: "no_api_key" };
  let u: URL;
  try { u = new URL(raw); } catch { return { sent: false, reason: "bad_url" }; }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return { sent: false, reason: "bad_url" };
  const base = `${u.origin}${u.pathname.replace(/\/v1\/stamp\/?$/, "").replace(/\/+$/, "")}`;
  try {
    const res = await doFetch(`${base}/v1/gateway/doctor`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(report), signal: withTimeout(10_000),
    });
    await res.body?.cancel().catch(() => {});
    if (res.ok) return { sent: true };
    return { sent: false, reason: res.status === 404 ? "not_available" : `http_${res.status}` };
  } catch { return { sent: false, reason: "unreachable" }; }
}
