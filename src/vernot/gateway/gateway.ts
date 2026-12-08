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
 * /out and /v1 need the local bearer token. /in is gated by signatures alone.
 * Every decision is written to the audit hook as one event: ids, keys and hashes, never content.
 */
import type { VernotJ } from "../core";
import { vernot, freshId, type VernotIdentity, type Vernot, type WireFormat } from "../sdk";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import { jcs, signedContent, contentSigns, b64url } from "../mcpEnvelope";
import { parseIJson } from "../ijson";
import { bytesToHex } from "../codebook";
import { VernotMcpTransport, type JsonRpcMessage, type McpTransport } from "../wrap/mcp";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";
import { GatewayStamper, ownEnvelopes, stampable, type StampConfig, type StampRecord } from "./stamp";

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
}

export interface AuditEvent {
  at: string;
  route: string;
  direction: "out" | "in" | "local";
  kind: RouteKind | "sign" | "verify" | "stamp";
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
  /** Bearer token for /out and /v1. Unset = those endpoints answer 503 (fail closed). */
  localToken?: string;
  /** "binary" (NQ2, default) or "json" (SJ1). */
  format?: WireFormat;
  /** Share one across replicas (spec 11.2). Default: in memory. */
  replayGuard?: ReplayGuard;
  audit?: (e: AuditEvent) => void;
  fetch?: typeof fetch;
  /** Stamp what this gateway signs. Needs format "binary". */
  stamp?: StampConfig;
  /** Largest request body read. Default 1 MiB. */
  maxBodyBytes?: number;
  now?: () => number;
}

/** Methods the wrappers sign. They always need a signature; a route cannot open them. */
const SIGNED_METHODS = new Set(["tools/call", "resources/read", "message/send", "SendMessage", "message/stream", "SendStreamingMessage"]);
/** What an inbound MCP route lets through unsigned unless the route says more: the handshake and the tool list (signed when asked signed). */
const MCP_UNSIGNED_DEFAULT = ["initialize", "ping", "notifications/initialized", "tools/list"];
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const te = new TextEncoder();

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const problem = (status: number, code: string) => json({ error: code }, status);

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
    let u: URL;
    try { u = new URL(r.url); } catch { throw new Error(`gateway: route ${key}: bad url`); }
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`gateway: route ${key}: url must be http(s)`);
    if (r.direction === "out" && !HEX64.test(r.peer ?? "")) throw new Error(`gateway: route ${key}: out routes need peer (a key_id)`);
    if (r.direction === "in" && r.allow && !r.allow.every((k) => HEX64.test(k))) throw new Error(`gateway: route ${key}: allow must list key_ids`);
    if (r.allowUnsigned !== undefined && (r.direction !== "in" || r.kind === "json" || !Array.isArray(r.allowUnsigned) || !r.allowUnsigned.every((m) => typeof m === "string" && m.length > 0 && !SIGNED_METHODS.has(m)))) {
      throw new Error(`gateway: route ${key}: allowUnsigned lists method names on an inbound mcp or a2a route, and never a signed method`);
    }
  }
  if (c.stamp && c.format === "json") throw new Error("gateway: stamping needs format \"binary\" (the stamp service takes binary wires)");
}

/** Thrown inside a wrapped fetch when required-mode stamping fails, so nothing is sent. */
class StampRefused extends Error {
  constructor(readonly rec: StampRecord) { super(`stamp_failed:${rec.reason ?? rec.status}`); }
}

export type GatewayHandler = ((req: Request) => Promise<Response>) & {
  /** Waits for stamps still in flight (tests, graceful shutdown). */
  drain(): Promise<void>;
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

/** MCP headers a gateway passes through in both directions. */
const MCP_HEADERS = ["mcp-session-id", "mcp-protocol-version"];
const pick = (h: Headers, names: string[]) => Object.fromEntries(names.flatMap((n) => (h.get(n) ? [[n, h.get(n)!]] : [])));

export function createGateway(config: GatewayConfig): GatewayHandler {
  checkGatewayConfig(config);
  const doFetch = config.fetch ?? fetch;
  const stamper = config.stamp ? new GatewayStamper(config.stamp, doFetch, () => new Date((config.now ?? Date.now)()).toISOString(), config.identity.publicKey) : null;
  const myKey = config.identity.keyId;
  const max = config.maxBodyBytes ?? 1 << 20;
  const base: KeyResolver = Array.isArray(config.peers) ? new StaticKeyResolver(config.peers) : config.peers;
  // The default guard keeps its seen-set in memory, so it refuses messages signed before it was made:
  // after a restart, a message accepted before it would otherwise pass again inside the window.
  const replayGuard = config.replayGuard ?? new ReplayGuard({ now: config.now, notBeforeMs: (config.now ?? Date.now)() });
  const common = { identity: config.identity, format: config.format, replayGuard, now: config.now };
  const nowIso = () => new Date((config.now ?? Date.now)()).toISOString();
  const audit = (e: Omit<AuditEvent, "at">) => { try { config.audit?.({ at: nowIso(), ...e }); } catch { /* never let logging break traffic */ } };
  const routes = new Map(config.routes.map((r) => [`${r.direction}/${r.name}`, r]));
  const v: Vernot = vernot({ ...common, peers: base });
  const inbound = new Map(config.routes.filter((r) => r.direction === "in").map((r) => [r.name, vernot({ ...common, peers: restrict(base, r.allow) })]));
  const a2aOutFetch = new Map(config.routes.filter((r) => r.direction === "out" && r.kind === "a2a")
    .map((r) => [r.name, vernotFetch({ ...common, peers: base, to: r.peer! }, stampingFetch(r.name))]));
  const a2aInHandler = new Map(config.routes.filter((r) => r.direction === "in" && r.kind === "a2a")
    .map((r) => [r.name, withVernotA2A(async (req) => doFetch(r.url, { method: "POST", headers: { "content-type": "application/json" }, body: await req.text() }),
      { ...common, peers: restrict(base, r.allow) })]));

  /** Stamps the envelopes this gateway signed inside `value`. Returns a refusal in required mode. */
  const routeBlind = (route: string): boolean | undefined => config.routes.find((r) => r.name === route)?.blind;
  async function stampOut(route: string, value: unknown): Promise<StampRecord | null> {
    if (!stamper) return null;
    const failed = await stamper.stampAll(value, myKey, routeBlind(route));
    if (failed) audit({ route, direction: "local", kind: "stamp", outcome: "refused", reason: failed.reason ?? failed.status, body_sha256: failed.message_sha256 });
    return failed;
  }
  const stampHeader = (value: unknown): Record<string, string> => {
    if (!stamper) return {};
    const n = ownEnvelopes(value, myKey).filter(stampable).length;
    return n ? { "vernot-stamp": stamper.mode === "required" ? "stamped" : "pending" } : {};
  };
  /** True when an inbound route lets this method through without a signature. */
  const unsignedOk = (r: GatewayRoute, method: unknown): boolean =>
    typeof method === "string" && ((r.kind === "mcp" && MCP_UNSIGNED_DEFAULT.includes(method)) || (r.allowUnsigned ?? []).includes(method));
  const rpcRefusal = (id: unknown, reason: string) =>
    json({ jsonrpc: "2.0", id: id ?? null, error: { code: -32050, message: `vernot: ${reason}`, data: { vernot: reason } } });
  const stampRefusal = (rec: StampRecord) => json({ error: "stamp_failed", reason: rec.reason ?? rec.status }, 502);

  /** A fetch that stamps our envelopes in a JSON request body before sending it. */
  function stampingFetch(route: string): typeof fetch {
    return async (input, init) => {
      if (stamper && typeof init?.body === "string") {
        let parsed: unknown;
        try { parsed = JSON.parse(init.body); } catch { parsed = null; }
        const failed = await stampOut(route, parsed);
        if (failed) throw new StampRefused(failed);
      }
      return doFetch(input, init);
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
    for (const v of values(text)) {
      const failed = await stampOut(route, v);
      if (failed) return stampRefusal(failed);
    }
    return new Response(text, { status: res.status, headers: res.headers });
  }

  const localAuth = (req: Request): Response | null => {
    if (!config.localToken) return problem(503, "local_token_not_set");
    const h = req.headers.get("authorization") ?? "";
    return h.startsWith("Bearer ") && sameToken(h.slice(7), config.localToken) ? null : problem(401, "unauthorized");
  };

  // ─── JSON routes ──────────────────────────────────────────────────────────
  // Wire between gateways: { "vernot": <envelope>, "body": <JSON> }. The envelope signs the
  // JCS form of body (or its digest when over 64 KiB) plus the route name.

  async function jsonOut(r: GatewayRoute, text: string): Promise<Response> {
    let body: unknown;
    try { body = parseIJson(text); } catch { return problem(400, "body_not_json"); }
    const canon = jcs(body);
    const id = freshId("req");
    const msg: VernotJ = { id, type: "task_request", content: await signedContent(canon), confidence: null, metadata: { vernot_route: r.name }, timestamp: nowIso(), signature: "" };
    const ev = { route: r.name, direction: "out" as const, kind: "json" as const, peer: r.peer, message_id: id, body_sha256: await sha256Hex(canon) };
    const envelope = await v.sign(msg, r.peer!);
    const refused = await stampOut(r.name, envelope);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    let res: Response;
    try {
      res = await doFetch(r.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vernot: envelope, body }) });
    } catch { audit({ ...ev, outcome: "error", reason: "peer_unreachable" }); return problem(502, "peer_unreachable"); }
    let wire: { vernot?: unknown; body?: unknown };
    try { wire = parseIJson(await res.text()) as typeof wire; } catch { audit({ ...ev, outcome: "refused", reason: "bad_reply", status: res.status }); return problem(502, "bad_reply"); }
    if (wire?.vernot === undefined) { audit({ ...ev, outcome: "refused", reason: "signature_required", status: res.status }); return problem(502, "reply_not_signed"); }
    const vr = await v.verify(wire.vernot);
    const reason = !vr.verified ? vr.rejectReason ?? "bad_signature"
      : vr.keyId !== r.peer ? "wrong_signer"
        : vr.msg.type !== "task_result" || vr.msg.metadata.in_reply_to !== id || vr.msg.metadata.vernot_route !== r.name ? "binding_mismatch"
          : !(await contentSigns(vr.msg.content, jcs(wire.body ?? null))) ? "binding_mismatch" : null;
    if (reason) { audit({ ...ev, outcome: "refused", reason }); return problem(502, `reply_refused:${reason}`); }
    const status = vr.msg.metadata.vernot_status;
    const code = typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599 ? status : 200;
    audit({ ...ev, outcome: "ok", status: code });
    return json(wire.body, code, stampHeader(envelope));
  }

  async function jsonIn(r: GatewayRoute, text: string): Promise<Response> {
    const vin = inbound.get(r.name)!;
    let wire: { vernot?: unknown; body?: unknown };
    try { wire = parseIJson(text) as typeof wire; } catch { return problem(400, "body_not_json"); }
    const ev = { route: r.name, direction: "in" as const, kind: "json" as const };
    if (wire?.vernot === undefined) { audit({ ...ev, outcome: "refused", reason: "signature_required" }); return problem(401, "signature_required"); }
    const vr = await vin.verify(wire.vernot);
    if (!vr.verified) { audit({ ...ev, outcome: "refused", reason: vr.rejectReason ?? "bad_signature" }); return problem(403, vr.rejectReason ?? "bad_signature"); }
    const canon = jcs(wire.body ?? null);
    const ev2 = { ...ev, peer: vr.keyId, message_id: vr.msg.id, body_sha256: await sha256Hex(canon) };
    if (vr.msg.type !== "task_request" || vr.msg.metadata.vernot_route !== r.name || !(await contentSigns(vr.msg.content, canon))) {
      audit({ ...ev2, outcome: "refused", reason: "binding_mismatch" });
      return problem(403, "binding_mismatch");
    }
    let up: Response;
    try { up = await doFetch(r.url, { method: "POST", headers: { "content-type": "application/json" }, body: canon }); } catch {
      audit({ ...ev2, outcome: "error", reason: "upstream_unreachable" });
      return problem(502, "upstream_unreachable");
    }
    let out: unknown;
    try { out = parseIJson(await up.text()); } catch { audit({ ...ev2, outcome: "error", reason: "upstream_not_json", status: up.status }); return problem(502, "upstream_not_json"); }
    const reply: VernotJ = {
      id: freshId("res"), type: "task_result", content: await signedContent(jcs(out)), confidence: null,
      metadata: { in_reply_to: vr.msg.id, vernot_route: r.name, vernot_status: up.status }, timestamp: nowIso(), signature: "",
    };
    const replyEnv = await vin.sign(reply, vr.keyId);
    const refused = await stampOut(r.name, replyEnv);
    if (refused) { audit({ ...ev2, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    audit({ ...ev2, outcome: "ok", status: up.status });
    return json({ vernot: replyEnv, body: out });
  }

  // ─── MCP routes (Streamable HTTP, request/response) ─────────────────────────
  // tools/call and its result are signed by the stock MCP wrapper; other methods pass through.

  async function mcpOut(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    let m: JsonRpcMessage;
    try { m = JSON.parse(text) as JsonRpcMessage; } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(m)) return problem(400, "batch_not_supported");
    let signed: JsonRpcMessage | null = null;
    const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async (x) => { signed = x; } };
    const w = new VernotMcpTransport(inner, { ...common, peers: base, to: r.peer });
    let settle!: (x: JsonRpcMessage) => void;
    const answer = new Promise<JsonRpcMessage>((res) => { settle = res; });
    w.onmessage = (x) => { if (m.id !== undefined && x.id === m.id) settle(x); };
    w.onerror = () => {};
    await w.send(m);
    const ev = { route: r.name, direction: "out" as const, kind: "mcp" as const, peer: r.peer };
    const refused = await stampOut(r.name, signed);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    let res: Response;
    try {
      res = await doFetch(r.url, {
        method: "POST", body: JSON.stringify(signed),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...pick(req.headers, MCP_HEADERS) },
      });
    } catch { audit({ ...ev, outcome: "error", reason: "peer_unreachable" }); return problem(502, "peer_unreachable"); }
    const passHeaders = pick(res.headers, MCP_HEADERS);
    if (m.id === undefined) return new Response(null, { status: res.status === 200 ? 202 : res.status, headers: passHeaders });
    let msgs: JsonRpcMessage[];
    try { msgs = await rpcMessages(res); } catch { audit({ ...ev, outcome: "refused", reason: "bad_reply" }); return problem(502, "bad_reply"); }
    const mine = msgs.find((x) => x.id === m.id && x.method === undefined);
    if (!mine) { audit({ ...ev, outcome: "error", reason: "no_reply", status: res.status }); return problem(502, "no_reply"); }
    inner.onmessage!(mine);
    const out = await answer;
    const reason = (out.error?.data as { vernot?: string } | undefined)?.vernot;
    audit({ ...ev, outcome: reason ? "refused" : "ok", ...(reason ? { reason } : {}) });
    return json(out, 200, { ...passHeaders, ...stampHeader(signed) });
  }

  async function mcpIn(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    let m: JsonRpcMessage;
    try { m = JSON.parse(text) as JsonRpcMessage; } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(m)) return problem(400, "batch_not_supported");
    const ev = { route: r.name, direction: "in" as const, kind: "mcp" as const };
    // Only signed calls and reads, and the methods this route lets through, reach the server.
    if (!SIGNED_METHODS.has(m.method ?? "") && !unsignedOk(r, m.method)) {
      audit({ ...ev, outcome: "refused", reason: "method_not_allowed" });
      return m.id === undefined ? problem(403, "method_not_allowed") : rpcRefusal(m.id, "method_not_allowed");
    }
    let upHeaders: Record<string, string> = {};
    const forward = async (x: JsonRpcMessage): Promise<JsonRpcMessage | null> => {
      const up = await doFetch(r.url, {
        method: "POST", body: JSON.stringify(x),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...pick(req.headers, MCP_HEADERS) },
      });
      upHeaders = pick(up.headers, MCP_HEADERS);
      return (await rpcMessages(up)).find((y) => y.id === x.id && y.method === undefined) ?? null;
    };
    if (m.id === undefined) {
      // A call or read without an id would skip the signature check, so it never reaches the server.
      if (m.method === "tools/call" || m.method === "resources/read") { audit({ ...ev, outcome: "refused", reason: "signature_required" }); return problem(403, "signature_required"); }
      try { await forward(m); } catch { return problem(502, "upstream_unreachable"); }
      return new Response(null, { status: 202, headers: upHeaders });
    }
    let settle!: (x: JsonRpcMessage) => void;
    const answer = new Promise<JsonRpcMessage>((res) => { settle = res; });
    const inner: McpTransport = { start: async () => {}, close: async () => {}, send: async (x) => { if (x.id === m.id) settle(x); } };
    const w = new VernotMcpTransport(inner, { ...common, peers: restrict(base, r.allow) });
    w.onerror = () => {};
    w.onmessage = (plain) => {
      void (async () => {
        let reply: JsonRpcMessage | null = null;
        try { reply = await forward(plain); } catch { reply = null; }
        await w.send(reply ?? { jsonrpc: "2.0", id: plain.id, error: { code: -32603, message: "gateway: upstream unreachable" } });
      })().catch(() => settle({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "gateway: signing failed" } }));
    };
    inner.onmessage!(m);
    const out = await answer;
    const reason = (out.error?.data as { vernot?: string } | undefined)?.vernot;
    const refused = await stampOut(r.name, out);
    if (refused) { audit({ ...ev, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(refused); }
    audit({ ...ev, outcome: reason ? "refused" : out.error ? "error" : "ok", ...(reason ? { reason } : {}) });
    return json(out, 200, upHeaders);
  }

  // ─── A2A routes ─────────────────────────────────────────────────────────────

  async function a2aOut(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    try {
      const res = await a2aOutFetch.get(r.name)!(r.url, { method: "POST", headers: { "content-type": req.headers.get("content-type") ?? "application/json" }, body: text });
      audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "ok", status: res.status });
      return res;
    } catch (e) {
      if (e instanceof StampRefused) { audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "refused", reason: "stamp_failed" }); return stampRefusal(e.rec); }
      audit({ route: r.name, direction: "out", kind: "a2a", peer: r.peer, outcome: "error", reason: "peer_unreachable" }); return problem(502, "peer_unreachable");
    }
  }

  async function a2aIn(r: GatewayRoute, req: Request, text: string): Promise<Response> {
    // Only one JSON-RPC object goes to the agent: no batches, nothing that is not JSON.
    let body: unknown;
    try { body = JSON.parse(text); } catch { return problem(400, "body_not_json"); }
    if (Array.isArray(body)) return problem(400, "batch_not_supported");
    if (!body || typeof body !== "object") return problem(400, "body_not_json");
    const method = (body as { method?: unknown }).method;
    // Only signed sends, and the methods this route lets through, reach the agent.
    if (!SIGNED_METHODS.has(typeof method === "string" ? method : "") && !unsignedOk(r, method)) {
      audit({ route: r.name, direction: "in", kind: "a2a", outcome: "refused", reason: "method_not_allowed" });
      return rpcRefusal((body as { id?: unknown }).id, "method_not_allowed");
    }
    const res = await a2aInHandler.get(r.name)!(new Request(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: text }));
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
      const denied = localAuth(req);
      if (denied) return denied;
      if (!stamper) return problem(404, "stamping_off");
      const rec = await stamper.store.get(rm[1]);
      return rec ? json(rec) : problem(404, "no_receipt");
    }
    if (req.method !== "POST") return problem(405, "method_not_allowed");
    const text = await readBody(req, max);
    if (text === null) return problem(413, "body_too_large");

    if (path === "/v1/sign" || path === "/v1/verify") {
      const denied = localAuth(req);
      if (denied) return denied;
      let b: { message?: Partial<VernotJ>; to?: string; envelope?: unknown };
      try { b = parseIJson(text) as typeof b; } catch { return problem(400, "body_not_json"); }
      if (path === "/v1/sign") {
        const m = b.message ?? {};
        const msg: VernotJ = {
          id: m.id || freshId("msg"), type: m.type ?? "agent_message", content: m.content ?? "", confidence: m.confidence ?? null,
          metadata: m.metadata ?? {}, timestamp: m.timestamp || nowIso(), signature: "",
        };
        try {
          const env = await v.sign(msg, b.to ?? "");
          const refused = await stampOut("v1", env);
          if (refused) return stampRefusal(refused);
          audit({ route: "v1", direction: "local", kind: "sign", outcome: "ok", peer: b.to, message_id: msg.id });
          return json({ envelope: env }, 200, stampHeader(env));
        } catch (e) { return problem(400, (e as Error).message.split(":")[0]); }
      }
      const r = await v.verify(b.envelope);
      audit({ route: "v1", direction: "local", kind: "verify", outcome: r.verified ? "ok" : "refused", reason: r.rejectReason ?? undefined, peer: r.keyId || undefined, message_id: r.msg.id || undefined });
      return json(r.verified ? { verified: true, signer: { key_id: r.keyId, agent_id: r.agentId, owner: r.owner }, message: r.msg } : { verified: false, reason: r.rejectReason });
    }

    const m = /^\/(out|in)\/([^/]+)$/.exec(path);
    const r = m ? routes.get(`${m[1]}/${m[2]}`) : undefined;
    if (!r) return problem(404, "no_such_route");
    if (r.direction === "out") {
      const denied = localAuth(req);
      if (denied) return denied;
      if (r.kind === "json") return jsonOut(r, text);
      if (r.kind === "mcp") return mcpOut(r, req, text);
      return a2aOut(r, req, text);
    }
    if (r.kind === "json") return jsonIn(r, text);
    if (r.kind === "mcp") return mcpIn(r, req, text);
    return a2aIn(r, req, text);
  };
  return Object.assign(handler, { drain: async () => { await stamper?.drain(); } });
}
