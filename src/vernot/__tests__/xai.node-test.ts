// SPDX-License-Identifier: Apache-2.0
// VERNOT with Grok on the xAI API: the real `openai` client over a mocked fetch (no network, no xAI spend).
import { describe, expect, it } from "vitest";
import OpenAI from "openai";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { VernotGrokVoice, XAI_BASE_URL, runGrokToolCalls, withVernotGrok } from "../wrap/xai";

const me = await createIdentity();
const peers = [publicRecord(me)];
const mkTrail = (o = {}) => new Trail(vernot({ identity: me, peers }), o);
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

function mockClient(replies: Array<(body: any) => Response>) {
  const seen: { url: string; body: any; auth: string | null }[] = [];
  const fetch = async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    seen.push({ url: String(url), body, auth: new Headers(init.headers).get("authorization") });
    return replies.shift()!(body);
  };
  return { seen, client: new OpenAI({ baseURL: XAI_BASE_URL, apiKey: "xai-test", fetch: fetch as any }) };
}
const toolMsg = { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "quote", arguments: '{"lane":"CHI-DAL","miles":1000}' } }] };
const completion = (message: unknown, finish = "stop") => json({ id: "c", object: "chat.completion", created: 1, model: "grok-4", choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const quote = async ({ lane, miles }: any) => `${lane}: $${(2.15 * miles).toFixed(2)}`;

describe("Grok chat completions", () => {
  it("signs the model calls, the tool call and its result; the trail verifies", async () => {
    const trail = mkTrail({ redactable: true });
    const { client, seen } = mockClient([() => completion(toolMsg, "tool_calls"), () => completion({ role: "assistant", content: "CHI-DAL is $2150.00" })]);
    const grok = withVernotGrok(client, trail);
    const messages: any[] = [{ role: "user", content: "quote CHI-DAL" }];
    const tools = [{ type: "function" as const, function: { name: "quote", description: "price a lane", parameters: { type: "object", properties: {} } } }];
    const r1 = await grok.chat.completions.create({ model: "grok-4", messages, tools });
    const outs = await runGrokToolCalls(trail, r1, { quote });
    expect(outs).toEqual([{ role: "tool", tool_call_id: "call_1", content: "CHI-DAL: $2150.00" }]);
    messages.push(r1.choices[0].message, ...outs);
    const r2 = await grok.chat.completions.create({ model: "grok-4", messages, tools });
    expect(r2.choices[0].message.content).toBe("CHI-DAL is $2150.00");
    await trail.seal();
    await trail.flush();
    expect(seen.map((s) => s.url)).toEqual([`${XAI_BASE_URL}/chat/completions`, `${XAI_BASE_URL}/chat/completions`]);
    expect(seen[0].auth).toBe("Bearer xai-test");
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result", "tool_call", "tool_result", "task_result"]);
    const rep = await verifyTrail(trail.records, peers, { requireSealed: true });
    expect(rep.ok, rep.problems.join()).toBe(true);
    expect(JSON.stringify(trail.records[0].values)).toContain("quote CHI-DAL");
  });

  it("a changed record is refused", async () => {
    const trail = mkTrail();
    const { client } = mockClient([() => completion({ role: "assistant", content: "hi" })]);
    await withVernotGrok(client, trail).chat.completions.create({ model: "grok-4", messages: [{ role: "user", content: "amount 1200" }] });
    await trail.seal(); await trail.flush();
    const forged = structuredClone(trail.records);
    const wire = Buffer.from((forged[0].envelope as any).wire, "base64url");
    const at = wire.indexOf(Buffer.from("1200"));
    expect(at).toBeGreaterThan(-1);
    wire[at] = "9".charCodeAt(0);
    (forged[0].envelope as any).wire = wire.toString("base64url");
    expect((await verifyTrail(forged, peers, { requireSealed: true })).ok).toBe(false);
  });

  it("signs a tool that throws, an unknown tool and bad arguments as errors, and stops beforeCall", async () => {
    const trail = mkTrail();
    const msg = { role: "assistant", content: null, tool_calls: [
      { id: "a", type: "function", function: { name: "boom", arguments: "{}" } },
      { id: "b", type: "function", function: { name: "nope", arguments: "{}" } },
      { id: "c", type: "function", function: { name: "quote", arguments: "not json" } },
      { id: "d", type: "function", function: { name: "quote", arguments: '{"lane":"X","miles":1}' } },
    ] };
    const ran: string[] = [];
    const outs = await runGrokToolCalls(trail, msg, { boom: () => { throw new Error("bad"); }, quote: async (a: any) => { ran.push("quote"); return quote(a); } },
      { beforeCall: (n, a: any) => { if (a?.lane === "X") throw new Error("held"); } });
    expect(ran).toEqual([]);
    expect(outs.map((o: any) => o.content)).toEqual(["Error: bad", "Error: unknown_tool: nope", "Error: invalid_arguments: the arguments are not JSON", "Error: held"]);
    await trail.seal(); await trail.flush();
    const rep = await verifyTrail(trail.records, peers, { requireSealed: true });
    expect(rep.ok, rep.problems.join()).toBe(true);
    expect(trail.records.filter((r) => r.kind === "tool_result").length).toBe(4);
  });

  it("signs a failed request as an error and rethrows", async () => {
    const trail = mkTrail();
    const { client } = mockClient([() => new Response('{"error":{"message":"no"}}', { status: 401, headers: { "content-type": "application/json" } })]);
    await expect(withVernotGrok(client, trail, {}).chat.completions.create({ model: "grok-4", messages: [] })).rejects.toThrow();
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
  });

  it("stamp required: a request is not sent when its call could not be stamped", async () => {
    const trail = mkTrail({ stamp: "required", stamper: { blindDefault: true, stamp: async () => ({ status: "failed", reason: "down" }) } as any });
    const { client, seen } = mockClient([() => completion({ role: "assistant", content: "x" })]);
    await expect(withVernotGrok(client, trail).chat.completions.create({ model: "grok-4", messages: [] })).rejects.toThrow();
    expect(seen.length).toBe(0);
  });

  it("streams: passes chunks through and signs the rebuilt reply when the stream ends", async () => {
    const trail = mkTrail({ redactable: true });
    const chunk = (delta: unknown, finish: string | null = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "grok-4", choices: [{ index: 0, delta, finish_reason: finish }] });
    const { client } = mockClient([() => sse([
      chunk({ role: "assistant", content: "Hel" }), chunk({ content: "lo" }),
      chunk({ tool_calls: [{ index: 0, id: "s1", type: "function", function: { name: "quote", arguments: '{"lane":"A",' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"miles":2}' } }] }, "tool_calls"),
    ])]);
    const stream: any = await withVernotGrok(client, trail).chat.completions.create({ model: "grok-4", messages: [], stream: true });
    let n = 0, last: any;
    for await (const c of stream) { n++; last = c; }
    expect(n).toBe(4);
    expect(last.choices[0].finish_reason).toBe("tool_calls");
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
    const out = trail.records[1].values!.output as any[];
    expect(out[0].content).toBe("Hello");
    expect(out[0].tool_calls[0].function.arguments).toBe('{"lane":"A","miles":2}');
  });
});

describe("Grok Responses API", () => {
  it("signs the request, the function_call and its output", async () => {
    const trail = mkTrail();
    const { client, seen } = mockClient([() => json({ id: "r1", object: "response", status: "completed", model: "grok-4", output: [{ type: "function_call", call_id: "fc1", name: "quote", arguments: '{"lane":"CHI","miles":10}', id: "x" }] })]);
    const grok = withVernotGrok(client, trail);
    const r: any = await grok.responses.create({ model: "grok-4", input: "quote" });
    const outs = await runGrokToolCalls(trail, r, { quote });
    expect(outs).toEqual([{ type: "function_call_output", call_id: "fc1", output: "CHI: $21.50" }]);
    await trail.seal(); await trail.flush();
    expect(seen[0].url).toBe(`${XAI_BASE_URL}/responses`);
    expect((await verifyTrail(trail.records, peers, { requireSealed: true })).ok).toBe(true);
  });
});

describe("Grok Voice", () => {
  it("answers a function call and sends one response.create after response.done", async () => {
    const trail = mkTrail();
    const voice = new VernotGrokVoice(trail, { lookup: async ({ id }: any) => ({ balance: 120, id }) });
    const ev = (call_id: string) => ({ type: "response.function_call_arguments.done", name: "lookup", call_id, arguments: '{"id":"A1"}' });
    expect(await voice.handle({ type: "session.updated" })).toEqual([]);
    const a = await voice.handle(ev("v1"));
    const b = await voice.handle(ev("v2"));
    expect(await voice.handle(ev("v1"))).toEqual([]);
    expect(a).toEqual([{ type: "conversation.item.create", item: { type: "function_call_output", call_id: "v1", output: '{"balance":120,"id":"A1"}' } }]);
    expect((b[0] as any).item.call_id).toBe("v2");
    expect(await voice.handle({ type: "response.done" })).toEqual([{ type: "response.create" }]);
    expect(await voice.handle({ type: "response.done" })).toEqual([]);
    await trail.seal(); await trail.flush();
    expect(trail.records.filter((r) => r.kind === "tool_call").length).toBe(2);
    expect((await verifyTrail(trail.records, peers, { requireSealed: true })).ok).toBe(true);
  });

  it("still asks for the answer when response.done arrives while the tool is running", async () => {
    let finish = (_: unknown) => {};
    const voice = new VernotGrokVoice(mkTrail(), { lookup: () => new Promise((r) => { finish = r; }) });
    const sent: any[] = [];
    // The documented socket handler: events are not awaited one after another.
    const onMessage = async (e: unknown) => { for (const o of await voice.handle(e)) sent.push(o); };
    const call = onMessage({ type: "response.function_call_arguments.done", name: "lookup", call_id: "v1", arguments: "{}" });
    const done = onMessage({ type: "response.done" });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([]);
    finish({ balance: 120 });
    await Promise.all([call, done]);
    expect(sent.map((o) => o.type)).toEqual(["conversation.item.create", "response.create"]);
  });
});
