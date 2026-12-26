// SPDX-License-Identifier: Apache-2.0
// vernotCallbacks on the real @langchain/core 1.5.6 and @langchain/langgraph 1.8.1: createReactAgent and a
// StateGraph + ToolNode, driven by a scripted chat model (no network), with the real OTel SDK and a fake
// VERNOT Cloud.
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { tool } from "@langchain/core/tools";
import { MessagesAnnotation, StateGraph, START, END } from "@langchain/langgraph";
import { ToolNode, createReactAgent, toolsCondition } from "@langchain/langgraph/prebuilt";
import { z } from "zod";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { setOtelApi } from "../otel";
import { vernotCallbacks } from "../wrap/langchain";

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

/** A chat model that answers from a script: tool calls first, then text. */
class ScriptedModel extends BaseChatModel {
  constructor(private script: AIMessage[]) { super({}); }
  _llmType() { return "scripted"; }
  bindTools() { return this as any; }
  async _generate(_m: BaseMessage[]): Promise<ChatResult> {
    const message = this.script.shift() ?? new AIMessage("done");
    return { generations: [{ text: String(message.content), message }] };
  }
}

const script = () => [
  new AIMessage({ content: "", tool_calls: [
    { name: "quote", args: { lane: "CHI-DAL", miles: 1000 }, id: "call_q1", type: "tool_call" },
    { name: "fails", args: { x: 1 }, id: "call_f2", type: "tool_call" },
  ] }),
  new AIMessage("CHI-DAL is $2150.00"),
];

function tools(ran: string[]) {
  const quote = tool(async ({ lane, miles }) => { ran.push(lane); return `${lane}: $${(2.15 * miles).toFixed(2)}`; },
    { name: "quote", description: "Price a freight lane.", schema: z.object({ lane: z.string(), miles: z.number() }) });
  const fails = tool(async () => { throw new Error("no rate"); },
    { name: "fails", description: "Always fails.", schema: z.object({ x: z.number() }) });
  return [quote, fails];
}

async function signed(rec: Trail["records"][number]) {
  const r = await vernot({ identity: me, peers }).verify(rec.envelope as never, { from: me.keyId });
  expect(r.verified).toBe(true);
  return r.msg;
}

let receiptIndex = 0;
function fakeCloud(sent: Uint8Array[], status = 200) {
  return (async (u: string, init: RequestInit) => {
    if (String(u).endsWith("/api/vernot/agent/stopped")) return new Response("{}", { status: 404 }); // the question before a call, not a stamp
    sent.push(new Uint8Array(init.body as Uint8Array));
    if (status !== 200) return new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status });
    const receipt = { attestation: { log_id: "c".repeat(64), log_index: receiptIndex++, message_sha256: "d".repeat(64) }, signature: "x" };
    return new Response(JSON.stringify({ stamped: true, receipt }), { status: 200 });
  }) as typeof fetch;
}

/** Checks every call is paired with its result by tool call id and by in_reply_to. */
async function checkPairs(trail: Trail) {
  const msgs = await Promise.all(trail.records.map(signed));
  const calls = msgs.filter((m) => m.type === "tool_call");
  const results = msgs.filter((m) => m.type === "tool_result");
  expect(calls.map((m) => m.metadata["vernot.tool_call_id"]).sort()).toEqual(["call_f2", "call_q1"]);
  for (const c of calls) {
    const r = results.find((x) => x.metadata.in_reply_to === c.id)!;
    expect(r).toBeDefined();
    expect(r.metadata["vernot.tool_call_id"]).toBe(c.metadata["vernot.tool_call_id"]);
    expect(r.metadata["vernot.langchain.run_id"]).toBe(c.metadata["vernot.langchain.run_id"]);
  }
  return { msgs, calls, results };
}

describe("vernotCallbacks on a real LangGraph agent", () => {
  it("createReactAgent: signs each tool call and result, paired by tool call id, with LangChain run ids", async () => {
    const ran: string[] = [];
    // No span and no TRACEPARENT: only the LangChain ids are signed.
    const tp = process.env.TRACEPARENT;
    delete process.env.TRACEPARENT;
    onTestFinished(() => { if (tp !== undefined) process.env.TRACEPARENT = tp; });
    const agent = createReactAgent({ llm: new ScriptedModel(script()), tools: tools(ran) });
    const h = vernotCallbacks({ identity: me, peers, format: "json" });
    let rootRunId = "";
    const out = await agent.invoke({ messages: [{ role: "user", content: "quote CHI-DAL" }] }, {
      callbacks: [h, { handleChainStart: async (_c: unknown, _i: unknown, id: string, parent?: string) => { if (!parent) rootRunId = id; } }],
      configurable: { thread_id: "thread-7" },
    });
    await h.flush();
    expect(out.messages.at(-1)!.content).toBe("CHI-DAL is $2150.00");
    expect(ran).toEqual(["CHI-DAL"]);

    const rep = await verifyTrail(h.trail.records, peers);
    expect(rep.ok).toBe(true);
    expect(h.trail.records.map((r) => r.kind).sort()).toEqual(["agent_output", "tool_call", "tool_call", "tool_result", "tool_result"]);

    const { calls, results } = await checkPairs(h.trail);
    expect(rootRunId).not.toBe("");
    for (const m of [...calls, ...results]) {
      expect(m.metadata["vernot.langchain.trace_id"]).toBe(rootRunId);
      expect(m.metadata["vernot.langchain.run_id"]).toMatch(/^[0-9a-f-]{36}$/);
      expect(m.metadata["vernot.langchain.parent_run_id"]).toMatch(/^[0-9a-f-]{36}$/);
      expect(m.metadata["vernot.langgraph.thread_id"]).toBe("thread-7");
      expect(m.metadata["vernot.langgraph.node"]).toBe("tools");
      expect(m.metadata["vernot.trace_id"]).toBeUndefined();
    }
    const content = results.map((m) => JSON.parse(m.content));
    expect(content).toContainEqual({ output: "CHI-DAL: $2150.00", isError: false });
    expect(content.find((c) => c.isError)?.output).toMatch(/no rate/);
  });

  it("StateGraph + ToolNode, inside an OTel span: signs the span ids and emits a vernot.receipt span per record", async () => {
    const sent: Uint8Array[] = [], ran: string[] = [];
    const model = new ScriptedModel(script());
    const graph = new StateGraph(MessagesAnnotation)
      .addNode("agent", async (s) => ({ messages: [await model.invoke(s.messages)] }))
      .addNode("tools", new ToolNode(tools(ran)))
      .addEdge(START, "agent")
      .addConditionalEdges("agent", toolsCondition, ["tools", END])
      .addEdge("tools", "agent")
      .compile();
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const h = vernotCallbacks({ identity: me, peers }, { stamper });
    const sc = await trace.getTracer("app").startActiveSpan("quote_question", async (root) => {
      try {
        await graph.invoke({ messages: [{ role: "user", content: "quote CHI-DAL" }] }, { callbacks: [h] });
        return root.spanContext();
      } finally { root.end(); }
    });
    await h.flush();
    expect(ran).toEqual(["CHI-DAL"]);
    expect((await verifyTrail(h.trail.records, peers)).ok).toBe(true);
    const { calls, results } = await checkPairs(h.trail);
    for (const m of [...calls, ...results]) {
      expect(m.metadata).toMatchObject({ "vernot.trace_id": sc.traceId, "vernot.span_id": sc.spanId });
    }
    // Blind stamps: Cloud saw neither the trace id nor a run id.
    expect(sent).toHaveLength(5);
    const runId = String(calls[0].metadata["vernot.langchain.run_id"]);
    for (const b of sent) {
      expect(b[0]).toBe(0xb1);
      expect(Buffer.from(b).includes(Buffer.from(sc.traceId))).toBe(false);
      expect(Buffer.from(b).includes(Buffer.from(runId))).toBe(false);
    }
    const receipts = exporter.getFinishedSpans().filter((s) => s.name === "vernot.receipt");
    expect(receipts).toHaveLength(5);
    for (const s of receipts) {
      expect(s.spanContext().traceId).toBe(sc.traceId);
      expect(s.parentSpanContext?.spanId).toBe(sc.spanId);
      expect(s.attributes["vernot.receipt_id"]).toMatch(/^c{64}\/\d+$/);
      expect(s.attributes["vernot.trail_id"]).toBe(h.trail.trailId);
    }
    expect(receipts.filter((s) => s.attributes["vernot.record"] === "call").map((s) => s.attributes["vernot.tool_call_id"]).sort())
      .toEqual(["call_f2", "call_q1"]);
  });

  it("refuses a stamper that sends full messages unless allowTraceIdsToCloud", () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([]), blind: false });
    expect(() => vernotCallbacks({ identity: me, peers }, { stamper })).toThrow(/trace_ids_need_blind/);
    expect(() => vernotCallbacks({ identity: me, peers }, { stamper, allowTraceIdsToCloud: true })).not.toThrow();
  });
});

describe("stamp required on LangGraph", () => {
  const failing = () => new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([], 403) });

  it("the tool does not run; with handleToolErrors false the run stops", async () => {
    const ran: string[] = [];
    const agent = createReactAgent({ llm: new ScriptedModel(script()), tools: new ToolNode(tools(ran), { handleToolErrors: false }) });
    const h = vernotCallbacks({ identity: me, peers }, { stamper: failing(), stamp: "required" });
    expect(h.raiseError && h.awaitHandlers).toBe(true);
    await expect(agent.invoke({ messages: [{ role: "user", content: "quote" }] }, { callbacks: [h] })).rejects.toThrow(/stamp_failed|key_unknown|rejected/);
    expect(ran).toEqual([]);
    expect(h.trail.records.filter((r) => r.kind === "tool_result")).toHaveLength(0);
  });

  it("with ToolNode's default handleToolErrors the tool does not run, the agent sees an error, and the answer fails to stamp", async () => {
    const ran: string[] = [];
    const agent = createReactAgent({ llm: new ScriptedModel(script()), tools: tools(ran) });
    const h = vernotCallbacks({ identity: me, peers }, { stamper: failing(), stamp: "required" });
    const err = await agent.invoke({ messages: [{ role: "user", content: "quote" }] }, { callbacks: [h] }).then(() => null, (e) => e);
    expect(ran).toEqual([]);
    expect(String(err)).toMatch(/stamp_failed|key_unknown|rejected/);
  });

  it("is awaited even with LANGCHAIN_CALLBACKS_BACKGROUND=true", async () => {
    const prev = process.env.LANGCHAIN_CALLBACKS_BACKGROUND;
    process.env.LANGCHAIN_CALLBACKS_BACKGROUND = "true";
    try {
      const ran: string[] = [];
      const agent = createReactAgent({ llm: new ScriptedModel(script()), tools: new ToolNode(tools(ran), { handleToolErrors: false }) });
      const h = vernotCallbacks({ identity: me, peers }, { stamper: failing(), stamp: "required" });
      await expect(agent.invoke({ messages: [{ role: "user", content: "quote" }] }, { callbacks: [h] })).rejects.toThrow();
      expect(ran).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.LANGCHAIN_CALLBACKS_BACKGROUND; else process.env.LANGCHAIN_CALLBACKS_BACKGROUND = prev;
    }
  });

  it("stamps every record before the tool runs when the service answers", async () => {
    const sent: Uint8Array[] = [], ran: string[] = [];
    const agent = createReactAgent({ llm: new ScriptedModel(script()), tools: tools(ran) });
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const h = vernotCallbacks({ identity: me, peers }, { stamper, stamp: "required" });
    await agent.invoke({ messages: [{ role: "user", content: "quote" }] }, { callbacks: [h] });
    expect(ran).toEqual(["CHI-DAL"]);
    expect(h.trail.records.every((r) => r.stamp?.status === "stamped")).toBe(true);
    expect(sent).toHaveLength(h.trail.records.length);
    expect((await verifyTrail(h.trail.records, peers)).ok).toBe(true);
  });
});
