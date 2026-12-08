/**
 * One-line VERNOT for LangChain.js and LangGraph.js: every tool call, tool result and final
 * answer is signed by the agent's key, chained, and optionally stamped.
 *
 *   await agent.invoke(input, { callbacks: [vernotCallbacks({ identity, peers: [] })] });
 *
 * The handler is a plain callbacks object, so this file needs no LangChain import. With
 * `stamp: "required"` LangChain awaits it and a tool does not run unless its call was stamped.
 */
import type { VernotConfig, Vernot } from "../sdk";
import { Trail, type TrailOptions } from "../trail";

export interface LangChainVernotOptions extends TrailOptions {
  /** Record the top-level chain's final answer. Default true. */
  recordOutput?: boolean;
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
  handleToolStart(tool: { name?: string; id?: string[] }, input: string, runId: string, parentRunId?: string,
    tags?: string[], metadata?: Record<string, unknown>, runName?: string): Promise<void>;
  handleToolEnd(output: unknown, runId: string): Promise<void>;
  handleToolError(err: Error, runId: string): Promise<void>;
  handleChainEnd(outputs: unknown, runId: string, parentRunId?: string): Promise<void>;
}

/** A LangChain.js callbacks handler that writes a signed VERNOT trail. Pass it in `callbacks`. */
export function vernotCallbacks(v: Vernot | VernotConfig | Trail, opts: LangChainVernotOptions = {}): VernotLangChainHandler {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  const recordOutput = opts.recordOutput ?? true;
  return {
    name: "vernot",
    trail,
    // Sign before the tool runs, in call order.
    awaitHandlers: true,
    raiseError: trail.stampMode === "required" && trail.stamper !== undefined,
    async handleToolStart(tool, input, runId, _p, _t, _m, runName) {
      const name = runName ?? tool?.name ?? tool?.id?.[tool.id.length - 1] ?? "tool";
      await trail.call(runId, name, toolArgs(input));
    },
    async handleToolEnd(output, runId) {
      const o = output as { content?: unknown; status?: string } | null;
      const isMsg = !!o && typeof o === "object" && "content" in o;
      await trail.result(runId, isMsg ? o!.content : output, isMsg && o!.status === "error");
    },
    async handleToolError(err, runId) {
      await trail.result(runId, `${err?.name ?? "Error"}: ${err?.message ?? String(err)}`, true);
    },
    async handleChainEnd(outputs, _runId, parentRunId) {
      if (recordOutput && !parentRunId) await trail.output(finalOutput(outputs));
    },
  };
}
