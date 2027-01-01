// SPDX-License-Identifier: Apache-2.0
/**
 * Per-agent tokens: each agent reaches /out with its own bearer token, so the gateway knows which
 * agent sent a call instead of trusting whoever holds the one shared local token.
 *
 * Why (red team A, findings 7 and 8; the 16 Dec adoption review): with one shared token, any process
 * that holds it can send calls through /out and get them signed, so "the procurement agent sent this"
 * really meant "something with the token sent this". With agent tokens:
 *
 *   - /out admits a call only with an agent token. The shared token is refused there
 *     (401 agent_token_required) unless `allowSharedToken` is set while moving agents over.
 *   - The agent's name is signed into the call as metadata `vernot.agent` (JSON, MCP tools/call and
 *     A2A sends alike), so the receiver, the stamp and the trail all see which agent it was.
 *   - The guard uses the token's agent for per-agent limits and refuses a session issued for another
 *     agent (session_agent_mismatch): a session issued for one agent does not work with another agent's token.
 *   - A caller cannot name an agent itself: an MCP call whose own params._meta holds `vernot.agent`
 *     is refused (reserved_meta), with or without a token.
 *
 * The config holds only SHA-256 hashes of the tokens, never the tokens. Tokens are 32 random bytes
 * (newAgentToken), so a plain hash is enough. `/v1/verify`, `/v1/receipts` and `/v1/agreement-rules` take an
 * agent token or the shared token. `/v1/sign` and the operator routes never take an agent token.
 *
 * What this does not do: an agent token is still a bearer secret. Whoever steals a given agent's
 * token can act as that agent (and only that agent). Keep each token in that agent's own secret store.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import type { GatewayConfig, GatewayPlugin } from "./gateway";
import { agentNameProblem } from "./agentName";

export const AGENT_META_KEY = "vernot.agent";
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_AGENTS = 10_000;
const te = new TextEncoder();

export interface AgentTokenEntry {
  /** The agent's name, as in the guard's `agents.limits` and in issued sessions. */
  name: string;
  /** SHA-256 of the agent's token, 64 lowercase hex. */
  token_sha256: string;
}

export interface AgentTokensOptions {
  agents: AgentTokenEntry[];
  /**
   * Also admit the shared local token on /out, with no agent named. Only while moving agents over:
   * calls made with it carry no `vernot.agent` and count as no agent. Default false.
   */
  allowSharedToken?: boolean;
}

/** Which agent's token admitted a request. Filled by the plugin's token check, read by the guard. */
export interface AgentRef { of(req: Request): string | undefined }

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** SHA-256 of a token, as the config stores it. */
export function agentTokenSha256(token: string): string {
  return hex(sha256(te.encode(token)));
}

/** A new agent token: 32 random bytes, base64url, prefixed so it is recognisable in a secret scanner. */
export function newAgentToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return "vat_" + btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Throws on the first problem. */
export function checkAgentTokens(o: AgentTokensOptions): void {
  if (!o || typeof o !== "object" || !Array.isArray(o.agents)) throw new Error("agentTokens: agents must be a list of { name, token_sha256 }");
  if (o.agents.length === 0) throw new Error("agentTokens: agents must list at least one agent");
  if (o.agents.length > MAX_AGENTS) throw new Error(`agentTokens: at most ${MAX_AGENTS} agents`);
  if (o.allowSharedToken !== undefined && typeof o.allowSharedToken !== "boolean") throw new Error("agentTokens: allowSharedToken must be true or false");
  const names = new Set<string>(), hashes = new Set<string>();
  o.agents.forEach((a, i) => {
    if (!a || typeof a !== "object") throw new Error(`agentTokens: agents[${i}] must be { name, token_sha256 }`);
    const extra = Object.keys(a).find((k) => k !== "name" && k !== "token_sha256");
    if (extra !== undefined) throw new Error(`agentTokens: agents[${i}]: unknown member "${extra}"`);
    const p = agentNameProblem(a.name);
    if (p) throw new Error(`agentTokens: agents[${i}].name: ${p}`);
    if (typeof a.token_sha256 !== "string" || !HEX64.test(a.token_sha256)) throw new Error(`agentTokens: agents[${i}].token_sha256 must be 64 lowercase hex (the SHA-256 of the token, never the token)`);
    if (names.has(a.name)) throw new Error(`agentTokens: agent "${a.name}" is listed twice`);
    if (hashes.has(a.token_sha256)) throw new Error(`agentTokens: agents[${i}] reuses another agent's token`);
    names.add(a.name); hashes.add(a.token_sha256);
  });
}

/** Constant-time compare of two equal-length hex strings (different lengths never match). */
function sameHex(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return d === 0;
}

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Paths whose token check this plugin decides. /v1/sign and every operator route are left alone. */
const isOut = (path: string) => path.startsWith("/out/");
const isHelper = (path: string) => path === "/v1/verify" || path === "/v1/agreement-rules" || path.startsWith("/v1/receipts/");

/**
 * The agent token plugin. Put it before the guard; give the guard the same `ref`.
 * `otherTokens` are the operator and sign tokens: an agent token equal to one of them is refused at start.
 */
export function agentTokensPlugin(o: AgentTokensOptions, ref: { r?: AgentRef } = {}, otherTokens: (string | undefined)[] = []): GatewayPlugin {
  checkAgentTokens(o);
  const entries = o.agents.map((a) => ({ name: a.name, h: a.token_sha256 }));
  const seen = new WeakMap<Request, string>();
  let shared: string | undefined;
  ref.r = { of: (req) => seen.get(req) };

  /** The agent whose token this is, scanning every entry so the time does not depend on which matched. */
  const match = (token: string): string | undefined => {
    const h = agentTokenSha256(token);
    let found: string | undefined;
    for (const e of entries) if (sameHex(h, e.h)) found = e.name;
    return found;
  };

  return {
    name: "agent_tokens",
    configure(c: GatewayConfig) {
      const clash = [c.localToken, c.signToken, ...otherTokens].find((t) => typeof t === "string" && t.length > 0 && match(t) !== undefined);
      if (clash !== undefined) throw new Error("agentTokens: an agent token equals the shared, sign or operator token; give each agent its own token");
      shared = c.localToken;
      return c;
    },
    start() {
      return {
        localAuth(req: Request, path: string) {
          if (!isOut(path) && !isHelper(path)) return undefined;
          const h = req.headers.get("authorization") ?? "";
          const token = h.startsWith("Bearer ") ? h.slice(7) : "";
          const name = token ? match(token) : undefined;
          if (name !== undefined) { seen.set(req, name); return null; }
          // The shared token: the default check decides helpers, and /out only while moving agents over.
          if (!isOut(path) || o.allowSharedToken === true) return undefined;
          const isShared = !!shared && !!token && sameHex(agentTokenSha256(token), agentTokenSha256(shared));
          return json({ error: isShared ? "agent_token_required" : "unauthorized" }, 401);
        },
      };
    },
    async outbound(call) {
      // Only the gateway names the agent. A caller's own `vernot.agent` in MCP params._meta would be signed
      // with the call (spec 6.4) and could be read as ours, so it is refused whoever sends it.
      const p = call.route.kind === "mcp" && call.body && typeof call.body === "object" ? (call.body as { params?: { _meta?: unknown } }).params : undefined;
      const m = p && typeof p === "object" ? p._meta : undefined;
      if (m && typeof m === "object" && !Array.isArray(m) && Object.prototype.hasOwnProperty.call(m, AGENT_META_KEY)) {
        // Plain 400, as the shared input limits (pro/limits.ts) answer on every route kind.
        return { response: json({ error: "reserved_meta", detail: `${AGENT_META_KEY} is set by the gateway, never by the caller` }, 400) };
      }
      const name = seen.get(call.req);
      return name !== undefined ? { metadata: { [AGENT_META_KEY]: name } } : undefined;
    },
  };
}
