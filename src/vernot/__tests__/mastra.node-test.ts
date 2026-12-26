// SPDX-License-Identifier: Apache-2.0
// VERNOT with Mastra: a real @mastra/core Agent over a scripted AI SDK v2 model (no network, no API
// spend), the real OTel SDK, and a mocked VERNOT Cloud. The Mastra tracing tests use the real
// @mastra/observability when it resolves (set MASTRA_OBSERVABILITY to its dist/index.js path otherwise).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { createTool, Tool } from "@mastra/core/tools";
import { z } from "zod";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { spendLimit } from "../spendLimit";
import { Stamper } from "../stampQueue";
import { parseTraceparent, setOtelApi } from "../otel";
import { flushMastraReceiptSpans, vernotMastraTools } from "../wrap/mastra";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});
afterAll(() => { trace.disable(); context.disable(); setOtelApi(undefined); });
beforeEach(() => exporter.reset());

const obsPath = process.env.MASTRA_OBSERVABILITY ?? "@mastra/observability";
const obs: any = await import(/* @vite-ignore */ obsPath).catch(() => null);

const me = await createIdentity();
const peers = [publicRecord(me)];
const spans = () => exporter.getFinishedSpans();

async function signed(rec: Trail["records"][number]) {
  const r = await vernot({ identity: me, peers }).verify(rec.envelope as never, { from: me.keyId });
  expect(r.verified).toBe(true);
  return r.msg;
}

let receiptIndex = 0;
function fakeCloud(sent: Uint8Array[], delayMs = 0) {
  return (async (u: string, init: RequestInit) => {
    if (String(u).endsWith("/api/vernot/agent/stopped")) return new Response("{}", { status: 404 }); // the question before a call, not a stamp
    sent.push(new Uint8Array(init.body as Uint8Array));
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const receipt = { attestation: { log_id: "c".repeat(64), log_index: receiptIndex++, message_sha256: "d".repeat(64) }, signature: "x" };
    return new Response(JSON.stringify({ stamped: true, receipt }), { status: 200 });
  }) as typeof fetch;
}

/** An AI SDK v2 model that calls getWeather once, then answers. Keeps each prompt it was sent. */
function scriptedModel(prompts: any[]) {
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  return {
    specificationVersion: "v2", provider: "scripted", modelId: "scripted-1", supportedUrls: {},
    async doGenerate(o: { prompt: unknown }) {
      prompts.push(o.prompt);
      if (prompts.length === 1) {
        return { content: [{ type: "tool-call", toolCallId: "call_1", toolName: "getWeather", input: '{"city":"Paris"}' }], finishReason: "tool-calls", usage, warnings: [] };
      }
      return { content: [{ type: "text", text: "Sunny, 21 C." }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream() { throw new Error("not used"); },
  } as any;
}

const weatherTool = (ran: string[], fail = false) => createTool({
  id: "get-weather", description: "Weather for a city.", inputSchema: z.object({ city: z.string() }),
  execute: async ({ city }) => { if (fail) throw new Error("no data"); ran.push(city); return { city, tempC: 21 }; },
});

describe("vernotMastraTools with OpenTelemetry (no Mastra tracing)", () => {
  it("signs an execute_tool span's ids and the tool call id, receipts on that span (stamp required)", async () => {
    const prompts: any[] = [], sent: Uint8Array[] = [], ran: string[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const agent = new Agent({
      id: "weather-agent", name: "Weather", instructions: "Answer.", model: scriptedModel(prompts),
      tools: vernotMastraTools({ getWeather: weatherTool(ran) }, trail),
    });
    const out = await trace.getTracer("app").startActiveSpan("question", async (root) => {
      try { return await agent.generate("Weather in Paris?"); } finally { root.end(); }
    });
    expect(out.text).toBe("Sunny, 21 C.");
    expect(ran).toEqual(["Paris"]);

    const tool = spans().find((s) => s.name === "execute_tool getWeather")!;
    expect(tool.parentSpanContext?.spanId).toBe(spans().find((s) => s.name === "question")!.spanContext().spanId);
    const [call, result] = trail.records;
    expect(tool.attributes).toMatchObject({
      "gen_ai.operation.name": "execute_tool", "gen_ai.tool.call.id": "call_1",
      "vernot.trail_id": trail.trailId, "vernot.call_sha256": call.wire_sha256, "vernot.result_sha256": result.wire_sha256,
      "vernot.stamp_status": "stamped", "vernot.result_stamp_status": "stamped",
      "vernot.receipt_id": `${"c".repeat(64)}/${(call.stamp!.receipt as any).attestation.log_index}`,
      "vernot.result_receipt_id": `${"c".repeat(64)}/${(result.stamp!.receipt as any).attestation.log_index}`,
    });
    const sc = tool.spanContext();
    for (const rec of [call, result]) {
      expect((await signed(rec)).metadata).toMatchObject({
        "vernot.trace_id": sc.traceId, "vernot.span_id": sc.spanId, "vernot.tool_call_id": "call_1",
        "vernot.mastra_agent_id": "weather-agent", "vernot.mastra_run_id": expect.any(String),
      });
    }
    const c = JSON.parse((await signed(call)).content);
    expect(c).toMatchObject({ name: "getWeather", arguments: { city: "Paris" } });
    expect(JSON.parse((await signed(result)).content)).toMatchObject({ output: { city: "Paris", tempC: 21 }, isError: false });
    // Blind stamps: Cloud never saw the ids. No tool data on the span.
    expect(sent).toHaveLength(2);
    for (const b of sent) { expect(b[0]).toBe(0xb1); expect(Buffer.from(b).includes(Buffer.from(sc.traceId))).toBe(false); }
    expect(JSON.stringify(tool.attributes)).not.toContain("Paris");
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("best effort without the stop check: the tool does not wait, each receipt arrives as a vernot.receipt child span", async () => {
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent, 30) });
    const trail = new Trail({ identity: me, peers }, { stamper, stopCheck: false });
    const agent = new Agent({ id: "a", name: "a", instructions: "x", model: scriptedModel([]), tools: vernotMastraTools({ getWeather: weatherTool([]) }, trail) });
    await agent.generate("Weather?");
    const tool = spans().find((s) => s.name === "execute_tool getWeather")!;
    expect(tool.attributes["vernot.receipt_id"]).toBeUndefined();
    await trail.flush();
    await flushMastraReceiptSpans();
    const receipts = spans().filter((s) => s.name === "vernot.receipt");
    expect(receipts.map((s) => s.attributes["vernot.record"]).sort()).toEqual(["call", "result"]);
    for (const r of receipts) {
      expect(r.parentSpanContext?.spanId).toBe(tool.spanContext().spanId);
      expect(r.attributes["vernot.receipt_id"]).toMatch(/^c{64}\/\d+$/);
    }
  });

  it("a tool that throws is signed as an error and Mastra sends the error to the model", async () => {
    const prompts: any[] = [];
    const trail = new Trail({ identity: me, peers });
    const agent = new Agent({ id: "a", name: "a", instructions: "x", model: scriptedModel(prompts), tools: vernotMastraTools({ getWeather: weatherTool([], true) }, trail) });
    await agent.generate("Weather?");
    await trail.flush();
    expect(JSON.parse((await signed(trail.records[1])).content)).toEqual({ output: "Error: no data", isError: true });
    expect(JSON.stringify(prompts[1])).toContain("no data");
    expect(spans().find((s) => s.name === "execute_tool getWeather")!.status.code).toBe(2);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("works with OTel off: records signed with the tool call id, no spans (TRACEPARENT is the only source)", async () => {
    const trail = new Trail({ identity: me, peers });
    const agent = new Agent({ id: "a", name: "a", instructions: "x", model: scriptedModel([]), tools: vernotMastraTools({ getWeather: weatherTool([]) }, trail, { api: null }) });
    await agent.generate("Weather?");
    expect(spans().filter((s) => s.name.startsWith("execute_tool"))).toHaveLength(0);
    const m = (await signed(trail.records[0])).metadata;
    expect(m["vernot.tool_call_id"]).toBe("call_1");
    expect(m["vernot.trace_id"]).toBe(parseTraceparent(process.env.TRACEPARENT)?.traceId);
  });
});

describe("vernotMastraTools shape", () => {
  it("with a spending limit, Mastra still validates the input only once", async () => {
    const got: number[] = [], prompts: any[] = [];
    const trail = new Trail(vernot({ identity: me, peers }), { limit: spendLimit({ name: "m", tools: { buy: "price" }, perDay: 10_000, memory: true }) });
    const buy = createTool({ id: "buy", description: "Buys.", inputSchema: z.object({ price: z.number().transform((d) => d * 100) }),
      execute: async ({ price }) => { got.push(price); return "bought"; } });
    const model = scriptedModel(prompts), first = model.doGenerate;
    model.doGenerate = async (o: any) => { const r = await first(o); for (const c of r.content) if (c.type === "tool-call") Object.assign(c, { toolName: "buy", input: '{"price":60}' }); return r; };
    const agent = new Agent({ id: "a", name: "a", instructions: "x", model, tools: vernotMastraTools({ buy }, trail, { api: null }) as any });
    await agent.generate("go");
    expect(got).toEqual([6000]);
    expect(trail.limit!.status().day!.spent).toBe(6000);
  });

  it("keeps the Tool class, leaves the original alone, passes tools without execute, takes arrays", () => {
    const trail = new Trail({ identity: me, peers });
    const t = weatherTool([]);
    const noExec = { id: "client-side", description: "x" };
    const w = vernotMastraTools({ getWeather: t, clientSide: noExec as any }, trail);
    expect(w.getWeather).toBeInstanceOf(Tool);
    expect(w.getWeather.execute).not.toBe(t.execute);
    expect(w.getWeather.id).toBe("get-weather");
    expect(w.clientSide).toBe(noExec);
    const [a] = vernotMastraTools([t], trail);
    expect(a).toBeInstanceOf(Tool);
  });

  it("refuses a full stamping trail unless the caller opts in", () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([]), blind: false });
    const trail = new Trail({ identity: me, peers }, { stamper });
    expect(() => vernotMastraTools({ getWeather: weatherTool([]) }, trail)).toThrow(/trace_ids_need_blind/);
    expect(() => vernotMastraTools({ getWeather: weatherTool([]) }, trail, { allowTraceIdsToCloud: true })).not.toThrow();
  });
});

describe.skipIf(!obs)("vernotMastraTools with Mastra tracing (@mastra/observability)", () => {
  function setup(trail: Trail) {
    const mexp = new obs.TestExporter();
    const agent = new Agent({ id: "weather-agent", name: "Weather", instructions: "x", model: scriptedModel([]), tools: vernotMastraTools({ getWeather: weatherTool([]) }, trail) });
    const mastra = new Mastra({ agents: { agent }, observability: new obs.Observability({ configs: { test: { serviceName: "test", exporters: [mexp] } } }) });
    return { mexp, mastra };
  }

  it("links Mastra's tool_call span both ways, no OTel span of its own (stamp required)", async () => {
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const { mexp, mastra } = setup(trail);
    const out = await mastra.getAgent("agent").generate("Weather in Paris?");
    expect(out.text).toBe("Sunny, 21 C.");
    await mastra.observability.flush?.();
    const tool = mexp.getAllSpans().find((s: any) => s.type === "tool_call");
    expect(tool.attributes.toolCallId).toBe("call_1");
    const [call, result] = trail.records;
    expect(tool.metadata).toMatchObject({
      "vernot.trail_id": trail.trailId, "vernot.call_sha256": call.wire_sha256, "vernot.result_sha256": result.wire_sha256,
      "vernot.stamp_status": "stamped", "vernot.receipt_id": expect.stringMatching(/^c{64}\/\d+$/),
      "vernot.result_receipt_id": expect.stringMatching(/^c{64}\/\d+$/),
    });
    for (const rec of [call, result]) {
      expect((await signed(rec)).metadata).toMatchObject({ "vernot.trace_id": tool.traceId, "vernot.span_id": tool.id, "vernot.tool_call_id": "call_1" });
    }
    expect(out.traceId).toBe(tool.traceId);
    expect(spans().filter((s) => s.name.startsWith("execute_tool"))).toHaveLength(0);
    for (const b of sent) expect(Buffer.from(b).includes(Buffer.from(tool.traceId))).toBe(false);
  });

  it("best effort without the stop check: late receipts arrive as vernot.receipt event spans under the tool_call span", async () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([], 30) });
    const trail = new Trail({ identity: me, peers }, { stamper, stopCheck: false });
    const { mexp, mastra } = setup(trail);
    await mastra.getAgent("agent").generate("Weather?");
    await trail.flush();
    await flushMastraReceiptSpans();
    await mastra.observability.flush?.();
    const all = mexp.getAllSpans();
    const tool = all.find((s: any) => s.type === "tool_call");
    const receipts = all.filter((s: any) => s.name === "vernot.receipt");
    expect(receipts.map((s: any) => s.metadata["vernot.record"]).sort()).toEqual(["call", "result"]);
    for (const r of receipts) {
      expect(r.parentSpanId).toBe(tool.id);
      expect(r.traceId).toBe(tool.traceId);
      expect(r.metadata["vernot.receipt_id"]).toMatch(/^c{64}\/\d+$/);
    }
  });
});
