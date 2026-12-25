// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for Grok on the xAI API, with no agent framework: model calls and the tools your code runs for Grok are
 * signed into a Trail (hash-chained, optionally stamped by VERNOT Cloud).
 *
 *   const trail = new Trail(v, { redactable: true });
 *   const grok = withVernotGrok(new OpenAI({ baseURL: XAI_BASE_URL, apiKey: process.env.XAI_API_KEY }), trail);
 *   const res = await grok.chat.completions.create({ model: "grok-4", messages, tools });
 *   messages.push(res.choices[0].message, ...await runGrokToolCalls(trail, res, { lookup }));
 *
 * `withVernotGrok` wraps `chat.completions.create` and `responses.create` of any OpenAI compatible client (the
 * `openai` package pointed at xAI, or a client with the same two methods): each request is signed as a call named
 * `llm:<model>` before it is sent and the reply (including the tool calls Grok asks for) as its result, streamed
 * replies once the stream ends. `runGrokToolCalls` signs each tool call before your function runs and its result
 * after, with the call id Grok gave (vernot.grok_call_id), and returns the messages to send back.
 *
 * Grok Voice (the realtime WebSocket): `new VernotGrokVoice(trail, handlers)`; feed it each server event with
 * `handle(event)` and send what it returns. It signs `response.function_call_arguments.done` calls and results.
 * It signs tool calls only: not audio, not transcripts. Not run against the live Voice API.
 *
 * This signs and stamps. It holds or blocks nothing: `beforeCall` runs after the call is signed and before your
 * function, and what it throws stops the function (the error is signed as the result and sent to Grok). With
 * stamp "required" a request is not sent, and a tool does not run, unless its record was stamped. Nothing here
 * imports `openai`, and xAI has not reviewed or endorsed this.
 */
import { ToolRefusedError } from "../toolRefused";
import { Trail, type TrailOptions } from "../trail";
import type { Vernot, VernotConfig } from "../sdk";

export const XAI_BASE_URL = "https://api.x.ai/v1";
export const GROK_CALL_ID_META_KEY = "vernot.grok_call_id";

export interface GrokOptions extends TrailOptions {
  /** Runs after a tool call is signed and before your function; what it throws stops the function. */
  beforeCall?: (name: string, args: unknown) => void | Promise<void>;
}

type Fn = (...a: any[]) => any;
/** The parts of an OpenAI compatible client this file touches. */
export interface GrokClientLike {
  chat?: { completions?: { create: Fn } };
  responses?: { create: Fn };
}
export type GrokHandlers = Record<string, (args: any) => unknown | Promise<unknown>>;

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;
const fatal = (e: unknown) => (e as { code?: string })?.code === "stamp_failed" || String((e as Error)?.message).startsWith("trail_sealed");

function trailOf(v: Vernot | VernotConfig | Trail, opts: GrokOptions): Trail {
  return v instanceof Trail ? v : new Trail(v, opts);
}

let counter = 0;
const llmKey = () => `grok-llm#${++counter}`;

/** What Grok said, as signed: chat messages, or Responses output items. */
const chatReply = (res: any) => (res?.choices ?? []).map((c: any) => c?.message ?? null);
const responsesReply = (res: any) => res?.output ?? [];

async function signedModelCall<T>(trail: Trail, model: string, request: unknown, send: () => Promise<T>, reply: (r: T) => unknown): Promise<T> {
  const key = llmKey();
  await trail.call(key, `llm:${model}`, request);
  let res: T;
  try {
    res = await send();
  } catch (e) {
    await trail.result(key, errorText(e), true);
    throw e;
  }
  await trail.result(key, reply(res), false);
  return res;
}

/** Wraps an async iterable so `done(items, error)` runs once when it ends, fails or is abandoned. */
function tap<T>(stream: any, done: (items: T[], error?: unknown) => Promise<void>): any {
  const items: T[] = [];
  const iterator = () => (async function* () {
    let error: unknown, finished = false;
    try {
      for await (const x of stream) { items.push(x); yield x; }
      finished = true;
    } catch (e) { error = e; throw e; } finally {
      if (!finished && error === undefined) error = new Error("stream_abandoned");
      await done(items, error).catch(() => {});
    }
  })();
  return new Proxy(stream, {
    get(t, p) {
      if (p === Symbol.asyncIterator) return iterator;
      const x = Reflect.get(t, p, t);
      return typeof x === "function" ? x.bind(t) : x;
    },
  });
}

/** Rebuilds the chat messages from streamed chunks (tool calls arrive by index). */
function chatFromChunks(chunks: any[]): unknown {
  const byChoice = new Map<number, { role: string; content: string; calls: Map<number, any> }>();
  for (const ch of chunks) for (const c of ch?.choices ?? []) {
    const m = byChoice.get(c.index ?? 0) ?? { role: "assistant", content: "", calls: new Map() };
    byChoice.set(c.index ?? 0, m);
    const d = c.delta ?? {};
    if (d.role) m.role = d.role;
    if (typeof d.content === "string") m.content += d.content;
    for (const t of d.tool_calls ?? []) {
      const cur = m.calls.get(t.index ?? 0) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
      m.calls.set(t.index ?? 0, cur);
      if (t.id) cur.id = t.id;
      if (t.function?.name) cur.function.name += t.function.name;
      if (t.function?.arguments) cur.function.arguments += t.function.arguments;
    }
  }
  return [...byChoice.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => ({
    role: m.role, content: m.content || null, ...(m.calls.size ? { tool_calls: [...m.calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c) } : {}),
  }));
}

/**
 * Wraps `client.chat.completions.create` and `client.responses.create` in place so every request and reply is
 * signed into the trail, and returns the same client. A trail can be passed in or made from a Vernot.
 */
export function withVernotGrok<C extends GrokClientLike>(client: C, v: Vernot | VernotConfig | Trail, opts: GrokOptions = {}): C {
  const trail = trailOf(v, opts);
  const comp = client.chat?.completions, resp = client.responses;
  if (!comp && !resp) throw new TypeError("withVernotGrok: the client has neither chat.completions.create nor responses.create");
  if (comp) {
    const orig = comp.create.bind(comp);
    comp.create = (params: any, ...rest: any[]) => {
      const model = String(params?.model ?? "grok");
      const request = { model, messages: params?.messages, tools: (params?.tools ?? []).map((t: any) => t?.function?.name ?? t?.name ?? t?.type) };
      if (!params?.stream) return signedModelCall(trail, model, request, () => orig(params, ...rest), chatReply);
      const key = llmKey();
      return trail.call(key, `llm:${model}`, request).then(async () => {
        let stream: any;
        try { stream = await orig(params, ...rest); } catch (e) { await trail.result(key, errorText(e), true); throw e; }
        return tap<any>(stream, async (chunks, error) => {
          await trail.result(key, error ? { error: errorText(error), partial: chatFromChunks(chunks) } : chatFromChunks(chunks), Boolean(error));
        });
      });
    };
  }
  if (resp) {
    const orig = resp.create.bind(resp);
    resp.create = (params: any, ...rest: any[]) => {
      const model = String(params?.model ?? "grok");
      const request = { model, input: params?.input, tools: (params?.tools ?? []).map((t: any) => t?.name ?? t?.type) };
      if (!params?.stream) return signedModelCall(trail, model, request, () => orig(params, ...rest), responsesReply);
      const key = llmKey();
      return trail.call(key, `llm:${model}`, request).then(async () => {
        let stream: any;
        try { stream = await orig(params, ...rest); } catch (e) { await trail.result(key, errorText(e), true); throw e; }
        return tap<any>(stream, async (events, error) => {
          const final = [...events].reverse().find((e) => e?.type === "response.completed")?.response;
          await trail.result(key, error || !final ? { error: error ? errorText(error) : "no_completed_event" } : responsesReply(final), Boolean(error) || !final);
        });
      });
    };
  }
  return client;
}

export interface GrokToolCall { id: string; name: string; arguments: string }
export type GrokToolOutput =
  | { role: "tool"; tool_call_id: string; content: string }
  | { type: "function_call_output"; call_id: string; output: string };

/** The tool calls in a chat completion, a chat message, or a Responses response, and which shape to answer in. */
export function grokToolCalls(src: any): { calls: GrokToolCall[]; shape: "chat" | "responses" } {
  const msg = src?.choices ? src.choices[0]?.message : src;
  if (Array.isArray(msg?.tool_calls)) {
    return { shape: "chat", calls: msg.tool_calls.filter((c: any) => c?.type === undefined || c.type === "function")
      .map((c: any) => ({ id: String(c.id), name: String(c.function?.name ?? ""), arguments: String(c.function?.arguments ?? "") })) };
  }
  const items: any[] = Array.isArray(src?.output) ? src.output : Array.isArray(src) ? src : [];
  return { shape: "responses", calls: items.filter((i) => i?.type === "function_call")
    .map((i) => ({ id: String(i.call_id ?? i.id), name: String(i.name ?? ""), arguments: String(i.arguments ?? "") })) };
}

const asText = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x ?? null));

/** Signs a call before it runs. Returns the refusal for the model when it is over the trail's spending limit. */
async function signCall(trail: Trail, call: GrokToolCall, args: unknown): Promise<string | undefined> {
  try {
    await trail.call(call.id, call.name, args, { [GROK_CALL_ID_META_KEY]: call.id });
    return undefined;
  } catch (e) {
    if (e instanceof ToolRefusedError) return e.message;
    throw e;
  }
}

async function runOne(trail: Trail, call: GrokToolCall, args: unknown, bad: boolean, handlers: GrokHandlers, before: GrokOptions["beforeCall"]): Promise<{ out: unknown; isError: boolean }> {
  const meta = { [GROK_CALL_ID_META_KEY]: call.id };
  const fn = handlers[call.name];
  let out: unknown, isError = false;
  try {
    if (bad) throw new Error("invalid_arguments: the arguments are not JSON");
    if (!fn) throw new Error(`unknown_tool: ${call.name}`);
    await before?.(call.name, args);
    out = await fn(args);
  } catch (e) {
    if (fatal(e)) throw e;
    out = errorText(e);
    isError = true;
  }
  await trail.result(call.id, out, isError, meta);
  return { out, isError };
}

/**
 * Signs and runs the tool calls Grok asked for in `src` (a chat completion or message, or a Responses response) with
 * your `handlers` (tool name to function), and returns the messages to send back, in the shape of `src`. A handler
 * that throws is signed and sent to Grok as an error text. Calls are signed in order before any handler runs;
 * handlers then run together.
 */
export async function runGrokToolCalls(v: Vernot | VernotConfig | Trail, src: unknown, handlers: GrokHandlers, opts: GrokOptions = {}): Promise<GrokToolOutput[]> {
  const trail = trailOf(v, opts);
  const { calls, shape } = grokToolCalls(src);
  const parsed = calls.map((c) => {
    try { return { args: JSON.parse(c.arguments || "{}"), bad: false }; } catch { return { args: { input: c.arguments }, bad: true }; }
  });
  const refused: (string | undefined)[] = [];
  for (let i = 0; i < calls.length; i++) refused.push(await signCall(trail, calls[i], parsed[i].args));
  const done = await Promise.all(calls.map(async (c, i) => (refused[i] !== undefined ? { out: refused[i] } : runOne(trail, c, parsed[i].args, parsed[i].bad, handlers, opts.beforeCall))));
  return calls.map((c, i) => (shape === "chat"
    ? { role: "tool" as const, tool_call_id: c.id, content: asText(done[i].out) }
    : { type: "function_call_output" as const, call_id: c.id, output: asText(done[i].out) }));
}

/**
 * Grok Voice tool calls, for the realtime WebSocket (wss://api.x.ai/v1/realtime). Transport agnostic: you own the
 * socket. Give each parsed server event to `handle` and send every event it returns:
 *   ws.on("message", async (raw) => { for (const e of await voice.handle(JSON.parse(String(raw)))) ws.send(JSON.stringify(e)); });
 * A `response.function_call_arguments.done` event is signed and run, and answered with a
 * `conversation.item.create` holding the `function_call_output`; the next `response.done` is answered with one
 * `response.create` (so parallel calls get all their outputs first). Other events return nothing.
 */
export class VernotGrokVoice {
  private seen = new Set<string>();
  private pending = 0;
  private running = new Set<Promise<unknown>>();
  readonly trail: Trail;
  constructor(v: Vernot | VernotConfig | Trail, private readonly handlers: GrokHandlers, private readonly opts: GrokOptions = {}) {
    this.trail = trailOf(v, opts);
  }

  async handle(event: any): Promise<unknown[]> {
    if (event?.type === "response.function_call_arguments.done") {
      const call: GrokToolCall = { id: String(event.call_id), name: String(event.name ?? ""), arguments: String(event.arguments ?? "") };
      if (this.seen.has(call.id)) return [];
      this.seen.add(call.id);
      const work = this.run(call);
      this.running.add(work);
      try { return await work; } finally { this.running.delete(work); }
    }
    if (event?.type === "response.done") {
      // Sockets do not wait for a handler, so this can arrive while a tool still runs: its output has to go out before the
      // answer is asked for. The timer lets the caller send that output first.
      if (this.running.size) {
        await Promise.allSettled([...this.running]);
        await new Promise((r) => setTimeout(r, 0));
      }
      if (this.pending > 0) {
        this.pending = 0;
        return [{ type: "response.create" }];
      }
    }
    return [];
  }

  private async run(call: GrokToolCall): Promise<unknown[]> {
    let args: unknown, bad = false;
    try { args = JSON.parse(call.arguments || "{}"); } catch { args = { input: call.arguments }; bad = true; }
    const refused = await signCall(this.trail, call, args);
    const { out } = refused !== undefined ? { out: refused } : await runOne(this.trail, call, args, bad, this.handlers, this.opts.beforeCall);
    this.pending++;
    return [{ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.id, output: asText(out) } }];
  }
}
