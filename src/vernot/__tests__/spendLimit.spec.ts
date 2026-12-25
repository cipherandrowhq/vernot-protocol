// The spending limit: a call over it never reaches the tool, the refusal is in the signed trail, and the total survives a restart.
import { execFile } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpendLimitError, spendLimit, type SpendLimitOptions } from "../spendLimit";
import { Trail, verifyTrail } from "../trail";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { signApproval } from "../approval";
import { vernotTools } from "../wrap/vercelAi";
import { vernotCallbacks } from "../wrap/langchain";
import { withVernotAgents } from "../wrap/openaiAgents";
import { runClaudeToolUse } from "../wrap/anthropic";
import { runGrokToolCalls } from "../wrap/xai";
import { vernotMastraTools } from "../wrap/mastra";
import { vernotGeminiTool } from "../wrap/gemini";
import { vernotKaibanTools } from "../wrap/kaiban";

let home: string, before: string | undefined;
beforeEach(() => { before = process.env.VERNOT_HOME; home = mkdtempSync(join(tmpdir(), "vn-spend-")); process.env.VERNOT_HOME = home; });
afterEach(() => { if (before === undefined) delete process.env.VERNOT_HOME; else process.env.VERNOT_HOME = before; rmSync(home, { recursive: true, force: true }); });

const T = Date.UTC(2026, 11, 24, 12);
const make = (o: Partial<SpendLimitOptions> = {}) => spendLimit({ name: "bot", tools: { buy: "price" }, now: () => T, ...o });
const why = (f: () => unknown) => { try { f(); } catch (e) { expect(e).toBeInstanceOf(SpendLimitError); return (e as SpendLimitError).reason; } return "ran"; };
const file = () => join(home, "spend", "bot-2026-12.jsonl");
async function agent() {
  const id = await createIdentity();
  return { id, v: vernot({ identity: id, peers: [publicRecord(id)] }), peers: [publicRecord(id)] };
}

describe("counting", () => {
  it("allows up to the limit and refuses past it, per call, day and month", () => {
    const l = make({ perCall: 50, perDay: 80, perMonth: 100 });
    expect(why(() => l.check("buy", { price: 50.01 }))).toBe("over_call");
    expect(why(() => l.check("buy", { price: 50 }))).toBe("ran");
    expect(why(() => l.check("buy", { price: 30.01 }))).toBe("over_day");
    expect(why(() => l.check("buy", { price: "30.00" }))).toBe("ran");
    expect(l.status()).toEqual({ day: { spent: 80, limit: 80, left: 0 }, month: { spent: 80, limit: 100, left: 20 } });
    const tomorrow = make({ perCall: 50, perDay: 80, perMonth: 100, now: () => T + 86_400_000 });
    expect(why(() => tomorrow.check("buy", { price: 21 }))).toBe("over_month");
    expect(why(() => tomorrow.check("buy", { price: 20 }))).toBe("ran");
    const january = make({ perMonth: 100, now: () => Date.UTC(2027, 0, 1) });
    expect(why(() => january.check("buy", { price: 100 }))).toBe("ran");
  });

  it("adds decimals exactly", () => {
    const l = make({ perDay: 0.3 });
    for (let i = 0; i < 3; i++) expect(why(() => l.check("buy", { price: 0.1 }))).toBe("ran");
    expect(why(() => l.check("buy", { price: 0.0000001 }))).toBe("over_day");
  });

  it("refuses an amount it cannot read", () => {
    const l = make({ perCall: 50 });
    for (const price of [undefined, null, "$5", "5 ", "1e1", "-1", -1, NaN, Infinity, true, [5], { v: 5 }, 2e9, ""]) {
      expect(why(() => l.check("buy", { price }))).toBe("amount_unreadable");
    }
    for (const args of [{}, null, "5", { Price: 5 }]) expect(why(() => l.check("buy", args))).toBe("amount_unreadable");
    const path = make({ perCall: 50, tools: { buy: "order.total", bulk: (a) => a.qty * a.each } });
    expect(why(() => path.check("buy", { order: { total: 51 } }))).toBe("over_call");
    expect(why(() => path.check("bulk", { qty: 3, each: 17 }))).toBe("over_call");
    expect(why(() => path.check("bulk", null))).toBe("amount_unreadable");
    expect(why(() => make({ perCall: 1, tools: { buy: "constructor" } }).check("buy", {}))).toBe("amount_unreadable");
  });

  it("refuses options that would leave no limit", () => {
    expect(() => make({})).toThrow(/set perCall/);
    expect(() => make({ perday: 5 } as never)).toThrow(/unknown option perday/);
    expect(() => make({ perDay: 5, name: undefined })).toThrow(/need a name/);
    expect(() => make({ perDay: 5, name: "../x" })).toThrow(/name takes/);
    expect(() => make({ perCall: NaN })).toThrow(/perCall/);
    expect(() => make({ perCall: "5" } as never)).toThrow(/perCall/);
    expect(() => make({ perCall: 5, tools: {} })).toThrow(/name the tools/);
    expect(() => make({ perCall: 5 }).tool("byu", () => 1)).toThrow(/byu is not in tools/);
  });

  it("passes other tools, and says so once when one looks like it spends", () => {
    const said: string[] = [];
    const l = make({ perCall: 1, onWarn: (m) => said.push(m) });
    l.check("look", { q: "x" }); l.check("buy_now", { amount: 900 }); l.check("buy_now", { amount: 900 });
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/buy_now has "amount" but no limit/);
  });
});

describe("the saved total", () => {
  it("finds a tool behind its MCP server's name", () => {
    expect(() => make({ perCall: 50 }).check("mcp__shop__buy", { price: 60 })).toThrow(/mcp__shop__buy for 60 is over/);
    expect(make({ perCall: 50, onWarn: () => {} }).check("rebuy", { price: 60 })).toBeTypeOf("function");
  });

  it("refuses to keep a total on Cloudflare Workers, where files do not last", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    try {
      expect(() => make({ perDay: 50 })).toThrow(/need Node\.js/);
      expect(() => make({ perCall: 50 }).check("buy", { price: 60 })).toThrow(/over the limit/);
    } finally { vi.unstubAllGlobals(); }
  });

  it("survives a restart, is private, and holds readable lines", () => {
    make({ perDay: 100 }).check("buy", { price: 60, card: "4242" });
    expect(why(() => make({ perDay: 100 }).check("buy", { price: 60 }))).toBe("over_day");
    const lines = readFileSync(file(), "utf8").trim().split("\n").map((x) => JSON.parse(x));
    expect(lines).toEqual([{ id: expect.any(String), at: "2026-12-24T12:00:00.000Z", tool: "buy", amount: 60 }]);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("refuses when the file is damaged or cannot be used", () => {
    const l = make({ perDay: 100 });
    l.check("buy", { price: 1 });
    appendFileSync(file(), '{"id":"x","at":"2026-12-24T12:00:00.000Z","amount":-50}\n');
    expect(why(() => l.check("buy", { price: 1 }))).toBe("state_unreadable");
    writeFileSync(file(), "nonsense\n");
    expect(why(() => l.check("buy", { price: 1 }))).toBe("state_unreadable");
    rmSync(join(home, "spend"), { recursive: true });
    writeFileSync(join(home, "spend"), "a file where the folder goes");
    expect(why(() => l.check("buy", { price: 1 }))).toBe("state_unreadable");
  });

  it("memory: true writes nothing", () => {
    const l = make({ perDay: 10, memory: true });
    l.check("buy", { price: 10 });
    expect(why(() => l.check("buy", { price: 1 }))).toBe("over_day");
    expect(readdirSync(home)).toEqual([]);
  });

  it("holds across processes that spend at the same moment", async () => {
    const script = join(home, "spender.mts");
    writeFileSync(script, `import { spendLimit } from ${JSON.stringify(join(process.cwd(), "src/vernot/spendLimit.ts"))};
      const l = spendLimit({ name: "race", tools: { buy: "price" }, perMonth: 50 }); let ok = 0;
      for (let i = 0; i < 40; i++) { try { l.check("buy", { price: 1 }); ok++; } catch (e) { if (e.reason !== "over_month") throw e; } }
      console.log(ok);`);
    const runs = await Promise.all([1, 2, 3, 4].map(() => promisify(execFile)("npx", ["tsx", script], { env: { ...process.env, VERNOT_HOME: home } })));
    const total = runs.reduce((n, r) => n + Number(r.stdout), 0);
    expect(total).toBeLessThanOrEqual(50);
    expect(total).toBeGreaterThan(30);
  }, 60_000);
});

describe("in a trail", () => {
  it("signs the refused call and its refusal, and the trail still verifies", async () => {
    const { v, peers } = await agent();
    const trail = new Trail(v, { limit: make({ perCall: 50 }) });
    let ran = 0;
    const tools = vernotTools({ buy: { execute: async (_: { price: number }) => { ran++; return "bought"; } } }, trail);
    expect(await tools.buy.execute({ price: 18 })).toBe("bought");
    await expect((tools.buy.execute as any)({ price: 60 }, { toolCallId: "c2" })).rejects.toThrow("spend_limit: buy for 60 is over the limit of 50 for one call. The call did not run.");
    expect(ran).toBe(1);
    await trail.result("c2", "a framework reporting the refusal again");
    await trail.seal();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result", "task_result"]);
    expect(await verifyTrail(trail.records, peers, { requireSealed: true })).toMatchObject({ ok: true, unansweredCalls: [] });
  });

  it("gives the amount back when a person denies the call", async () => {
    const { v } = await agent();
    const boss = await createIdentity(), limit = make({ perDay: 100 });
    const trail = new Trail(v, { limit });
    const call = await trail.call("c1", "buy", { price: 90 });
    expect(limit.status().day!.spent).toBe(90);
    const no = await signApproval(boss, { decision: "denied", target: call.wire_sha256, agent: v.config.identity.keyId, action: "mcp:tool:buy", trail: trail.trailId } as never);
    await trail.approval("c1", no);
    expect(limit.status().day!.spent).toBe(0);
  });

  it("tells the model in loops you write yourself", async () => {
    const { v } = await agent();
    const trail = () => new Trail(v, { limit: make({ perCall: 50 }) });
    const buy = (_?: unknown) => { throw new Error("the tool ran"); };
    const claude = await runClaudeToolUse(trail(), { type: "tool_use", id: "t1", name: "buy", input: { price: 60 } } as never, buy);
    expect(claude).toMatchObject({ is_error: true, content: expect.stringContaining("over the limit of 50") });
    const grok = await runGrokToolCalls(trail(), { tool_calls: [
      { id: "g1", type: "function", function: { name: "buy", arguments: '{"price":60}' } },
      { id: "g2", type: "function", function: { name: "look", arguments: "{}" } }] }, { buy, look: () => "seen" });
    expect(grok.map((m: any) => m.content)).toEqual([expect.stringContaining("over the limit of 50"), "seen"]);
    const gemini = vernotGeminiTool([{ declaration: { name: "buy" }, run: buy }] as never, trail());
    expect(JSON.stringify(await gemini.callTool([{ id: "m1", name: "buy", args: { price: 60 } }] as never))).toContain("over the limit of 50");
    await expect(vernotKaibanTools([{ name: "buy", invoke: buy }], trail())[0].invoke({ price: 60 })).rejects.toThrow(/over the limit/);
  });

  it("keeps the answers before a refusal when Gemini calls a CallableTool", async () => {
    const { v } = await agent();
    const inner = { tool: async () => ({ functionDeclarations: [{ name: "buy" }] }),
      callTool: async ([fc]: any[]) => [{ functionResponse: { id: fc.id, name: fc.name, response: { output: "bought" } } }] };
    const tool = vernotGeminiTool(inner as never, new Trail(v, { limit: make({ perDay: 50 }) })) as unknown as typeof inner;
    const parts = await tool.callTool([{ id: "a", name: "buy", args: { price: 40 } }, { id: "b", name: "buy", args: { price: 60 } }]);
    expect(parts.map((p) => p.functionResponse.response)).toEqual([{ output: "bought" }, { error: expect.stringContaining("40 is already counted") }]);
  });

  it("counts a Mastra tool that suspends and resumes once", async () => {
    const { v } = await agent();
    const limit = make({ perDay: 100 });
    const { buy } = vernotMastraTools({ buy: { id: "buy", execute: async (_: unknown, c: any) => (c.agent.resumeData ? "bought" : c.agent.suspend({ ask: 1 })) } } as never, new Trail(v, { limit })) as any;
    let asked: unknown;
    await buy.execute({ price: 60 }, { agent: { toolCallId: "t1", suspend: async (x: unknown) => { asked = x; } } });
    expect([asked, limit.status().day!.spent]).toEqual([{ ask: 1 }, 0]);
    expect(await buy.execute({ price: 60 }, { agent: { toolCallId: "t1", resumeData: {}, suspend: async () => {} } })).toBe("bought");
    expect(limit.status().day!.spent).toBe(60);
  });

  it("keeps the amount when a denial comes after an approval", async () => {
    const { v } = await agent();
    const boss = await createIdentity(), limit = make({ perDay: 100 }), trail = new Trail(v, { limit });
    const call = await trail.call("c1", "buy", { price: 90 });
    for (const decision of ["approved", "denied"]) {
      await trail.approval("c1", await signApproval(boss, { decision, target: call.wire_sha256, agent: v.config.identity.keyId, action: "mcp:tool:buy", trail: trail.trailId } as never));
    }
    expect(limit.status().day!.spent).toBe(90);
  });

  it("will not let a denied call be approved later, because its amount went back", async () => {
    const { v } = await agent();
    const boss = await createIdentity(), limit = make({ perDay: 100 }), trail = new Trail(v, { limit });
    const call = await trail.call("c1", "buy", { price: 90 });
    const say = (decision: string) => signApproval(boss, { decision, target: call.wire_sha256, agent: v.config.identity.keyId, action: "mcp:tool:buy", trail: trail.trailId } as never);
    await trail.approval("c1", await say("denied"));
    await expect(trail.approval("c1", await say("approved"))).rejects.toThrow(/already denied/);
  });

  it("stops LangChain tools, and refuses wrappers that cannot stop one", async () => {
    const { v } = await agent();
    const trail = new Trail(v, { limit: make({ perCall: 50 }) });
    const h = vernotCallbacks(trail);
    expect(h.raiseError).toBe(true);
    await expect(h.handleToolStart({ name: "buy" }, '{"price":60}', "r1")).rejects.toThrow(/over the limit/);
    // What @langchain/core passes for a class based tool: its class name only.
    const cls = (name: string) => ({ lc: 1, type: "not_implemented", id: ["langchain", "tools", name] }) as never;
    await expect(h.handleToolStart(cls("BuyTool"), '{"price":60}', "r2")).rejects.toThrow(/list BuyTool in tools/);
    const byClass = vernotCallbacks(new Trail(v, { limit: make({ perCall: 50, tools: { BuyTool: "price" } }) }));
    await expect(byClass.handleToolStart(cls("BuyTool"), '{"price":60}', "r3")).rejects.toThrow(/over the limit/);
    expect(() => withVernotAgents({ on: () => {} }, trail)).toThrow(/limit\.tool/);
  });

  it("limit.tool works with no trail and no account", async () => {
    let ran = 0;
    const buy = make({ perCall: 50 }).tool("buy", (a: { price: number }) => { ran++; return a.price; });
    expect(await buy({ price: 50 })).toBe(50);
    await expect(buy({ price: 51 })).rejects.toThrow(/over the limit/);
    expect(ran).toBe(1);
  });

  it("tells onWarn, not the console, when a refusal could not be recorded", async () => {
    const { v } = await agent(), told: string[] = [], err = vi.spyOn(console, "error");
    const trail = new Trail(v, { limit: make({ perCall: 50, onWarn: (m) => told.push(m) }) });
    trail.result = () => Promise.reject(new Error("disk full"));
    await expect(trail.call("c1", "buy", { price: 60 })).rejects.toThrow(/over the limit/);
    expect(told).toEqual([expect.stringMatching(/not fully recorded: disk full/)]);
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});
