// SPDX-License-Identifier: Apache-2.0
// withVernotAgents linked to the OpenAI Agents SDK's own tracing, on the real Runner (@openai/agents-core and
// @openai/agents-openai 0.23.2): a scripted model, and Grok through xAI's OpenAI compatible API with mocked HTTP.
// A collecting TracingProcessor replaces the default exporter, so nothing is sent to OpenAI.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as agents from "@openai/agents-core";
import { Agent, Runner, Usage, setTraceProcessors, setTracingDisabled, tool, type Model, type ModelRequest, type ModelResponse, type TracingProcessor } from "@openai/agents-core";
import { OpenAIChatCompletionsModel } from "@openai/agents-openai";
import OpenAI from "openai";
import { z } from "zod";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { flushAgentsReceiptSpans, withVernotAgents } from "../wrap/openaiAgents";

type AnySpan = Parameters<TracingProcessor["onSpanEnd"]>[0];
const ended: AnySpan[] = [];
const collector: TracingProcessor = {
  async onTraceStart() {}, async onTraceEnd() {}, async onSpanStart() {},
  async onSpanEnd(s) { ended.push(s); }, async shutdown() {}, async forceFlush() {},
};
setTraceProcessors([collector]); // replaces the OpenAI exporter: nothing leaves the process
setTracingDisabled(false); // NODE_ENV=test turns tracing off by default
afterAll(() => { setTracingDisabled(true); setTraceProcessors([]); });
beforeEach(() => { ended.length = 0; });

const me = await createIdentity();
const peers = [publicRecord(me)];
const fnSpans = (name: string) => ended.filter((s) => s.spanData.type === "function" && (s.spanData as any).name === name);
const receipts = () => ended.filter((s) => s.spanData.type === "custom" && (s.spanData as any).name === "vernot.receipt");
const dataOf = (s: AnySpan) => (s.spanData as any).data as Record<string, unknown>;

async function signedMeta(rec: Trail["records"][number]) {
  const r = await vernot({ identity: me, peers }).verify(rec.envelope as never, { from: me.keyId });
  expect(r.verified).toBe(true);
  return r.msg.metadata as Record<string, unknown>;
}

let receiptIndex = 0;
function fakeCloud(sent: Uint8Array[], delayMs = 0) {
  return (async (_u: string, init: RequestInit) => {
    sent.push(new Uint8Array(init.body as Uint8Array));
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const receipt = { attestation: { log_id: "c".repeat(64), log_index: receiptIndex++, message_sha256: "d".repeat(64) }, signature: "x" };
    return new Response(JSON.stringify({ stamped: true, receipt }), { status: 200 });
  }) as typeof fetch;
}

class Scripted implements Model {
  constructor(private turns: ModelResponse["output"][]) {}
  async getResponse(_r: ModelRequest): Promise<ModelResponse> { return { usage: new Usage(), output: this.turns.shift()!, responseId: undefined }; }
  getStreamedResponse(): any { throw new Error("not used"); }
}
const fc = (name: string, a: object, callId: string) => ({ type: "function_call" as const, name, arguments: JSON.stringify(a), callId, id: callId });
const msg = (text: string) => ({ type: "message" as const, role: "assistant" as const, status: "completed" as const, id: "m", content: [{ type: "output_text" as const, text }] });

const quoteTool = (ran: string[]) => tool({
  name: "quote", description: "Price a freight lane", parameters: z.object({ lane: z.string(), miles: z.number() }),
  execute: async ({ lane, miles }) => { ran.push(lane); return `${lane}: $${(2.15 * miles).toFixed(2)}`; },
});

describe("withVernotAgents with the Agents SDK's tracing", () => {
  it("signs the function span's ids and puts each receipt under that span", async () => {
    const sent: Uint8Array[] = [], ran: string[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent, 20) });
    const runner = new Runner();
    const trail = withVernotAgents(runner, { identity: me, peers }, { stamper, tracing: agents });
    const agent = new Agent({ name: "pricing", tools: [quoteTool(ran)], model: new Scripted([[fc("quote", { lane: "CHI-DAL", miles: 1000 }, "call_1")], [msg("CHI-DAL is $2150.00")]]) });
    const res = await runner.run(agent, "quote CHI-DAL");
    expect(res.finalOutput).toBe("CHI-DAL is $2150.00");
    expect(ran).toEqual(["CHI-DAL"]);
    await trail.flush();
    await flushAgentsReceiptSpans();

    const [fn] = fnSpans("quote");
    expect(fn.traceId).toMatch(/^trace_/);
    expect(fn.spanId).toMatch(/^span_/);
    const tools = trail.records.filter((r) => r.kind === "tool_call" || r.kind === "tool_result");
    expect(tools.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
    for (const rec of tools) {
      expect(await signedMeta(rec)).toMatchObject({ "vernot.openai_trace_id": fn.traceId, "vernot.openai_span_id": fn.spanId, "vernot.tool_call_id": "call_1" });
    }
    const rs = receipts();
    expect(rs.map((s) => dataOf(s).record).sort()).toEqual(["call", "result"]);
    for (const s of rs) {
      expect(s.traceId).toBe(fn.traceId);
      expect(s.parentId).toBe(fn.spanId);
      const d = dataOf(s);
      const rec = tools.find((r) => r.wire_sha256 === d.wire_sha256)!;
      expect(rec).toBeDefined();
      expect(d).toMatchObject({ trail_id: trail.trailId, tool_call_id: "call_1", stamp_status: "stamped", stamp_hash: "d".repeat(64) });
      expect(d.receipt_id).toBe(`${"c".repeat(64)}/${(rec.stamp!.receipt as any).attestation.log_index}`);
      expect(JSON.stringify(d).includes("CHI-DAL")).toBe(false);
    }
    // Blind stamps: VERNOT Cloud never saw the trace id.
    expect(sent.length).toBe(trail.records.length);
    for (const b of sent) expect(Buffer.from(b).includes(Buffer.from(fn.traceId))).toBe(false);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("without stamps, the receipt span still links the trail and the wire hash", async () => {
    const runner = new Runner();
    const trail = withVernotAgents(runner, { identity: me, peers, format: "json" }, { tracing: agents });
    await runner.run(new Agent({ name: "p", tools: [quoteTool([])], model: new Scripted([[fc("quote", { lane: "A-B", miles: 1 }, "call_2")], [msg("ok")]]) }), "q");
    await trail.flush();
    await flushAgentsReceiptSpans();
    const [fn] = fnSpans("quote");
    expect(receipts().map((s) => [s.parentId, dataOf(s).stamp_status])).toEqual([[fn.spanId, undefined], [fn.spanId, undefined]]);
  });

  it("tracing off or no tracing option: records signed, no ids, no spans", async () => {
    const runner = new Runner();
    const trail = withVernotAgents(runner, { identity: me, peers });
    await runner.run(new Agent({ name: "p", tools: [quoteTool([])], model: new Scripted([[fc("quote", { lane: "A-B", miles: 1 }, "call_3")], [msg("ok")]]) }), "q");
    await trail.flush();
    const m = await signedMeta(trail.records[0]);
    expect(m["vernot.openai_trace_id"]).toBeUndefined();
    expect(m["vernot.tool_call_id"]).toBe("call_3");
    expect(receipts()).toHaveLength(0);

    setTracingDisabled(true);
    ended.length = 0;
    try {
      const r2 = new Runner();
      const t2 = withVernotAgents(r2, { identity: me, peers }, { tracing: agents });
      await r2.run(new Agent({ name: "p", tools: [quoteTool([])], model: new Scripted([[fc("quote", { lane: "A-B", miles: 1 }, "call_4")], [msg("ok")]]) }), "q");
      await t2.flush();
      await flushAgentsReceiptSpans();
      expect((await signedMeta(t2.records[0]))["vernot.openai_trace_id"]).toBeUndefined();
      expect(ended).toHaveLength(0);
    } finally { setTracingDisabled(false); }
  });

  it("refuses a full stamping trail unless the caller opts in", () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([]), blind: false });
    const trail = new Trail({ identity: me, peers }, { stamper });
    expect(() => withVernotAgents(new Runner(), trail, { tracing: agents })).toThrow(/trace_ids_need_blind/);
    expect(() => withVernotAgents(new Runner(), trail, { tracing: agents, allowTraceIdsToCloud: true })).not.toThrow();
    expect(() => withVernotAgents(new Runner(), trail)).not.toThrow();
  });
});

/** xAI's chat completions endpoint, mocked: one tool call, then an answer. Records each request. */
function fakeXai(requests: { url: string; body: any }[]) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), body });
    const first = requests.length === 1;
    const message = first
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_grok_1", type: "function", function: { name: "quote", arguments: JSON.stringify({ lane: "CHI-DAL", miles: 1000 }) } }] }
      : { role: "assistant", content: "CHI-DAL is $2150.00" };
    return new Response(JSON.stringify({
      id: `chatcmpl-${requests.length}`, object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message, finish_reason: first ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("Grok through xAI's OpenAI compatible API", () => {
  it("the same wrapper signs and links Grok's tool calls", async () => {
    const requests: { url: string; body: any }[] = [], ran: string[] = [], sent: Uint8Array[] = [];
    const client = new OpenAI({ baseURL: "https://api.x.ai/v1", apiKey: "test-key", fetch: fakeXai(requests), maxRetries: 0 });
    const model = new OpenAIChatCompletionsModel(client, "grok-4");
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const runner = new Runner();
    const trail = withVernotAgents(runner, { identity: me, peers }, { stamper, tracing: agents });
    const res = await runner.run(new Agent({ name: "pricing", tools: [quoteTool(ran)], model }), "quote CHI-DAL");
    expect(res.finalOutput).toBe("CHI-DAL is $2150.00");
    expect(ran).toEqual(["CHI-DAL"]);
    expect(requests.map((r) => r.url)).toEqual(["https://api.x.ai/v1/chat/completions", "https://api.x.ai/v1/chat/completions"]);
    expect(requests[0].body.model).toBe("grok-4");
    expect(requests[0].body.tools[0].function.name).toBe("quote");
    expect(requests[1].body.messages.find((m: any) => m.role === "tool").tool_call_id).toBe("call_grok_1");
    await trail.flush();
    await flushAgentsReceiptSpans();

    const [fn] = fnSpans("quote");
    for (const rec of trail.records.filter((r) => r.kind === "tool_call" || r.kind === "tool_result")) {
      expect(await signedMeta(rec)).toMatchObject({ "vernot.openai_span_id": fn.spanId, "vernot.tool_call_id": "call_grok_1" });
    }
    expect(receipts().map((s) => s.parentId)).toEqual([fn.spanId, fn.spanId]);
    expect(ended.some((s) => s.spanData.type === "generation" && (s.spanData as any).model === "grok-4")).toBe(true);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
});
