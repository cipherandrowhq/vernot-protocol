// Every VERNOT Cloud API error matches the RFC 9457 shape documented on /errors.html (problem.ts).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CATALOG, problem } from "../portal/problem";
import { asProblemResponse, apiKeyFailureCode, isProblemPath, toProblemBody } from "../portal/problemResponse";

const root = join(__dirname, "..", "..", "..");
const SHAPE = ["type", "title", "status", "detail", "error", "message", "next", "retryable"];

function expectShape(b: Record<string, unknown> | null, status: number, code: string) {
  expect(b).not.toBeNull();
  for (const k of SHAPE) expect(b, k).toHaveProperty(k);
  expect(b!.status).toBe(status);
  expect(b!.error).toBe(code);
  expect(b!.type).toBe(`https://vernot.dev/errors.html#${code}`);
  expect(typeof b!.next).toBe("string");
  expect((b!.next as string).length).toBeGreaterThan(5);
  expect(typeof b!.retryable).toBe("boolean");
  expect(b!.detail).toBe(b!.message);
}

describe("problem()", () => {
  it("always carries next and retryable, also for a code not in errors.json", () => {
    const b = problem("some_new_code", 403, { message: "No." });
    expectShape(b, 403, "some_new_code");
    expect(b.retryable).toBe(false);
    // Not the forbidden entry's role advice: that would send the caller the wrong way.
    expect(b.next).not.toBe(ERROR_CATALOG.forbidden.next);
  });

  it("retryable follows the catalog, then the status", () => {
    expect(problem("rate_limited", 429).retryable).toBe(true);
    expect(problem("billing_not_configured", 503).retryable).toBe(false);
    expect(problem("not_found", 404).retryable).toBe(false);
    expect(problem("brand_new_outage", 503).retryable).toBe(true);
  });
});

describe("toProblemBody", () => {
  it("a bare { error: 'Missing API key' } gets a code, next and retryable, keeping the sentence as message", () => {
    const b = toProblemBody({ error: "Missing API key" }, 401);
    expectShape(b, 401, "unauthorized");
    expect(b!.message).toBe("Missing API key");
  });

  it("{ error: code, message } keeps both and every extra field", () => {
    const b = toProblemBody({ error: "scope_required", scope: "vernot:admin", message: "Make a key with the admin scope." }, 403);
    expectShape(b, 403, "scope_required");
    expect(b!.scope).toBe("vernot:admin");
    expect(b!.message).toBe("Make a key with the admin scope.");
    expect(b!.next).toBe(ERROR_CATALOG.scope_required.next);
  });

  it("a stamp refusal takes reject_reason as its code and keeps its own next", () => {
    const b = toProblemBody({ stamped: false, reject_reason: "bad_signature", next: "Re-sign the message." }, 422);
    expectShape(b, 422, "bad_signature");
    expect(b!.stamped).toBe(false);
    expect(b!.reject_reason).toBe("bad_signature");
    expect(b!.next).toBe("Re-sign the message.");
    expect(b!.title).toBe(ERROR_CATALOG.stamp_rejected.title);
    expect(b!.retryable).toBe(false);
  });

  it("an empty error body still gets the status default", () => {
    expectShape(toProblemBody({}, 404), 404, "not_found");
  });

  it("Retry-After makes an unlisted 4xx retryable", () => {
    expect(toProblemBody({ error: "brand_new_limit" }, 429, true)!.retryable).toBe(true);
    expect(toProblemBody({ error: "brand_new_thing" }, 409, true)!.retryable).toBe(true);
  });

  it("a complete problem body is left alone", () => {
    expect(toProblemBody(problem("not_open", 403), 403)).toBeNull();
  });

  it("leaves JSON-RPC, RFC 6749 objects and success bodies alone", () => {
    expect(toProblemBody({ jsonrpc: "2.0", error: { code: -32600, message: "x" } }, 400)).toBeNull();
    expect(toProblemBody({ error: { code: 1 } }, 400)).toBeNull();
    expect(toProblemBody({ ok: true }, 200)).toBeNull();
    expect(toProblemBody([1, 2], 400)).toBeNull();
  });
});

describe("asProblemResponse", () => {
  it("rewrites a bare JSON error and keeps status and headers", async () => {
    const res = await asProblemResponse(new Response(JSON.stringify({ error: "Stamp service unavailable" }), {
      status: 503, headers: { "Content-Type": "application/json", "Retry-After": "30", "X-Vernot-Billed": "0" },
    }));
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(res.headers.get("X-Vernot-Billed")).toBe("0");
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const b = await res.json() as Record<string, unknown>;
    expectShape(b, 503, "unavailable");
    expect(b.retryable).toBe(true);
  });

  it("passes HTML, non JSON and success answers through unchanged", async () => {
    const html = new Response("<p>nope</p>", { status: 404, headers: { "Content-Type": "text/html" } });
    expect(await asProblemResponse(html)).toBe(html);
    const ok = new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    expect(await asProblemResponse(ok)).toBe(ok);
    const broken = await asProblemResponse(new Response("not json", { status: 400, headers: { "Content-Type": "application/json" } }));
    expect(await broken.text()).toBe("not json");
  });
});

describe("isProblemPath", () => {
  it("covers the VERNOT API, and every path on the vernot worker except OAuth and MCP", () => {
    expect(isProblemPath("/api/vernot/stamp", undefined)).toBe(true);
    expect(isProblemPath("/api/loads", undefined)).toBe(false);
    expect(isProblemPath("/anything", "vernot")).toBe(true);
    for (const p of ["/mcp", "/oauth/token", "/.well-known/oauth-authorization-server"]) expect(isProblemPath(p, "vernot")).toBe(false);
  });
});

describe("apiKeyFailureCode", () => {
  it("names each failed key check", () => {
    expect(apiKeyFailureCode(401, "Missing API key")).toBe("missing_api_key");
    expect(apiKeyFailureCode(401, "Invalid API key format")).toBe("invalid_api_key");
    expect(apiKeyFailureCode(401, "API key is not active")).toBe("invalid_api_key");
    expect(apiKeyFailureCode(403, "IP not in allowlist")).toBe("ip_not_allowed");
    expect(apiKeyFailureCode(403, "API key disabled")).toBe("key_disabled");
    expect(apiKeyFailureCode(429, "Rate limit exceeded")).toBe("rate_limited");
    expect(apiKeyFailureCode(500, "Key metadata corrupt")).toBe("internal_error");
  });
});

describe("errors.json", () => {
  it("every entry has a status, a title and a next step, and no em dashes", () => {
    for (const [code, e] of Object.entries(ERROR_CATALOG)) {
      expect(code).toMatch(/^[a-z][a-z0-9_]{1,40}$/);
      expect(e.status, code).toBeGreaterThanOrEqual(400);
      expect(e.title.length, code).toBeGreaterThan(2);
      expect(e.next.length, code).toBeGreaterThan(5);
      expect(`${e.title} ${e.next}`, code).not.toMatch(/\u2014/);
    }
  });

  // The worker source is not in the open repo, so this check runs only where it exists.
  it.skipIf(!existsSync(join(root, "src/index.ts")))("lists every code the VERNOT API worker names in src/index.ts", () => {
    const src = readFileSync(join(root, "src/index.ts"), "utf8");
    const codes = new Set<string>();
    for (const re of [/\bproblem\(\s*"([a-z][a-z0-9_]+)"/g, /\berror:\s*"([a-z][a-z0-9_]+)"/g]) for (const m of src.matchAll(re)) codes.add(m[1]);
    for (const c of ["missing_api_key", "invalid_api_key", "ip_not_allowed", "key_disabled", "key_service_unavailable"]) codes.add(c);
    expect([...codes].filter((c) => !ERROR_CATALOG[c])).toEqual([]);
  });
});
