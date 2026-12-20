/**
 * The hosted VERNOT MCP server at /mcp (Streamable HTTP, JSON responses, no sessions), for directory
 * connectors in Claude and ChatGPT. A client signs in with OAuth (src/vernot/oauth/server.ts) or sends an
 * API key; every tool then runs the matching /api/vernot route in process with that same credential, so
 * limits, scopes and the audit log apply exactly as for any other caller.
 *
 * Every tool only reads. Signing stays on the person's own machine (the local @vernotprotocol/mcp server),
 * because the hosted server never holds an agent's private key.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SERVER_INFO = { name: "vernot-cloud", title: "VERNOT Cloud", version: "0.4.0" };
/** Stateless MCP: version and client info ride in _meta on every request; no initialize. */
export const MODERN_VERSION = "2026-07-28";
const ALL_VERSIONS = [MODERN_VERSION, ...PROTOCOL_VERSIONS];
const INSTRUCTIONS = "VERNOT Cloud: check signed agent messages, look up agent keys and registry entries, and read this account's usage, receipt links and audit log. All tools only read.";
const MAX_BODY = 64 * 1024;
const MAX_TEXT = 24_000;

type Json = Record<string, unknown>;
export interface ToolCall { method: "GET" | "POST"; path: string; body?: unknown }

/** The only routes an OAuth access token (vn_oat_) may call: those the read only tools below use. */
export function oauthTokenMayCall(method: string, path: string): boolean {
  if (method === "POST") return path === "/api/vernot/verify";
  if (method !== "GET") return false;
  return path === "/api/vernot/registry" || path === "/api/vernot/account/usage" || path === "/api/vernot/receipt-links" || path === "/api/vernot/account/audit"
    || /^\/api\/vernot\/public-keys\/[0-9a-f]{64}$/.test(path) || /^\/api\/vernot\/registry\/[a-z0-9-]{1,80}$/.test(path);
}
export interface HostedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  /** Builds the API call from checked arguments, or returns a message saying what is wrong. */
  build(args: Json): ToolCall | string;
  /** Trims a large answer to what fits in a chat. */
  shape?(body: unknown): unknown;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const TOOLS: HostedTool[] = [
  {
    name: "vernot_verify_message",
    title: "Verify a VERNOT signed message",
    description: "Checks a VERNOT signed message against the VERNOT key registry: is the signature valid, which agent key signed it, and is that key still active. Takes the message's wire bytes as base64url. It does not check freshness or replay, so a verified result never authorizes an action by itself.",
    inputSchema: { type: "object", properties: { wire: { type: "string", description: "The signed message's wire bytes, base64url encoded (the \"wire\" field of a VERNOT envelope)." } }, required: ["wire"], additionalProperties: false },
    build(a) {
      const wire = str(a.wire);
      if (!wire || wire.length > 400_000 || !/^[A-Za-z0-9_\-+/=]+$/.test(wire)) return "wire must be base64url text";
      return { method: "POST", path: "/api/vernot/verify", body: { wire } };
    },
  },
  {
    name: "vernot_lookup_agent_key",
    title: "Look up an agent signing key",
    description: "Reads the public record of one agent signing key from the VERNOT registry by its key id (64 hex characters): algorithm, agent id, status and validity dates.",
    inputSchema: { type: "object", properties: { key_id: { type: "string", description: "The key id, 64 lowercase hex characters." } }, required: ["key_id"], additionalProperties: false },
    build(a) {
      const id = str(a.key_id).toLowerCase();
      return HEX64.test(id) ? { method: "GET", path: `/api/vernot/public-keys/${id}` } : "key_id must be 64 hex characters";
    },
  },
  {
    name: "vernot_search_registry",
    title: "Search the VERNOT registry",
    description: "Searches the public VERNOT registry of organizations and their agents by name, website or summary. Returns up to 25 matches with whether each has a live verified badge.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Words to search for, up to 80 characters." }, verified_only: { type: "boolean", description: "Only organizations with a live verified badge." } }, required: ["query"], additionalProperties: false },
    build(a) {
      const q = str(a.query).slice(0, 80);
      if (!q) return "query is required";
      return { method: "GET", path: `/api/vernot/registry?q=${encodeURIComponent(q)}${a.verified_only === true ? "&kind=verified" : ""}` };
    },
    shape(b) {
      const o = (b ?? {}) as Json;
      return { total: o.total, organizations: Array.isArray(o.organizations) ? o.organizations.slice(0, 25) : [], unclaimed_total: o.unclaimed_total };
    },
  },
  {
    name: "vernot_registry_entry",
    title: "Read a registry entry",
    description: "Reads one organization's public entry in the VERNOT registry by its registry address (slug): name, website, listed agents and badge state.",
    inputSchema: { type: "object", properties: { slug: { type: "string", description: "The registry address, such as northwind-agents." } }, required: ["slug"], additionalProperties: false },
    build(a) {
      const s = str(a.slug).toLowerCase();
      return SLUG.test(s) ? { method: "GET", path: `/api/vernot/registry/${s}` } : "slug must be lowercase letters, digits and hyphens";
    },
  },
  {
    name: "vernot_account_usage",
    title: "This account's receipt usage",
    description: "Reads the connected VERNOT Cloud account's usage for a month: receipts used, plan, monthly cap, what is left and the charge so far.",
    inputSchema: { type: "object", properties: { month: { type: "string", description: "YYYY-MM. Defaults to this month." } }, additionalProperties: false },
    build(a) {
      const m = str(a.month);
      if (m && !/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) return "month must be YYYY-MM";
      return { method: "GET", path: `/api/vernot/account/usage${m ? `?month=${m}` : ""}` };
    },
  },
  {
    name: "vernot_list_receipt_links",
    title: "List shared receipt links",
    description: "Lists the receipt links the connected account has shared with partners, with when each expires and how many times it was acknowledged. The link keys are never returned.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    build: () => ({ method: "GET", path: "/api/vernot/receipt-links" }),
  },
  {
    name: "vernot_recent_activity",
    title: "Recent account activity",
    description: "Reads the newest entries of the connected account's audit log: who did what and when (sign ins, keys, agents, plan changes).",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100, description: "How many entries, newest first. Default 20." } }, additionalProperties: false },
    build: () => ({ method: "GET", path: "/api/vernot/account/audit" }),
    shape(b) {
      const ev = Array.isArray((b as Json)?.events) ? ((b as Json).events as unknown[]) : [];
      return { events: ev };
    },
  },
];

export function toolList() {
  return TOOLS.map((t) => ({
    name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }));
}

export interface HostedDeps {
  /** Runs an /api/vernot route in process with the caller's own credential. */
  call(c: ToolCall): Promise<Response>;
}

const rpc = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Handles one JSON-RPC message. Returns null for a notification (answered 202). */
export async function handleRpc(msg: unknown, deps: HostedDeps): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcErr(null, -32600, "Send one JSON-RPC 2.0 message per request");
  const m = msg as Json;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcErr(m.id, -32600, "Invalid JSON-RPC 2.0 request");
  const isNote = !("id" in m);
  if (isNote) return null;
  const id = m.id;
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Json;
  const metaIn = (params._meta && typeof params._meta === "object" ? params._meta : {}) as Json;
  const asked = metaIn["io.modelcontextprotocol/protocolVersion"];
  const modern = typeof asked === "string" || m.method === "server/discover";
  if (typeof asked === "string" && asked !== MODERN_VERSION) {
    return { jsonrpc: "2.0", id, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ALL_VERSIONS, requested: asked } } };
  }
  if (modern) {
    const out = await handleLegacy(m.method, id, params, deps) as { result?: Json };
    if (out.result) {
      out.result = { resultType: "complete", ...out.result, _meta: { "io.modelcontextprotocol/serverInfo": { name: SERVER_INFO.name, version: SERVER_INFO.version } } };
      if (m.method === "tools/list") Object.assign(out.result, { ttlMs: 300_000, cacheScope: "private" });
    }
    return out;
  }
  return handleLegacy(m.method, id, params, deps);
}

async function handleLegacy(method: string, id: unknown, params: Json, deps: HostedDeps): Promise<unknown> {
  switch (method) {
    case "server/discover":
      return rpc(id, { supportedVersions: ALL_VERSIONS, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: "public" });
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const version = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return rpc(id, {
        protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping": return rpc(id, {});
    case "tools/list": return rpc(id, { tools: toolList() });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return rpcErr(id, -32602, `Unknown tool: ${String(params.name)}`);
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Json;
      const built = tool.build(args);
      if (typeof built === "string") return rpc(id, { content: [{ type: "text", text: built }], isError: true });
      let res: Response;
      try { res = await deps.call(built); }
      catch { return rpc(id, { content: [{ type: "text", text: "VERNOT Cloud did not answer. Try again in a moment." }], isError: true }); }
      const body = await res.json().catch(() => null) as unknown;
      if (!res.ok) {
        const o = (body ?? {}) as Json;
        const why = str(o.message) || str(o.error) || `HTTP ${res.status}`;
        return rpc(id, { content: [{ type: "text", text: `${tool.title} failed (${res.status}): ${why}` }], isError: true });
      }
      let shaped = tool.shape ? tool.shape(body) : body;
      if (tool.name === "vernot_recent_activity") {
        const n = Number.isInteger(args.limit) ? Math.min(100, Math.max(1, args.limit as number)) : 20;
        shaped = { events: ((shaped as Json).events as unknown[]).slice(0, n) };
      }
      let text = JSON.stringify(shaped, null, 2);
      if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n... (cut to fit; ask for fewer results)`;
      return rpc(id, { content: [{ type: "text", text }], structuredContent: shaped && typeof shaped === "object" && !Array.isArray(shaped) ? shaped : { result: shaped }, isError: false });
    }
    default: return rpcErr(id, -32601, `Method not found: ${method}`);
  }
}

/** Reads the POST body (64 KB cap) and answers it. Auth is checked by the caller first. */
export async function handleMcpPost(request: Request, deps: HostedDeps): Promise<Response> {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return new Response(JSON.stringify(rpcErr(null, -32600, "Request too large")), { status: 413, headers });
  let msg: unknown;
  try { msg = JSON.parse(text); } catch { return new Response(JSON.stringify(rpcErr(null, -32700, "Parse error")), { status: 400, headers }); }
  const out = await handleRpc(msg, deps);
  if (out === null) return new Response(null, { status: 202 });
  const unsupported = (out as { error?: { code?: number } }).error?.code === -32022;
  return new Response(JSON.stringify(out), { status: unsupported ? 400 : 200, headers });
}
