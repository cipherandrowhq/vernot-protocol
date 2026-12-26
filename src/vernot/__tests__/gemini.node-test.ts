// SPDX-License-Identifier: Apache-2.0
// VERNOT with the Google Gen AI SDK (@google/genai): the real SDK over a mocked fetch (no network, no API
// spend), the real OTel SDK, and a mocked VERNOT Cloud.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GoogleGenAI, type CallableTool, type FunctionCall, type Part } from "@google/genai";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { setOtelApi } from "../otel";
import { flushGeminiReceiptSpans, runGeminiFunctionCalls, vernotGeminiTool } from "../wrap/gemini";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});
afterAll(() => { trace.disable(); context.disable(); setOtelApi(undefined); });
beforeEach(() => exporter.reset());

const me = await createIdentity();
const peers = [publicRecord(me)];
const MODEL = "gemini-3.8-flash";
const spans = (name?: string) => exporter.getFinishedSpans().filter((s) => !name || s.name === name);

async function signed(rec: Trail["records"][number]) {
  const r = await vernot({ identity: me, peers }).verify(rec.envelope as never, { from: me.keyId });
  expect(r.verified).toBe(true);
  return r.msg as { id: string; content: string; metadata: Record<string, any> };
}

let receiptIndex = 0;
function fakeCloud(sent: Uint8Array[], opts: { delayMs?: number; fail?: boolean } = {}) {
  return (async (u: string, init: RequestInit) => {
    if (String(u).endsWith("/api/vernot/agent/stopped")) return new Response("{}", { status: 404 }); // the question before a call, not a stamp
    sent.push(new Uint8Array(init.body as Uint8Array));
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (opts.fail) return new Response("{}", { status: 503 });
    const receipt = { attestation: { log_id: "c".repeat(64), log_index: receiptIndex++, message_sha256: "d".repeat(64) }, signature: "x" };
    return new Response(JSON.stringify({ stamped: true, receipt }), { status: 200 });
  }) as typeof fetch;
}

type Req = { url: string; body: any };
const DEFAULT_CALLS: FunctionCall[] = [{ name: "get_weather", args: { city: "Paris" } }];

function answer(n: number, calls: FunctionCall[]) {
  const parts = n === 1 ? calls.map((c) => ({ functionCall: c })) : [{ text: "Rain, 9 C." }];
  return { candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }, modelVersion: MODEL };
}

/** A Gemini API that asks for `calls` once, then answers in text. Streams when the URL asks for SSE. */
function fakeGemini(requests: Req[], calls = DEFAULT_CALLS) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const body = answer(requests.length, calls);
    if (String(url).includes("alt=sse")) {
      return new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const ai = (requests: Req[], calls?: FunctionCall[]) => new GoogleGenAI({ apiKey: "test-key", httpOptions: { fetch: fakeGemini(requests, calls) } });
const lastParts = (r: Req) => r.body.contents[r.body.contents.length - 1].parts as Part[];

const weatherDecl = {
  name: "get_weather",
  description: "Current weather for a city.",
  parametersJsonSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
};

describe("vernotGeminiTool with automatic function calling", () => {
  it("signs the call and result under an execute_tool span, receipts on the span (stamp required)", async () => {
    const requests: Req[] = [], sent: Uint8Array[] = [], ran: string[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const tool = vernotGeminiTool([{ declaration: weatherDecl, run: async ({ city }: { city: string }) => {
      ran.push(city); return { city, temp: 9, conditions: "rain" };
    } }], trail);

    const res = await trace.getTracer("app").startActiveSpan("weather_question", async (root) => {
      try { return await ai(requests).models.generateContent({ model: MODEL, contents: "Weather in Paris?", config: { tools: [tool] } }); }
      finally { root.end(); }
    });
    expect(res.text).toBe("Rain, 9 C.");
    expect(ran).toEqual(["Paris"]);
    // The declaration went to the API, and the function response came back to it.
    expect(requests[0].body.tools[0].functionDeclarations[0].name).toBe("get_weather");
    expect(lastParts(requests[1])[0].functionResponse).toEqual({ name: "get_weather", response: { output: { city: "Paris", temp: 9, conditions: "rain" } } });

    const root = spans("weather_question")[0];
    const span = spans("execute_tool get_weather")[0];
    expect(span.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    const [call, result] = trail.records;
    expect(span.attributes).toMatchObject({
      "gen_ai.tool.name": "get_weather",
      "vernot.trail_id": trail.trailId,
      "vernot.call_sha256": call.wire_sha256,
      "vernot.result_sha256": result.wire_sha256,
      "vernot.stamp_status": "stamped",
      "vernot.receipt_id": `${"c".repeat(64)}/${(call.stamp!.receipt as any).attestation.log_index}`,
      "vernot.result_receipt_id": `${"c".repeat(64)}/${(result.stamp!.receipt as any).attestation.log_index}`,
    });
    const sc = span.spanContext();
    const cm = await signed(call), rm = await signed(result);
    for (const m of [cm, rm]) expect(m.metadata).toMatchObject({ "vernot.trace_id": sc.traceId, "vernot.span_id": sc.spanId });
    expect(rm.metadata.in_reply_to).toBe(cm.id);
    expect(sent).toHaveLength(2);
    for (const b of sent) { expect(b[0]).toBe(0xb1); expect(Buffer.from(b).includes(Buffer.from(sc.traceId))).toBe(false); }
    expect(JSON.stringify(span.attributes)).not.toContain("Paris");
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("signs a thrown error, sends { error } to the model, and marks the span", async () => {
    const requests: Req[] = [];
    const trail = new Trail({ identity: me, peers });
    const tool = vernotGeminiTool([{ declaration: weatherDecl, run: () => { throw new Error("station offline"); } }], trail);
    await ai(requests).models.generateContent({ model: MODEL, contents: "?", config: { tools: [tool] } });
    expect(lastParts(requests[1])[0].functionResponse?.response).toEqual({ error: "Error: station offline" });
    expect(JSON.parse((await signed(trail.records[1])).content)).toMatchObject({ isError: true, output: "Error: station offline" });
    expect(spans("execute_tool get_weather")[0].status.code).toBe(2);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("a failed required stamp stops the tool and rejects generateContent", async () => {
    const ran: string[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([], { fail: true }) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const tool = vernotGeminiTool([{ declaration: weatherDecl, run: ({ city }) => { ran.push(city); return "ok"; } }], trail);
    await expect(ai([]).models.generateContent({ model: MODEL, contents: "?", config: { tools: [tool] } })).rejects.toThrow(/stamp_failed/);
    expect(ran).toEqual([]);
  });

  it("wraps an existing CallableTool, takes only its own calls, and works with streaming", async () => {
    const requests: Req[] = [], sent: Uint8Array[] = [], seen: FunctionCall[][] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent, { delayMs: 30 }) });
    const trail = new Trail({ identity: me, peers }, { stamper, stopCheck: false });
    const timeDecl = { name: "get_time", parametersJsonSchema: { type: "object", properties: { zone: { type: "string" } } } };
    const mine: CallableTool = {
      tool: async () => ({ functionDeclarations: [timeDecl] }),
      callTool: async (fcs) => { seen.push(fcs); return fcs.map((fc) => ({ functionResponse: { id: fc.id, name: fc.name, response: { output: "10:00" } } })); },
    };
    const weather = vernotGeminiTool([{ declaration: weatherDecl, run: () => "rain" }], trail);
    const calls: FunctionCall[] = [{ id: "fc_1", name: "get_weather", args: { city: "Oslo" } }, { id: "fc_2", name: "get_time", args: { zone: "CET" } }];
    const stream = await ai(requests, calls).models.generateContentStream({
      model: MODEL, contents: "?", config: { tools: [weather, vernotGeminiTool(mine, trail)] } });
    let text = "";
    for await (const chunk of stream) text += chunk.text ?? "";
    expect(text).toBe("Rain, 9 C.");
    expect(seen).toEqual([[calls[1]]]);
    expect(lastParts(requests[1]).map((p) => p.functionResponse)).toEqual([
      { id: "fc_1", name: "get_weather", response: { output: "rain" } },
      { id: "fc_2", name: "get_time", response: { output: "10:00" } },
    ]);
    await trail.flush();  // best effort: records land once stamped
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    const t = await signed(trail.records[2]);
    expect(t.metadata["vernot.gemini_call_id"]).toBe("fc_2");
    expect(JSON.parse((await signed(trail.records[3])).content).output).toEqual({ output: "10:00" });
    expect(spans("execute_tool get_time")[0].attributes["gen_ai.tool.call.id"]).toBe("fc_2");
    // Best effort stamps land after the spans ended: one vernot.receipt child span per record.
    await flushGeminiReceiptSpans();
    const receipts = spans("vernot.receipt");
    expect(receipts).toHaveLength(4);
    const toolSpans = new Set(spans().filter((s) => s.name.startsWith("execute_tool")).map((s) => s.spanContext().spanId));
    for (const r of receipts) expect(toolSpans.has(r.parentSpanContext!.spanId)).toBe(true);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("refuses a full stamper unless allowed", () => {
    const stamper = new Stamper({ apiUrl: "https://s", apiKey: "k", fetch: fakeCloud([]), blind: false });
    const trail = new Trail({ identity: me, peers }, { stamper });
    expect(() => vernotGeminiTool([], trail)).toThrow(/trace_ids_need_blind/);
    expect(vernotGeminiTool([], trail, { allowTraceIdsToCloud: true })).toBeDefined();
  });
});

describe("runGeminiFunctionCalls", () => {
  it("signs each call by its id and returns the parts for your loop", async () => {
    const requests: Req[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([]) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const client = ai(requests, [{ id: "fc_1", name: "get_weather", args: { city: "Rome" } }, { id: "fc_2", name: "book_flight", args: { to: "Rome" } }]);
    const config = { tools: [{ functionDeclarations: [weatherDecl] }] };
    const final = await trace.getTracer("app").startActiveSpan("loop", async (root) => {
      try {
        const first = await client.models.generateContent({ model: MODEL, contents: "?", config });
        const parts = await runGeminiFunctionCalls(first, { get_weather: ({ city }) => `rain in ${city}` }, trail);
        return await client.models.generateContent({ model: MODEL, config, contents: [
          { role: "user", parts: [{ text: "?" }] }, first.candidates![0].content!, { role: "user", parts } ] });
      } finally { root.end(); }
    });
    expect(final.text).toBe("Rain, 9 C.");
    const back = lastParts(requests[1]).map((p) => p.functionResponse);
    expect(back[0]).toEqual({ id: "fc_1", name: "get_weather", response: { output: "rain in Rome" } });
    expect(back[1]).toEqual({ id: "fc_2", name: "book_flight", response: { error: "Error: no handler for function book_flight" } });
    const span = spans("execute_tool get_weather")[0];
    expect(span.parentSpanContext?.spanId).toBe(spans("loop")[0].spanContext().spanId);
    expect(span.attributes["vernot.stamp_status"]).toBe("stamped");
    expect((await signed(trail.records[0])).metadata).toMatchObject({ "vernot.gemini_call_id": "fc_1", "vernot.span_id": span.spanContext().spanId });
    expect(trail.records).toHaveLength(4);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("span: false signs the active span's ids and makes no span", async () => {
    const trail = new Trail({ identity: me, peers });
    await trace.getTracer("app").startActiveSpan("job", async (root) => {
      try { await runGeminiFunctionCalls([{ name: "lookup", args: { q: "x" } }], { lookup: () => "found" }, trail, { span: false }); }
      finally { root.end(); }
    });
    expect(spans().map((s) => s.name)).toEqual(["job"]);
    expect((await signed(trail.records[0])).metadata["vernot.span_id"]).toBe(spans("job")[0].spanContext().spanId);
  });
});
