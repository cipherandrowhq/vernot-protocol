import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { vernotTools, type AiSdkToolLike } from "../wrap/vercelAi";

const run = (t: AiSdkToolLike, input: unknown, opts: { toolCallId: string; messages?: unknown[] }) => t.execute!(input, opts) as Promise<unknown>;

const me = await createIdentity();
const peers = [publicRecord(me)];
const content = (t: Trail) => t.records.map((r) => ({ kind: r.kind, body: JSON.parse((r.envelope as { message: { content: string } }).message.content) }));

// Shaped like an AI SDK tool({ description, inputSchema, execute }); the SDK calls execute(input, { toolCallId, messages }).
const quoteTool = (calls: string[]) => ({
  description: "Price a lane",
  inputSchema: { type: "object" },
  execute: async (input: { lane: string; miles: number }) => { calls.push(input.lane); return { price: 2.15 * input.miles }; },
});

describe("vernotTools (Vercel AI SDK)", () => {
  it("signs each call before the tool runs and pairs the result", async () => {
    const calls: string[] = [];
    const trail = new Trail({ identity: me, peers, format: "json" });
    const tools = vernotTools({ quote: quoteTool(calls), clientSide: { description: "asks the user" } }, trail);
    expect(tools.quote.description).toBe("Price a lane");
    expect((tools.clientSide as AiSdkToolLike).execute).toBeUndefined();
    expect(await run(tools.quote, { lane: "CHI-DAL", miles: 100 }, { toolCallId: "c1", messages: [] })).toEqual({ price: 215 });
    await trail.output("CHI-DAL is $215.00");
    await trail.flush();
    expect(calls).toEqual(["CHI-DAL"]);
    expect(content(trail)).toEqual([
      { kind: "tool_call", body: { name: "quote", arguments: { lane: "CHI-DAL", miles: 100 } } },
      { kind: "tool_result", body: { output: { price: 215 }, isError: false } },
      { kind: "agent_output", body: { output: "CHI-DAL is $215.00" } },
    ]);
    const rep = await verifyTrail(trail.records, peers);
    expect(rep.ok).toBe(true);
    expect(rep.unansweredCalls).toEqual([]);
  });

  it("records a tool error and rethrows it", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const tools = vernotTools({ fails: { execute: async () => { throw new Error("no rate"); } } }, trail);
    await expect(run(tools.fails, {}, { toolCallId: "c2" })).rejects.toThrow("no rate");
    await trail.flush();
    expect(content(trail)[1].body).toEqual({ output: "Error: no rate", isError: true });
  });

  it("a streaming tool is recorded with its last value", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const tools = vernotTools({ progress: { execute: async function* () { yield { pct: 50 }; yield { pct: 100, done: true }; } } }, trail);
    const seen: unknown[] = [];
    for await (const x of (tools.progress as AiSdkToolLike).execute!({}, { toolCallId: "s1" }) as AsyncIterable<unknown>) seen.push(x);
    await trail.flush();
    expect(seen).toEqual([{ pct: 50 }, { pct: 100, done: true }]);
    expect(content(trail)[1].body).toEqual({ output: { pct: 100, done: true }, isError: false });
  });

  it("with required stamping, a call that cannot be stamped never runs", async () => {
    const calls: string[] = [];
    const refuse = (async () => new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status: 403 })) as typeof fetch;
    const tools = vernotTools({ quote: quoteTool(calls) }, { identity: me, peers }, {
      stamper: new Stamper({ apiUrl: "https://stamp.test", apiKey: "k", fetch: refuse }), stamp: "required",
    });
    await expect(run(tools.quote, { lane: "CHI-DAL", miles: 1 }, { toolCallId: "c3" })).rejects.toThrow(/stamp_failed/);
    expect(calls).toEqual([]);
  });
});
