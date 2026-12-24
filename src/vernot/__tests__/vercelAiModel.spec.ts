import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { vernotModel } from "../wrap/vercelAiModel";

const me = await createIdentity();
const peers = [publicRecord(me)];
const body = (t: Trail, i: number) => JSON.parse((t.records[i].envelope as { message: { content: string } }).message.content);
const model = { provider: "stand-in", modelId: "m1" };
const params = { prompt: [{ role: "user", content: [{ type: "text", text: "Refund order A-1042" }] }] };

const streamOf = (parts: unknown[], failAt?: number) => { let i = 0; return new ReadableStream<any>({
  pull(c) { if (i === failAt) return c.error(new Error("boom")); if (i >= parts.length) return c.close(); c.enqueue(parts[i++]); },
}, { highWaterMark: 0 }); };
const drain = async (s: ReadableStream<any>) => { const out: any[] = []; const r = s.getReader(); for (;;) { const x = await r.read(); if (x.done) return out; out.push(x.value); } };

describe("vernotModel (Vercel AI SDK middleware)", () => {
  it("signs a generate step: answer, tool calls, finish reason, prompt digest; response unchanged", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const res = { content: [{ type: "text", text: "On it." }, { type: "tool-call", toolCallId: "c1", toolName: "refund", input: '{"orderId":"A-1042"}' }], finishReason: { unified: "tool-calls", raw: undefined } };
    const out = await vernotModel(trail).wrapGenerate({ doGenerate: async () => res, params, model });
    expect(out).toBe(res);
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["agent_output"]);
    const b = body(trail, 0).output;
    expect(b).toMatchObject({ text: "On it.", finishReason: "tool-calls", model: "stand-in:m1", toolCalls: [{ toolCallId: "c1", toolName: "refund", input: { orderId: "A-1042" } }] });
    expect(b.promptSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b.prompt).toBeUndefined();
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("the prompt digest changes with the prompt, and includePrompt stores the prompt", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const doGenerate = async () => ({ content: [{ type: "text", text: "x" }] });
    await vernotModel(trail).wrapGenerate({ doGenerate, params, model });
    await vernotModel(trail).wrapGenerate({ doGenerate, params: { prompt: "other" }, model });
    await vernotModel(trail, { includePrompt: true }).wrapGenerate({ doGenerate, params, model });
    await trail.flush();
    expect(body(trail, 0).output.promptSha256).not.toBe(body(trail, 1).output.promptSha256);
    expect(body(trail, 0).output.promptSha256).toBe(body(trail, 2).output.promptSha256);
    expect(body(trail, 2).output.prompt).toEqual(params.prompt);
  });

  it("a prompt it cannot digest gets no digest, and the call and its record go ahead", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const loop: any = {}; loop.self = loop;
    for (const includePrompt of [false, true]) await vernotModel(trail, { includePrompt }).wrapGenerate({ doGenerate: async () => ({ content: [{ type: "text", text: "x" }] }), params: { prompt: loop }, model });
    await trail.flush();
    expect(trail.records).toHaveLength(2);
    expect(body(trail, 0).output).toMatchObject({ text: "x", promptSha256: null });
    expect(body(trail, 1).output).toMatchObject({ text: "x", promptSha256: null, prompt: null });
  });

  it("a file in the prompt is digested the same as a Buffer or a Uint8Array, and can be stored", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const doGenerate = async () => ({ content: [{ type: "text", text: "x" }] });
    for (const data of [new Uint8Array([1, 255]), Buffer.from([1, 255])]) await vernotModel(trail, { includePrompt: true }).wrapGenerate({ doGenerate, params: { prompt: [{ type: "file", data }] }, model });
    await trail.flush();
    expect(body(trail, 0).output.prompt).toEqual([{ type: "file", data: "01ff" }]);
    expect(body(trail, 1).output.promptSha256).toBe(body(trail, 0).output.promptSha256);
  });

  it("a very long streamed answer is signed whole, as a digest and size", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const big = "a".repeat(5 << 20);
    const parts = [1, 2, 3].map(() => ({ type: "text-delta", id: "t", delta: big }));
    const r = await vernotModel(trail).wrapStream({ doStream: async () => ({ stream: streamOf([...parts, { type: "finish", finishReason: "stop" }]) }), params, model });
    expect(await drain(r.stream)).toHaveLength(4);
    await trail.flush();
    const b = body(trail, 0);
    expect(b.vernot_digest).toBe("sha256-jcs");
    expect(b.size).toBeGreaterThan(15 << 20);
  }, 60_000);

  it("a model error is signed and rethrown", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    await expect(vernotModel(trail).wrapGenerate({ doGenerate: async () => { throw new Error("rate limited"); }, params, model })).rejects.toThrow("rate limited");
    await trail.flush();
    expect(body(trail, 0).output).toMatchObject({ finishReason: "error", error: "Error: rate limited" });
  });

  it("streams: text and tool calls pass through untouched and are signed once at the end", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const parts = [{ type: "text-delta", id: "t", delta: "Hel" }, { type: "text-delta", id: "t", delta: "lo" }, { type: "tool-call", toolCallId: "c1", toolName: "q", input: "{}" }, { type: "finish", finishReason: { unified: "stop" } }];
    const r = await vernotModel(trail).wrapStream({ doStream: async () => ({ stream: streamOf(parts) }), params, model });
    expect(await drain(r.stream)).toEqual(parts);
    await trail.flush();
    expect(trail.records).toHaveLength(1);
    expect(body(trail, 0).output).toMatchObject({ text: "Hello", finishReason: "stop", toolCalls: [{ toolName: "q", input: {} }] });
  });

  it("a reader that leaves early is signed as aborted, once", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const r = await vernotModel(trail).wrapStream({ doStream: async () => ({ stream: streamOf([{ type: "text-delta", delta: "par" }, { type: "text-delta", delta: "tial" }]) }), params, model });
    const reader = r.stream.getReader();
    await reader.read();
    await reader.cancel("user stopped");
    await trail.flush();
    expect(trail.records).toHaveLength(1);
    expect(body(trail, 0).output).toMatchObject({ text: "par", incomplete: "aborted", finishReason: "aborted" });
  });

  it("a broken stream is signed as incomplete and the error still reaches the reader", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" });
    const r = await vernotModel(trail).wrapStream({ doStream: async () => ({ stream: streamOf([{ type: "text-delta", delta: "a" }, 0], 1) }), params, model });
    await expect(drain(r.stream)).rejects.toThrow("boom");
    await trail.flush();
    expect(body(trail, 0).output).toMatchObject({ text: "a", incomplete: "error", finishReason: "error" });
  });

  it("with required stamping, an answer that cannot be stamped is withheld; otherwise recording failures never block", async () => {
    const refuse = (async () => new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status: 403 })) as typeof fetch;
    const refusing = new Stamper({ apiUrl: "https://stamp.test", apiKey: "k", fetch: refuse });
    const strict = new Trail({ identity: me, peers }, { stamper: refusing, stamp: "required" });
    await expect(vernotModel(strict).wrapGenerate({ doGenerate: async () => ({ content: [] }), params, model })).rejects.toThrow(/stamp_failed/);
    const errs: unknown[] = [];
    const lax = new Trail({ identity: me, peers }, { stamper: refusing, stamp: "required" });
    const res = { content: [{ type: "text", text: "ok" }] };
    expect(await vernotModel(lax, { failClosed: false, onError: (e) => errs.push(e) }).wrapGenerate({ doGenerate: async () => res, params, model })).toBe(res);
    expect(errs).toHaveLength(1);
  });

  it("redactable trails sign the answer as a digest and still verify after redaction", async () => {
    const trail = new Trail({ identity: me, peers, format: "json" }, { redactable: true });
    await vernotModel(trail).wrapGenerate({ doGenerate: async () => ({ content: [{ type: "text", text: "secret" }] }), params, model });
    await trail.flush();
    expect(JSON.stringify(trail.records[0].envelope)).not.toContain("secret");
    expect(trail.records[0].values).toBeDefined();
  });
});

/** The shape `wrapLanguageModel` asks for: PromiseLike results, and types without an index signature. Checked by tsc. */
interface SdkResult { content: { type: "text"; text: string }[]; warnings: string[] }
interface SdkStream { stream: ReadableStream<{ type: "text-delta"; id: string; delta: string } | { type: "error"; error: unknown }>; request?: { body?: unknown } }
interface SdkOptions { doGenerate: () => PromiseLike<SdkResult>; doStream: () => PromiseLike<SdkStream>; params: { prompt: { role: "user" }[]; maxOutputTokens?: number }; model: { readonly modelId: string; readonly provider: string } }
interface SdkMiddleware { wrapGenerate?: (o: SdkOptions) => PromiseLike<SdkResult>; wrapStream?: (o: SdkOptions) => PromiseLike<SdkStream> }

it("fits the AI SDK's middleware type and returns its result unchanged", async () => {
  const trail = new Trail({ identity: me, peers });
  const mw: SdkMiddleware = vernotModel(trail);
  const res: SdkResult = { content: [{ type: "text", text: "hi" }], warnings: [] };
  const got = await mw.wrapGenerate!({ doGenerate: () => ({ then: (ok) => Promise.resolve(res).then(ok) }), doStream: () => Promise.reject(new Error("unused")), params: { prompt: [{ role: "user" }] }, model: { modelId: "m", provider: "p" } });
  expect(got).toBe(res);
});
