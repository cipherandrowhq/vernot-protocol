/**
 * One place that makes every VERNOT Cloud API error match the RFC 9457 shape in problem.ts.
 *
 * Many handlers in src/index.ts still answer with a bare `{ "error": "Missing API key" }` (the shared
 * errRes helper) or `{ "error": "code", "message": "..." }`. The fetch entry passes each VERNOT error
 * response through asProblemResponse, which keeps every field the handler wrote and fills in what is
 * missing: type, title, status, detail, a stable error code, message, next and retryable.
 *
 * Left alone: success answers, bodies that are not JSON (HTML pages, the stamp image), JSON-RPC
 * bodies (hosted MCP), and the OAuth endpoints, whose error bodies follow RFC 6749.
 */

import { ERROR_CATALOG, codeForStatus, problem } from "./problem";

const CODE = /^[a-z][a-z0-9_]{1,40}$/;

/** Read at most this much of an error body; anything larger is not one of ours and is passed through. */
const MAX_ERROR_BODY = 64 * 1024;

/** True for a path whose errors are VERNOT Cloud API errors. role is env.WORKER_ROLE. */
export function isProblemPath(path: string, role: string | undefined): boolean {
  if (path === "/mcp" || path.startsWith("/oauth/") || path.startsWith("/.well-known/")) return false;
  const vernot = path === "/api/vernot" || path.startsWith("/api/vernot/") || path.startsWith("/api/encode/") || path.startsWith("/api/decode/");
  return vernot || role === "vernot";
}

/**
 * The problem body for an error body, or null when the body is already complete or is not ours to change.
 * Fields the handler set win over the defaults; a sentence in `error` moves to `message` and the code
 * comes from the status. A stamp refusal (`reject_reason`) takes that reason as its code.
 */
export function toProblemBody(body: unknown, status: number, hasRetryAfter = false): Record<string, unknown> | null {
  if (status < 400 || !body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if ("jsonrpc" in b) return null;
  if (b.error !== undefined && typeof b.error !== "string") return null;
  const complete = typeof b.type === "string" && typeof b.title === "string" && b.status === status && typeof b.detail === "string"
    && typeof b.error === "string" && CODE.test(b.error) && typeof b.message === "string" && typeof b.next === "string" && typeof b.retryable === "boolean";
  if (complete) return null;

  const { error, message, ...rest } = b;
  const reason = typeof b.reject_reason === "string" && CODE.test(b.reject_reason) ? b.reject_reason : undefined;
  const sentence = typeof error === "string" && !CODE.test(error) ? error : undefined;
  const code = typeof error === "string" && CODE.test(error) ? error : reason;
  const unlisted = reason !== undefined && code === reason && !ERROR_CATALOG[reason];
  const text = typeof message === "string" ? message : sentence ?? (unlisted ? `The message was not stamped: ${String(reason).replace(/_/g, " ")}.` : undefined);
  const extra: Record<string, unknown> = { ...rest };
  if (code) extra.error = code;
  if (text !== undefined) extra.message = text;
  // A 4xx that says when to come back (Retry-After) can be retried even when its code is not in the list.
  if (hasRetryAfter && typeof b.retryable !== "boolean") extra.retryable = true;
  const out = problem(code ?? text ?? codeForStatus(status), status, extra);
  // A stamp refusal whose reason has no entry of its own shares the stamp_rejected title.
  if (unlisted) out.title = ERROR_CATALOG.stamp_rejected.title;
  // The handler's own title, status, detail and type stay as they were, if it set them.
  for (const k of ["type", "title", "detail"] as const) if (typeof b[k] === "string") out[k] = b[k];
  out.status = status;
  return out;
}

/** Returns the response with its body in the RFC 9457 shape, or the same response when nothing needs to change. */
export async function asProblemResponse(res: Response): Promise<Response> {
  if (res.status < 400 || !res.body) return res;
  const ct = res.headers.get("Content-Type") ?? "";
  if (!/json/i.test(ct)) return res;
  const len = Number(res.headers.get("Content-Length") ?? "0");
  if (len > MAX_ERROR_BODY) return res;
  const text = await res.text();
  let fixed: Record<string, unknown> | null = null;
  if (text.length <= MAX_ERROR_BODY) {
    try { fixed = toProblemBody(JSON.parse(text), res.status, res.headers.has("Retry-After")); } catch { fixed = null; }
  }
  const headers = new Headers(res.headers);
  if (!fixed) return new Response(text, { status: res.status, statusText: res.statusText, headers });
  headers.delete("Content-Length");
  return new Response(JSON.stringify(fixed), { status: res.status, statusText: res.statusText, headers });
}

/** The error code for a failed API key check (src/auth/apiKey.ts), from its status and message. */
export function apiKeyFailureCode(status: number, message: string | undefined): string {
  if (message === "Missing API key") return "missing_api_key";
  if (status === 401) return "invalid_api_key";
  if (status === 403 && message === "IP not in allowlist") return "ip_not_allowed";
  if (status === 403 && message === "API key disabled") return "key_disabled";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate_limited";
  if (status === 503) return "key_service_unavailable";
  return status >= 500 ? "internal_error" : "invalid_request";
}
