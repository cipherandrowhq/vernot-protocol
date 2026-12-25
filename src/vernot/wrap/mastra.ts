// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for Mastra (`@mastra/core` 1.x): every tool call and tool result a Mastra agent runs is
 * signed into a hash chained Trail, and the trail records and the tool's trace span point at each other.
 *
 *   const trail = new Trail(v, { stamper, stamp: "required" });
 *   const agent = new Agent({ id, name, instructions, model,
 *     tools: vernotMastraTools({ getWeather }, trail) });
 *   await agent.generate("Weather in Paris?");
 *   await trail.flush();
 *
 * Wraps each tool's `execute(input, context)`. Mastra calls it with the tool call id at
 * `context.agent.toolCallId` and its tracing span at `context.tracingContext.currentSpan`.
 *
 * Which span is linked:
 *  - Mastra tracing on (`new Mastra({ observability })`): Mastra's own `tool_call` span. Its trace id and
 *    span id are signed; vernot.* facts go in the span's metadata; a stamp that lands after the span ended
 *    arrives as a `vernot.receipt` event span under it.
 *  - Otherwise, with @opentelemetry/api and a tracer provider: an `execute_tool <name>` OTel span under
 *    the active span, linked the same way as the Anthropic wrapper (attributes, `vernot.receipt` child).
 *  - Neither: a TRACEPARENT in the environment, else no trace ids.
 *
 * Signed metadata: vernot.trace_id, vernot.span_id, vernot.tool_call_id, and vernot.mastra_agent_id /
 * vernot.mastra_run_id when Mastra gives them. No tool arguments or results go on spans. Stamps stay blind;
 * a stamper that sends full messages is refused unless allowTraceIdsToCloud is set. Nothing here imports
 * @mastra/core.
 */
import { Trail, type TrailOptions, type TrailRecord } from "../trail";
import type { Vernot, VernotConfig } from "../sdk";
import { loadOtelApi, readTraceContext, receiptFacts, traceMetadata, type OtelApiLike, type OtelSpanLike } from "../otel";

export const TOOL_CALL_ID_META_KEY = "vernot.tool_call_id";
export const MASTRA_AGENT_META_KEY = "vernot.mastra_agent_id";
export const MASTRA_RUN_META_KEY = "vernot.mastra_run_id";

/** The part of a Mastra span (`context.tracingContext.currentSpan`) the wrapper uses. */
export interface MastraSpanLike {
  id?: string;
  traceId?: string;
  isValid?: boolean;
  update?(o: { metadata?: Record<string, unknown> }): void;
  createEventSpan?(o: { type: string; name: string; metadata?: Record<string, unknown> }): unknown;
}

/** The part of a Mastra tool (from createTool) the wrapper uses. Everything else is kept. */
export interface MastraToolLike {
  id?: string;
  execute?: (input: any, context?: any) => unknown;
}

/** What Mastra passes as the second argument to execute, as far as the wrapper reads it. */
interface MastraContextLike {
  agent?: { toolCallId?: string; agentId?: string; runId?: string };
  tracingContext?: { currentSpan?: MastraSpanLike };
  runId?: string;
}

export interface MastraTraceOptions extends TrailOptions {
  /** Allow a stamper that sends full messages: the trace ids would reach VERNOT Cloud. Off by default. */
  allowTraceIdsToCloud?: boolean;
  /** The OTel API to use; null turns OTel spans off. Default: @opentelemetry/api when installed. */
  api?: OtelApiLike | null;
}

type FullApi = OtelApiLike & {
  trace: OtelApiLike["trace"] & { setSpan?(ctx: unknown, span: OtelSpanLike): unknown };
  context: OtelApiLike["context"] & { with?<T>(ctx: unknown, fn: () => T): T };
  SpanStatusCode?: { ERROR: number };
};
type SpanWithStatus = OtelSpanLike & { setStatus?(s: { code: number; message?: string }): unknown };

const HEX32 = /^[0-9a-f]{32}$/, HEX16 = /^[0-9a-f]{16}$/;
const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;

function trailOf(v: Vernot | VernotConfig | Trail, opts: MastraTraceOptions): Trail {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  if (trail.stamper && !trail.stamper.blindDefault && !opts.allowTraceIdsToCloud) {
    throw new Error("trace_ids_need_blind: this trail's stamper sends full messages, so the trace ids would reach VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  return trail;
}

/** vernot.* facts of a record's stamp, under `prefix` ("" for the call, "result_" for the result). */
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

/** One tool run's link to a span: the ids to sign, where facts go, how a late receipt is emitted. */
interface SpanLink {
  meta: Record<string, string>;
  set(attrs: Record<string, string>): void;
  lateReceipt(attrs: Record<string, string>): void;
  run<R>(f: () => Promise<R>): Promise<R>;
  fail(): void;
  end(): void;
}

function mastraLink(span: MastraSpanLike): SpanLink {
  return {
    meta: { "vernot.trace_id": span.traceId!, "vernot.span_id": span.id! },
    set: (attrs) => { try { span.update?.({ metadata: attrs }); } catch { /* never break the tool */ } },
    lateReceipt: (attrs) => {
      try { span.createEventSpan?.({ type: "generic", name: "vernot.receipt", metadata: attrs }); } catch { /* ignore */ }
    },
    run: (f) => f(),
    fail: () => {},
    end: () => {},
  };
}

async function otelLink(api: FullApi | null, name: string, toolCallId: string): Promise<SpanLink> {
  let span: SpanWithStatus | undefined;
  try {
    span = api?.trace.getTracer("vernot").startSpan(`execute_tool ${name}`, {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": name,
        ...(toolCallId ? { "gen_ai.tool.call.id": toolCallId } : {}),
      },
    }, api.context.active()) as SpanWithStatus | undefined;
  } catch { span = undefined; }
  const run = <R>(f: () => Promise<R>): Promise<R> => {
    const setSpan = api?.trace.setSpan, withCtx = api?.context.with;
    if (!span || !setSpan || !withCtx) return f();
    try { return withCtx.call(api!.context, setSpan.call(api!.trace, api!.context.active(), span), f) as Promise<R>; } catch { return f(); }
  };
  // Read the ids inside the new span, so they name it (or the active span, or TRACEPARENT).
  const t = await run(() => readTraceContext({ api }));
  let sc: { traceId: string; spanId: string; traceFlags: number } | undefined;
  try { sc = span?.spanContext(); } catch { sc = undefined; }
  return {
    meta: traceMetadata(t),
    set: (attrs) => { try { for (const [k, v] of Object.entries(attrs)) span?.setAttribute(k, v); } catch { /* ignore */ } },
    lateReceipt: (attrs) => {
      if (!api || !sc) return;
      try {
        const parent = api.trace.setSpanContext(api.ROOT_CONTEXT ?? api.context.active(), { ...sc, isRemote: false });
        api.trace.getTracer("vernot").startSpan("vernot.receipt", { attributes: attrs }, parent).end();
      } catch { /* ignore */ }
    },
    run,
    fail: () => { try { span?.setStatus?.({ code: api?.SpanStatusCode?.ERROR ?? 2, message: "tool_error" }); } catch { /* ignore */ } },
    end: () => { try { span?.end(); } catch { /* ignore */ } },
  };
}

const pendingLinks = new Set<Promise<void>>();
const track = (p: Promise<void>) => { pendingLinks.add(p); p.finally(() => pendingLinks.delete(p)).catch(() => {}); };

/** Puts a record's stamp on the span now if it is there, else emits `vernot.receipt` once it lands. */
function linkStamp(trail: Trail, rec: TrailRecord, which: "call" | "result", link: SpanLink): void {
  if (!trail.stamper) return;
  const prefix = which === "call" ? "" : "result_";
  if (rec.stamp) { link.set(stampAttrs(rec, prefix)); return; }
  track(trail.whenSettled(rec).then((r) => {
    if (!r.stamp) return;
    link.lateReceipt({ "vernot.record": which, "vernot.trail_id": trail.trailId, "vernot.wire_sha256": r.wire_sha256, ...stampAttrs(r, "") });
  }));
}

/**
 * Waits until every `vernot.receipt` span started so far has been emitted. Call it after `trail.flush()`
 * and before tracing shuts down (short scripts, tests). Long running agents need not call it.
 */
export async function flushMastraReceiptSpans(): Promise<void> {
  while (pendingLinks.size) await Promise.allSettled([...pendingLinks]);
}

const isValidationError = (x: unknown) => !!x && typeof x === "object" && (x as { error?: unknown }).error === true
  && typeof (x as { message?: unknown }).message === "string" && "validationErrors" in (x as object);

/**
 * Calls `paused` when the tool suspends: Mastra starts it again, and it counts, once it is resumed. The context stays the
 * same object, because Mastra remembers it as already validated.
 */
function onSuspend(context: any, paused: () => void): void {
  for (const part of [context?.agent, context?.workflow]) {
    if (typeof part?.suspend !== "function") continue;
    const suspend = part.suspend;
    try { part.suspend = (...a: unknown[]) => { paused(); return suspend.apply(part, a); }; } catch { /* read only: counted twice, never missed */ }
  }
}

function wrapOne<T extends MastraToolLike>(tool: T, name: string, trail: Trail, opts: MastraTraceOptions): T {
  const execute = tool.execute;
  if (typeof execute !== "function") return tool;
  const wrapped = async (input: unknown, context?: MastraContextLike) => {
    const toolCallId = context?.agent?.toolCallId ?? "";
    const mspan = context?.tracingContext?.currentSpan;
    const useMastra = !!mspan && mspan.isValid !== false && HEX32.test(String(mspan.traceId)) && HEX16.test(String(mspan.id));
    const api = useMastra || opts.api === null ? null : ((opts.api ?? await loadOtelApi()) as FullApi | null);
    const link = useMastra ? mastraLink(mspan!) : await otelLink(api, name, toolCallId);
    const agentId = context?.agent?.agentId, runId = context?.agent?.runId ?? context?.runId;
    const meta: Record<string, string> = {
      ...link.meta,
      ...(toolCallId ? { [TOOL_CALL_ID_META_KEY]: toolCallId } : {}),
      ...(agentId ? { [MASTRA_AGENT_META_KEY]: agentId } : {}),
      ...(runId ? { [MASTRA_RUN_META_KEY]: runId } : {}),
    };
    const key = toolCallId || Symbol(name);
    try {
      const call = await trail.call(key, name, input, meta);
      link.set({ "vernot.trail_id": trail.trailId, "vernot.call_sha256": call.wire_sha256 });
      linkStamp(trail, call, "call", link);
      if (trail.limit) onSuspend(context, () => trail.giveBack(key));
      let value: unknown;
      try {
        value = await link.run(async () => execute.call(tool, input, context));
      } catch (e) {
        const res = await trail.result(key, errorText(e), true, meta);
        link.set({ "vernot.result_sha256": res.wire_sha256 });
        linkStamp(trail, res, "result", link);
        link.fail();
        throw e;
      }
      const bad = isValidationError(value);
      const res = await trail.result(key, value, bad, meta);
      link.set({ "vernot.result_sha256": res.wire_sha256 });
      linkStamp(trail, res, "result", link);
      if (bad) link.fail();
      return value;
    } finally {
      link.end();
    }
  };
  // Keep the Tool prototype and Mastra's marker, replace only execute.
  return Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, { execute: wrapped }) as T;
}

/**
 * Wraps Mastra tools so each run is signed into `trail` and linked to its trace span. Takes the tools
 * record you give an Agent (record keys are the names the model calls) or an array (named by tool id).
 * Tools without `execute` pass through. Returns new tools; the originals are unchanged.
 */
export function vernotMastraTools<T extends Record<string, MastraToolLike> | MastraToolLike[]>(
  tools: T, v: Vernot | VernotConfig | Trail, opts: MastraTraceOptions = {},
): T {
  const trail = trailOf(v, opts);
  if (Array.isArray(tools)) return tools.map((t) => wrapOne(t, String(t.id ?? "tool"), trail, opts)) as T;
  const out: Record<string, MastraToolLike> = {};
  for (const [name, t] of Object.entries(tools)) out[name] = wrapOne(t, name, trail, opts);
  return out as T;
}
