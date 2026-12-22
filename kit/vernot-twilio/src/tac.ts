// SPDX-License-Identifier: Apache-2.0
/**
 * Twilio Agent Connect (TAC) adapter. TAC runs a tool as `implementation(parsedArgs)` with no
 * conversation id, so the call is found through AsyncLocalStorage: run your LLM loop inside
 * `withCall(call, ...)` (for example inside `tac.onMessageReady`). Tools the model provider runs
 * itself (GPT Live, OpenAI Realtime) are not in that async chain; see README.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { VernotCall, VernotLine, ToolOptions, Closed } from "./line";

const store = new AsyncLocalStorage<VernotCall>();

/** Runs `fn` (and everything it awaits) with `call` as the active call. */
export function withCall<T>(call: VernotCall, fn: () => T): T { return store.run(call, fn); }

/** The structural part of a TAC tool this adapter needs (the real `TACTool` fits). */
export interface TacToolLike { name: string; implementation: (params: any) => unknown }

const WAIT = { status: "needs_confirmation", message: "Not done yet. Read the details back to the caller and ask them to say yes. Do not call this tool again." };
const say = (c?: { say: string }) => c ? { status: "needs_confirmation", message: c.say } : WAIT;

function active(): VernotCall {
  const c = store.getStore();
  if (!c) throw new Error("vernot: no active call. Run the tool loop inside withCall(call, ...).");
  return c;
}

/** Same tool, but every call and result is signed into the active call's trail. */
export function vernotTool<T extends TacToolLike>(tool: T, opts: ToolOptions = {}): T {
  const orig = tool.implementation;
  const implementation = async (params: unknown) => {
    const out = await active().tool(tool.name, orig, opts)(params);
    if (out.status === "done") return out.result;
    if (out.status === "needs_confirmation") return say(out.challenge);
    return { error: (out as { error?: string }).error ?? out.status };
  };
  return Object.create(tool, { implementation: { value: implementation, enumerable: true } }) as T;
}

/** The tool the model calls after the caller says yes. Pass TAC's own `defineTool`. */
export function vernotConfirmTool<R>(
  defineTool: (name: string, description: string, parameters: any, impl: (p: any) => unknown) => R,
  name = "confirm_pending",
  description = "Run the action that is waiting for confirmation. Only call after the caller clearly said yes to it.",
): R {
  return defineTool(name, description, { type: "object", properties: { code: { type: "string", description: "The code the caller read back, if one was sent" } } }, async (p: { code?: string } = {}) => {
    const out = await active().confirm(p.code);
    switch (out.status) {
      case "done": return out.result;
      case "waiting": return { status: "waiting", message: out.challenge.say };
      case "refused": return { status: "refused", reason: out.reason, message: "That did not match. Ask the caller to try again." };
      case "denied": return { status: "denied", reason: out.reason, message: "The action was not approved and did not run. Tell the caller." };
      case "error": return { error: out.error };
      default: return { error: "nothing_pending" };
    }
  });
}

/** The parts of `TAC` that `protectTac` uses. The real `TAC` fits. */
export interface TacLike {
  onMessageReady(cb: (p: any) => any): void;
  onConversationEnded(cb: (p: { session: any }) => any): void;
}

export interface ProtectOptions {
  /** Called when a conversation ends and its trail is sealed and checked. */
  onClosed?: (closed: Closed, conversationId: string) => void | Promise<void>;
}

/**
 * One line to add Vernot to a TAC agent. It wraps `tac.onMessageReady` so every handler runs inside its
 * call (no map, no `withCall`), and seals and checks the trail when the conversation ends.
 * Call it before you register your own handlers; your handlers keep working as before.
 */
export function protectTac(tac: TacLike, line: VernotLine, opts: ProtectOptions = {}): { calls: Map<string, VernotCall> } {
  const calls = new Map<string, VernotCall>();
  const callFor = (session: any): VernotCall => {
    const id = String(session.conversationId);
    let c = calls.get(id);
    if (!c) {
      c = line.call({ type: "setup", callSid: String(session.callSid ?? id), from: session.authorInfo?.address });
      calls.set(id, c);
    }
    return c;
  };
  const onMessage = tac.onMessageReady.bind(tac), onEnd = tac.onConversationEnded.bind(tac);
  let userEnd: ((p: { session: any }) => any) | undefined;
  tac.onMessageReady = (cb) => onMessage((p: any) => withCall(callFor(p.session), () => cb(p)));
  tac.onConversationEnded = (cb) => { userEnd = cb; };
  onEnd(async (p) => {
    const id = String(p.session.conversationId), c = calls.get(id);
    calls.delete(id);
    if (c) await opts.onClosed?.(await c.close(), id);
    await userEnd?.(p);
  });
  return { calls };
}
