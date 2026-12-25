// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for the Google Gen AI SDK (`@google/genai`, Gemini) outside ADK: each function call Gemini asks for
 * and each result your code returns is signed into a Trail, linked to OpenTelemetry when it is there.
 *
 *   const trail = new Trail(v, { stamper, stamp: "required" });
 *   // Automatic function calling: the SDK runs CallableTools in config.tools
 *   const tool = vernotGeminiTool([{ declaration: weatherDecl, run: getWeather }], trail);
 *   await ai.models.generateContent({ model, contents, config: { tools: [tool] } });
 *   // or wrap a CallableTool you already have (mcpToTool(client), your own)
 *   const signed = vernotGeminiTool(mcpToTool(client), trail);
 *   // Your own loop
 *   const parts = await runGeminiFunctionCalls(response, { get_weather: getWeather }, trail);
 *
 * The SDK hands every CallableTool all the function calls of a turn; the wrapper takes the ones its
 * tool declares and runs them one at a time, each signed as a call before and a result after.
 * function_call.id goes into the signed metadata as vernot.gemini_call_id when the API sent one.
 * Function responses are `{ output }` or `{ error }`, the keys the Gemini API documents.
 *
 * @google/genai makes no spans. When @opentelemetry/api is installed with a tracer provider, each run
 * gets an `execute_tool <name>` span under the active one (span: false turns it off and the records
 * carry the active span's ids). Inside the signed records: vernot.trace_id and vernot.span_id. On the
 * span: vernot.trail_id, vernot.call_sha256, vernot.result_sha256 and the receipt ids once stamped
 * (a finished child span `vernot.receipt` when a stamp lands after the span ended; call
 * flushGeminiReceiptSpans before shutting the tracer down). No arguments or results go on spans.
 *
 * A failed required stamp throws before the tool runs, so generateContent rejects. Stamps stay blind;
 * a stamper that sends full messages is refused unless allowTraceIdsToCloud is set.
 * Nothing here imports @google/genai.
 */
import { Trail, type TrailOptions, type TrailRecord } from "../trail";
import { ToolRefusedError } from "../toolRefused";
import type { Vernot, VernotConfig } from "../sdk";
import { loadOtelApi, readTraceContext, receiptFacts, traceMetadata, type OtelApiLike, type OtelSpanLike } from "../otel";

export const GEMINI_CALL_ID_META_KEY = "vernot.gemini_call_id";

/** A Gemini FunctionCall. */
export interface GeminiFunctionCallLike {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/** A Gemini Part carrying a function response. */
export interface GeminiFunctionResponsePart {
  functionResponse: { id?: string; name?: string; response: Record<string, unknown> };
}

/** The SDK's CallableTool interface. */
export interface GeminiCallableToolLike {
  tool(): Promise<{ functionDeclarations?: { name?: string }[] }>;
  callTool(functionCalls: GeminiFunctionCallLike[]): Promise<unknown[]>;
}

/** A function for vernotGeminiTool: its FunctionDeclaration and the code that runs it. */
export interface GeminiFunction {
  declaration: { name: string; [k: string]: unknown };
  run: (args: any) => unknown;
}

/** What vernotGeminiTool makes from a list of GeminiFunctions: a CallableTool. */
export interface GeminiFunctionsTool {
  tool(): Promise<{ functionDeclarations: GeminiFunction["declaration"][] }>;
  callTool(functionCalls: GeminiFunctionCallLike[]): Promise<GeminiFunctionResponsePart[]>;
}

export interface GeminiTraceOptions extends TrailOptions {
  /** Start an `execute_tool <name>` span per run. Default true. */
  span?: boolean;
  /** Allow a stamper that sends full messages: the trace ids would reach VERNOT Cloud. Off by default. */
  allowTraceIdsToCloud?: boolean;
  /** The OTel API to use; null turns spans off. Default: @opentelemetry/api when installed. */
  api?: OtelApiLike | null;
}

type FullApi = OtelApiLike & {
  trace: OtelApiLike["trace"] & { setSpan?(ctx: unknown, span: OtelSpanLike): unknown };
  context: OtelApiLike["context"] & { with?<T>(ctx: unknown, fn: () => T): T };
  SpanStatusCode?: { ERROR: number };
};
type SpanWithStatus = OtelSpanLike & { setStatus?(s: { code: number; message?: string }): unknown };

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;

function trailOf(v: Vernot | VernotConfig | Trail, opts: GeminiTraceOptions): Trail {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  if (trail.stamper && !trail.stamper.blindDefault && !opts.allowTraceIdsToCloud) {
    throw new Error("trace_ids_need_blind: this trail's stamper sends full messages, so the trace ids would reach VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  return trail;
}

function setAttrs(span: OtelSpanLike | undefined, attrs: Record<string, string>): void {
  if (!span) return;
  try { for (const [k, val] of Object.entries(attrs)) span.setAttribute(k, val); } catch { /* never break the tool */ }
}

function stampAttrs(rec: TrailRecord, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rec.stamp) return out;
  out[`vernot.${prefix}stamp_status`] = rec.stamp.status;
  if (rec.stamp.status === "stamped") {
    const f = receiptFacts(rec.stamp.receipt);
    if (f.receiptId) out[`vernot.${prefix}receipt_id`] = f.receiptId;
    if (f.stampHash) out[`vernot.${prefix}stamp_hash`] = f.stampHash;
  }
  return out;
}

const pending = new Set<Promise<void>>();

/** Puts a stamp on the span now, or as a finished `vernot.receipt` child span once it lands. */
function linkStamp(trail: Trail, rec: TrailRecord, which: "call" | "result", span: OtelSpanLike | undefined, api: FullApi | null): void {
  if (!trail.stamper || !span) return;
  if (rec.stamp) { setAttrs(span, stampAttrs(rec, which === "call" ? "" : "result_")); return; }
  let sc: { traceId: string; spanId: string; traceFlags: number } | undefined;
  try { sc = span.spanContext(); } catch { return; }
  const p = trail.whenSettled(rec).then((r) => {
    if (!api || !sc || !r.stamp) return;
    try {
      const parent = api.trace.setSpanContext(api.ROOT_CONTEXT ?? api.context.active(), { ...sc, isRemote: false });
      api.trace.getTracer("vernot").startSpan("vernot.receipt", {
        attributes: { "vernot.record": which, "vernot.trail_id": trail.trailId, "vernot.wire_sha256": r.wire_sha256, ...stampAttrs(r, "") },
      }, parent).end();
    } catch { /* tracing never breaks the trail */ }
  });
  pending.add(p);
  p.finally(() => pending.delete(p)).catch(() => {});
}

/** Waits until every `vernot.receipt` span started so far has been emitted. Call after trail.flush(). */
export async function flushGeminiReceiptSpans(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

/**
 * Runs one function call inside its tool span: signs the call, runs `fn`, signs what `toResult` makes of
 * its value. A throw from `fn` is signed as an error result and thrown on.
 */
async function signedCall<T>(
  trail: Trail, fc: GeminiFunctionCallLike, opts: GeminiTraceOptions, fn: () => Promise<T>,
  toResult: (r: T) => { output: unknown; isError: boolean },
): Promise<T> {
  const api = (opts.api !== undefined ? opts.api : await loadOtelApi()) as FullApi | null;
  const name = String(fc.name ?? "function");
  let span: SpanWithStatus | undefined;
  if (opts.span !== false) {
    try {
      span = api?.trace.getTracer("vernot").startSpan(`execute_tool ${name}`, {
        attributes: {
          "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name, "gen_ai.tool.type": "function",
          ...(fc.id ? { "gen_ai.tool.call.id": fc.id } : {}),
        },
      }, api.context.active()) as SpanWithStatus | undefined;
    } catch { span = undefined; }
  }
  const inSpan = <R>(f: () => Promise<R>): Promise<R> => {
    const setSpan = api?.trace.setSpan, withCtx = api?.context.with;
    if (!span || !setSpan || !withCtx) return f();
    try { return withCtx.call(api!.context, setSpan.call(api!.trace, api!.context.active(), span), f) as Promise<R>; } catch { return f(); }
  };
  try {
    return await inSpan(async () => {
      const meta = { ...traceMetadata(await readTraceContext({ api })), ...(fc.id ? { [GEMINI_CALL_ID_META_KEY]: fc.id } : {}) };
      const key = fc.id || Symbol(name);
      const call = await trail.call(key, name, fc.args ?? {}, meta);
      setAttrs(span, { "vernot.trail_id": trail.trailId, "vernot.call_sha256": call.wire_sha256 });
      linkStamp(trail, call, "call", span, api);
      let value: T, output: unknown, isError: boolean;
      try {
        value = await fn();
        ({ output, isError } = toResult(value));
      } catch (e) {
        output = errorText(e); isError = true;
        const res = await trail.result(key, output, true, meta);
        setAttrs(span, { "vernot.result_sha256": res.wire_sha256 });
        linkStamp(trail, res, "result", span, api);
        throw e;
      }
      if (isError) { try { span?.setStatus?.({ code: api?.SpanStatusCode?.ERROR ?? 2, message: "tool_error" }); } catch { /* ignore */ } }
      const res = await trail.result(key, output, isError, meta);
      setAttrs(span, { "vernot.result_sha256": res.wire_sha256 });
      linkStamp(trail, res, "result", span, api);
      return value;
    });
  } catch (e) {
    try { span?.setStatus?.({ code: api?.SpanStatusCode?.ERROR ?? 2, message: "tool_error" }); } catch { /* ignore */ }
    throw e;
  } finally {
    try { span?.end(); } catch { /* ignore */ }
  }
}

const isStampFailure = (e: unknown) =>
  (e as { code?: string })?.code === "stamp_failed" || String((e as Error)?.message).startsWith("trail_sealed");

/** Runs a handler and returns the function response Part; a throw becomes `{ error }` (not stamp failures). */
async function respond(trail: Trail, fc: GeminiFunctionCallLike, run: ((args: any) => unknown) | undefined, opts: GeminiTraceOptions): Promise<GeminiFunctionResponsePart> {
  const reply = (response: Record<string, unknown>): GeminiFunctionResponsePart =>
    ({ functionResponse: { ...(fc.id ? { id: fc.id } : {}), name: fc.name, response } });
  try {
    const out = await signedCall(trail, fc, opts, async () => {
      if (!run) throw new Error(`no handler for function ${fc.name}`);
      return run(fc.args ?? {});
    }, (r) => ({ output: r, isError: false }));
    return reply({ output: out });
  } catch (e) {
    if (isStampFailure(e)) throw e;
    return reply({ error: errorText(e) });
  }
}

/**
 * A CallableTool for automatic function calling whose runs are signed into `v`. Give it your functions
 * (declaration + run) or a CallableTool you already have (its callTool runs once per call).
 */
export function vernotGeminiTool(tool: GeminiFunction[], v: Vernot | VernotConfig | Trail, opts?: GeminiTraceOptions): GeminiFunctionsTool;
export function vernotGeminiTool<T extends GeminiCallableToolLike>(tool: T, v: Vernot | VernotConfig | Trail, opts?: GeminiTraceOptions): T;
export function vernotGeminiTool(tool: GeminiCallableToolLike | GeminiFunction[], v: Vernot | VernotConfig | Trail, opts: GeminiTraceOptions = {}): GeminiCallableToolLike {
  const trail = trailOf(v, opts);
  if (Array.isArray(tool)) {
    const fns = new Map(tool.map((f) => [f.declaration.name, f.run]));
    return {
      tool: async () => ({ functionDeclarations: tool.map((f) => f.declaration) }),
      callTool: async (calls) => {
        const parts: GeminiFunctionResponsePart[] = [];
        for (const fc of calls) if (fc.name && fns.has(fc.name)) parts.push(await respond(trail, fc, fns.get(fc.name), opts));
        return parts;
      },
    };
  }
  let names: Promise<Set<string>> | undefined;
  // Inherits from the original so its other methods and fields stay reachable.
  const out = Object.create(tool) as GeminiCallableToolLike;
  out.tool = () => tool.tool();
  out.callTool = async (calls) => {
    names ??= tool.tool().then((t) => new Set((t.functionDeclarations ?? []).map((d) => String(d.name))));
    const mine = await names;
    const parts: unknown[] = [];
    for (const fc of calls) {
      if (!fc.name || !mine.has(fc.name)) continue;
      const signed = signedCall(trail, fc, opts, () => tool.callTool([fc]), (ps) => {
        const r = (ps.find((p) => (p as GeminiFunctionResponsePart)?.functionResponse) as GeminiFunctionResponsePart | undefined)?.functionResponse?.response;
        const isError = !!r && (("error" in r && !("output" in r)) || r.isError === true);
        return { output: r ?? ps, isError };
      });
      // A spending limit refusal is an answer for the model: the calls before it have already run.
      parts.push(...await signed.catch((e: unknown) => {
        if (!(e instanceof ToolRefusedError)) throw e;
        return [{ functionResponse: { ...(fc.id ? { id: fc.id } : {}), name: fc.name, response: { error: e.message } } }];
      }));
    }
    return parts;
  };
  return out;
}

/**
 * For a loop you write yourself: signs and runs each function call (from a GenerateContentResponse or a
 * list of FunctionCalls) with handlers[name](args), and returns the function response Parts to send
 * back, in order and with the call ids. A throw, or a name with no handler, becomes `{ error }`.
 */
export async function runGeminiFunctionCalls(
  response: { functionCalls?: GeminiFunctionCallLike[] } | GeminiFunctionCallLike[],
  handlers: Record<string, (args: any) => unknown>, v: Vernot | VernotConfig | Trail, opts: GeminiTraceOptions = {},
): Promise<GeminiFunctionResponsePart[]> {
  const trail = trailOf(v, opts);
  const calls = Array.isArray(response) ? response : response.functionCalls ?? [];
  const parts: GeminiFunctionResponsePart[] = [];
  for (const fc of calls) {
    const run = fc.name && Object.prototype.hasOwnProperty.call(handlers, fc.name) ? handlers[fc.name] : undefined;
    parts.push(await respond(trail, fc, run, opts));
  }
  return parts;
}
