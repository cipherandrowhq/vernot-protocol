// SPDX-License-Identifier: Apache-2.0
// VERNOT with the Anthropic SDK's OpenTelemetry spans: the real SDK tool runner over a mocked HTTP API
// (no network, no API spend), the real OTel SDK, and a mocked VERNOT Cloud.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { betaAgentToolset20260401 } from "@anthropic-ai/sdk/tools/agent-toolset/node";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { spendLimit } from "../spendLimit";
import { setOtelApi } from "../otel";
import { claudeSessionRecorder, flushClaudeReceiptSpans, runClaudeToolUse, vernotClaudeTools } from "../wrap/anthropic";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});
afterAll(() => { trace.disable(); context.disable(); propagation.disable(); setOtelApi(undefined); });
beforeEach(() => exporter.reset());

const me = await createIdentity();
const peers = [publicRecord(me)];
const spans = () => exporter.getFinishedSpans();
const attrs = (name: string) => spans().find((s) => s.name === name)?.attributes ?? {};

/** The trail record's signed message (verified with the agent's key). */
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

/** A Messages API that asks for one get_weather call, then answers. Records each request. */
function fakeClaude(requests: { headers: Headers; body: any }[]) {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ headers: new Headers(init?.headers), body });
    const first = requests.length === 1;
    const msg = {
      id: `msg_${requests.length}`, type: "message", role: "assistant", model: body.model,
      content: first
        ? [{ type: "tool_use", id: "toolu_01A", name: "get_weather", input: { city: "San Francisco" } }]
        : [{ type: "text", text: "Fog, 18 C." }],
      stop_reason: first ? "tool_use" : "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    return new Response(JSON.stringify(msg), { status: 200, headers: { "content-type": "application/json", "request-id": `req_${requests.length}` } });
  }) as typeof fetch;
}

const weather = (ran: string[]) => betaTool({
  name: "get_weather",
  description: "Get the current weather for a city.",
  inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  run: async ({ city }) => { ran.push(city); return JSON.stringify({ city, temp_c: 18, conditions: "fog" }); },
});

describe("vernotClaudeTools with the Messages tool runner", () => {
  it("signs the tool span's ids and tool_use id, and puts the receipts on the tool span (stamp required)", async () => {
    const requests: { headers: Headers; body: any }[] = [], sent: Uint8Array[] = [], ran: string[] = [];
    const client = new Anthropic({ apiKey: "test-key", fetch: fakeClaude(requests), maxRetries: 0 });
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });

    const final = await trace.getTracer("app").startActiveSpan("weather_question", async (root) => {
      try {
        return await client.beta.messages.toolRunner({
          model: "claude-opus-5-5", max_tokens: 500,
          messages: [{ role: "user", content: "Weather in San Francisco?" }],
          tools: vernotClaudeTools([weather(ran)], trail),
        });
      } finally { root.end(); }
    });
    expect(final.content[0]).toMatchObject({ type: "text", text: "Fog, 18 C." });
    expect(ran).toEqual(["San Francisco"]);

    // The SDK's own tool span, with VERNOT's links on it.
    const tool = spans().find((s) => s.name === "anthropic.custom_tool_use get_weather")!;
    expect(tool).toBeDefined();
    expect(tool.attributes["gen_ai.tool.call.id"]).toBe("toolu_01A");
    const [call, result] = trail.records;
    expect(tool.attributes).toMatchObject({
      "vernot.trail_id": trail.trailId,
      "vernot.call_sha256": call.wire_sha256,
      "vernot.result_sha256": result.wire_sha256,
      "vernot.stamp_status": "stamped",
      "vernot.receipt_id": `${"c".repeat(64)}/${(call.stamp!.receipt as any).attestation.log_index}`,
      "vernot.result_receipt_id": `${"c".repeat(64)}/${(result.stamp!.receipt as any).attestation.log_index}`,
    });

    // The signed records point back at that span.
    const sc = tool.spanContext();
    for (const rec of [call, result]) {
      expect((await signed(rec)).metadata).toMatchObject({ "vernot.trace_id": sc.traceId, "vernot.span_id": sc.spanId, "vernot.tool_use_id": "toolu_01A" });
    }
    // The second request to Claude went out with a traceparent in the same trace.
    expect(requests[1].headers.get("traceparent")).toMatch(new RegExp(`^00-${sc.traceId}-`));
    // Blind stamps: Cloud never saw the ids.
    expect(sent).toHaveLength(2);
    for (const b of sent) {
      expect(b[0]).toBe(0xb1);
      expect(Buffer.from(b).includes(Buffer.from(sc.traceId))).toBe(false);
    }
    // No tool arguments or results on the span (metadata only is the SDK default).
    expect(Object.keys(tool.attributes).some((k) => k.startsWith("gen_ai.tool.call.arguments"))).toBe(false);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("best effort without the stop check: the tool does not wait for Cloud, and each receipt arrives as a vernot.receipt child span", async () => {
    const requests: { headers: Headers; body: any }[] = [], sent: Uint8Array[] = [], ran: string[] = [];
    const client = new Anthropic({ apiKey: "test-key", fetch: fakeClaude(requests), maxRetries: 0 });
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent, 30) });
    const trail = new Trail({ identity: me, peers }, { stamper, stopCheck: false });
    await client.beta.messages.toolRunner({
      model: "claude-opus-5-5", max_tokens: 500, messages: [{ role: "user", content: "Weather?" }],
      tools: vernotClaudeTools([weather(ran)], trail),
    });
    const tool = spans().find((s) => s.name === "anthropic.custom_tool_use get_weather")!;
    expect(tool.attributes["vernot.receipt_id"]).toBeUndefined(); // the span ended before Cloud answered
    await trail.flush();
    await flushClaudeReceiptSpans();
    const receipts = spans().filter((s) => s.name === "vernot.receipt");
    expect(receipts.map((s) => s.attributes["vernot.record"]).sort()).toEqual(["call", "result"]);
    for (const r of receipts) {
      expect(r.spanContext().traceId).toBe(tool.spanContext().traceId);
      expect(r.parentSpanContext?.spanId).toBe(tool.spanContext().spanId);
      expect(r.attributes["vernot.receipt_id"]).toMatch(/^c{64}\/\d+$/);
      expect(trail.records.map((x) => x.wire_sha256)).toContain(r.attributes["vernot.wire_sha256"]);
    }
  });

  it("best effort by default: the call's receipt is on the tool span, and only the result's arrives late", async () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([], 30) });
    const trail = new Trail({ identity: me, peers }, { stamper });
    await new Anthropic({ apiKey: "test-key", fetch: fakeClaude([]), maxRetries: 0 }).beta.messages.toolRunner({
      model: "claude-opus-5-5", max_tokens: 500, messages: [{ role: "user", content: "Weather?" }],
      tools: vernotClaudeTools([weather([])], trail),
    });
    const tool = spans().find((s) => s.name === "anthropic.custom_tool_use get_weather")!;
    expect(tool.attributes["vernot.receipt_id"]).toMatch(/^c{64}\/\d+$/);
    expect(tool.attributes["vernot.result_receipt_id"]).toBeUndefined();
    await trail.flush();
    await flushClaudeReceiptSpans();
    expect(spans().filter((s) => s.name === "vernot.receipt").map((s) => s.attributes["vernot.record"])).toEqual(["result"]);
  });

  it("refuses a full stamping trail unless the caller opts in", () => {
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([]), blind: false });
    const trail = new Trail({ identity: me, peers }, { stamper });
    expect(() => vernotClaudeTools([weather([])], trail)).toThrow(/trace_ids_need_blind/);
    expect(() => vernotClaudeTools([weather([])], trail, { allowTraceIdsToCloud: true })).not.toThrow();
  });

  it("a tool that throws is signed as an error and the runner reports it to Claude", async () => {
    const requests: { headers: Headers; body: any }[] = [];
    const client = new Anthropic({ apiKey: "test-key", fetch: fakeClaude(requests), maxRetries: 0 });
    const trail = new Trail({ identity: me, peers });
    const broken = betaTool({ name: "get_weather", description: "x", inputSchema: { type: "object", properties: {} }, run: async () => { throw new Error("no data"); } });
    await client.beta.messages.toolRunner({ model: "claude-opus-5-5", max_tokens: 50, messages: [{ role: "user", content: "?" }], tools: vernotClaudeTools([broken], trail) });
    await trail.flush();
    expect(JSON.parse((await signed(trail.records[1])).content)).toEqual({ output: "Error: no data", isError: true });
    const sentBack = requests[1].body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
    expect(sentBack.find((b: any) => b.type === "tool_result")).toMatchObject({ type: "tool_result", tool_use_id: "toolu_01A", is_error: true });
  });
});

/** A Managed Agents session that asks for one custom tool, then ends. Records each request. */
function fakeSession(log: { method: string; path: string; headers: Headers; body?: string }[]) {
  let streams = 0;
  const now = () => new Date().toISOString();
  const sse = (evs: unknown[]) => new Response(evs.map((e) => `event: message\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url)), method = init?.method ?? "GET";
    log.push({ method, path: u.pathname, headers: new Headers(init?.headers), body: init?.body ? String(init.body) : undefined });
    if (u.pathname.endsWith("/events/stream")) {
      return ++streams === 1
        ? sse([
          { type: "agent.custom_tool_use", id: "sevt_01", name: "get_latest_version", input: { package: "acme-billing" }, processed_at: now() },
          { type: "session.status_idle", id: "sevt_02", stop_reason: { type: "requires_action", event_ids: ["sevt_01"] }, processed_at: now() },
        ])
        : sse([{ type: "session.status_terminated", id: "sevt_09", processed_at: now() }]);
    }
    if (u.pathname.endsWith("/events") && method === "POST") return json({ data: [] });
    if (u.pathname.endsWith("/events")) return json({ data: [], has_more: false, first_id: null, last_id: null });
    return json({ id: "sesn_01", type: "session", status: "running" });
  }) as typeof fetch;
}

describe("vernotClaudeTools with the Managed Agents session tool runner", () => {
  it("signs the session's custom tool call under the SDK's tool span and posts the result", async () => {
    const log: { method: string; path: string; headers: Headers; body?: string }[] = [], sent: Uint8Array[] = [];
    const client = new Anthropic({ apiKey: "test-key", fetch: fakeSession(log), maxRetries: 0 });
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const lookup = betaTool({
      name: "get_latest_version", description: "Latest version of a package.",
      inputSchema: { type: "object", properties: { package: { type: "string" } }, required: ["package"] },
      run: async ({ package: p }) => JSON.stringify({ package: p, version: "4.2.0" }),
    });
    const calls: { toolUseId: string }[] = [];
    await trace.getTracer("app").startActiveSpan("handle_ticket", async (root) => {
      try {
        for await (const c of client.beta.sessions.events.toolRunner("sesn_01", {
          tools: vernotClaudeTools([lookup], trail, { sessionId: "sesn_01" }), maxIdleMs: 200,
        })) calls.push(c);
      } finally { root.end(); }
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ toolUseId: "sevt_01", posted: true, isError: false });

    const tool = spans().find((s) => s.name === "anthropic.custom_tool_use get_latest_version")!;
    expect(tool.attributes).toMatchObject({
      "anthropic.session.id": "sesn_01", "gen_ai.tool.call.id": "sevt_01",
      "vernot.trail_id": trail.trailId, "vernot.call_sha256": trail.records[0].wire_sha256, "vernot.stamp_status": "stamped",
    });
    expect((await signed(trail.records[0])).metadata).toMatchObject({
      "vernot.trace_id": tool.spanContext().traceId, "vernot.span_id": tool.spanContext().spanId,
      "vernot.tool_use_id": "sevt_01", "vernot.claude_session_id": "sesn_01",
    });
    // The result went back to the session with a traceparent, so the API can parent its next turn.
    const post = log.find((r) => r.method === "POST")!;
    expect(JSON.parse(post.body!).events[0]).toMatchObject({ type: "user.custom_tool_result", custom_tool_use_id: "sevt_01" });
    expect(post.headers.get("traceparent")).toMatch(new RegExp(`^00-${tool.spanContext().traceId}-`));
  });
});

describe("vernotClaudeTools around the SDK's own built-in tools (a self-hosted sandbox)", () => {
  it("signs bash and write before they run, and a stopped agent's bash never runs", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "vernot-ma-")), trail = new Trail({ identity: me, peers });
    const [bash, write] = ["bash", "write"].map((n) => vernotClaudeTools(betaAgentToolset20260401({ workdir }), trail).find((t) => "name" in t && t.name === n)!);
    const use = (id: string, name: string) => ({ toolUse: { type: "agent.tool_use", id, name, input: {} } }) as never;
    await write.run({ file_path: "a.txt", content: "hello" } as never, use("e1", "write"));
    expect(JSON.stringify(await bash.run({ command: "cat a.txt" } as never, use("e2", "bash")))).toContain("hello");
    const cloud = (async (u: string) => Response.json(String(u).endsWith("/agent/stopped") ? { stopped: true } : { stamped: true, receipt: {} })) as typeof fetch;
    const stopped = new Trail({ identity: me, peers }, { stamper: new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: cloud }) });
    const held = vernotClaudeTools(betaAgentToolset20260401({ workdir }), stopped).find((t) => "name" in t && t.name === "bash")!;
    await expect(held.run({ command: "touch ran.txt" } as never, use("e3", "bash"))).rejects.toThrow(/agent_stopped/);
    expect(existsSync(join(workdir, "ran.txt"))).toBe(false);
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
    await bash.close?.();
  });
});

describe("vernotClaudeTools when the runner gives up on a call", () => {
  it("does not run a tool whose call was cancelled while it waited to be stamped, and signs that", async () => {
    const stop = new AbortController(), ran: string[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud([], 40) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const [tool] = vernotClaudeTools([weather(ran)], trail);
    const running = tool.run({ city: "Oslo" }, { toolUse: { type: "agent.custom_tool_use", id: "sevt_01", name: "get_weather", input: {} }, signal: stop.signal } as never);
    stop.abort();
    await expect(running).rejects.toThrow(/^call_cancelled/);
    expect(ran).toEqual([]);
    const result = JSON.parse((await signed(trail.records[1])).content);
    expect(result.isError).toBe(true);
    expect(result.output).toContain("The call did not run.");
  });
});

describe("runClaudeToolUse (your own loop)", () => {
  it("answers a Managed Agents custom tool use inside an execute_tool span, linked both ways", async () => {
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent) });
    const trail = new Trail({ identity: me, peers }, { stamper, stamp: "required" });
    const event = { type: "agent.custom_tool_use", id: "sevt_01", name: "get_latest_version", input: { package: "acme-billing" }, evaluated_permission: "allow" };
    const out = await trace.getTracer("app").startActiveSpan("handle_ticket", async (root) => {
      try { return await runClaudeToolUse(trail, event, ({ package: p }) => ({ package: p, version: "4.2.0" }), { sessionId: "sesn_01" }); }
      finally { root.end(); }
    });
    expect(out).toEqual({ type: "user.custom_tool_result", custom_tool_use_id: "sevt_01", content: [{ type: "text", text: '{"package":"acme-billing","version":"4.2.0"}' }] });
    const span = spans().find((s) => s.name === "execute_tool get_latest_version")!;
    expect(span.parentSpanContext?.spanId).toBe(spans().find((s) => s.name === "handle_ticket")!.spanContext().spanId);
    expect(span.attributes).toMatchObject({
      "gen_ai.operation.name": "execute_tool", "gen_ai.tool.call.id": "sevt_01", "anthropic.session.id": "sesn_01",
      "vernot.trail_id": trail.trailId, "vernot.stamp_status": "stamped", "vernot.result_stamp_status": "stamped",
    });
    const m = await signed(trail.records[0]);
    expect(m.metadata).toMatchObject({
      "vernot.trace_id": span.spanContext().traceId, "vernot.span_id": span.spanContext().spanId,
      "vernot.tool_use_id": "sevt_01", "vernot.claude_session_id": "sesn_01",
    });
  });

  it("never runs or signs a call that Claude's permission policy denied, or that still waits for a person", async () => {
    const trail = new Trail({ identity: me, peers });
    const ran: string[] = [];
    const event = (evaluated_permission: string) => ({ type: "agent.custom_tool_use", id: "sevt_01", name: "refund", input: {}, evaluated_permission });
    const run = (p: string, opts = {}) => runClaudeToolUse(trail, event(p), () => { ran.push(p); return "ok"; }, opts);
    await expect(run("deny")).rejects.toThrow(/^claude_permission_denied/);
    await expect(run("deny", { confirmed: true })).rejects.toThrow(/^claude_permission_denied/);
    await expect(run("ask")).rejects.toThrow(/^claude_permission_needed/);
    await expect(run("something_new")).rejects.toThrow(/^claude_permission_needed/);
    expect(ran).toEqual([]);
    expect(trail.records).toHaveLength(0);
    expect(spans()).toHaveLength(0);
    const undecided = { type: "agent.custom_tool_use", id: "sevt_02", name: "refund", input: {} }; // the server may have refused it
    await expect(runClaudeToolUse(trail, undecided, () => { ran.push("undecided"); })).rejects.toThrow(/^claude_permission_needed/);
    expect(ran).toEqual([]);
    expect(await run("ask", { confirmed: true })).toMatchObject({ type: "user.custom_tool_result" });
    expect(await run("allow")).toMatchObject({ type: "user.custom_tool_result" });
    expect(ran).toEqual(["ask", "allow"]);
  });

  it("answers a Messages tool_use block, and turns a thrown error into an error result", async () => {
    const trail = new Trail({ identity: me, peers });
    const block = { type: "tool_use", id: "toolu_9", name: "lookup", input: { q: "x" } };
    expect(await runClaudeToolUse(trail, block, () => "found")).toEqual({ type: "tool_result", tool_use_id: "toolu_9", content: "found" });
    expect(await runClaudeToolUse(trail, block, () => { throw new Error("down"); })).toEqual({ type: "tool_result", tool_use_id: "toolu_9", content: "Error: down", is_error: true });
    expect(spans().find((s) => s.name === "execute_tool lookup" && s.status.code === 2)).toBeDefined();
    await trail.flush();
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("works with OpenTelemetry off: records still signed, no spans", async () => {
    const trail = new Trail({ identity: me, peers });
    const out = await runClaudeToolUse(trail, { type: "agent.tool_use", id: "t1", name: "bash", input: {}, evaluated_permission: "allow" }, () => "ok", { api: null });
    expect(out).toEqual({ type: "user.tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }] });
    expect(spans()).toHaveLength(0);
    await trail.flush();
    expect(trail.records).toHaveLength(2);
  });
});

describe("claudeSessionRecorder (tools that Anthropic runs)", () => {
  it("signs each reported call and result once, labelled as reported, and leaves your own tools alone", async () => {
    const trail = new Trail({ identity: me, peers }), record = claudeSessionRecorder(trail, { sessionId: "sesn_01" });
    const text = (t: string) => [{ type: "text", text: t }];
    const events = [
      { type: "user.message", id: "e0" },
      { type: "agent.tool_use", id: "e1", name: "bash", input: { command: "ls" } },
      { type: "agent.mcp_tool_use", id: "e2", name: "vernot_limits", input: {}, mcp_server_name: "vernot" },
      { type: "agent.tool_result", id: "e3", tool_use_id: "e1", content: text("a.txt") },
      { type: "agent.mcp_tool_result", id: "e4", mcp_tool_use_id: "e2", content: text("no access"), is_error: true },
      { type: "agent.custom_tool_use", id: "e5", name: "refund", input: {}, evaluated_permission: "allow" },
      { type: "user.custom_tool_result", id: "e6", custom_tool_use_id: "e5", content: text("done") },
      { type: "agent.tool_use", id: "e7", name: "bash", input: { command: "still running" } },
    ];
    for (const e of [...events, ...events]) await record(e); // read again after a reconnect
    await trail.flush();
    const got = await Promise.all(trail.records.map(signed));
    expect(got.map((m) => [m.type, JSON.parse(m.content).name ?? JSON.parse(m.content).isError])).toEqual([
      ["tool_call", "bash"], ["tool_result", false], ["tool_call", "mcp__vernot__vernot_limits"], ["tool_result", true],
    ]);
    expect(got[0].metadata).toMatchObject({ "vernot.reported_by": "claude.session_events", "vernot.tool_use_id": "e1", "vernot.claude_session_id": "sesn_01" });
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  const bash = [
    { type: "agent.tool_use", id: "e1", name: "bash", input: { command: "ls" } },
    { type: "agent.tool_result", id: "e2", tool_use_id: "e1", content: [] },
  ];
  const kinds = (t: Trail) => t.records.map((r) => r.kind);

  it("records a connector call over your own limit as it was, and counts nothing", async () => {
    const limit = spendLimit({ tools: { pay: "amount" }, perCall: 100, perDay: 150, name: "t", memory: true });
    const trail = new Trail({ identity: me, peers }, { limit }), record = claudeSessionRecorder(trail);
    await record({ type: "agent.mcp_tool_use", id: "p1", name: "pay", input: { amount: 500 }, mcp_server_name: "shop" });
    await record({ type: "agent.mcp_tool_result", id: "p2", mcp_tool_use_id: "p1", content: [{ type: "text", text: "paid 500" }] });
    expect((await signed(trail.records[1])).content).toContain("paid 500");
    expect(limit.status().day?.spent).toBe(0);
  });

  it("adds only the missing result when the events are read again after a failed stamp, or by a new process", async () => {
    const down = (async () => new Response("no", { status: 400 })) as typeof fetch;
    const trail = new Trail({ identity: me, peers }, { stamper: new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: down }), stamp: "required" });
    const record = claudeSessionRecorder(trail);
    await record(bash[0]);
    await expect(record(bash[1])).rejects.toThrow(/stamp_failed/);
    expect(kinds(trail)).toEqual(["tool_call"]);
    const again = await Trail.resume({ identity: me, peers }, trail.records);
    for (const r of [claudeSessionRecorder(again), claudeSessionRecorder(again)]) for (const e of bash) await r(e);
    expect(kinds(again)).toEqual(["tool_call", "tool_result"]);
    const later = await Trail.resume({ identity: me, peers }, again.records), last = claudeSessionRecorder(later);
    for (const e of bash) await last(e);
    expect(later.records).toHaveLength(2);
    expect((await verifyTrail(later.records, peers)).ok).toBe(true);
    for (const e of bash) await record(e).catch(() => {}); // and in the process where it failed
    expect(kinds(trail)).toEqual(["tool_call", "tool_result"]);
  });

  it("leaves your own running tool alone when Anthropic closes its call, and records one a person denied", async () => {
    const trail = new Trail({ identity: me, peers }), record = claudeSessionRecorder(trail);
    const use = (id: string, evaluated_permission: string) => ({ type: "agent.custom_tool_use", id, name: "pay", input: {}, evaluated_permission });
    const closed = (id: string) => ({ type: "agent.tool_result", id: `${id}-r`, tool_use_id: id, content: [], is_error: true });
    await record(use("mine", "allow"));
    await runClaudeToolUse(trail, use("mine", "allow"), async () => { await record(closed("mine")); return "paid"; });
    expect(kinds(trail)).toEqual(["tool_call", "tool_result"]);
    for (const e of [use("no", "ask"), { type: "user.tool_confirmation", id: "c", tool_use_id: "no", result: "deny" }, closed("no")]) await record(e);
    expect(kinds(trail)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("keeps a call whose result could not be signed, and adds it when the events are read again", async () => {
    const trail = new Trail({ identity: me, peers }), record = claudeSessionRecorder(trail);
    let fail = true;
    const append = (trail as any).append.bind(trail);
    (trail as any).append = (kind: string, ...a: unknown[]) => kind === "tool_result" && fail ? Promise.reject(new Error("signer down")) : append(kind, ...a);
    await record(bash[0]);
    await expect(record(bash[1])).rejects.toThrow(/signer down/);
    fail = false;
    for (const e of bash) await record(e);
    expect(kinds(trail)).toEqual(["tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
    expect((await signed(trail.records[1])).metadata.in_reply_to).toBe((await signed(trail.records[0])).id);
  });

  it("records a call Anthropic refused without saying why, and never runs a bash that has no decision", async () => {
    const trail = new Trail({ identity: me, peers }), record = claudeSessionRecorder(trail), ran: string[] = [];
    await expect(runClaudeToolUse(trail, bash[0] as never, () => ran.push("bash"))).rejects.toThrow(/^claude_permission_needed/);
    await record({ type: "agent.custom_tool_use", id: "c1", name: "pay", input: {} });
    await record({ type: "agent.tool_result", id: "c2", tool_use_id: "c1", content: [{ type: "text", text: "refused" }], is_error: true });
    expect(ran).toEqual([]);
    expect(kinds(trail)).toEqual(["tool_call", "tool_result"]);
    for (const e of [{ type: "agent.custom_tool_use", id: "d1", name: "pay", input: {}, evaluated_permission: "ask" }, { type: "user.tool_confirmation", id: "d2", tool_use_id: "d1", result: "allow" },
      { type: "agent.tool_result", id: "d3", tool_use_id: "d1", content: [], is_error: true }]) await record(e);
    expect(kinds(trail)).toEqual(["tool_call", "tool_result"]); // a person allowed it, so it may be running here
  });

  it("does not call a bash that ran on this machine Anthropic's, also after a restart", async () => {
    const trail = new Trail({ identity: me, peers }), record = claudeSessionRecorder(trail), use = { ...bash[0], evaluated_permission: "allow" } as never;
    await record(use);
    await runClaudeToolUse(trail, use, async () => { await record(bash[1]); return "ok"; });
    const again = await Trail.resume({ identity: me, peers }, trail.records), later = claudeSessionRecorder(again);
    for (const e of bash) await later(e);
    expect(kinds(again)).toEqual(["tool_call", "tool_result"]);
  });
});
