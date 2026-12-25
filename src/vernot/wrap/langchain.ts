// SPDX-License-Identifier: Apache-2.0
/**
 * One-line VERNOT for LangChain.js and LangGraph.js: every tool call, tool result and final
 * answer is signed by the agent's key, chained, and optionally stamped.
 *
 *   const h = vernotCallbacks({ identity, peers: [] });
 *   await agent.invoke(input, { callbacks: [h] });
 *   await h.flush();
 *
 * Tested against @langchain/core 1.5.6 and @langchain/langgraph 1.8.1 (createReactAgent,
 * StateGraph + ToolNode). The handler is a plain callbacks object: this file imports no LangChain.
 *
 * Signed into each record's metadata: vernot.tool_call_id (the model's tool call id, the same id
 * as the ToolMessage's tool_call_id), vernot.langchain.run_id, vernot.langchain.parent_run_id and
 * vernot.langchain.trace_id (the root run id, which LangSmith uses as the trace id), the LangGraph
 * thread_id, node and step when present, and vernot.trace_id / vernot.span_id when an OTel span is
 * current. When a span is current and a stamper is set, each receipt goes on a finished child span
 * `vernot.receipt`. LangChain has no supported way for a handler to add metadata to a run after it
 * started, so receipt ids are not written back to LangSmith runs.
 *
 * stamp "required": the handler sets awaitHandlers and raiseError, so LangChain awaits it and
 * rethrows its error, whatever LANGCHAIN_CALLBACKS_BACKGROUND says. A tool whose call was not stamped
 * does not run. ToolNode turns that error into an error ToolMessage by default (handleToolErrors),
 * so the agent goes on and the final answer then fails to stamp; pass handleToolErrors: false to
 * stop the run at the tool.
 */
import type { VernotConfig, Vernot } from "../sdk";
import { Trail, type TrailOptions, type TrailRecord } from "../trail";
import { SpendLimitError } from "../spendLimit";
import { ToolRefusedError } from "../toolRefused";
import { loadOtelApi, readTraceContext, receiptFacts, traceMetadata, type OtelApiLike } from "../otel";

export const TOOL_CALL_ID_META_KEY = "vernot.tool_call_id";
export const LC_RUN_ID_META_KEY = "vernot.langchain.run_id";
export const LC_PARENT_RUN_ID_META_KEY = "vernot.langchain.parent_run_id";
export const LC_TRACE_ID_META_KEY = "vernot.langchain.trace_id";

export interface LangChainVernotOptions extends TrailOptions {
  /** Record the top-level chain's final answer. Default true. */
  recordOutput?: boolean;
  /** Allow a stamper that sends full messages: the run and trace ids would reach VERNOT Cloud. */
  allowTraceIdsToCloud?: boolean;
  /** The OTel API to use; null turns OTel off. Default: @opentelemetry/api when installed. */
  api?: OtelApiLike | null;
}

function finalOutput(outputs: unknown): unknown {
  const msgs = (outputs as { messages?: unknown[] } | null)?.messages;
  if (Array.isArray(msgs) && msgs.length) {
    const last = msgs[msgs.length - 1] as { content?: unknown };
    return last?.content ?? last;
  }
  return outputs;
}

function toolArgs(input: string): unknown {
  try { return JSON.parse(input); } catch { return { input }; }
}

export interface VernotLangChainHandler {
  name: string;
  trail: Trail;
  awaitHandlers: boolean;
  raiseError: boolean;
  handleChainStart(chain: unknown, inputs: unknown, runId: string, parentRunId?: string): Promise<void>;
  handleToolStart(tool: { name?: string; id?: string[] }, input: string, runId: string, parentRunId?: string,
    tags?: string[], metadata?: Record<string, unknown>, runName?: string, toolCallId?: string): Promise<void>;
  handleToolEnd(output: unknown, runId: string): Promise<void>;
  handleToolError(err: Error, runId: string): Promise<void>;
  handleChainEnd(outputs: unknown, runId: string, parentRunId?: string): Promise<void>;
  handleChainError(err: unknown, runId: string): Promise<void>;
  /** Waits for background stamps and their `vernot.receipt` spans. */
  flush(): Promise<void>;
}

type SpanRef = { traceId: string; spanId: string; sampled: boolean };

const LG_KEYS: [string, string][] = [
  ["thread_id", "vernot.langgraph.thread_id"], ["langgraph_node", "vernot.langgraph.node"], ["langgraph_step", "vernot.langgraph.step"],
];

/** A LangChain.js callbacks handler that writes a signed VERNOT trail. Pass it in `callbacks`. */
export function vernotCallbacks(v: Vernot | VernotConfig | Trail, opts: LangChainVernotOptions = {}): VernotLangChainHandler {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  if (trail.stamper && !trail.stamper.blindDefault && !opts.allowTraceIdsToCloud) {
    throw new Error("trace_ids_need_blind: this trail's stamper sends full messages, so the run and trace ids would reach VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  const recordOutput = opts.recordOutput ?? true;
  const parents = new Map<string, string | undefined>();
  const toolMeta = new Map<string, Record<string, string>>();
  const pending = new Set<Promise<void>>();

  const rootOf = (runId: string, parentRunId?: string): string => {
    let id = runId, p = parentRunId;
    for (let i = 0; p && i < 1000; i++) { id = p; p = parents.get(p); }
    return id;
  };

  /** Emits a finished `vernot.receipt` span under the span current at signing, once the stamp lands. */
  const link = (rec: TrailRecord, which: string, meta: Record<string, string>, span: SpanRef | null): void => {
    if (!trail.stamper || !span) return;
    const p = (async () => {
      const api = opts.api !== undefined ? opts.api : await loadOtelApi();
      const r = await trail.whenSettled(rec);
      if (!api || !r.stamp) return;
      try {
        const f = r.stamp.status === "stamped" ? receiptFacts(r.stamp.receipt) : {};
        const sc = { traceId: span.traceId, spanId: span.spanId, traceFlags: span.sampled ? 1 : 0, isRemote: false };
        const parent = api.trace.setSpanContext(api.ROOT_CONTEXT ?? api.context.active(), sc);
        api.trace.getTracer("vernot").startSpan("vernot.receipt", {
          attributes: {
            "vernot.record": which, "vernot.trail_id": trail.trailId, "vernot.wire_sha256": r.wire_sha256,
            "vernot.stamp_status": r.stamp.status,
            ...(f.receiptId ? { "vernot.receipt_id": f.receiptId } : {}), ...(f.stampHash ? { "vernot.stamp_hash": f.stampHash } : {}),
            ...(meta[TOOL_CALL_ID_META_KEY] ? { [TOOL_CALL_ID_META_KEY]: meta[TOOL_CALL_ID_META_KEY] } : {}),
            ...(meta[LC_RUN_ID_META_KEY] ? { [LC_RUN_ID_META_KEY]: meta[LC_RUN_ID_META_KEY] } : {}),
          },
        }, parent).end();
      } catch { /* tracing never breaks the trail */ }
    })();
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
  };

  const otel = async () => {
    const t = await readTraceContext(opts.api !== undefined ? { api: opts.api } : {});
    return { meta: traceMetadata(t), span: t?.source === "otel" ? { traceId: t.traceId, spanId: t.spanId, sampled: t.sampled } : null };
  };

  // LangChain must see the errors that stop a tool. With the stop check alone that is only a refusal: the rest are logged.
  const strict = (trail.stampMode === "required" && trail.stamper !== undefined) || trail.limit !== undefined;
  const quiet = <A extends unknown[]>(name: string, fn: (...a: A) => Promise<void>) => async (...a: A): Promise<void> => {
    try { await fn(...a); } catch (e) {
      if (strict || e instanceof ToolRefusedError) throw e;
      console.error(`vernot: ${name}: ${(e as Error)?.message ?? String(e)}`);
    }
  };

  const handler: VernotLangChainHandler = {
    name: "vernot",
    trail,
    // Sign before the tool runs, in call order.
    awaitHandlers: true,
    raiseError: strict || trail.checksStop,
    async handleChainStart(_chain, _inputs, runId, parentRunId) {
      parents.set(runId, parentRunId);
    },
    async handleToolStart(tool, input, runId, parentRunId, _t, metadata, runName, toolCallId) {
      const name = runName ?? tool?.name ?? tool?.id?.[tool.id.length - 1] ?? "tool";
      if (trail.limit && !runName && !tool?.name && !trail.limit.covers(name)) {
        throw new SpendLimitError("amount_unreadable", name, `LangChain gives only the class name of ${name}, so its limit cannot be checked: list ${name} in tools (as () => 0 if it does not spend), or use limit.tool on the tools that spend.`);
      }
      parents.set(runId, parentRunId);
      const meta: Record<string, string> = {
        ...(toolCallId ? { [TOOL_CALL_ID_META_KEY]: String(toolCallId) } : {}),
        [LC_RUN_ID_META_KEY]: runId,
        ...(parentRunId ? { [LC_PARENT_RUN_ID_META_KEY]: parentRunId } : {}),
        [LC_TRACE_ID_META_KEY]: rootOf(runId, parentRunId),
      };
      for (const [k, mk] of LG_KEYS) if (metadata?.[k] !== undefined && metadata[k] !== null) meta[mk] = String(metadata[k]);
      const o = await otel();
      const m = { ...meta, ...o.meta };
      toolMeta.set(runId, m);
      link(await trail.call(runId, name, toolArgs(input), m), "call", m, o.span);
    },
    async handleToolEnd(output, runId) {
      const o = output as { content?: unknown; status?: string } | null;
      const isMsg = !!o && typeof o === "object" && "content" in o;
      const m = toolMeta.get(runId) ?? {};
      toolMeta.delete(runId); parents.delete(runId);
      const t = await otel();
      const meta = { ...m, ...t.meta };
      link(await trail.result(runId, isMsg ? o!.content : output, isMsg && o!.status === "error", meta), "result", meta, t.span);
    },
    async handleToolError(err, runId) {
      const m = toolMeta.get(runId) ?? {};
      toolMeta.delete(runId); parents.delete(runId);
      const t = await otel();
      const meta = { ...m, ...t.meta };
      link(await trail.result(runId, `${err?.name ?? "Error"}: ${err?.message ?? String(err)}`, true, meta), "result", meta, t.span);
    },
    async handleChainEnd(outputs, runId, parentRunId) {
      parents.delete(runId);
      if (!recordOutput || parentRunId) return;
      const t = await otel();
      link(await trail.output(finalOutput(outputs)), "output", { [LC_RUN_ID_META_KEY]: runId }, t.span);
    },
    async handleChainError(_err, runId) {
      parents.delete(runId);
    },
    async flush() {
      await trail.flush();
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
  for (const k of ["handleToolStart", "handleToolEnd", "handleToolError", "handleChainEnd"] as const) {
    handler[k] = quiet(k, handler[k] as (...a: any[]) => Promise<void>) as any;
  }
  return handler;
}
