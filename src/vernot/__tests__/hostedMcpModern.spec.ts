// Hosted MCP: dual era. Legacy clients use initialize (2025-11-25 and earlier); modern clients
// (2026-07-28) send their version in _meta on every request and may call server/discover.
import { describe, expect, it } from "vitest";
import { handleMcpPost, handleRpc, MODERN_VERSION, TOOLS } from "../mcp/hosted";

const deps = { call: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) };
const meta = (v = MODERN_VERSION) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } });

describe("modern clients (2026-07-28)", () => {
  it("server/discover lists versions, capabilities and identity, cacheable", async () => {
    const r = await handleRpc({ jsonrpc: "2.0", id: "d1", method: "server/discover", params: meta() }, deps) as { result: Record<string, unknown> };
    expect(r.result.resultType).toBe("complete");
    expect(r.result.supportedVersions).toEqual(expect.arrayContaining([MODERN_VERSION, "2025-11-25"]));
    expect(r.result.capabilities).toMatchObject({ tools: {} });
    expect((r.result._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"].name).toBe("vernot-cloud");
    expect(typeof r.result.ttlMs).toBe("number");
    expect(r.result.cacheScope).toBeTruthy();
  });

  it("tools/list and tools/call work with no initialize, and carry resultType", async () => {
    const l = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: meta() }, deps) as { result: { tools: unknown[]; resultType: string; ttlMs: number; cacheScope: string } };
    expect(l.result.tools.length).toBe(TOOLS.length);
    expect(l.result.resultType).toBe("complete");
    expect(typeof l.result.ttlMs).toBe("number");
    expect(l.result.cacheScope).toBe("private");
    const c = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { ...meta(), name: "vernot_account_usage", arguments: {} } }, deps) as { result: { resultType: string; isError: boolean } };
    expect(c.result).toMatchObject({ resultType: "complete", isError: false });
  });

  it("an unsupported version gets -32022 with the supported list, as HTTP 400", async () => {
    const res = await handleMcpPost(new Request("https://api.vernot.dev/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: meta("1900-01-01") }) }), deps);
    expect(res.status).toBe(400);
    const b = await res.json() as { error: { code: number; data: { supported: string[]; requested: string } } };
    expect(b.error.code).toBe(-32022);
    expect(b.error.data.requested).toBe("1900-01-01");
    expect(b.error.data.supported).toContain(MODERN_VERSION);
  });
});

describe("legacy clients still work", () => {
  it("initialize negotiates a legacy version and results stay as before", async () => {
    const i = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }, deps) as { result: { protocolVersion: string } };
    expect(i.result.protocolVersion).toBe("2025-06-18");
    const l = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, deps) as { result: Record<string, unknown> };
    expect(l.result.resultType).toBeUndefined();
  });
});
