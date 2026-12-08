/**
 * One-line VERNOT for the OpenAI Agents SDK (JavaScript): every tool call, tool result,
 * handoff and final answer is signed by the agent's key, chained, and optionally stamped.
 *
 *   const runner = new Runner();
 *   const trail = withVernotAgents(runner, { identity, peers: [] });
 *   await runner.run(agent, "Quote Chicago to Dallas");
 *   await trail.flush();
 *
 * It listens to the Runner's lifecycle events, so this file needs no Agents SDK import. The
 * SDK does not wait for event listeners, so records are signed beside the run (in order) and
 * `stamp: "required"` is not available here: use the Python VernotRunHooks or the gateway for that.
 */
import type { VernotConfig, Vernot } from "../sdk";
import { Trail, type TrailOptions, type TrailRecord } from "../trail";

/** The subset of the Agents SDK Runner the wrapper needs. */
export interface AgentsRunnerLike {
  on(event: string, listener: (...args: any[]) => void): unknown;
}

interface ToolCallItem { callId?: string; id?: string; name?: string; arguments?: string }
interface Named { name?: string }

export interface OpenAIAgentsVernotOptions extends TrailOptions {
  /** Record each agent's final answer. Default true. */
  recordOutput?: boolean;
  /** Called when a record could not be signed or kept. Default: console.error. */
  onError?: (e: unknown) => void;
}

function args(raw: unknown): unknown {
  if (typeof raw !== "string") return {};
  try { return JSON.parse(raw); } catch { return { input: raw }; }
}

export function withVernotAgents(runner: AgentsRunnerLike, v: Vernot | VernotConfig | Trail, opts: OpenAIAgentsVernotOptions = {}): Trail {
  if (opts.stamp === "required") throw new TypeError("withVernotAgents (OpenAI Agents JS): stamp 'required' is not supported, events are not awaited");
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  const onError = opts.onError ?? ((e: unknown) => console.error("vernot trail:", e));
  const run = (p: Promise<TrailRecord>) => { p.catch(onError); };
  const key = (tool: Named, details?: { toolCall?: ToolCallItem }) => details?.toolCall?.callId ?? details?.toolCall?.id ?? tool?.name;
  runner.on("agent_tool_start", (_ctx, _agent, tool: Named, details?: { toolCall?: ToolCallItem }) => {
    run(trail.call(key(tool, details), tool?.name ?? details?.toolCall?.name ?? "tool", args(details?.toolCall?.arguments)));
  });
  runner.on("agent_tool_end", (_ctx, _agent, tool: Named, result: unknown, details?: { toolCall?: ToolCallItem }) => {
    run(trail.result(key(tool, details), result));
  });
  runner.on("agent_handoff", (_ctx, from: Named, to: Named) => { run(trail.handoff(from?.name ?? "", to?.name ?? "")); });
  if (opts.recordOutput ?? true) {
    runner.on("agent_end", (_ctx, agent: Named, output: unknown) => { run(trail.output(output, agent?.name ?? "")); });
  }
  return trail;
}
