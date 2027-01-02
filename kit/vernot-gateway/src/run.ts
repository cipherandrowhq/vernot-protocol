// SPDX-License-Identifier: Apache-2.0
/** The gateway server, as a function a container entry point can call with plugins. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { accessSync, appendFileSync, constants, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isIP } from "node:net";
import type { AheadLog } from "../../../src/vernot/replayGuard";
import { createGateway, type GatewayHandler, type GatewayPlugin, type GatewayRoute } from "../../../src/vernot/gateway/gateway";
import { memoryReceiptStore, memoryStampQueue, type QueuedStamp, type ReceiptStore, type StampConfig, type StampQueue, type StampRecord } from "../../../src/vernot/gateway/stamp";
import { limitAddress } from "../../../src/auth/limitAddress";
import { createIdentity, kmsIdentity, type VernotIdentity } from "../../../src/vernot/sdk";
import { agentNameProblem } from "../../../src/vernot/gateway/agentName";
import { agentTokenSha256, agentTokensPlugin, checkAgentTokens, newAgentToken, type AgentTokensOptions } from "../../../src/vernot/gateway/agentTokens";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { proveRegistration } from "../../../src/vernot/registrationProof";
import { awsKmsSigner } from "../../../src/vernot/kms/awsKms";
import { b64url, fromB64url } from "../../../src/vernot/mcpEnvelope";
import type { KeyRecord } from "../../../src/vernot/verifier";
import { doctorMain, withDoctor } from "./doctor";
import { login, registerRemote } from "./login";

interface PeerFile { key_id: string; public_key: string; algorithm?: string; agent_id?: string; owner?: string; expires_at?: string | null; revoked_at?: string | null }
interface ConfigFile { routes: GatewayRoute[]; peers: PeerFile[]; format?: "binary" | "json"; refusalReceipts?: unknown; [extra: string]: unknown }

export interface RunOptions {
  /** Called once the gateway takes calls. */
  listening?: () => void;
  /** Plugins built from the parsed config file (its other members are theirs to read). */
  plugins?: (cfg: ConfigFile, ctx: { identity: VernotIdentity }) => GatewayPlugin[] | Promise<GatewayPlugin[]>;
}

const env = process.env;
const die = (m: string): never => { console.error(`vernot-gateway: ${m}`); process.exit(1); throw new Error(m); };

async function keygen(path: string) {
  const id = await createIdentity();
  writeFileSync(path, JSON.stringify({ alg: id.alg, key_id: id.keyId, public_key: b64url(id.publicKey), secret_key: b64url(id.secretKey) }), { mode: 0o600, flag: "wx" });
  // `peer` is the entry to paste into your partner's config under "peers".
  const peer = { key_id: id.keyId, public_key: b64url(id.publicKey), owner: "" };
  console.log(JSON.stringify({ key_id: id.keyId, public_key: peer.public_key, peer }));
}

/** `agent-token <name>`: a new per-agent token (stdout, once) and the hash entry for "agents.tokens". */
function agentToken(name: string) {
  const bad = agentNameProblem(name);
  if (bad) die(`agent-token <name>: ${bad}`);
  const token = newAgentToken();
  // The token goes to stdout only, once: put it in that agent's secret store. The entry is safe to commit.
  console.log(`token (give it to "${name}" only; it is not stored anywhere):\n  ${token}\n`);
  console.log(`add to "agents": { "tokens": [ ... ] } in the gateway config:\n  ${JSON.stringify({ name, token_sha256: agentTokenSha256(token) })}`);
}

/**
 * The config's "agents" member: { "tokens": [{ "name", "token_sha256" }], "allowSharedToken"?: false }.
 * Undefined when absent. Stops the gateway with the bad member's name otherwise.
 */
export function agentsFromConfig(v: unknown): AgentTokensOptions | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) die("agents: must be { \"tokens\": [...], \"allowSharedToken\"?: false }");
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).find((k) => k !== "tokens" && k !== "allowSharedToken");
  if (extra !== undefined) die(`agents: unknown member "${extra}"`);
  const out = { agents: o.tokens, ...(o.allowSharedToken !== undefined ? { allowSharedToken: o.allowSharedToken } : {}) } as AgentTokensOptions;
  try { checkAgentTokens(out); } catch (e) { die((e as Error).message.replace(/^agentTokens: agents/, "agents.tokens").replace(/^agentTokens: /, "agents: ")); }
  return out;
}

/** A key file's JSON. The parser's own error quotes the file, and the secret key with it. */
function readKeyFile(path: string): unknown {
  const text = readFileSync(path, "utf8");
  try { return JSON.parse(text) ?? {}; } catch { return die(`${path} is not a VERNOT key file`); }
}

/** Registration JSON for the key in `path`: the public key and a proof of possession (spec 12.2). */
async function register(path: string, owner: string, agentId: string) {
  if (!owner) die("usage: register <key file> <owner id from the dashboard> [agent_id]");
  if (!/^[A-Za-z0-9._:@\/-]{1,128}$/.test(agentId)) die("agent_id: 1 to 128 letters, digits or . _ : @ / -");
  const k = readKeyFile(path) as { alg: string; public_key: string; secret_key: string };
  if (k.alg !== "ML-DSA-44") die("key file: only ML-DSA-44 keys are supported");
  const publicKey = fromB64url(k.public_key);
  const pop = await proveRegistration({ public_key: publicKey, algorithm: "ML-DSA-44", agent_id: agentId, owner, secretKey: fromB64url(k.secret_key) });
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  console.log(JSON.stringify({ agent_id: agentId, algorithm: "ML-DSA-44", public_key_b64: b64(publicKey), pop: { issued_at: pop.issued_at, signature_b64: b64(pop.signature) } }));
}

async function identity(): Promise<VernotIdentity> {
  if (env.VERNOT_GATEWAY_KMS_KEY_ID) {
    const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? die("AWS_REGION is not set");
    const accessKeyId = env.AWS_ACCESS_KEY_ID ?? die("AWS_ACCESS_KEY_ID is not set");
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY ?? die("AWS_SECRET_ACCESS_KEY is not set");
    const pinned = env.VERNOT_GATEWAY_PUBLIC_KEY ? fromB64url(env.VERNOT_GATEWAY_PUBLIC_KEY) : undefined;
    const signer = await awsKmsSigner({
      keyId: env.VERNOT_GATEWAY_KMS_KEY_ID, region, publicKey: pinned, endpoint: env.VERNOT_KMS_ENDPOINT,
      credentials: { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN },
    });
    return kmsIdentity(signer);
  }
  const file = env.VERNOT_GATEWAY_KEY_FILE ?? die("set VERNOT_GATEWAY_KEY_FILE or VERNOT_GATEWAY_KMS_KEY_ID");
  const k = readKeyFile(file) as { alg: "ML-DSA-44"; key_id: string; public_key: string; secret_key: string; vernot_identity?: number };
  if (k.alg !== "ML-DSA-44") die("key file: only ML-DSA-44 keys are supported");
  // The file `npx @vernotprotocol/mcp setup` or the SDK made: a seed, not a key pair.
  if (k.vernot_identity) return loadOrCreateIdentity(file);
  if (!k.key_id || !k.public_key || !k.secret_key) die(`${file} is not a key file from keygen or setup`);
  return { alg: k.alg, keyId: k.key_id, publicKey: fromB64url(k.public_key), secretKey: fromB64url(k.secret_key) };
}

function peers(list: PeerFile[]): KeyRecord[] {
  return list.map((p) => ({
    key_id: p.key_id, public_key: fromB64url(p.public_key), algorithm: (p.algorithm ?? "ML-DSA-44") as KeyRecord["algorithm"],
    agent_id: p.agent_id ?? "", owner: p.owner ?? "", registered_at: "1970-01-01T00:00:00.000Z",
    expires_at: p.expires_at ?? null, revoked_at: p.revoked_at ?? null,
  }));
}

/** The gateway's own limit is 1 MiB; a little headroom so it gives the 413 for bodies just over. */
const MAX_BODY_BYTES = (1 << 20) + 1024;
class BodyTooLarge extends Error {}
class ClientGone extends Error {}

/** Socket limits. Node's defaults let a slow client hold a connection for minutes. */
export interface ServerLimits {
  /** Time to receive the request headers. */
  headersTimeoutMs: number;
  /** Time to receive the whole request (not to answer it: held calls stay open). */
  requestTimeoutMs: number;
  /** Idle time before a keep-alive connection is closed. */
  keepAliveTimeoutMs: number;
  /** Open connections at once; further ones are dropped. 0 = no cap. */
  maxConnections: number;
  /** How often the two timeouts above are checked. */
  checkIntervalMs: number;
}

/** Limits from env (VERNOT_GATEWAY_HEADERS_TIMEOUT_MS, _REQUEST_TIMEOUT_MS, _KEEPALIVE_TIMEOUT_MS, _MAX_CONNECTIONS). */
export function serverLimits(e: Record<string, string | undefined> = env): ServerLimits {
  const num = (name: string, dflt: number, min: number) => {
    const v = e[`VERNOT_GATEWAY_${name}`];
    if (v === undefined || v === "") return dflt;
    if (!/^\d+$/.test(v) || Number(v) < min) throw new Error(`VERNOT_GATEWAY_${name} must be a whole number >= ${min}`);
    return Number(v);
  };
  const l: ServerLimits = {
    headersTimeoutMs: num("HEADERS_TIMEOUT_MS", 10_000, 1),
    requestTimeoutMs: num("REQUEST_TIMEOUT_MS", 30_000, 1),
    keepAliveTimeoutMs: num("KEEPALIVE_TIMEOUT_MS", 5_000, 1),
    maxConnections: num("MAX_CONNECTIONS", 2048, 0),
    checkIntervalMs: 1_000,
  };
  if (l.headersTimeoutMs > l.requestTimeoutMs) throw new Error("VERNOT_GATEWAY_HEADERS_TIMEOUT_MS must not be over VERNOT_GATEWAY_REQUEST_TIMEOUT_MS");
  return l;
}

/** Limits on answers from peers and services (VERNOT_GATEWAY_MAX_ANSWER_BYTES, VERNOT_GATEWAY_ANSWER_TIMEOUT_MS). */
export function answerLimits(e: Record<string, string | undefined> = env): { maxAnswerBytes?: number; answerTimeoutMs?: number } {
  const out: { maxAnswerBytes?: number; answerTimeoutMs?: number } = {};
  for (const [name, key] of [["VERNOT_GATEWAY_MAX_ANSWER_BYTES", "maxAnswerBytes"], ["VERNOT_GATEWAY_ANSWER_TIMEOUT_MS", "answerTimeoutMs"]] as const) {
    const v = e[name];
    if (v === undefined || v === "") continue;
    if (!/^[1-9]\d*$/.test(v) || Number(v) >= 2 ** 31) throw new Error(`${name} must be a whole number from 1 to 2147483647`);
    out[key] = Number(v);
  }
  return out;
}

/** Constant-time compare (hashes first, so lengths do not leak). */
const sameToken = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Paths the gateway always gates on the bearer token: answered before the body is read. */
const TOKEN_PATH = /^\/(out\/[^/]+|v1\/(sign|verify))$/;
function earlyRefusal(req: IncomingMessage, token: string | undefined, authorize?: ServerOptions["authorize"], signToken?: string): [number, string] | Response | null {
  if (req.method !== "POST") return null;
  let path: string;
  try { path = new URL(req.url ?? "/", "http://x").pathname; } catch { return null; }
  if (!TOKEN_PATH.test(path)) return null;
  if (authorize) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    return authorize(new Request(new URL(path, "http://x"), { method: "POST", headers }), path);
  }
  // /v1/sign takes the operator's sign token, never the local one.
  const sign = path === "/v1/sign";
  const want = sign ? signToken : token;
  if (!want) return sign ? [503, "sign_disabled"] : [503, "local_token_not_set"];
  const h = req.headers.authorization ?? "";
  return h.startsWith("Bearer ") && sameToken(h.slice(7), want) ? null : [401, "unauthorized"];
}

/** Reads the body, stopping (without reading on) once it passes `max`. */
function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (f: () => void) => { if (done) return; done = true; req.off("data", onData); f(); };
    const onData = (c: Buffer) => {
      size += c.length;
      if (size > max) { req.pause(); finish(() => fail(new BodyTooLarge())); } else chunks.push(c);
    };
    req.on("data", onData);
    req.once("end", () => finish(() => ok(Buffer.concat(chunks))));
    req.once("error", () => finish(() => fail(new ClientGone())));
    req.once("close", () => finish(() => fail(new ClientGone())));
  });
}

async function toRequest(req: IncomingMessage, base: string, max: number): Promise<Request> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (declared > max) throw new BodyTooLarge();
  // HEAD is answered as GET; Node leaves the body off.
  const method = req.method === "HEAD" ? "GET" : req.method ?? "GET";
  const body = method === "GET" ? undefined : await readBody(req, max);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  return new Request(new URL(req.url ?? "/", base), { method, headers, body });
}

/** Headers that describe a body as it was on the wire; ours is decoded and re-sent whole. */
const BODY_FRAMING = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

function refuse(res: ServerResponse, status: number, body: string, headers?: Headers) {
  if (res.headersSent || res.destroyed) { res.destroy(); return; }
  for (const h of res.getHeaderNames()) res.removeHeader(h);
  res.statusCode = status;
  headers?.forEach((v, k) => { if (!BODY_FRAMING.has(k)) res.setHeader(k, v); });
  if (!headers?.has("content-type")) res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("connection", "close");
  res.end(body);
}

async function send(res: ServerResponse, r: Response) {
  const buf = Buffer.from(await r.arrayBuffer());
  res.statusCode = r.status;
  r.headers.forEach((v, k) => { if (!BODY_FRAMING.has(k)) res.setHeader(k, v); });
  if (!r.headers.has("x-content-type-options")) res.setHeader("x-content-type-options", "nosniff");
  if (!r.headers.has("cache-control") && /json/i.test(r.headers.get("content-type") ?? "")) res.setHeader("cache-control", "no-store");
  res.end(buf);
}

/** Per-client limit for POST paths served with no token (signature-checked only). */
export interface OpenPathLimits {
  paths: readonly string[];
  /** Requests a minute per client address. Default 60. */
  perMinute?: number;
  /** Largest body. Default 64 KiB. */
  maxBodyBytes?: number;
}

/** A sliding one-minute count per client address, for the open paths. */
function openPathLimiter(perMinute: number, now: () => number = Date.now) {
  const hits = new Map<string, { start: number; cur: number; prev: number }>();
  let lastSweep = 0;
  return (ip: string): boolean => {
    const t = now(), w = Math.floor(t / 60_000) * 60_000;
    if (t - lastSweep > 60_000) { lastSweep = t; for (const [k, v] of hits) if (v.start < w - 60_000) hits.delete(k); }
    let h = hits.get(ip);
    if (!h) { h = { start: w, cur: 0, prev: 0 }; hits.set(ip, h); }
    if (h.start !== w) { h.prev = h.start === w - 60_000 ? h.cur : 0; h.cur = 0; h.start = w; }
    if (h.cur + h.prev * (1 - (t - w) / 60_000) + 1 > perMinute) return false;
    h.cur++;
    return true;
  };
}

/** Strips the IPv4-mapped IPv6 prefix, so 1.2.3.4 and ::ffff:1.2.3.4 compare equal. */
const plainIp = (a: string) => (a.toLowerCase().startsWith("::ffff:") && isIP(a.slice(7)) === 4 ? a.slice(7) : a.toLowerCase());

/** Proxy addresses from VERNOT_GATEWAY_TRUSTED_PROXIES (comma-separated IPs, no ranges). */
export function trustedProxies(e: Record<string, string | undefined> = env): string[] {
  const list = (e.VERNOT_GATEWAY_TRUSTED_PROXIES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  list.forEach((a, i) => { if (!isIP(a)) throw new Error(`VERNOT_GATEWAY_TRUSTED_PROXIES: entry ${i + 1} is not an IP address`); });
  return list;
}

/**
 * The client address for per-client limits: the socket peer, or, when that peer is a trusted
 * proxy, the right-most X-Forwarded-For entry that is not one.
 */
function clientAddress(req: IncomingMessage, trusted: Set<string>): string {
  const peer = plainIp(req.socket.remoteAddress ?? "unknown");
  if (!trusted.has(peer)) return peer;
  const xff = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(xff) ? xff.join(",") : xff ?? "").split(",").map((x) => plainIp(x.trim())).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) if (!trusted.has(hops[i])) return hops[i];
  return hops[0] ?? peer;
}

export interface ServerOptions {
  /** POST paths with no token (the handler's openPaths): limited per client address and body size. */
  openPaths?: OpenPathLimits;
  /** The local bearer token; /out and /v1/verify are refused before their body is read without it. */
  localToken?: string;
  /** The /v1/sign token (GatewayConfig.signToken); without it /v1/sign is refused (503 sign_disabled). */
  signToken?: string;
  limits?: Partial<ServerLimits>;
  maxBodyBytes?: number;
  /**
   * The gateway's own token check (GatewayHandler.authorize). When set it decides the early check, so
   * a plugin that puts a path behind another token is honoured; else `localToken` is compared.
   */
  authorize?: (req: Request, path: string) => Response | null;
  /** Where 500s are logged, one JSON line each (default stderr). */
  log?: (line: string) => void;
  /** Reverse proxies (exact IPs) whose X-Forwarded-For is believed for the open-path limit. Default none. */
  trustedProxies?: readonly string[];
}

/** The Node server around a gateway handler: socket limits, early auth, body cap, error log. */
export function createGatewayServer(handler: (req: Request) => Promise<Response>, opts: ServerOptions = {}): Server {
  const l: ServerLimits = { ...serverLimits({}), ...opts.limits };
  const max = opts.maxBodyBytes ?? MAX_BODY_BYTES;
  const log = opts.log ?? ((line: string) => process.stderr.write(line + "\n"));
  const open = new Set(opts.openPaths?.paths ?? []);
  const openMax = opts.openPaths?.maxBodyBytes ?? 64 * 1024;
  const openOk = openPathLimiter(opts.openPaths?.perMinute ?? 60);
  const trusted = new Set((opts.trustedProxies ?? []).map(plainIp));
  const server = createServer({
    headersTimeout: l.headersTimeoutMs, requestTimeout: l.requestTimeoutMs, keepAliveTimeout: l.keepAliveTimeoutMs,
    connectionsCheckingInterval: l.checkIntervalMs,
  }, (req, res) => {
    const early = earlyRefusal(req, opts.localToken, opts.authorize, opts.signToken);
    if (early instanceof Response) {
      early.text().then((b) => refuse(res, early.status, b, early.headers), () => refuse(res, early.status, "{}", early.headers));
      return;
    }
    if (early) return refuse(res, early[0], JSON.stringify({ error: early[1] }));
    let bodyMax = max;
    if (open.size && req.method === "POST") {
      let path = "";
      try { path = new URL(req.url ?? "/", "http://x").pathname; } catch { /* not an open path */ }
      if (open.has(path)) {
        // Before the body is read: each of these costs a body read and a signature check.
        if (!openOk(limitAddress(clientAddress(req, trusted)))) return refuse(res, 429, '{"error":"rate_limited"}');
        bodyMax = openMax;
      }
    }
    toRequest(req, `http://${req.headers.host ?? "localhost"}`, bodyMax).then(handler).then((r) => send(res, r)).catch((e) => {
      if (e instanceof BodyTooLarge) return refuse(res, 413, '{"error":"body_too_large"}');
      if (e instanceof ClientGone) return res.destroy();
      // Error class only: messages can quote the body, and paths are the caller's text.
      const id = randomUUID();
      const area = /^\/([a-z0-9.-]{1,32})(\/|$|\?)/.exec(req.url ?? "")?.[1] ?? "other";
      log(JSON.stringify({ vernot_gateway_error: { request_id: id, method: req.method, area, error: e instanceof Error ? e.name : typeof e } }));
      refuse(res, 500, JSON.stringify({ error: "internal", request_id: id }));
    });
  });
  if (l.maxConnections > 0) server.maxConnections = l.maxConnections;
  return server;
}

/** Printed to stderr at start when the replay seen-set is in this process only. */
export const MEMORY_REPLAY_WARNING = "vernot-gateway: WARNING replay state is in memory, in this process only. Run ONE replica: " +
  "behind a load balancer with two or more, a message accepted by one replica is accepted again by another. " +
  "For several replicas use the agent controls build with \"state\": { \"sqlite\": \"<file>\" } (replicas on one host) or { \"postgres\": \"<url>\" }.";

/** The start-up line, from the settings the gateway runs with (after plugins configure it). */
export function startupLine(h: GatewayHandler, s: { host: string; port: number; keyId: string; routes: number; localToken?: boolean; signEndpoint?: boolean; plugins: string[] }): string {
  return JSON.stringify({
    vernot_gateway: "listening", host: s.host, port: s.port, key_id: s.keyId, routes: s.routes, local_token: h.tokens.local, sign_endpoint: h.tokens.sign,
    stamping: h.stamping ? h.stamping.mode : "off", blind: h.stamping?.blind ?? false, plugins: s.plugins,
    replay_state: h.replayState,
    ...(h.stamping?.mode === "best_effort" ? {
      stamp_queue: h.stamping.queue,
      ...(h.stamping.queue === "memory" ? { stamp_queue_note: "queued stamps are lost on restart; set VERNOT_GATEWAY_RECEIPT_DIR to keep them" } : {}),
    } : {}),
  });
}

/** Receipts as one JSON file each, named by the wire's SHA-256, so they survive a restart. */
function fileReceiptStore(dir: string): ReceiptStore {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    put: (r) => writeFileSync(join(dir, `${r.message_sha256}.json`), JSON.stringify(r)),
    get: (sha) => {
      if (!/^[0-9a-f]{64}$/.test(sha)) return undefined;
      try { return JSON.parse(readFileSync(join(dir, `${sha}.json`), "utf8")) as StampRecord; } catch { return undefined; }
    },
  };
}

/**
 * Appends each stamped wire to a JSON Lines file (one line per stamp: hash, blind flag, log index,
 * time and the base64url wire). A blind receipt proves nothing without its wire. Opt in with
 * VERNOT_GATEWAY_WIRE_LOG; the file holds message content, so it is created owner-only.
 */
export function fileWireSink(path: string): NonNullable<StampConfig["wireSink"]> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return (r, wire) => appendFileSync(path, JSON.stringify({
    message_sha256: r.message_sha256, ...(r.blind ? { blind: true } : {}), log_index: r.receipt?.attestation.log_index, at: r.at, wire: b64url(wire),
  }) + "\n", { mode: 0o600 });
}

/** In the ahead file, in place of a key id: no start before this time. It survives a start that is cut short. */
const EVERYONE = "*";

/**
 * Senders whose clock runs ahead, in one small file, so a message from them cannot pass again after a
 * restart (ReplayGuard `aheadLog`). The file appears with the first such message. If it cannot be
 * written the gateway warns, at start and when it happens, and carries on.
 */
export function fileAheadLog(path: string, now: () => number = Date.now, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): AheadLog & { checkWritable(): void; /** Call before the gateway is made. */ ready(): Promise<void> } {
  // No message is accepted more than 30 seconds ahead. A time further ahead than a small clock step explains
  // was written while this clock was wrong, and is cut so it cannot lock the sender out.
  let cut = false;
  const inRange = (t: number) => (t > now() + 300_000 ? (cut = true, now() + 31_000) : t);
  let unread = "";
  const read = (): Map<string, number> => {
    try {
      const o = JSON.parse(readFileSync(path, "utf8")) as Record<string, number> | null;
      if (typeof o !== "object" || !o || Array.isArray(o) || !Object.values(o).every(Number.isFinite)) throw new Error("not an ahead file");
      return new Map(Object.entries(o).map(([k, t]) => [k, inRange(t)]));
    } catch (e) {
      // No such file, or a name no file can have: nothing was ever saved here.
      if (!["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes(String((e as NodeJS.ErrnoException).code))) {
        unread = (e as NodeJS.ErrnoException).code ?? "damaged";
      }
      return new Map();
    }
  };
  let failing = false;
  const warn = (e: unknown) => {
    if (!failing) console.error(`vernot-gateway: WARNING cannot write ${path} (${(e as NodeJS.ErrnoException).code ?? "error"}). A message from a sender whose clock runs ahead could pass again after a restart. Set VERNOT_GATEWAY_AHEAD_FILE to a file it can write.`);
    failing = true;
  };
  const latest = now() + 31_000;
  const loaded = read();
  const known = new Map(loaded);
  const writeAhead = () => {
    const tmp = `${path}.${randomUUID()}.tmp`;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(known)), { mode: 0o600 });
      renameSync(tmp, path);
    } catch (e) { rmSync(tmp, { force: true }); throw e; }
  };
  return {
    loaded,
    ready: async () => {
      if (unread) known.set(EVERYONE, latest);
      if (unread || cut) { // a cut time is saved too, or every later start would cut it again
        try { writeAhead(); } catch (e) { warn(e); }
      }
      const until = known.get(EVERYONE) ?? 0;
      if (until <= now()) return;
      console.error(`vernot-gateway: WARNING ${path} was damaged or not readable${unread && ` (${unread})`}. Waiting ${Math.ceil((until - now()) / 1000)} seconds before the start, so nothing accepted earlier can pass again.`);
      await wait(until - now());
      // Another gateway may have noted senders in the meantime.
      for (const [k, t] of read()) loaded.set(k, Math.max(t, loaded.get(k) ?? 0));
    },
    checkWritable: () => { try { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); accessSync(dirname(path), constants.W_OK); } catch (e) { warn(e); } },
    save: (keyId, until) => {
      // Read again each time, since an old and a new process can overlap on the file for a moment, but never
      // drop what this one knows: a file that cannot be read just now must not erase the others.
      for (const [k, t] of [...read(), [keyId, until] as const]) known.set(k, Math.max(t, known.get(k) ?? 0));
      for (const [k, t] of known) if (t <= now() - 31_000) known.delete(k); // kept a little longer, for a clock that steps back
      try {
        writeAhead();
        failing = false;
        return true;
      } catch (e) { warn(e); return false; }
    },
  };
}

/** Where that file goes, one per gateway (so the port is in the name): the setting, else beside the receipts (kept across restarts), else beside the config. */
export const aheadFile = (e: NodeJS.ProcessEnv, cfgPath: string): string =>
  e.VERNOT_GATEWAY_AHEAD_FILE || (e.VERNOT_GATEWAY_RECEIPT_DIR ? join(e.VERNOT_GATEWAY_RECEIPT_DIR, "ahead") : `${cfgPath}.ahead`) + `-${e.PORT || 8787}`;

/**
 * Stamps waiting for a retry, one JSON file each under <dir>/queue, so an outage that outlasts a
 * restart still ends with receipts. Writes go to a temp file first, then rename (atomic on POSIX).
 */
export function fileStampQueue(dir: string, max = 100_000): StampQueue {
  const q = join(dir, "queue");
  mkdirSync(q, { recursive: true, mode: 0o700 });
  const file = (sha: string) => join(q, `${sha}.json`);
  const names = () => { try { return readdirSync(q).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)); } catch { return []; } };
  return {
    volatile: false,
    put: (item) => {
      if (!/^[0-9a-f]{64}$/.test(item.message_sha256)) return false;
      const have = names();
      if (!have.includes(`${item.message_sha256}.json`) && have.length >= max) return false;
      const tmp = `${file(item.message_sha256)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(item), { mode: 0o600 });
      renameSync(tmp, file(item.message_sha256));
      return true;
    },
    remove: (sha) => { if (/^[0-9a-f]{64}$/.test(sha)) { try { unlinkSync(file(sha)); } catch { /* already gone */ } } },
    list: () => names().flatMap((n) => { try { return [JSON.parse(readFileSync(join(q, n), "utf8")) as QueuedStamp]; } catch { return []; } }),
  };
}

// A pasted key with a stray space, line break or extra text used to start fine and fail on the first call.
// Other stamp services may use other key shapes, so only VERNOT Cloud's vn_live_/vn_test_ shape is checked in full.
function checkStampKey(key: string): string {
  if (!key || /\s/.test(key)) die("VERNOT_GATEWAY_STAMP_KEY has a space or line break in it: paste only the key, e.g. vn_test_...");
  if (/^vn_(live|test)_/.test(key) && !/^vn_(live|test)_[A-Za-z0-9_-]{43}$/.test(key)) die("VERNOT_GATEWAY_STAMP_KEY looks cut short or has extra text after it: a VERNOT Cloud key is vn_live_ or vn_test_ followed by 43 characters. Copy it again from the API keys page");
  return key;
}

function stampConfig(): StampConfig | undefined {
  if (!env.VERNOT_GATEWAY_STAMP_URL) {
    // Starting without it would send calls with no receipt, though someone asked for them.
    if (env.VERNOT_GATEWAY_STAMP_MODE) die("VERNOT_GATEWAY_STAMP_MODE is set but VERNOT_GATEWAY_STAMP_URL is not, so no receipt could be made. Set the address and VERNOT_GATEWAY_STAMP_KEY, or on a VERNOT Cloud gateway run: node gateway.mjs link");
    return undefined;
  }
  const mode = env.VERNOT_GATEWAY_STAMP_MODE ?? "best_effort";
  if (mode !== "best_effort" && mode !== "required") die("VERNOT_GATEWAY_STAMP_MODE must be best_effort or required");
  // Test knob: a smaller first retry delay (the curve keeps its shape), so an outage can be rehearsed in seconds.
  const retryBase = env.VERNOT_GATEWAY_STAMP_RETRY_BASE_MS;
  if (retryBase !== undefined && !(/^\d+$/.test(retryBase) && Number(retryBase) >= 10)) die("VERNOT_GATEWAY_STAMP_RETRY_BASE_MS must be a whole number >= 10");
  return {
    ...(retryBase !== undefined ? { retryBaseMs: Number(retryBase) } : {}),
    url: env.VERNOT_GATEWAY_STAMP_URL,
    // The same endpoint on a second domain (docs/vernot/STANDBY.md); tried only when the first does not answer.
    ...(env.VERNOT_GATEWAY_STAMP_FALLBACK_URL ? { fallbackUrl: env.VERNOT_GATEWAY_STAMP_FALLBACK_URL } : {}),
    apiKey: checkStampKey(env.VERNOT_GATEWAY_STAMP_KEY ?? die("VERNOT_GATEWAY_STAMP_KEY is not set")),
    mode: mode as StampConfig["mode"],
    // Blind unless set to 0 or false. Unset stays unset (the stamper's default is blind), so a plugin can decide.
    blind: env.VERNOT_GATEWAY_STAMP_BLIND === undefined ? undefined : !/^(0|false)$/.test(env.VERNOT_GATEWAY_STAMP_BLIND),
    store: env.VERNOT_GATEWAY_RECEIPT_DIR ? fileReceiptStore(env.VERNOT_GATEWAY_RECEIPT_DIR) : memoryReceiptStore(),
    ...(env.VERNOT_GATEWAY_WIRE_LOG ? { wireSink: fileWireSink(env.VERNOT_GATEWAY_WIRE_LOG) } : {}),
    queue: env.VERNOT_GATEWAY_RECEIPT_DIR ? fileStampQueue(env.VERNOT_GATEWAY_RECEIPT_DIR) : memoryStampQueue(),
    onResult: (r) => process.stdout.write(JSON.stringify({ vernot_stamp: { message_sha256: r.message_sha256, status: r.status, reason: r.reason, log_index: r.receipt?.attestation.log_index } }) + "\n"),
  };
}

/** A word this gateway has no command for. Without this it would look like a missing setting. */
export function unknownOpenCommand(word: string | undefined): string | null {
  if (word === undefined || ["keygen", "login", "register", "agent-token", "doctor"].includes(word)) return null;
  const cloud = ["setup", "start", "link", "approve", "approver", "rules", "console", "quit", "connect", "disconnect"].includes(word);
  return `${cloud ? `"${word}" is a command of the VERNOT Cloud gateway, the one that holds, limits and stops your own agents' calls. This is the open gateway, which signs and checks messages`
    : `there is no "${word.replace(/[^\x20-\x7e]/g, "?").slice(0, 40)}" command. This open gateway has: keygen, login, register, agent-token and doctor. With no command it starts`}. ` +
    "To control your own agents: https://cipherandrow.com/agent-controls/quick-start";
}

/** Runs the gateway server (or keygen) from env and the config file. */
export async function runGateway(opts: RunOptions = {}) {
  if (process.argv[2] === "keygen") return keygen(process.argv[3] ?? die("usage: keygen <file>"));
  if (process.argv[2] === "login") { if (!(await login(process.argv.slice(3))).ok) process.exitCode = 1; return; }
  if (process.argv[2] === "register" && process.argv[3] === "--remote") { if (!(await registerRemote(process.argv[4] ?? "", process.argv[5] ?? "", process.argv[6] ?? "")).ok) process.exitCode = 1; return; }
  if (process.argv[2] === "agent-token") return agentToken(process.argv[3] ?? "");
  if (process.argv[2] === "doctor") { process.exitCode = await doctorMain(process.argv.slice(3)); return; }
  if (process.argv[2] === "register") return register(process.argv[3] ?? die("usage: register <key file> <owner> [agent_id]"), process.argv[4] ?? "", process.argv[5] ?? "gateway:edge-1");
  // With plugins this is another program, which reads its own commands.
  const no = opts.plugins ? null : unknownOpenCommand(process.argv[2]);
  if (no) return die(no);
  const cfgPath = env.VERNOT_GATEWAY_CONFIG ?? die("VERNOT_GATEWAY_CONFIG is not set");
  const cfgText = readFileSync(cfgPath, "utf8");
  let cfg: ConfigFile;
  try { cfg = JSON.parse(cfgText) as ConfigFile; } catch { return die(`${cfgPath} is not valid JSON`); } // the parser's error quotes the file, which can hold agent tokens
  const id = await identity();
  if (cfg.refusalReceipts !== undefined && typeof cfg.refusalReceipts !== "boolean") die("refusalReceipts must be true or false");
  let plugins = (await opts.plugins?.(cfg, { identity: id })) ?? [];
  // Per-agent tokens on /out, unless the caller's plugins already brought their own (the sidecar does).
  const agents = agentsFromConfig(cfg.agents);
  if (agents && !plugins.some((p) => p.name === "agent_tokens")) plugins = [agentTokensPlugin(agents), ...plugins];
  let answers: ReturnType<typeof answerLimits>;
  try { answers = answerLimits(); } catch (e) { return die((e as Error).message); }
  const aheadLog = fileAheadLog(aheadFile(env, cfgPath));
  if (!plugins.some((p) => p.sharedReplay)) await aheadLog.ready(); // a saved seen-set needs no such file
  const handler = createGateway({
    ...answers,
    identity: id, peers: peers(cfg.peers ?? []), routes: cfg.routes ?? [], format: cfg.format,
    localToken: env.VERNOT_GATEWAY_TOKEN,
    signToken: env.VERNOT_GATEWAY_SIGN_TOKEN || undefined,
    stamp: stampConfig(),
    aheadLog,
    ...(cfg.refusalReceipts === true ? { refusalReceipts: true } : {}),
    plugins,
    checkPeers: true,
    audit: (e) => process.stdout.write(JSON.stringify({ vernot_audit: e }) + "\n"),
  });
  const port = Number(env.PORT ?? 8787), host = env.HOST ?? "0.0.0.0";
  const perMinute = env.VERNOT_GATEWAY_OPEN_PATH_PER_MIN;
  let proxies: string[] = [];
  try { proxies = trustedProxies(); } catch (e) { die((e as Error).message); }
  if (perMinute !== undefined && !/^[1-9]\d*$/.test(perMinute)) die("VERNOT_GATEWAY_OPEN_PATH_PER_MIN must be a whole number >= 1");
  // GET /v1/doctor: the self check from inside (local token), beside the handler's own routes.
  const served = withDoctor(handler, { identity: id, routes: (cfg.routes ?? []).length });
  const server = createGatewayServer(served, {
    localToken: env.VERNOT_GATEWAY_TOKEN, signToken: env.VERNOT_GATEWAY_SIGN_TOKEN || undefined, authorize: handler.authorize, limits: serverLimits(),
    openPaths: { paths: handler.openPaths, perMinute: perMinute ? Number(perMinute) : undefined }, trustedProxies: proxies,
  }).listen(port, host, () => {
    console.log(startupLine(handler, { host, port, keyId: id.keyId, routes: (cfg.routes ?? []).length, plugins: plugins.map((p) => p.name) }));
    if (handler.replayState === "memory") { console.error(MEMORY_REPLAY_WARNING); aheadLog.checkWritable(); }
    opts.listening?.();
  });
  server.on("error", (e: NodeJS.ErrnoException) => die(e.code === "EADDRINUSE"
    ? `port ${port} is already in use. Stop the program that has it (it may be another gateway), or set PORT to a free one.` : e.message));
  // Best effort: stamps that failed during an outage are retried in the background (15 s, doubling, max 15 min).
  handler.startRetries();
  void handler.retryQueued().catch(() => {}); // anything left in a file queue from before a restart
  // Finish stamps in flight before exiting.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => { server.close(); handler.stopRetries(); void handler.drain().finally(() => process.exit(0)); });
  }
}

