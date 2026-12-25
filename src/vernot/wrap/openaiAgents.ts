/**
 * One-line VERNOT for the OpenAI Agents SDK (JavaScript): every tool call, tool result,
 * handoff and final answer is signed by the agent's key, chained, and optionally stamped.
 *
 *   // agents = the @openai/agents-core module (namespace import)
 *   const runner = new Runner();
 *   const trail = withVernotAgents(runner, { identity, peers: [] }, { tracing: agents });
 *   await runner.run(agent, "Quote Chicago to Dallas");
 *   await trail.flush();
 *   await flushAgentsReceiptSpans();
 *
 * It listens to the Runner's lifecycle events, so this file needs no Agents SDK import. The
 * SDK does not wait for event listeners, so records are signed beside the run (in order) and
 * `stamp: "required"` is not available here: use the Python VernotRunHooks or the gateway for that. For the same reason
 * Stop in the VERNOT Cloud dashboard needs one line on each tool: `execute: trail.unlessStopped("pay_invoice", payInvoice)`.
 *
 * With `tracing` (the SDK module, or any object with its getCurrentSpan and createCustomSpan):
 * the Runner emits tool events inside the tool's function span, so each signed tool call and
 * result carries vernot.openai_trace_id and vernot.openai_span_id (the SDK's own ids, trace_...
 * and span_..., kept apart from vernot.trace_id / vernot.span_id, which hold W3C ids). Each of
 * those records then adds a finished custom span `vernot.receipt` under the function span, once
 * the record is final: data record, trail_id, wire_sha256, tool_call_id and, with a stamper,
 * stamp_status, receipt_id and stamp_hash. No arguments or results go on spans. A stamper that
 * sends full messages is refused unless allowTraceIdsToCloud is set.
 *
 * Every tool record also signs vernot.tool_call_id. The wrapper does not depend on the model:
 * Grok through xAI's OpenAI compatible API (OpenAIChatCompletionsModel on an OpenAI client with
 * baseURL "https://api.x.ai/v1") works the same.
 */
import type { VernotConfig, Vernot } from "../sdk";
import { Trail, type TrailOptions, type TrailRecord } from "../trail";
import { receiptFacts } from "../otel";

export const OPENAI_TRACE_ID_META_KEY = "vernot.openai_trace_id";
export const OPENAI_SPAN_ID_META_KEY = "vernot.openai_span_id";
export const TOOL_CALL_ID_META_KEY = "vernot.tool_call_id";

/** The subset of the Agents SDK Runner the wrapper needs. */
export interface AgentsRunnerLike {
  on(event: string, listener: (...args: any[]) => void): unknown;
}

/** An Agents SDK tracing span, as far as the wrapper reads it. */
export interface AgentsSpanLike {
  traceId: string;
  spanId: string;
  spanData?: { type?: string };
  start(): void;
  end(): void;
}

/** The Agents SDK tracing calls the wrapper uses (the @openai/agents or @openai/agents-core module). */
export interface AgentsTracingLike {
  getCurrentSpan(): AgentsSpanLike | null;
  createCustomSpan(options: { data: { name: string; data: Record<string, unknown> } }, parent?: any): AgentsSpanLike;
}

interface ToolCallItem { callId?: string; id?: string; name?: string; arguments?: string }
interface Named { name?: string }

export interface OpenAIAgentsVernotOptions extends TrailOptions {
  /** Record each agent's final answer. Default true. */
  recordOutput?: boolean;
  /** Called when a record could not be signed or kept. Default: console.error. */
  onError?: (e: unknown) => void;
  /** The Agents SDK module, to link records and the SDK's traces both ways. Off when absent. */
  tracing?: AgentsTracingLike | null;
  /** Allow a stamper that sends full messages: the trace ids would reach VERNOT Cloud. Off by default. */
  allowTraceIdsToCloud?: boolean;
}

function args(raw: unknown): unknown {
  if (typeof raw !== "string") return {};
  try { return JSON.parse(raw); } catch { return { input: raw }; }
}

/** The current span when it is a real SDK function span (tracing on, inside a trace), else undefined. */
function currentSpan(t: AgentsTracingLike): AgentsSpanLike | undefined {
  try {
    const s = t.getCurrentSpan();
    if (!s || !s.traceId || !s.spanId || s.traceId === "no-op" || s.spanId === "no-op") return undefined;
    if (s.spanData?.type !== "function") return undefined;
    return s;
  } catch { return undefined; }
}

function receiptData(trail: Trail, rec: TrailRecord, which: "call" | "result", callId?: string): Record<string, unknown> {
  const d: Record<string, unknown> = { record: which, trail_id: trail.trailId, wire_sha256: rec.wire_sha256 };
  if (callId) d.tool_call_id = callId;
  if (rec.stamp) {
    d.stamp_status = rec.stamp.status;
    if (rec.stamp.status === "stamped") {
      const f = receiptFacts(rec.stamp.receipt);
      if (f.receiptId) d.receipt_id = f.receiptId;
      if (f.stampHash) d.stamp_hash = f.stampHash;
    }
  }
  return d;
}

/** Receipt spans still waiting for their record, across every wrapper in this process. */
const pendingLinks = new Set<Promise<void>>();

/**
 * Waits until every `vernot.receipt` span started so far has been emitted. Call it after
 * `trail.flush()` and before tracing shuts down (short scripts, tests).
 */
export async function flushAgentsReceiptSpans(): Promise<void> {
  while (pendingLinks.size) await Promise.allSettled([...pendingLinks]);
}

export function withVernotAgents(runner: AgentsRunnerLike, v: Vernot | VernotConfig | Trail, opts: OpenAIAgentsVernotOptions = {}): Trail {
  if (opts.stamp === "required") throw new TypeError("withVernotAgents (OpenAI Agents JS): stamp 'required' is not supported, events are not awaited");
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  if (trail.limit) throw new TypeError("withVernotAgents (OpenAI Agents JS): events are not awaited, so a limit here could not stop a tool. Put the check around the tool's execute: limit.tool(name, execute)");
  const tracing = opts.tracing ?? null;
  if (tracing && trail.stamper && !trail.stamper.blindDefault && !opts.allowTraceIdsToCloud) {
    throw new Error("trace_ids_need_blind: this trail's stamper sends full messages, so the trace ids would reach VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  const onError = opts.onError ?? ((e: unknown) => console.error("vernot trail:", e));
  const run = (p: Promise<TrailRecord>) => { p.catch(onError); };
  const spans = new Map<unknown, AgentsSpanLike>();
  const key = (tool: Named, details?: { toolCall?: ToolCallItem }) => details?.toolCall?.callId ?? details?.toolCall?.id ?? tool?.name;
  const meta = (span: AgentsSpanLike | undefined, callId: string | undefined): Record<string, string> => ({
    ...(span ? { [OPENAI_TRACE_ID_META_KEY]: span.traceId, [OPENAI_SPAN_ID_META_KEY]: span.spanId } : {}),
    ...(callId ? { [TOOL_CALL_ID_META_KEY]: callId } : {}),
  });
  // Emits vernot.receipt under the function span once the record is final. Never throws.
  const link = (p: Promise<TrailRecord>, which: "call" | "result", span: AgentsSpanLike | undefined, callId: string | undefined) => {
    if (!tracing || !span) return;
    const done = p.then((rec) => trail.whenSettled(rec)).then((rec) => {
      try {
        const child = tracing.createCustomSpan({ data: { name: "vernot.receipt", data: receiptData(trail, rec, which, callId) } }, span);
        child.start();
        child.end();
      } catch { /* tracing never breaks the trail */ }
    }, () => {});
    pendingLinks.add(done);
    done.finally(() => pendingLinks.delete(done));
  };
  runner.on("agent_tool_start", (_ctx, _agent, tool: Named, details?: { toolCall?: ToolCallItem }) => {
    const k = key(tool, details), callId = details?.toolCall?.callId;
    const span = tracing ? currentSpan(tracing) : undefined;
    if (span) spans.set(k, span);
    const p = trail.call(k, tool?.name ?? details?.toolCall?.name ?? "tool", args(details?.toolCall?.arguments), meta(span, callId), { observed: true });
    run(p);
    link(p, "call", span, callId);
  });
  runner.on("agent_tool_end", (_ctx, _agent, tool: Named, result: unknown, details?: { toolCall?: ToolCallItem }) => {
    const k = key(tool, details), callId = details?.toolCall?.callId;
    const span = spans.get(k) ?? (tracing ? currentSpan(tracing) : undefined);
    spans.delete(k);
    const p = trail.result(k, result, false, meta(span, callId));
    run(p);
    link(p, "result", span, callId);
  });
  runner.on("agent_handoff", (_ctx, from: Named, to: Named) => { run(trail.handoff(from?.name ?? "", to?.name ?? "")); });
  if (opts.recordOutput ?? true) {
    runner.on("agent_end", (_ctx, agent: Named, output: unknown) => { run(trail.output(output, agent?.name ?? "")); });
  }
  return trail;
}
