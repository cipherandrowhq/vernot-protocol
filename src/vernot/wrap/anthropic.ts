// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for the Anthropic TypeScript SDK (`@anthropic-ai/sdk`) and its OpenTelemetry spans: each tool call
 * and tool result Claude asks for is signed into a Trail, and the trail records and the Claude spans point at
 * each other.
 *
 *   const trail = new Trail(v, { stamper, stamp: "required" });
 *   // Messages API tool runner
 *   await client.beta.messages.toolRunner({ model, max_tokens, messages, tools: vernotClaudeTools([weather], trail) });
 *   // Managed Agents: tools your code runs for a session
 *   for await (const c of client.beta.sessions.events.toolRunner(session.id, {
 *     tools: vernotClaudeTools([lookup], trail, { sessionId: session.id }) })) {}
 *   // Your own loop over tool_use blocks or agent.custom_tool_use events. It throws, and runs nothing, for an
 *   // event the permission policy denied or holds for a person (pass confirmed: true once you allowed it).
 *   const result = await runClaudeToolUse(trail, block, (input) => lookup(input));
 *
 * Both SDK tool runners call a tool's `run(args, context)` with their tool span current
 * (`anthropic.custom_tool_use <name>`). runClaudeToolUse starts its own `execute_tool <name>` span when
 * @opentelemetry/api is installed and a tracer provider is registered.
 *
 * Inside each signed record: vernot.trace_id and vernot.span_id (the tool span), vernot.tool_use_id (the
 * same id as the span's gen_ai.tool.call.id) and, when given, vernot.claude_session_id.
 * On the tool span: vernot.trail_id, vernot.call_sha256 and vernot.result_sha256 (the records' wire hashes),
 * and vernot.receipt_id / vernot.result_receipt_id once stamped. With stamp "required" the receipts land on
 * the tool span itself, before the tool runs. Otherwise each stamp lands after the span may have ended, so a
 * finished child span `vernot.receipt` carries it.
 *
 * No tool arguments or results go on spans. Stamps stay blind (the Stamper default); a trail whose
 * stamper sends full messages is refused unless allowTraceIdsToCloud is set, because the ids would reach
 * VERNOT Cloud. Nothing here imports @anthropic-ai/sdk or needs it installed.
 */
import { Trail, type TrailOptions, type TrailRecord } from "../trail";
import type { Vernot, VernotConfig } from "../sdk";
import { loadOtelApi, readTraceContext, receiptFacts, traceMetadata, type OtelApiLike, type OtelSpanLike } from "../otel";

export const TOOL_USE_ID_META_KEY = "vernot.tool_use_id";
export const CLAUDE_SESSION_META_KEY = "vernot.claude_session_id";
/** On records of calls that Anthropic ran: this agent signed what the session's events said, it did not run the call. */
export const REPORTED_BY_META_KEY = "vernot.reported_by";
export const REPORTED_BY_CLAUDE = "claude.session_events";

/** A Messages `tool_use` block, or a Managed Agents `agent.custom_tool_use` / `agent.tool_use` event. */
export interface ClaudeToolUseLike {
  type?: string;
  id: string;
  name: string;
  input?: unknown;
  /** Managed Agents: what the agent's permission policy said about this call. */
  evaluated_permission?: string | null;
}

/** The part of an SDK runnable tool (betaTool, betaZodTool, a session tool) the wrapper uses. */
export interface ClaudeRunnableToolLike {
  name?: string;
  run?: (args: any, context?: any) => unknown;
}

export interface ClaudeTraceOptions extends TrailOptions {
  /** The Managed Agents session id, signed as vernot.claude_session_id. */
  sessionId?: string;
  /** Allow a stamper that sends full messages: the trace ids would reach VERNOT Cloud. Off by default. */
  allowTraceIdsToCloud?: boolean;
  /** The OTel API to use; null turns spans off. Default: @opentelemetry/api when installed. */
  api?: OtelApiLike | null;
}

/** The OTel calls this file needs beyond OtelApiLike, all optional. */
type FullApi = OtelApiLike & {
  trace: OtelApiLike["trace"] & { setSpan?(ctx: unknown, span: OtelSpanLike): unknown };
  context: OtelApiLike["context"] & { with?<T>(ctx: unknown, fn: () => T): T };
  SpanStatusCode?: { ERROR: number };
};
type SpanWithStatus = OtelSpanLike & { setStatus?(s: { code: number; message?: string }): unknown };

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;

function trailOf(v: Vernot | VernotConfig | Trail, opts: ClaudeTraceOptions): Trail {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  if (trail.stamper && !trail.stamper.blindDefault && !opts.allowTraceIdsToCloud) {
    throw new Error("trace_ids_need_blind: this trail's stamper sends full messages, so the trace ids would reach VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  return trail;
}

async function apiOf(opts: ClaudeTraceOptions): Promise<FullApi | null> {
  return (opts.api !== undefined ? opts.api : await loadOtelApi()) as FullApi | null;
}

function setAttrs(span: OtelSpanLike | undefined, attrs: Record<string, string>): void {
  if (!span) return;
  try { for (const [k, v] of Object.entries(attrs)) span.setAttribute(k, v); } catch { /* never break the tool */ }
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

/**
 * Puts a record's stamp on the tool span if it is already there, else emits a finished child span
 * `vernot.receipt` under the tool span once the stamp lands. Never throws.
 */
function linkStamp(trail: Trail, rec: TrailRecord, which: "call" | "result", span: OtelSpanLike | undefined, api: FullApi | null): Promise<void> {
  const prefix = which === "call" ? "" : "result_";
  if (!trail.stamper || !span) return Promise.resolve();
  if (rec.stamp) { setAttrs(span, stampAttrs(rec, prefix)); return Promise.resolve(); }
  let sc: { traceId: string; spanId: string; traceFlags: number } | undefined;
  try { sc = span.spanContext(); } catch { return Promise.resolve(); }
  return trail.whenSettled(rec).then((r) => {
    if (!api || !sc || !r.stamp) return;
    try {
      const parent = api.trace.setSpanContext(api.ROOT_CONTEXT ?? api.context.active(), { ...sc, isRemote: false });
      const child = api.trace.getTracer("vernot").startSpan("vernot.receipt", {
        attributes: { "vernot.record": which, "vernot.trail_id": trail.trailId, "vernot.wire_sha256": r.wire_sha256, ...stampAttrs(r, "") },
      }, parent);
      child.end();
    } catch { /* tracing never breaks the trail */ }
  });
}

/** Receipt spans still waiting for their stamp, across every wrapper in this process. */
const pendingLinks = new Set<Promise<void>>();
const track = (p: Promise<void>) => { pendingLinks.add(p); p.finally(() => pendingLinks.delete(p)).catch(() => {}); };

/**
 * Waits until every `vernot.receipt` span started so far has been emitted. Call it after `trail.flush()`
 * and before your tracer provider shuts down (short scripts, tests). Long running agents need not call it.
 */
export async function flushClaudeReceiptSpans(): Promise<void> {
  while (pendingLinks.size) await Promise.allSettled([...pendingLinks]);
}

/**
 * Signs the call, runs it, signs the result, links both to `span`. Throws what `run` throws. A call whose `signal`
 * was aborted while it was being signed does not run: the SDK's runner has already told Claude it was stopped.
 */
async function signedRun<T>(
  trail: Trail, use: ClaudeToolUseLike, args: unknown, opts: ClaudeTraceOptions, api: FullApi | null,
  span: OtelSpanLike | undefined, run: () => Promise<T>, toOutput: (r: T) => { output: unknown; isError: boolean },
  signal?: AbortSignal,
): Promise<T> {
  const t = await readTraceContext({ api });
  const meta: Record<string, string> = {
    ...traceMetadata(t),
    ...(use.id ? { [TOOL_USE_ID_META_KEY]: use.id } : {}),
    ...(opts.sessionId ? { [CLAUDE_SESSION_META_KEY]: opts.sessionId } : {}),
  };
  const key = use.id || Symbol(use.name);
  const call = await trail.call(key, use.name, args, meta);
  setAttrs(span, { "vernot.trail_id": trail.trailId, "vernot.call_sha256": call.wire_sha256 });
  track(linkStamp(trail, call, "call", span, api));
  let value: T;
  try {
    if (signal?.aborted) {
      trail.giveBack(key);
      throw new Error("call_cancelled: Claude's tool runner stopped waiting for this call. The call did not run.");
    }
    value = await run();
  } catch (e) {
    const res = await trail.result(key, errorText(e), true, meta);
    setAttrs(span, { "vernot.result_sha256": res.wire_sha256 });
    track(linkStamp(trail, res, "result", span, api));
    throw e;
  }
  const { output, isError } = toOutput(value);
  const res = await trail.result(key, output, isError, meta);
  setAttrs(span, { "vernot.result_sha256": res.wire_sha256 });
  track(linkStamp(trail, res, "result", span, api));
  return value;
}

/**
 * Wraps SDK runnable tools (from betaTool, betaZodTool, toolset helpers) so each run is signed into
 * `trail` and linked to the runner's tool span. Tools without `run` pass through unchanged. Returns a
 * new array.
 */
export function vernotClaudeTools<T extends object>(tools: T[], v: Vernot | VernotConfig | Trail, opts: ClaudeTraceOptions = {}): T[] {
  const trail = trailOf(v, opts);
  return tools.map((t) => {
    const tool = t as ClaudeRunnableToolLike;
    const run = tool.run;
    if (typeof run !== "function") return t;
    const wrapped = async (args: unknown, context?: { toolUse?: ClaudeToolUseLike; signal?: AbortSignal; [k: string]: unknown }) => {
      const api = await apiOf(opts);
      let span: OtelSpanLike | undefined;
      try { span = api?.trace.getActiveSpan(); } catch { span = undefined; }
      const use: ClaudeToolUseLike = context?.toolUse ?? { id: "", name: String(tool.name ?? "tool") };
      return signedRun(trail, { ...use, name: use.name || String(tool.name ?? "tool") }, args, opts, api, span,
        async () => run.call(tool, args, context), (r) => ({ output: r, isError: false }), context?.signal);
    };
    return { ...tool, run: wrapped } as T;
  });
}

/** What runClaudeToolUse sends back: the result block or event to post for this tool use. */
export type ClaudeToolResult =
  | { type: "tool_result"; tool_use_id: string; content: string | unknown[]; is_error?: boolean }
  | { type: "user.custom_tool_result"; custom_tool_use_id: string; content: any[]; is_error?: boolean }
  | { type: "user.tool_result"; tool_use_id: string; content: any[]; is_error?: boolean };
/** The one of them that answers this kind of tool use, so it can go straight to the SDK's `events.send`. */
export type ClaudeToolResultFor<U> = Extract<ClaudeToolResult, {
  type: U extends { type: "agent.custom_tool_use" } ? "user.custom_tool_result" : U extends { type: "agent.tool_use" } ? "user.tool_result"
    : U extends { type: "tool_use" } ? "tool_result" : ClaudeToolResult["type"];
}>;

function toBlocks(x: unknown): unknown[] {
  if (Array.isArray(x)) return x;
  return [{ type: "text", text: typeof x === "string" ? x : JSON.stringify(x ?? null) }];
}

/** Throws for a Managed Agents call that must not run yet, or at all. Any answer but "allow" needs a person's yes. */
function checkPermission(use: ClaudeToolUseLike, confirmed?: boolean): void {
  const said = use.evaluated_permission;
  if (said === "allow") return;
  if (said === undefined || said === null) {
    if ((use.type !== "agent.custom_tool_use" && use.type !== "agent.tool_use") || confirmed) return;
    throw new Error(`claude_permission_needed: Claude's event for ${use.name} has no decision, and the call may have been refused. Wait until a session.status_idle lists its id in stop_reason.event_ids, then pass confirmed: true.`);
  }
  if (said === "deny") throw new Error(`claude_permission_denied: the agent's permission policy denied ${use.name}. Send no result for it.`);
  if (!confirmed) throw new Error(`claude_permission_needed: ${use.name} waits for a user.tool_confirmation. Send one, then pass confirmed: true.`);
}

/**
 * For a loop you write yourself: signs and runs one tool use (a Messages `tool_use` block, or a Managed
 * Agents `agent.custom_tool_use` / `agent.tool_use` event) inside an `execute_tool <name>` span, and
 * returns the result to send back. A tool that throws becomes an error result (recorded as such).
 * `fn` may return a string, content blocks, or any JSON value (sent as text).
 *
 * A Managed Agents event carries `evaluated_permission`. "deny" always throws claude_permission_denied. "ask" throws
 * claude_permission_needed until you pass `confirmed: true`, after sending a user.tool_confirmation that allows it. So does
 * an event without the field: Anthropic says to run it only once a session.status_idle lists its id. None runs `fn` or signs anything.
 */
export async function runClaudeToolUse<U extends ClaudeToolUseLike>(
  v: Vernot | VernotConfig | Trail, use: U, fn: (input: any) => unknown,
  opts: ClaudeTraceOptions & { confirmed?: boolean } = {},
): Promise<ClaudeToolResultFor<U>> {
  return answer(v, use, fn, opts) as Promise<ClaudeToolResultFor<U>>;
}

async function answer(v: Vernot | VernotConfig | Trail, use: ClaudeToolUseLike, fn: (input: any) => unknown, opts: ClaudeTraceOptions & { confirmed?: boolean }): Promise<ClaudeToolResult> {
  checkPermission(use, opts.confirmed);
  const trail = trailOf(v, opts);
  const api = await apiOf(opts);
  let span: SpanWithStatus | undefined;
  try {
    span = api?.trace.getTracer("vernot").startSpan(`execute_tool ${use.name}`, {
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": use.name,
        "gen_ai.tool.call.id": use.id,
        ...(opts.sessionId ? { "anthropic.session.id": opts.sessionId } : {}),
      },
    }, api.context.active()) as SpanWithStatus | undefined;
  } catch { span = undefined; }
  const inSpan = <R>(f: () => Promise<R>): Promise<R> => {
    const setSpan = api?.trace.setSpan, withCtx = api?.context.with;
    if (!span || !setSpan || !withCtx) return f();
    try { return withCtx.call(api!.context, setSpan.call(api!.trace, api!.context.active(), span), f) as Promise<R>; } catch { return f(); }
  };
  let content: unknown, isError = false;
  try {
    content = await inSpan(() => signedRun(trail, use, use.input ?? {}, opts, api, span,
      async () => fn(use.input ?? {}), (r) => ({ output: r, isError: false })));
  } catch (e) {
    if ((e as { code?: string })?.code === "stamp_failed" || String((e as Error)?.message).startsWith("trail_sealed")) {
      try { span?.end(); } catch { /* ignore */ }
      throw e;
    }
    content = errorText(e);
    isError = true;
    try { span?.setStatus?.({ code: api?.SpanStatusCode?.ERROR ?? 2, message: "tool_error" }); } catch { /* ignore */ }
  }
  try { span?.end(); } catch { /* ignore */ }
  const err = isError ? { is_error: true } : {};
  if (use.type === "agent.custom_tool_use") return { type: "user.custom_tool_result", custom_tool_use_id: use.id, content: toBlocks(content), ...err };
  if (use.type === "agent.tool_use") return { type: "user.tool_result", tool_use_id: use.id, content: toBlocks(content), ...err };
  return { type: "tool_result", tool_use_id: use.id, content: typeof content === "string" ? content : toBlocks(content), ...err };
}

/** The parts of a Managed Agents session event the recorder reads. */
export interface ClaudeSessionEventLike {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  mcp_server_name?: string;
  tool_use_id?: string;
  mcp_tool_use_id?: string;
  content?: unknown;
  is_error?: boolean | null;
  evaluated_permission?: string | null;
  /** On a user.tool_confirmation: "allow" or "deny". */
  result?: unknown;
}

/**
 * Signs what a Managed Agents session says about the tools that Anthropic runs: the built-in tools in its cloud
 * sandbox, web search and fetch, and MCP connector tools. Give it every event of the session, in order:
 *
 *   const record = claudeSessionRecorder(trail, { sessionId: session.id });
 *   for await (const event of stream) await record(event);
 *
 * This is a record of what Anthropic reported, not a control: these calls have already run, so no limit, hold or Stop
 * can hold them back. Each record says so (vernot.reported_by). A call is recorded together with its result, once,
 * even if the same events are read again after a reconnect or a Trail.resume. A spending limit does not count them.
 * Calls your own code answers are left to vernotClaudeTools and runClaudeToolUse. A custom tool call that was never allowed
 * is recorded with Anthropic's refusal. verifyTrail with required approvals flags it: no signed approval exists for it. If it throws because a stamp failed, read the events again.
 */
export function claudeSessionRecorder(trail: Trail, opts: { sessionId?: string } = {}): (event: ClaudeSessionEventLike) => Promise<void> {
  const waiting = new Map<string, ClaudeSessionEventLike>(), said = new Map<string, unknown>(); // what a person answered, by call
  const on = async (ev: ClaudeSessionEventLike): Promise<void> => {
    if (ev.type === "user.tool_confirmation" && ev.tool_use_id) said.set(ev.tool_use_id, ev.result);
    if (ev.type === "agent.tool_use" || ev.type === "agent.mcp_tool_use" || ev.type === "agent.custom_tool_use") {
      if (ev.id && !trail.reported.get(ev.id)?.done) waiting.set(ev.id, ev);
      return;
    }
    const id = ev.type === "agent.tool_result" ? ev.tool_use_id : ev.type === "agent.mcp_tool_result" ? ev.mcp_tool_use_id : undefined;
    const use = id ? waiting.get(id) : undefined;
    if (!id || !use) return;
    // Your own tool: Anthropic also closes a call that was interrupted, and that one may be running in your code. One that was
    // never allowed did not run, so its refusal is recorded. A call your code signed is in `reported` as done.
    if (use.type === "agent.custom_tool_use" && (said.get(id) ?? use.evaluated_permission) === "allow") { waiting.delete(id); return; }
    const meta = {
      [TOOL_USE_ID_META_KEY]: id, [REPORTED_BY_META_KEY]: REPORTED_BY_CLAUDE,
      ...(opts.sessionId ? { [CLAUDE_SESSION_META_KEY]: opts.sessionId } : {}),
    };
    // What is signed already is kept on the trail, so events read again after a failure or a restart add only what is missing.
    let at = trail.reported.get(id);
    if (!at) {
      const name = use.mcp_server_name ? `mcp__${use.mcp_server_name}__${use.name}` : String(use.name);
      await trail.call(Symbol(id), name, use.input ?? {}, meta, { observed: true, elsewhere: true });
      at = trail.reported.get(id);
    }
    if (at && !at.done) await trail.reportedResult(at.call, ev.content ?? [], ev.is_error === true, meta);
    waiting.delete(id);
  };
  let last: Promise<void> = Promise.resolve();
  return (ev) => (last = last.catch(() => {}).then(() => on(ev))); // one at a time, in order
}
