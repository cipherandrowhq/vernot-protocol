/**
 * VERNOT gateway: one fetch-style handler that sits between plain services and signed
 * VERNOT traffic, so third-party tools need no code changes (self-hosted, free).
 *
 * Outbound  POST /out/<route>   local caller sends plain JSON, MCP or A2A; the gateway
 *                               signs it for the route's peer, sends it, verifies the
 *                               signed answer and hands back the plain answer.
 * Inbound   POST /in/<route>    a peer sends signed traffic; the gateway verifies it
 *                               (allow list, replay window), forwards the plain request
 *                               to the route's internal URL and signs the answer.
 * Helpers   POST /v1/sign, POST /v1/verify, GET /v1/receipts/<sha256>,
 *           GET /.well-known/vernot-gateway, GET /healthz
 *
 * With `stamp` set, every envelope this gateway signs is also sent to a VERNOT stamp
 * service, and the receipt is kept for GET /v1/receipts/<sha256 of the wire>.
 *
 * /out, /v1/verify and /v1/receipts need the local bearer token. /v1/sign needs the separate
 * operator token (signToken) and is off without it. /in is gated by signatures alone.
 * Every decision is written to the audit hook as one event: ids, keys and hashes, never content.
 *
 * `plugins` can add checks around this flow (see GatewayPlugin). With none, nothing changes.
 */
import type { VernotJ } from "../core";
import { vernot, freshId, type VernotIdentity, type Vernot, type WireFormat } from "../sdk";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "../verifier";
import type { DelegationGrant, DelegationPolicy } from "../delegation";
import { ReplayGuard, type AheadLog } from "../replayGuard";
import { jcs, signedContent, contentSigns, b64url, fromB64url } from "../mcpEnvelope";
import { isIJsonValue, parseIJson } from "../ijson";
import { neverSent } from "../netErrors";
import { passesInit, takesInit } from "../freshConnection";
import { bytesToHex } from "../codebook";
import { ANSWER_TIMEOUT_MS, AnswerRefused, limitAnswers, MAX_ANSWER_BYTES, type AnswerLimits } from "./answers";
import { keepHome } from "./redirects";
import { VernotMcpTransport, type JsonRpcMessage, type McpTransport } from "../wrap/mcp";
import { vernotFetch, withVernotA2A, SIGNER_HEADERS } from "../wrap/a2a";
import { GatewayStamper, ownEnvelopes, stampable, type StampConfig, type StampRecord } from "./stamp";
import { formatReceiptHeader, pointerFor, MAX_RECEIPT_ITEMS, RECEIPT_HEADER, type ReceiptPointer } from "../receipts/receiptHeader";

export type RouteKind = "json" | "mcp" | "a2a";

export interface GatewayRoute {
  /** URL-safe name: /out/<name> or /in/<name>. */
  name: string;
  kind: RouteKind;
  direction: "out" | "in";
  /** out: the peer gateway's /in/<route> URL. in: the internal service URL. */
  url: string;
  /** out only: the peer's signing key_id. Answers must come from it. */
  peer?: string;
  /** in only: caller key_ids allowed on this route. Default: every key in `peers`. */
  allow?: string[];
  /**
   * in only, mcp and a2a: JSON-RPC methods that may pass without a signature, besides the defaults
   * (MCP: initialize, ping, notifications/initialized, tools/list; A2A: none). Everything else that
   * the wrappers do not sign (prompts, resource lists, task reads and cancels...) is refused.
   */
  allowUnsigned?: string[];
  /** With stamping on: send blind requests for this route's messages (overrides stamp.blind). */
  blind?: boolean;
  /**
   * out only, json or mcp: a plugin answers this route itself and nothing goes to a peer (undo
   * routes such calls to a rollback adapter). `peer` and `url` are not needed. A call no plugin
   * answers is refused with 501 route_not_served.
   */
  local?: boolean;
  /**
   * json only: header names carried inside the signed message, both ways (for example x-payment for
   * x402). Out: taken from the caller's request; in: passed to the service, and the service's answer
   * headers of the same names come back signed. Each side passes only the names its own route lists.
   */
  headers?: string[];
}

/** Headers a route may never carry: the local token, cookies and hop or framing headers. */
const UNCARRIED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "host", "content-length", "content-type",
  "connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade"]);
const pickHeaders = (h: Headers, names: string[] | undefined) => {
  const out: Record<string, string> = {};
  for (const n of names ?? []) { const v = h.get(n); if (v !== null) out[n] = v; }
  return out;
};
/** The signed vernot_headers value, kept to the names this side lists; null when present but malformed. */
function carriedHeaders(meta: Record<string, unknown>, names: string[] | undefined): Record<string, string> | null {
  const raw = meta.vernot_headers;
  if (raw === undefined) return {};
  let o: unknown;
  try { o = typeof raw === "string" ? JSON.parse(raw) : null; } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (typeof v !== "string") return null;
    if (names?.includes(k)) out[k] = v;
  }
  return out;
}

export interface AuditEvent {
  at: string;
  route: string;
  direction: "out" | "in" | "local";
  /** A route kind, a local action, or a plugin's own name. */
  kind: RouteKind | "sign" | "verify" | "stamp" | (string & {});
  outcome: "ok" | "refused" | "error";
  reason?: string;
  /** Signer of a verified inbound message, or the peer an outbound one went to. */
  peer?: string;
  message_id?: string;
  /** SHA-256 of the plain request body. Content is never logged. */
  body_sha256?: string;
  status?: number;
}

export interface GatewayConfig {
  identity: VernotIdentity;
  /** Trusted peer keys: records, or a registry-backed resolver. */
  peers: KeyRecord[] | KeyResolver;
  routes: GatewayRoute[];
  /** Bearer token for /out, /v1/verify and /v1/receipts. Unset = those endpoints answer 503 (fail closed). */
  localToken?: string;
  /**
   * Operator token for POST /v1/sign, which signs any message outside the routes' checks. Unset =
   * /v1/sign answers 503 sign_disabled. Must differ from localToken, so apps that call /out cannot sign freely.
   */
  signToken?: string;
  /** "binary" (NQ2, default) or "json" (SJ1). */
  format?: WireFormat;
  /** Share one across replicas (spec 11.2). Default: in memory. */
  replayGuard?: ReplayGuard;
  /** Set with a replayGuard whose seen-set does not outlive this process, so the start line says so. */
  replayInMemory?: boolean;
  /** For the default in-memory guard: where to keep senders with a fast clock, so a restart knows them. */
  aheadLog?: AheadLog;
  audit?: (e: AuditEvent) => void;
  fetch?: typeof fetch;
  /** Stamp what this gateway signs. Needs format "binary". */
  stamp?: StampConfig;
  /** Largest request body read. Default 1 MiB. */
  maxBodyBytes?: number;
  /** Largest answer read from a peer or a service, unpacked. Holds for a whole event stream too. Default 16 MiB. */
  maxAnswerBytes?: number;
  /** How long a whole answer may take; for an event stream, how long it may be silent. Default 390000 (6.5 minutes). */
  answerTimeoutMs?: number;
  /**
   * Check, before the first tool call on an MCP out route, that the far end refuses unsigned calls or signs its answers, so an
   * ordinary MCP server behind that address never runs a tool whose answer is then refused. Default false; runGateway sets it.
   */
  checkPeers?: boolean;
  /**
   * Sign a refusal receipt for each outbound call a plugin (the guard or the firewall) refuses or
   * holds, and stamp it like any other message this gateway signs. The refusal answer carries the
   * signed envelope. Hashes and ids only, never call content. Default false.
   */
  refusalReceipts?: boolean;
  now?: () => number;
  /** Extra checks, run in order. Unset or empty = none. */
  plugins?: GatewayPlugin[];
}

/** What a plugin gets when the gateway starts. */
export interface GatewayHost {
  identity: VernotIdentity;
  /** The key resolver so far (the config's peers, as changed by earlier plugins). */
  peers: KeyResolver;
  replayGuard: ReplayGuard;
  now: () => number;
  audit: (e: Omit<AuditEvent, "at">) => void;
  /** Checks the local bearer token: null when it is good, else the refusal to send. */
  localAuth: (req: Request) => Response | null;
  /** The same check for one path, plugins' localAuth hooks included: an agent token counts where they let it. */
  authorize?: (req: Request, path: string) => Response | null;
  /** Checks the /v1/sign token (signToken): null when it is good, else the refusal to send. */
  signAuth: (req: Request) => Response | null;
}

/** What a plugin may change about how the gateway signs and verifies. */
export interface GatewayPluginKeys {
  /** Replaces the key resolver (it should wrap host.peers). */
  resolver?: KeyResolver;
  /** Grant chain added to every message this gateway signs (spec 12.8). */
  delegation?: DelegationGrant[];
  /** Grant chain policy for inbound MCP and A2A calls. */
  checkDelegation?: DelegationPolicy;
  /** Changes an inbound route's allow list. */
  allow?: (list: string[] | undefined) => string[] | undefined;
  /**
   * Replaces the local token check on a path the gateway serves itself (/out/<route>, /v1/sign,
   * /v1/verify, /v1/receipts/<sha256>): null to admit, a response to refuse, undefined to leave it to the token.
   */
  localAuth?: (req: Request, path: string) => Response | null | undefined;
}

/**
 * How an outbound call ended, for plugins (`settled`). Only a signed answer counts as one:
 *   not_sent  it never left this gateway
 *   done      a signed success (JSON: a 2xx status; MCP: a result without isError)
 *   refused   a signed 4xx that says the service did not act (JSON only)
 *   failed    any other signed error: the service may have acted before it failed
 *   unknown   it was sent, and there is no signed answer
 */
export type SendOutcome = "not_sent" | "done" | "refused" | "failed" | "unknown";

/** An outbound call before it is signed. */
export interface GatewayOutboundCall {
  route: GatewayRoute;
  req: Request;
  /** The request body as received, and parsed. */
  text: string;
  body: unknown;
  /** MCP: the JSON-RPC method, and for tools/call the tool name. */
  method?: string;
  tool?: string;
  /** Tool arguments (MCP tools/call), A2A params, or the JSON body. */
  payload: unknown;
  rpcId?: unknown;
}

/** Why a plugin answered an outbound call itself. Becomes a signed refusal receipt when `refusalReceipts` is on. */
export interface GatewayRefusal {
  by: "guard" | "firewall";
  /** "denied": the call was refused. "held": it waits for a person's approval. */
  action: "denied" | "held";
  /** Short reason code (at most 128 characters). */
  reason: string;
  /** SHA-256 hex of the JCS form of the call's payload. */
  payload_sha256: string;
  session?: string | null;
  /** Firewall rule id, if one decided. */
  rule?: string | null;
  /** Guard effect class of the call. */
  effect?: string;
  /** Guard approval id for a held call. */
  approval_id?: string;
}

export interface GatewayOutboundResult {
  /** Send this instead of making the call. */
  response?: Response;
  /** With `response`: what to sign as a refusal receipt. */
  refusal?: GatewayRefusal;
  /** Signed metadata for the call (JSON calls, MCP tools/call, A2A sends; keys under a reserved or private prefix). */
  metadata?: Record<string, string>;
  /** Changes the JSON-RPC message before it is signed (MCP routes). */
  rewrite?: (m: JsonRpcMessage) => JsonRpcMessage;
}

/** A verified inbound call before it reaches the service. */
export interface GatewayInboundCall {
  route: GatewayRoute;
  /** JSON routes: the verified message and the body. */
  msg?: VernotJ;
  /** The verified signer (JSON calls, signed MCP calls, A2A sends). Undefined for unsigned methods and MCP notifications. */
  signer?: string;
  body?: unknown;
  /** MCP and A2A routes: the JSON-RPC message (signed parts already checked). */
  rpc?: JsonRpcMessage;
}

export interface GatewayInboundResult {
  /** Refuse the call with this reason. */
  refuse?: string;
  /** MCP and A2A: forward this message instead. It keeps the original id. */
  rpc?: JsonRpcMessage;
}

/** What a response answers. The body of `req` is read already. */
export interface GatewayAsked { rpc: JsonRpcMessage; req: Request }
export type GatewayStopped = GatewayOutboundResult & { response: Response };

/**
 * An extension of the gateway. Every hook is optional and runs in plugin order. Audit events
 * from plugins carry ids and hashes, never content.
 */
export interface GatewayPlugin {
  name: string;
  /** Set when this plugin brings a replay seen-set that outlives the process. */
  sharedReplay?: boolean;
  /** Rewrites the config before it is checked. May throw to refuse a config. */
  configure?(c: GatewayConfig): GatewayConfig;
  /** Called once when the gateway is built. */
  start?(host: GatewayHost): GatewayPluginKeys | void;
  /** Serves a local path. Null: not this plugin's. `text` is null for GET. */
  endpoint?(req: Request, path: string, text: string | null, v: Vernot): Promise<Response | null>;
  /** Runs before every POST is handled. A response refuses the request. */
  gate?(req: Request, path: string): Promise<Response | null>;
  outbound?(call: GatewayOutboundCall): Promise<GatewayOutboundResult | void>;
  /** Runs once for every call this plugin's `outbound` saw, after the call ended however it ended. A sent A2A call is always `unknown`. */
  settled?(call: GatewayOutboundCall, outcome: SendOutcome): Promise<void>;
  inbound?(call: GatewayInboundCall): Promise<GatewayInboundResult | void>;
  /** Sees a route's response before it is returned, and may replace it (for example to end a stream early), or stop it with a refusal. `asked`: the JSON-RPC message it answers, on an MCP or A2A route. */
  response?(res: Response, route: GatewayRoute, asked?: GatewayAsked): Response | GatewayStopped | Promise<Response | GatewayStopped>;
  /**
   * POST paths this plugin serves without any token (signature-checked only). A server in front
   * should rate-limit them per client and cap their body size.
   */
  openPaths?: string[];
}

/** Message types the routes sign on a caller's behalf; /v1/sign refuses them so it cannot stand in for a route. */
const ROUTE_TYPES = new Set(["tool_call", "tool_result", "task_request", "task_result"]);
/** Methods the wrappers sign. They always need a signature; a route cannot open them. */
const SIGNED_METHODS = new Set(["tools/call", "resources/read", "message/send", "SendMessage", "message/stream", "SendStreamingMessage"]);
/** What an inbound MCP route lets through unsigned unless the route says more: the handshake and the tool list (signed when asked signed). */
const MCP_UNSIGNED_DEFAULT = ["initialize", "ping", "notifications/initialized", "tools/list"];
/** Tags an inbound A2A call inside the gateway; set by a2aIn only, never forwarded. */
const A2A_CALL_HEADER = "vernot-gateway-call";
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const te = new TextEncoder();

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const problem = (status: number, code: string, why?: unknown) => json({ error: code, ...told(code, why) }, status);
/** What to do about a refused redirect, for whoever runs the gateway. */
const told = (code: string, why: unknown) => (code === "redirect_refused" && why instanceof Error ? { message: why.message } : {});
/** A refusal after the call was sent: the far end may already have acted on it. */
/** Refusals a far gateway makes before the call goes on to its tool or agent. */
const cameBefore = (code: unknown): boolean => code === "revocations_unavailable" || code === "stop_state_unavailable";
const plainObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const mayHaveRun = (status: number, code: string, why?: unknown) => json({ error: code, ...told(code, why), may_have_run: true }, status);
const ANSWER_NOT_IJSON = "answer_not_ijson";
const unsignable = (e: unknown): boolean => e instanceof RangeError && e.message.startsWith("not_ijson");
/** The service acted, but its answer cannot be signed as written. */
const answerUnsignable = (id: unknown): JsonRpcMessage => ({ jsonrpc: "2.0", id: id ?? null, error: { code: -32050, message: `vernot: ${ANSWER_NOT_IJSON}. The call ran. Its answer holds a whole number above 9007199254740991 or broken text, so it could not be signed: the service must send that number as text. Do not retry.`, data: { vernot: ANSWER_NOT_IJSON, may_have_run: true } } }) as JsonRpcMessage;
/** Signed statuses that say the service turned the request down. 408, 409 and 425 are left out: they can follow an attempt. */
const TURNED_DOWN = new Set([400, 401, 402, 403, 404, 405, 406, 413, 415, 422, 429]);
/** Where a route writes how its call ended. */
interface Sent { outcome: SendOutcome }
const notTaken = (e: unknown): string | null => (e instanceof AnswerRefused ? e.code : null);
const unreachable = (e: unknown) => {
  const code = notTaken(e) ?? "peer_unreachable";
  return neverSent(e) ? problem(502, code) : mayHaveRun(502, code, e);
};

async function sha256Bytes(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

async function sha256Hex(s: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s))));
}

/** Constant-time string compare for the bearer token. */
function sameToken(a: string, b: string): boolean {
  const x = te.encode(a), y = te.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

async function readBody(req: Request, max: number): Promise<string | null> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > max) return null;
  const buf = new Uint8Array(await req.arrayBuffer());
  return buf.length > max ? null : new TextDecoder().decode(buf);
}

function answerLimits(c: GatewayConfig): AnswerLimits {
  for (const k of ["maxAnswerBytes", "answerTimeoutMs"] as const) {
    const n = c[k];
    if (n !== undefined && !(Number.isInteger(n) && n > 0 && n < 2 ** 31)) throw new Error(`gateway: ${k} must be a whole number from 1 to 2147483647`);
  }
  return { maxBytes: c.maxAnswerBytes ?? MAX_ANSWER_BYTES, timeoutMs: c.answerTimeoutMs ?? ANSWER_TIMEOUT_MS };
}

/** JSON-RPC 2.0 allows a string, a number or null. Anything else could be nested too deep to write into an answer. */
const goodId = (id: unknown): boolean => id === undefined || id === null || typeof id === "string" || typeof id === "number";

/** Checks a config and throws on the first problem. */
export function checkGatewayConfig(c: GatewayConfig): void {
  const seen = new Set<string>();
  for (const r of c.routes) {
    if (!ROUTE_NAME.test(r.name)) throw new Error(`gateway: bad route name "${r.name}"`);
    const key = `${r.direction}/${r.name}`;
    if (seen.has(key)) throw new Error(`gateway: duplicate route ${key}`);
    seen.add(key);
    if (!["json", "mcp", "a2a"].includes(r.kind)) throw new Error(`gateway: route ${key}: bad kind`);
    if (r.direction !== "out" && r.direction !== "in") throw new Error(`gateway: route ${key}: bad direction`);
    if (r.local !== undefined && (r.local !== true || r.direction !== "out" || r.kind === "a2a")) throw new Error(`gateway: route ${key}: local is true or absent, on an out route of kind json or mcp`);
    if (!r.local || r.url !== undefined) {
      let u: URL;
      try { u = new URL(r.url); } catch { throw new Error(`gateway: route ${key}: bad url`); }
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`gateway: route ${key}: url must be http(s)`);
    }
    if (r.direction === "out" && !r.local && !HEX64.test(r.peer ?? "")) throw new Error(`gateway: route ${key}: out routes need peer (a key_id)`);
    if (r.direction === "in" && r.allow && !r.allow.every((k) => HEX64.test(k))) throw new Error(`gateway: route ${key}: allow must list key_ids`);
    if (r.headers !== undefined && (r.kind !== "json" || !Array.isArray(r.headers) || !r.headers.every((h) => typeof h === "string" && /^[a-z0-9-]{1,64}$/.test(h) && !UNCARRIED_HEADERS.has(h) && !h.startsWith("vernot-")))) {
      throw new Error(`gateway: route ${key}: headers lists lowercase header names on a json route, never authorization, cookies, framing or vernot- headers`);
    }
    if (r.allowUnsigned !== undefined && (r.direction !== "in" || r.kind === "json" || !Array.isArray(r.allowUnsigned) || !r.allowUnsigned.every((m) => typeof m === "string" && m.length > 0 && !SIGNED_METHODS.has(m)))) {
      throw new Error(`gateway: route ${key}: allowUnsigned lists method names on an inbound mcp or a2a route, and never a signed method`);
    }
  }
  if (c.signToken !== undefined && (typeof c.signToken !== "string" || c.signToken.length < 16)) throw new Error("gateway: signToken must be at least 16 characters");
  if (c.signToken && c.signToken === c.localToken) throw new Error("gateway: signToken must differ from localToken");
  if (c.stamp && c.format === "json") throw new Error("gateway: stamping needs format \"binary\" (the stamp service takes binary wires)");
}

/** Thrown inside a wrapped fetch when required-mode stamping fails, so nothing is sent. */
class StampRefused extends Error {
  constructor(readonly rec: StampRecord) { super(`stamp_failed:${rec.reason ?? rec.status}`); }
}

export type GatewayHandler = ((req: Request) => Promise<Response>) & {
  /** Waits for stamps still in flight (tests, graceful shutdown). */
  drain(): Promise<void>;
  /** Where the replay seen-set lives: "memory" (this process only) or "shared" (a replayGuard was given, by code or a plugin). */
  readonly replayState: "memory" | "shared";
  /**
   * Stamp settings in force after plugins' configure hooks (null: stamping off). `queue` says
   * where best-effort stamps wait after an outage: "memory" is lost on restart.
   */
  readonly stamping: { mode: NonNullable<StampConfig["mode"]>; blind: boolean; queue: "file" | "memory" } | null;
  /** Retries queued best-effort stamps that are due (all with force). Returns how many are still queued. */
  retryQueued(force?: boolean): Promise<number>;
  /** Starts retrying queued stamps on a timer (default every 15 s); stopRetries() ends it. */
  startRetries(intervalMs?: number): void;
  stopRetries(): void;
  /** Which tokens are set after plugins' configure hooks: the local token, and the /v1/sign token. */
  readonly tokens: { local: boolean; sign: boolean };
  /** The token check for a path, plugins' localAuth hooks included (headers only): null admits. */
  authorize(req: Request, path: string): Response | null;
  /** POST paths plugins serve with no token (GatewayPlugin.openPaths). */
  readonly openPaths: readonly string[];
};

/** A resolver that only knows the keys on a route's allow list. */
function restrict(base: KeyResolver, allow: string[] | undefined): KeyResolver {
  if (!allow) return base;
  const ok = new Set(allow);
  return { resolve: (id) => (ok.has(id) ? base.resolve(id) : null) };
}

/** Pulls JSON-RPC messages out of a JSON or text/event-stream response. */
async function rpcMessages(res: Response): Promise<JsonRpcMessage[]> {
  const ct = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (!text.trim()) return [];
  if (ct.includes("text/event-stream")) {
    const out: JsonRpcMessage[] = [];
    for (const ev of text.split(/\r?\n\r?\n/)) {
      const data = ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
      if (data) out.push(JSON.parse(data) as JsonRpcMessage);
    }
    return out;
  }
  const v = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
  return Array.isArray(v) ? v : [v];
}

/** What will be signed or hashed: an MCP call without its unsigned _meta members, or an A2A send's params. Plugins hash all of an MCP call that names no tool. */
function signedPart(r: GatewayRoute, call: GatewayOutboundCall, plugins: boolean): unknown {
  const params = (call.body as JsonRpcMessage).params ?? null;
  if (r.kind !== "mcp" || (plugins && call.tool === undefined) || !params || typeof params !== "object" || Array.isArray(params)) return params;
  const { _meta, ...rest } = params as Record<string, unknown>;
  return [rest, _meta && typeof _meta === "object" ? Object.entries(_meta).filter(([k]) => k.startsWith("vernot.")) : null];
}

/** The parts of an outbound request plugins look at. Null when the body is not one JSON object or value. */
function outboundCall(r: GatewayRoute, req: Request, text: string): GatewayOutboundCall | null {
  let body: unknown;
  try { body = r.kind === "json" ? parseIJson(text) : JSON.parse(text); } catch { return null; }
  if (r.kind === "json") return { route: r, req, text, body, payload: body };
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const m = body as JsonRpcMessage;
  const method = typeof m.method === "string" ? m.method : undefined;
  if (r.kind === "a2a") return { route: r, req, text, body, method, payload: m.params ?? null, rpcId: m.id };
  const p = (m.params ?? {}) as { name?: unknown; arguments?: unknown };
  const tool = method === "tools/call" && typeof p.name === "string" ? p.name : undefined;
  return { route: r, req, text, body, method, tool, payload: tool !== undefined ? p.arguments ?? {} : m.params ?? null, rpcId: m.id };
}

const rpcOf = (text: string): JsonRpcMessage | undefined => {
  try { const m = JSON.parse(text) as unknown; return m && typeof m === "object" && !Array.isArray(m) ? m as JsonRpcMessage : undefined; } catch { return undefined; }
};
const methodOf = (text: string): string => {
  try { const m = (JSON.parse(text) as { method?: unknown } | null)?.method; return typeof m === "string" ? m : ""; } catch { return ""; }
};

const idOf = (text: string): unknown => { try { return (JSON.parse(text) as { id?: unknown } | null)?.id; } catch { return null; } };

/** MCP headers a gateway passes through in both directions. */
const MCP_HEADERS = ["mcp-session-id", "mcp-protocol-version"];
const pick = (h: Headers, names: string[]) => Object.fromEntries(names.flatMap((n) => (h.get(n) ? [[n, h.get(n)!]] : [])));

export function createGateway(config: GatewayConfig): GatewayHandler {
  const plugins = config.plugins ?? [];
  const limits = answerLimits(config);
  // Under the plugins too, as one of them may read a whole answer itself.
  const net = config.fetch ?? fetch, limited = limitAnswers(keepHome(net), limits);
  config = { ...config, fetch: takesInit(net) ? passesInit(limited) : limited };
  for (const p of plugins) if (p.configure) config = p.configure(config);
  checkGatewayConfig(config);
  const outer = limitAnswers(config.fetch ?? fetch, limits);
  /** One call to a route's address. An answer that is not taken says which route it was. */
  const doFetch = (r: GatewayRoute, init: RequestInit): Promise<Response> =>
    outer(r.url, init).catch((e: unknown) => { throw e instanceof AnswerRefused ? new AnswerRefused(e.code, `${r.direction}/${r.name}`) : e; });
  const stamper = config.stamp ? new GatewayStamper(config.stamp, config.fetch ?? fetch, () => new Date((config.now ?? Date.now)()).toISOString(), config.identity.publicKey) : null;
  const myKey = config.identity.keyId;
  const max = config.maxBodyBytes ?? 1 << 20;
  // The default guard keeps its seen-set in memory, so it refuses messages signed before it was made:
  // after a restart, a message accepted before it would otherwise pass again inside the window.
  const replayGuard = config.replayGuard ?? new ReplayGuard({ now: config.now, notBeforeMs: (config.now ?? Date.now)(), aheadLog: config.aheadLog });
  const nowIso = () => new Date((config.now ?? Date.now)()).toISOString();
  const audit = (e: Omit<AuditEvent, "at">) => { try { config.audit?.({ at: nowIso(), ...e }); } catch { /* never let logging break traffic */ } };
  const localAuth = (req: Request): Response | null => {
    if (!config.localToken) return problem(503, "local_token_not_set");
    const h = req.headers.get("authorization") ?? "";
    return h.startsWith("Bearer ") && sameToken(h.slice(7), config.localToken) ? null : problem(401, "unauthorized");
  };
  const signAuth = (req: Request): Response | null => {
    if (!config.signToken) return problem(503, "sign_disabled");
    const h = req.headers.get("authorization") ?? "";
    return h.startsWith("Bearer ") && sameToken(h.slice(7), config.signToken) ? null : problem(401, "unauthorized");
  };
  let base: KeyResolver = Array.isArray(config.peers) ? new StaticKeyResolver(config.peers) : config.peers;
  let delegation: DelegationGrant[] | undefined;
  let checkDelegation: DelegationPolicy | undefined;
  const allowFns: ((l: string[] | undefined) => string[] | undefined)[] = [];
  const authFns: ((req: Request, path: string) => Response | null | undefined)[] = [];
  for (const p of plugins) {
    const k = p.start?.({ identity: config.identity, peers: base, replayGuard, now: config.now ?? Date.now, audit, localAuth, signAuth, authorize: (req, path) => authFor(req, path) });
    if (!k) continue;
    if (k.resolver) base = k.resolver;
    if (k.delegation) delegation = k.delegation;
    if (k.checkDelegation) checkDelegation = k.checkDelegation;
    if (k.allow) allowFns.push(k.allow);
    if (k.localAuth) authFns.push(k.localAuth);
  }
  /** The token check for a path (signToken for /v1/sign, else the local token), unless a plugin decides it. */
  const authFor = (req: Request, path: string): Response | null => {
    for (const f of authFns) { const r = f(req, path); if (r !== undefined) return r; }
    return path === "/v1/sign" ? signAuth(req) : localAuth(req);
  };
  const inAllow = (r: GatewayRoute) => allowFns.reduce<string[] | undefined>((l, f) => f(l), r.allow);
  const common = { identity: config.identity, format: config.format, replayGuard, now: config.now, ...(delegation ? { delegation } : {}) };
  const inCommon = { ...common, ...(checkDelegation ? { checkDelegation } : {}) };
  const routes = new Map(config.routes.map((r) => [`${r.direction}/${r.name}`, r]));
  const v: Vernot = vernot({ ...common, peers: base });
  const inbound = new Map(config.routes.filter((r) => r.direction === "in").map((r) => [r.name, vernot({ ...common, peers: restrict(base, inAllow(r)) })]));
  const a2aOutFetch = new Map(config.routes.filter((r) => r.direction === "out" && r.kind === "a2a")
    .map((r) => [r.name, vernotFetch({ ...common, peers: base, to: r.peer! }, stampingFetch(r))]));
  const a2aInHandler = new Map(config.routes.filter((r) => r.direction === "in" && r.kind === "a2a")
    .map((r) => [r.name, withVernotA2A((req) => a2aUpstream(r, req), { ...inCommon, peers: restrict(base, inAllow(r)) })]));

  /** Stamps the envelopes this gateway signed inside `value`. Returns a refusal in required mode. */
  const routeBlind = (route: string): boolean | undefined => config.routes.find((r) => r.name === route)?.blind;
  async function stampOut(route: string, value: unknown): Promise<StampRecord | null> {
    if (!stamper) return null;
    const failed = await stamper.stampAll(value, myKey, routeBlind(route), route);
    if (failed) audit({ route, direction: "local", kind: "stamp", outcome: "refused", reason: failed.reason ?? failed.status, body_sha256: failed.message_sha256 });
    return failed;
  }
  /**
   * Headers for a response carrying envelopes this gateway signed: `vernot-stamp`, and in required
   * mode a `vernot-receipt` pointer to each receipt (spec 10.4.2). Best effort has no receipt yet.
   */
  const stampHeader = async (...values: unknown[]): Promise<Record<string, string>> => {
    if (!stamper) return {};
    const envs = values.flatMap((v) => ownEnvelopes(v, myKey).filter(stampable));
    if (!envs.length) return {};
    if (stamper.mode !== "required") return { "vernot-stamp": "pending" };
    const out: Record<string, string> = { "vernot-stamp": "stamped" };
    const ptrs: ReceiptPointer[] = [];
    for (const e of envs) {
      let sha: string;
      try { sha = await sha256Bytes(fromB64url(e.wire)); } catch { return out; }
      const rec = await stamper.store.get(sha);
      if (rec?.status !== "stamped" || !rec.receipt) return out;
      try { ptrs.push(pointerFor(sha, rec.receipt, rec.blind === true)); } catch { return out; }
    }
    if (ptrs.length <= MAX_RECEIPT_ITEMS) out[RECEIPT_HEADER] = formatReceiptHeader(ptrs);
    return out;
  };
  /** True when an inbound route lets this method through without a signature. */
  const unsignedOk = (r: GatewayRoute, method: unknown): boolean =>
    typeof method === "string" && ((r.kind === "mcp" && MCP_UNSIGNED_DEFAULT.includes(method)) || (r.allowUnsigned ?? []).includes(method));
  const rpcRefusal = (id: unknown, reason: string, detail?: string) =>
    json({ jsonrpc: "2.0", id: id ?? null, error: { code: -32050, message: `vernot: ${reason}${detail ? `. ${detail}` : ""}`, data: { vernot: reason } } });
  const stampRefusal = (rec: StampRecord) => json({ error: "stamp_failed", reason: rec.reason ?? rec.status }, 502);

  /** A fetch that stamps our envelopes in a JSON request body before sending it. */
  function stampingFetch(r: GatewayRoute): typeof fetch {
    return async (_input, init) => {
      if (stamper && typeof init?.body === "string") {
        let parsed: unknown;
        try { parsed = JSON.parse(init.body); } catch { parsed = null; }
        const failed = await stampOut(r.name, parsed);
        if (failed) throw new StampRefused(failed);
      }
      return doFetch(r, init ?? {});
    };
  }

  /** Stamps our envelopes in a response body (JSON or SSE). Required mode buffers it first. */
  async function stampResponse(route: string, res: Response): Promise<Response> {
    if (!stamper) return res;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json") && !ct.includes("text/event-stream")) return res;
    const values = (text: string): unknown[] => {
      if (!ct.includes("text/event-stream")) { try { return [JSON.parse(text)]; } catch { return []; } }
      return text.split(/\r?\n\r?\n/).flatMap((ev) => {
        const data = ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
        try { return data ? [JSON.parse(data)] : []; } catch { return []; }
      });
    };
    if (stamper.mode !== "required") {
      // Best effort: read a copy beside the live stream, so streaming is not held up.
      const copy = res.clone();
      void stamper.track(copy.text().then((t) => Promise.all(values(t).map((v) => stampOut(route, v))))).catch(() => {});
      return res;
    }
    const text = await res.text();
    const vals = values(text);
    for (const v of vals) {
      const failed = await stampOut(route, v);
      if (failed) return stampRefusal(failed);
    }
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(await stampHeader(...vals))) headers.set(k, v);
    return new Response(text, { status: res.status, headers });
  }

  /**
   * Runs the plugins' inbound hooks: a refusal reason, or the (possibly changed) JSON-RPC message.
   * A replacement keeps the original id, so the answer still matches the call.
   */
  async function admitIn(call: GatewayInboundCall): Promise<{ refuse: string } | { rpc?: JsonRpcMessage }> {
    let rpc = call.rpc;
    for (const p of plugins) {
      const out = await p.inbound?.({ ...call, rpc });
      if (out?.refuse) return { refuse: out.refuse };
      if (out?.rpc) {
        const { id: _id, ...rest } = out.rpc;
        rpc = call.rpc?.id === undefined ? rest as JsonRpcMessage : { ...rest, id: call.rpc.id } as JsonRpcMessage;
      }
    }
    return { rpc };
  }

  // ─── JSON routes ──────────────────────────────────────────────────────────
  // Wire between gateways: { "vernot": <envelope>, "body": <JSON> }. The envelope signs the
  // JCS form of body (or its digest when over 64 KiB) plus the route name.

  async function jsonOut(r: GatewayRoute, req: Request, text: string, extraMeta: Record<string, string> = {}, sent: Sent = { outcome: "not_sent" }): Promise<Response> {
    let body: unknown;
    try { body = parseIJson(text); } catch { return problem(400, "body_not_json"); }
    const canon = jcs(body);
    const id = freshId("req");
    const carried = pickHeaders(req.headers, r.headers);
    const hdrMeta = Object.keys(carried).length ? { vernot_headers: jcs(carried) } : {};
    const msg: VernotJ = { id, type: "task_request", content: await signedContent(canon), confidence: null, metadata: { ...extraMeta, ...hdrMeta, vernot_route: r.name }, timestamp: nowIso(), signature: "" };
    const ev = { route: r.name, direction: "out" as const, kind: "json" as const, peer: r.peer, message_id: id, body_sha256: await sha256Hex(canon) };
    const envelope = await v.sign(msg, r.peer!);
    const refused = await stampOut(r.name, envelope);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    let res: Response;
    sent.outcome = "unknown";
    try {
      res = await doFetch(r, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vernot: envelope, body }) });
    } catch (e) { if (neverSent(e)) sent.outcome = "not_sent"; audit({ ...ev, outcome: "error", reason: notTaken(e) ?? "peer_unreachable" }); return unreachable(e); }
    let wire: { vernot?: unknown; body?: unknown };
    try { wire = parseIJson(await res.text()) as typeof wire; } catch (e) { const why = notTaken(e) ?? "bad_reply"; audit({ ...ev, outcome: "refused", reason: why, status: res.status }); return mayHaveRun(502, why); }
    if (wire?.vernot === undefined) {
      // An unsigned error from the peer is its refusal ({ "error": code }): pass the code on, it is not trusted beyond that.
      const said = (wire as { error?: unknown })?.error;
      if (res.status >= 400 && typeof said === "string" && /^[a-z0-9_.:-]{1,64}$/.test(said)) {
        audit({ ...ev, outcome: "refused", reason: `peer_refused:${said}`, status: res.status });
        // A 5xx can follow the call reaching the service; only cameBefore's are known to come before it.
        return json({ error: "peer_refused", reason: said, peer_status: res.status, ...(res.status >= 500 && !cameBefore(said) ? { may_have_run: true } : {}) }, 502);
      }
      audit({ ...ev, outcome: "refused", reason: "signature_required", status: res.status });
      return mayHaveRun(502, "reply_not_signed");
    }
    const vr = await v.verify(wire.vernot, { from: r.peer! });
    const reason = !vr.verified ? vr.rejectReason ?? "bad_signature"
      : vr.keyId !== r.peer ? "wrong_signer"
        : vr.msg.type !== "task_result" || vr.msg.metadata.in_reply_to !== id || vr.msg.metadata.vernot_route !== r.name ? "binding_mismatch"
          : !(await contentSigns(vr.msg.content, jcs(wire.body ?? null))) ? "binding_mismatch" : null;
    const back = carriedHeaders(vr.msg.metadata, r.headers);
    if (reason || !back) { audit({ ...ev, outcome: "refused", reason: reason ?? "bad_headers" }); return mayHaveRun(502, `reply_refused:${reason ?? "bad_headers"}`); }
    const status = vr.msg.metadata.vernot_status;
    const code = typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599 ? status : 200;
    sent.outcome = code < 300 ? "done" : TURNED_DOWN.has(code) ? "refused" : "failed";
    audit({ ...ev, outcome: "ok", status: code });
    return json(wire.body, code, { ...back, ...(await stampHeader(envelope)) });
  }

  async function jsonIn(r: GatewayRoute, text: string): Promise<Response> {
    const vin = inbound.get(r.name)!;
    let wire: { vernot?: unknown; body?: unknown };
    try { wire = parseIJson(text) as typeof wire; } catch { return problem(400, "body_not_json"); }
    const ev = { route: r.name, direction: "in" as const, kind: "json" as const };
    if (wire?.vernot === undefined) { audit({ ...ev, outcome: "refused", reason: "signature_required" }); return problem(401, "signature_required"); }
    const vr = await vin.verify(wire.vernot, { anySender: true });
    if (!vr.verified) { audit({ ...ev, outcome: "refused", reason: vr.rejectReason ?? "bad_signature" }); return problem(403, vr.rejectReason ?? "bad_signature"); }
    const canon = jcs(wire.body ?? null);
    const ev2 = { ...ev, peer: vr.keyId, message_id: vr.msg.id, body_sha256: await sha256Hex(canon) };
    if (vr.msg.type !== "task_request" || vr.msg.metadata.vernot_route !== r.name || !(await contentSigns(vr.msg.content, canon))) {
      audit({ ...ev2, outcome: "refused", reason: "binding_mismatch" });
      return problem(403, "binding_mismatch");
    }
    const fwd = carriedHeaders(vr.msg.metadata, r.headers);
    if (!fwd) { audit({ ...ev2, outcome: "refused", reason: "bad_headers" }); return problem(403, "bad_headers"); }
    if (plugins.length) {
      const a = await admitIn({ route: r, msg: vr.msg, signer: vr.keyId, body: wire.body ?? null });
      if ("refuse" in a) { audit({ ...ev2, outcome: "refused", reason: a.refuse }); return problem(403, a.refuse); }
    }
    let up: Response;
    try { up = await doFetch(r, { method: "POST", headers: { ...fwd, "content-type": "application/json" }, body: canon }); } catch (e) {
      const why = notTaken(e) ?? "upstream_unreachable";
      audit({ ...ev2, outcome: "error", reason: why });
      return problem(502, why, e);
    }
    let out: unknown;
    try { out = parseIJson(await up.text()); } catch (e) { const why = notTaken(e) ?? "upstream_not_json"; audit({ ...ev2, outcome: "error", reason: why, status: up.status }); return problem(502, why); }
    const answered = pickHeaders(up.headers, r.headers);
    const reply: VernotJ = {
      id: freshId("res"), type: "task_result", content: await signedContent(jcs(out)), confidence: null,
      metadata: { in_reply_to: vr.msg.id, vernot_route: r.name, vernot_status: up.status, ...(Object.keys(answered).length ? { vernot_headers: jcs(answered) } : {}) }, timestamp: nowIso(), signature: "",
    };
    const replyEnv = await vin.sign(reply, vr.keyId);
    const refused = await stampOut(r.name, replyEnv);
    if (refused) { audit({ ...ev2, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    audit({ ...ev2, outcome: "ok", status: up.status });
    return json({ vernot: replyEnv, body: out }, 200, await stampHeader(replyEnv));
  }

  // ─── MCP routes (Streamable HTTP, request/response) ─────────────────────────
  // tools/call and its result are signed by the stock MCP wrapper; other methods pass through.

  /** Out routes whose far end has answered as a VERNOT server. */
  const checkedPeers = new Set<string>();
  /**
   * Before the first tool call on a route: does the far end check and sign calls? An ordinary MCP server would run
   * the tool, and only its unsigned answer would be refused. Neither question runs a tool: an unsigned call to a tool
   * that does not exist, which a VERNOT server refuses, then a signed tools/list, which it signs.
   */
  async function peerCheck(r: GatewayRoute, req: Request, id: unknown): Promise<Response | null> {
    if (checkedPeers.has(r.name)) return null;
    const ev = { route: r.name, direction: "out" as const, kind: "mcp" as const, peer: r.peer };
    const refuse = (reason: string, res: Response) => { audit({ ...ev, outcome: "error", reason }); return res; };
    const ask = async (m: JsonRpcMessage): Promise<JsonRpcMessage | undefined> => {
      const res = await doFetch(r, {
        method: "POST", body: JSON.stringify(m),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...pick(req.headers, MCP_HEADERS) },
      });
      return (await rpcMessages(res).catch((e) => { if (notTaken(e)) throw e; return []; })).find((x) => x?.id === m.id && x.method === undefined);
    };
    try {
      const probe = freshId("chk");
      const a = await ask({ jsonrpc: "2.0", id: probe, method: "tools/call", params: { name: "vernot.peer_check", arguments: {} } });
      if (!a) return refuse("no_reply", problem(502, "no_reply"));
      if (typeof (a.error?.data as { vernot?: unknown } | undefined)?.vernot === "string") { checkedPeers.add(r.name); return null; }
      let signed!: JsonRpcMessage;
      let list: JsonRpcMessage | undefined;
      const w = new VernotMcpTransport({ start: async () => {}, close: async () => {}, send: async (x) => { signed = x; } }, { ...common, peers: base, to: r.peer });
      const settled = new Promise<void>((done) => { w.onmessage = (x) => { list = x; done(); }; });
      w.onerror = () => {};
      await w.send({ jsonrpc: "2.0", id: freshId("chk"), method: "tools/list", params: {} });
      const b = await ask(signed);
      if (b) { (w as unknown as { inner: McpTransport }).inner.onmessage!(b); await settled; }
      if (list?.result) { checkedPeers.add(r.name); return null; }
    } catch (e) { const why = notTaken(e) ?? "peer_unreachable"; return refuse(why, problem(502, why, e)); }
    audit({ ...ev, outcome: "refused", reason: "peer_not_vernot" });
    return rpcRefusal(id, "peer_not_vernot", "Not sent, so the tool did not run. The address of this route does not answer as a VERNOT gateway or a server that signs with VERNOT.");
  }

  async function mcpOut(r: GatewayRoute, req: Request, text: string, rewrite?: (m: JsonRpcMessage) => JsonRpcMessage, meta: Record<string, string> = {}, sent: Sent = { outcome: "not_sent" }): Promise<Response> {
    let m: JsonRpcMessage;
    try { m = JSON.parse(text) as JsonRpcMessage; } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(m)) return problem(400, "batch_not_supported");
    // After every plugin, so a refused call still sends nothing at all.
    if (config.checkPeers && m?.method === "tools/call") {
      const stop = await peerCheck(r, req, m.id);
      if (stop) return stop;
    }
    let signed: JsonRpcMessage | null = null;
    const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async (x) => { signed = x; } };
    const w = new VernotMcpTransport(inner, { ...common, peers: base, to: r.peer, ...(Object.keys(meta).length ? { metadata: meta } : {}) });
    let settle!: (x: JsonRpcMessage) => void;
    const answer = new Promise<JsonRpcMessage>((res) => { settle = res; });
    w.onmessage = (x) => { if (m.id !== undefined && x.id === m.id) settle(x); };
    w.onerror = () => {};
    if (rewrite) m = rewrite(m);
    const ran = m.method === "tools/call";
    await w.send(m);
    const ev = { route: r.name, direction: "out" as const, kind: "mcp" as const, peer: r.peer };
    const refused = await stampOut(r.name, signed);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    let res: Response;
    sent.outcome = "unknown";
    try {
      res = await doFetch(r, {
        method: "POST", body: JSON.stringify(signed),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...pick(req.headers, MCP_HEADERS) },
      });
    } catch (e) { if (neverSent(e)) sent.outcome = "not_sent"; audit({ ...ev, outcome: "error", reason: notTaken(e) ?? "peer_unreachable" }); return ran ? unreachable(e) : problem(502, notTaken(e) ?? "peer_unreachable", e); }
    const passHeaders = pick(res.headers, MCP_HEADERS);
    if (m.id === undefined) { void res.body?.cancel().catch(() => {}); return new Response(null, { status: res.status === 200 ? 202 : res.status, headers: passHeaders }); }
    let msgs: JsonRpcMessage[];
    try { msgs = await rpcMessages(res); } catch (e) { const why = notTaken(e) ?? "bad_reply"; audit({ ...ev, outcome: "refused", reason: why }); return ran ? mayHaveRun(502, why) : problem(502, why); }
    const mine = msgs.find((x) => x?.id === m.id && x.method === undefined);
    if (!mine) {
      audit({ ...ev, outcome: "error", reason: "no_reply", status: res.status });
      // A 4xx is a refusal. A 5xx can come from a proxy, or from a stamp that failed, after the tool ran; only cameBefore's are known to come before it.
      const before = msgs.some((x) => cameBefore((x as { error?: unknown } | null)?.error));
      return ran && !before && (res.status < 400 || res.status >= 500) ? mayHaveRun(502, "no_reply") : problem(502, "no_reply");
    }
    inner.onmessage!(mine);
    const out = await answer;
    const reason = (out.error?.data as { vernot?: string } | undefined)?.vernot;
    // MCP protocol errors are not signed, so they settle nothing.
    if (out.result) sent.outcome = (out.result as { isError?: unknown }).isError === true ? "failed" : "done";
    audit({ ...ev, outcome: reason ? "refused" : "ok", ...(reason ? { reason } : {}) });
    // The far end answered with a result and only the answer was refused: say the tool may have run, so the agent does not just retry.
    if (reason && mine.result !== undefined && ran && out.error) {
      checkedPeers.delete(r.name);
      out.error = { ...out.error, message: `${out.error.message}. The tool may have run: only its answer was refused. Check before you retry.`, data: { vernot: reason, may_have_run: true } };
    }
    // The far end broke while it worked on the call, and its error settles nothing.
    else if (ran && res.status >= 500 && out.error && !cameBefore(mine.error)) out.error = { ...out.error, data: { ...plainObject(out.error.data), may_have_run: true } };
    return json(out, 200, { ...passHeaders, ...(await stampHeader(signed)) });
  }

  async function mcpIn(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    let m: JsonRpcMessage;
    try { m = JSON.parse(text) as JsonRpcMessage; } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(m)) return problem(400, "batch_not_supported");
    if (!m || typeof m !== "object" || !goodId(m.id)) return problem(400, "invalid_request");
    const ev = { route: r.name, direction: "in" as const, kind: "mcp" as const };
    // Only signed calls and reads, and the methods this route lets through, reach the server.
    if (!SIGNED_METHODS.has(m.method ?? "") && !unsignedOk(r, m.method)) {
      audit({ ...ev, outcome: "refused", reason: "method_not_allowed" });
      return m.id === undefined ? problem(403, "method_not_allowed") : rpcRefusal(m.id, "method_not_allowed");
    }
    let upHeaders: Record<string, string> = {};
    const forward = async (x: JsonRpcMessage): Promise<JsonRpcMessage | null> => {
      const up = await doFetch(r, {
        method: "POST", body: JSON.stringify(x),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...pick(req.headers, MCP_HEADERS) },
      });
      upHeaders = pick(up.headers, MCP_HEADERS);
      return (await rpcMessages(up)).find((y) => y.id === x.id && y.method === undefined) ?? null;
    };
    if (m.id === undefined) {
      // A call or read without an id would skip the signature check, so it never reaches the server.
      if (m.method === "tools/call" || m.method === "resources/read") { audit({ ...ev, outcome: "refused", reason: "signature_required" }); return problem(403, "signature_required"); }
      let note = m;
      if (plugins.length) {
        const a = await admitIn({ route: r, rpc: m, signer: undefined });
        if ("refuse" in a) { audit({ ...ev, outcome: "refused", reason: a.refuse }); return problem(403, a.refuse); }
        note = a.rpc ?? m;
      }
      try { await forward(note); } catch (e) { const why = notTaken(e) ?? "upstream_unreachable"; audit({ ...ev, outcome: "error", reason: why }); return problem(502, why, e); }
      return new Response(null, { status: 202, headers: upHeaders });
    }
    let settle!: (x: JsonRpcMessage) => void;
    let cut: string | undefined;
    const answer = new Promise<JsonRpcMessage>((res) => { settle = res; });
    const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async (x) => { if (x.id === m.id) settle(x); } };
    const w = new VernotMcpTransport(inner, { ...inCommon, peers: restrict(base, inAllow(r)) });
    w.onerror = () => {};
    w.onmessage = (verified) => {
      let reached = false;
      void (async () => {
        let plain = verified;
        if (plugins.length) {
          const a = await admitIn({ route: r, rpc: verified, signer: verified.id !== undefined ? w.signerOf(verified.id) : undefined });
          if ("refuse" in a) {
            audit({ ...ev, outcome: "refused", reason: a.refuse });
            await w.send({ jsonrpc: "2.0", id: verified.id, error: { code: -32050, message: `vernot: ${a.refuse}`, data: { vernot: a.refuse } } });
            return;
          }
          plain = a.rpc ?? verified;
        }
        let reply: JsonRpcMessage | null = null;
        // A signed call gets a signed answer; anything else passes as the server wrote it.
        const signs = w.signerOf(m.id!) !== undefined;
        let why = "gateway: upstream unreachable";
        reached = true;
        try { reply = await forward(plain); } catch (e) { reached = !neverSent(e); cut = notTaken(e) ?? undefined; if (cut) why = `gateway: ${(e as Error).message}`; }
        if (reply && signs && !isIJsonValue(reply.result ?? null)) { settle(answerUnsignable(m.id)); return; }
        await w.send(reply ?? { jsonrpc: "2.0", id: plain.id, error: { code: -32603, message: why, ...(reached ? { data: { may_have_run: true } } : {}) } });
      })().catch(() => settle({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "gateway: signing failed", ...(reached ? { data: { may_have_run: true } } : {}) } }));
    };
    inner.onmessage!(m);
    const out = await answer;
    const reason = (out.error?.data as { vernot?: string } | undefined)?.vernot;
    const why = reason ?? cut;
    const refused = await stampOut(r.name, out);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    audit({ ...ev, outcome: reason ? "refused" : out.error ? "error" : "ok", ...(why ? { reason: why } : {}) });
    return json(out, 200, { ...upHeaders, ...(await stampHeader(out)) });
  }

  // ─── A2A routes ─────────────────────────────────────────────────────────────

  /**
   * An A2A answer that fails on the way still ends in words. An event stream gets a last event that says so; any other
   * answer is read here, so its failure is the caller's to report.
   */
  async function endsInWords(res: Response, id: unknown, failed: (reason: string | null) => void): Promise<Response> {
    if (!res.body) return res;
    if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return new Response(await res.arrayBuffer(), { status: res.status, headers: res.headers });
    const reader = res.body.getReader();
    let left = false;
    return new Response(new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        try {
          const { value, done } = await reader.read();
          if (left) return;
          if (done) ctrl.close(); else ctrl.enqueue(value);
        } catch (e) {
          if (left) return;
          const bad = unsignable(e);
          failed(bad ? ANSWER_NOT_IJSON : notTaken(e));
          const message = `gateway: ${notTaken(e) ? (e as Error).message : "the answer was cut off"}`;
          const last = bad ? answerUnsignable(id) : { jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message, data: { may_have_run: true } } };
          ctrl.enqueue(te.encode(`\n\ndata: ${JSON.stringify(last)}\n\n`));
          ctrl.close();
        }
      },
      cancel: (why) => { left = true; return reader.cancel(why); },
    }, { highWaterMark: 0 }), { status: res.status, headers: res.headers });
  }

  /** A 5xx to a send can come after the agent acted, so the answer says so. A refusal known to come before it passes as it is. */
  async function a2aMayHaveRun(res: Response): Promise<Response> {
    let parsed: unknown = null;
    try { parsed = JSON.parse(await res.text()); } catch { /* a proxy's own page */ }
    const b: Record<string, unknown> = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    const err = b.error;
    if (cameBefore(err)) return json(b, res.status);
    if (err && typeof err === "object" && !Array.isArray(err)) {
      const e = err as { data?: unknown };
      return json({ ...b, error: { ...e, data: { ...plainObject(e.data), may_have_run: true } } }, res.status);
    }
    return mayHaveRun(502, "no_reply");
  }

  async function a2aOut(r: GatewayRoute, req: Request, text: string, meta: Record<string, string> = {}, sent: Sent = { outcome: "not_sent" }): Promise<Response> {
    // Whether the agent acted is not read from an A2A answer: once it may have gone out, nobody here knows.
    sent.outcome = "unknown";
    // One client per route, so its task map (taskId -> signed send) outlives each call.
    const send = a2aOutFetch.get(r.name)!;
    try {
      const got = await send(r.url, { method: "POST", headers: { "content-type": req.headers.get("content-type") ?? "application/json" }, body: text },
        Object.keys(meta).length ? { metadata: meta } : undefined);
      const res = await endsInWords(got, idOf(text), (why) => audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "error", reason: why ?? "peer_unreachable" }));
      audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "ok", status: res.status });
      return res.status >= 500 && SIGNED_METHODS.has(methodOf(text)) ? await a2aMayHaveRun(res) : res;
    } catch (e) {
      if (e instanceof StampRefused || neverSent(e)) sent.outcome = "not_sent";
      if (e instanceof StampRefused) { audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(e.rec); }
      audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "error", reason: notTaken(e) ?? "peer_unreachable" }); return unreachable(e);
    }
  }

  /** Inbound A2A calls a plugin refused, by the id a2aIn gives each call (never sent upstream). */
  const a2aRefused = new Set<string>();
  /** Inbound A2A calls that went on to the agent, by the same id. */
  const a2aReached = new Set<string>();
  /**
   * What an inbound A2A route sends on to the agent, after the wrapper has checked it. The
   * wrapper sets the signer header only on a verified send (and strips a caller's copy).
   */
  async function a2aUpstream(r: GatewayRoute, req: Request): Promise<Response> {
    let body = await req.text();
    const callId = req.headers.get(A2A_CALL_HEADER) ?? "";
    if (plugins.length) {
      let rpc: JsonRpcMessage | undefined;
      try { rpc = JSON.parse(body) as JsonRpcMessage; } catch { rpc = undefined; }
      const signer = req.headers.get(SIGNER_HEADERS.keyId) ?? undefined;
      const a = await admitIn({ route: r, rpc, signer });
      if ("refuse" in a) {
        a2aRefused.add(callId);
        audit({ route: r.name, direction: "in", kind: "a2a", outcome: "refused", reason: a.refuse, ...(signer ? { peer: signer } : {}) });
        return rpcRefusal(rpc?.id, a.refuse);
      }
      if (a.rpc && a.rpc !== rpc) body = JSON.stringify(a.rpc);
    }
    a2aReached.add(callId);
    return doFetch(r, { method: "POST", headers: { "content-type": "application/json" }, body });
  }

  async function a2aIn(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    // Only one JSON-RPC object goes to the agent: no batches, nothing that is not JSON.
    let body: unknown;
    try { body = JSON.parse(text); } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(body)) return problem(400, "batch_not_supported");
    if (!body || typeof body !== "object") return problem(400, "body_not_json");
    if (!goodId((body as { id?: unknown }).id)) return problem(400, "invalid_request");
    const method = (body as { method?: unknown }).method;
    // Only signed sends, and the methods this route lets through, reach the agent.
    if (!SIGNED_METHODS.has(typeof method === "string" ? method : "") && !unsignedOk(r, method)) {
      audit({ route: r.name, direction: "in", kind: "a2a", outcome: "refused", reason: "method_not_allowed" });
      return rpcRefusal((body as { id?: unknown }).id, "method_not_allowed");
    }
    const callId = crypto.randomUUID();
    let res: Response;
    try {
      res = await a2aInHandler.get(r.name)!(new Request(req.url, { method: "POST", headers: { "content-type": "application/json", [A2A_CALL_HEADER]: callId }, body: text }));
      res = await endsInWords(res, (body as { id?: unknown }).id, (why) => audit({ route: r.name, direction: "in", kind: "a2a", outcome: "error", reason: why ?? "upstream_unreachable" }));
    } catch (e) {
      const id = (body as { id?: unknown }).id;
      const bad = unsignable(e);
      audit({ route: r.name, direction: "in", kind: "a2a", outcome: "error", reason: bad ? ANSWER_NOT_IJSON : notTaken(e) ?? "upstream_unreachable" });
      return json(bad ? answerUnsignable(id) : { jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message: notTaken(e) ? `gateway: ${(e as Error).message}` : "gateway: upstream unreachable", ...(a2aReached.has(callId) && !neverSent(e) ? { data: { may_have_run: true } } : {}) } });
    } finally { a2aReached.delete(callId); }
    // A plugin refusal was logged where it happened.
    if (a2aRefused.delete(callId)) return res;
    audit({ route: r.name, direction: "in", kind: "a2a", outcome: "ok", status: res.status });
    return stampResponse(r.name, res);
  }

  // ─── Router ────────────────────────────────────────────────────────────────

  const handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "GET" && path === "/healthz") return json({ ok: true, key_id: config.identity.keyId, routes: config.routes.length });
    if (req.method === "GET" && path === "/.well-known/vernot-gateway") {
      return json({ key_id: config.identity.keyId, algorithm: config.identity.alg, public_key: b64url(config.identity.publicKey) });
    }
    const rm = /^\/v1\/receipts\/([0-9a-f]{64})$/.exec(path);
    if (req.method === "GET" && rm) {
      const denied = authFor(req, path);
      if (denied) return denied;
      if (!stamper) return problem(404, "stamping_off");
      const rec = await stamper.store.get(rm[1]);
      return rec ? json(rec) : problem(404, "no_receipt");
    }
    if (req.method !== "POST") {
      for (const p of plugins) { const res = await p.endpoint?.(req, path, null, v); if (res) return res; }
      return problem(405, "method_not_allowed");
    }
    const text = await readBody(req, max);
    if (text === null) return problem(413, "body_too_large");
    for (const p of plugins) { const res = await p.gate?.(req, path); if (res) return res; }
    for (const p of plugins) { const res = await p.endpoint?.(req, path, text, v); if (res) return res; }

    if (path === "/v1/sign" || path === "/v1/verify") {
      const denied = authFor(req, path);
      if (denied) return denied;
      let b: { message?: Partial<VernotJ>; to?: string; envelope?: unknown };
      try { b = parseIJson(text) as typeof b; } catch { return problem(400, "body_not_json"); }
      if (path === "/v1/sign") {
        const m = b.message ?? {};
        // The gateway sets id and time, signs only to a named recipient, and never signs what a route or the spec owns.
        const refuse = (code: string) => { audit({ route: "v1", direction: "local", kind: "sign", outcome: "refused", reason: code }); return problem(400, code); };
        if (m.id !== undefined || m.timestamp !== undefined) return refuse("id_and_time_set_by_gateway");
        if (typeof b.to !== "string" || !HEX64.test(b.to) || /^0+$/.test(b.to)) return refuse("recipient_required");
        const type = m.type ?? "agent_message";
        if (ROUTE_TYPES.has(type)) return refuse("type_not_allowed");
        if (m.metadata && typeof m.metadata === "object" && Object.keys(m.metadata).some((k) => k.startsWith("vernot."))) return refuse("reserved_metadata");
        const msg: VernotJ = {
          id: freshId("msg"), type, content: m.content ?? "", confidence: m.confidence ?? null,
          metadata: m.metadata ?? {}, timestamp: nowIso(), signature: "",
        };
        try {
          const env = await v.sign(msg, b.to);
          const refused = await stampOut("v1", env);
          if (refused) return stampRefusal(refused);
          audit({ route: "v1", direction: "local", kind: "sign", outcome: "ok", peer: b.to, message_id: msg.id });
          return json({ envelope: env }, 200, await stampHeader(env));
        } catch (e) { return problem(400, (e as Error).message.split(":")[0]); }
      }
      const r = await v.verify(b.envelope, { anySender: true });
      audit({ route: "v1", direction: "local", kind: "verify", outcome: r.verified ? "ok" : "refused", reason: r.rejectReason ?? undefined, peer: r.keyId || undefined, message_id: r.msg.id || undefined });
      return json(r.verified ? { verified: true, signer: { key_id: r.keyId, agent_id: r.agentId, owner: r.owner }, message: r.msg } : { verified: false, reason: r.rejectReason });
    }

    const m = /^\/(out|in)\/([^/]+)$/.exec(path);
    const r = m ? routes.get(`${m[1]}/${m[2]}`) : undefined;
    if (!r) return problem(404, "no_such_route");
    let res = await routeCall(r, req, path, text);
    if (plugins.some((p) => p.response)) {
      const rpc = r.kind === "json" ? undefined : rpcOf(text);
      for (const p of plugins) if (p.response) {
        const x = await p.response(res, r, rpc && { rpc, req });
        if (x instanceof Response) { res = x; continue; }
        const call = x.refusal && config.refusalReceipts ? outboundCall(r, req, text) : null;
        res = call ? await refusalWithReceipt(r, call, x.response, x.refusal!) : x.response;
      }
    }
    return res;
  };

  /**
   * Signs a refusal receipt (type `error`, content "vernot-refusal") to the route's peer (this gateway's own key on a local route), stamps it, and
   * puts the envelope in the refusal answer: `refusal_receipt` in a JSON body, `error.data.refusal_receipt`
   * in a JSON-RPC error. A failed signature or stamp never changes the refusal: the call is still refused.
   */
  async function refusalWithReceipt(r: GatewayRoute, call: GatewayOutboundCall, res: Response, f: GatewayRefusal): Promise<Response> {
    try {
      const meta: Record<string, string> = {
        "vernot.refusal": f.action, "vernot.refused_by": f.by, "vernot.reason": f.reason.slice(0, 128),
        "vernot.payload_sha256": f.payload_sha256, "vernot.route": r.name,
        ...(call.tool !== undefined && call.tool.length > 0 && call.tool.length <= 128 ? { "vernot.tool": call.tool } : {}),
        ...(f.session ? { "vernot.session": f.session } : {}),
        ...(f.rule ? { "vernot.rule": f.rule } : {}),
        ...(f.effect ? { "vernot.effect": f.effect } : {}),
        ...(f.approval_id ? { "vernot.approval": f.approval_id } : {}),
      };
      const msg: VernotJ = { id: freshId("ref"), type: "error", content: "vernot-refusal", confidence: null, metadata: meta, timestamp: nowIso(), signature: "" };
      // A local route has no peer; its receipt is addressed to this gateway's own key.
      const envelope = await v.sign(msg, r.peer ?? myKey);
      const failed = await stampOut(r.name, envelope);
      audit({ route: r.name, direction: "out", kind: r.kind, peer: r.peer, outcome: "refused", reason: failed ? `refusal_receipt_unstamped:${failed.reason ?? failed.status}` : `refusal_receipt:${f.by}:${f.action}`, message_id: msg.id });
      const text = await res.clone().text();
      let body: unknown;
      try { body = parseIJson(text); } catch { return res; }
      if (!body || typeof body !== "object" || Array.isArray(body)) return res;
      const b = body as Record<string, unknown>;
      const err = b.error && typeof b.error === "object" && !Array.isArray(b.error) ? b.error as Record<string, unknown> : null;
      const out = call.route.kind === "json" || !err
        ? { ...b, refusal_receipt: envelope }
        : { ...b, error: { ...err, data: { ...((err.data as object | undefined) ?? {}), refusal_receipt: envelope } } };
      const headers = new Headers(res.headers);
      if (!failed) for (const [k, val] of Object.entries(await stampHeader(envelope))) headers.set(k, val);
      return new Response(JSON.stringify(out), { status: res.status, headers });
    } catch {
      audit({ route: r.name, direction: "out", kind: r.kind, peer: r.peer, outcome: "error", reason: "refusal_receipt_failed" });
      return res;
    }
  }

  async function routeCall(r: GatewayRoute, req: Request, path: string, text: string): Promise<Response> {
    if (r.direction === "out") {
      const denied = authFor(req, path);
      if (denied) return denied;
      let meta: Record<string, string> = {};
      const rewrites: ((m: JsonRpcMessage) => JsonRpcMessage)[] = [];
      const call = plugins.length || r.kind !== "json" ? outboundCall(r, req, text) : null;
      // It cannot be signed as written, so say why before any check counts it. JSON routes refuse it when they parse the body.
      if (call && r.kind !== "json" && SIGNED_METHODS.has(call.method ?? "") && !isIJsonValue(signedPart(r, call, plugins.length > 0))) {
        audit({ route: r.name, direction: "out", kind: r.kind, peer: r.peer, outcome: "refused", reason: "not_ijson" });
        return rpcRefusal(call.rpcId, "not_ijson", "Nothing was sent. Send whole numbers above 9007199254740991 as text, and check the text for broken characters.");
      }
      // The far end refuses a tool call without an id, so it is refused here, before any check counts it.
      if (call && r.kind === "mcp" && call.method === "tools/call" && call.rpcId === undefined) {
        audit({ route: r.name, direction: "out", kind: r.kind, peer: r.peer, outcome: "refused", reason: "id_required" });
        return problem(400, "id_required");
      }
      // With plugins, a body they cannot read (a batch, a bare value) is refused, never sent unchecked.
      if (plugins.length && !call) return problem(400, "body_not_readable");
      const sent: Sent = { outcome: "not_sent" };
      const seen: GatewayPlugin[] = [];
      try {
        if (call) {
          for (const p of plugins) {
            if (p.settled) seen.push(p);
            const out = await p.outbound?.(call);
            if (out?.response) return out.refusal && config.refusalReceipts ? await refusalWithReceipt(r, call, out.response, out.refusal) : out.response;
            if (out?.metadata) meta = { ...meta, ...out.metadata };
            if (out?.rewrite) rewrites.push(out.rewrite);
          }
        }
        if (r.local) return problem(501, "route_not_served");
        if (r.kind === "json") return await jsonOut(r, req, text, meta, sent);
        if (r.kind === "mcp") return await mcpOut(r, req, text, rewrites.length ? (m) => rewrites.reduce((x, f) => f(x), m) : undefined, meta, sent);
        return await a2aOut(r, req, text, meta, sent);
      } finally {
        // Before the answer goes back, so an agent that retries on it finds the outcome settled.
        for (const p of seen) {
          try { await p.settled!(call!, sent.outcome); } catch { audit({ route: r.name, direction: "out", kind: r.kind, outcome: "error", reason: `${p.name}_settle_failed` }); }
        }
      }
    }
    if (r.kind === "json") return jsonIn(r, text);
    if (r.kind === "mcp") return mcpIn(r, req, text);
    return a2aIn(r, req, text);
  }
  const stamping = config.stamp && stamper
    ? { mode: config.stamp.mode ?? "best_effort", blind: config.stamp.blind !== false, queue: stamper.queue.volatile === false ? "file" as const : "memory" as const }
    : null;
  const openPaths = [...new Set(plugins.flatMap((p) => p.openPaths ?? []))];
  const tokens = { local: Boolean(config.localToken), sign: Boolean(config.signToken) };
  return Object.assign(handler, {
    drain: async () => { await stamper?.drain(); }, stamping, tokens, authorize: authFor, openPaths,
    replayState: config.replayGuard && !config.replayInMemory ? "shared" as const : "memory" as const,
    retryQueued: async (force?: boolean) => (stamper ? stamper.retryQueued(force) : 0),
    startRetries: (intervalMs?: number) => { if (stamper?.mode === "best_effort") stamper.start(intervalMs); },
    stopRetries: () => { stamper?.stop(); },
  });
}
