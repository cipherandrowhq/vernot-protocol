/**
 * One-line VERNOT for the Vercel AI SDK (`ai`, v5 and later): every tool call and tool result
 * is signed by the agent's key, chained, and optionally stamped.
 *
 *   const trail = new Trail({ identity, peers: [] });
 *   const result = await generateText({ model, tools: vernotTools({ quote, search }, trail), prompt });
 *   await trail.output(result.text);
 *   await trail.flush();
 *
 * Each tool's `execute` is wrapped and awaited by the SDK, so the call is signed before the tool
 * runs. With `stamp: "required"` a call that could not be stamped throws before the tool runs
 * (the SDK reports it as a tool error). Tools without `execute` (client side tools) pass through.
 * A streaming tool (an `async function*` execute) is recorded with its last value, as the SDK uses it.
 * This file needs no `ai` import.
 */
import type { VernotConfig, Vernot } from "../sdk";
import { Trail, type TrailOptions } from "../trail";

/** The part of an AI SDK tool the wrapper uses. Everything else is kept as it is. */
export interface AiSdkToolLike {
  execute?: (input: any, options: { toolCallId?: string; [k: string]: unknown }) => unknown;
  [k: string]: unknown;
}

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;
const isAsyncGenFn = (f: unknown) => typeof f === "function" && f.constructor?.name === "AsyncGeneratorFunction";

export function vernotTools<T extends Record<string, AiSdkToolLike>>(tools: T, v: Vernot | VernotConfig | Trail, opts: TrailOptions = {}): T {
  const trail = v instanceof Trail ? v : new Trail(v, opts);
  const out: Record<string, AiSdkToolLike> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute;
    if (typeof execute !== "function") { out[name] = tool; continue; }
    const keyOf = (options?: { toolCallId?: string }) => options?.toolCallId ?? Symbol(name);
    if (isAsyncGenFn(execute)) {
      // A streaming tool: the SDK iterates what execute returns and takes the last value as the result.
      out[name] = {
        ...tool,
        execute: async function* (input: unknown, options: { toolCallId?: string; [k: string]: unknown }) {
          const key = keyOf(options);
          await trail.call(key, name, input);
          let last: unknown;
          try {
            for await (const x of execute(input, options) as AsyncIterable<unknown>) { last = x; yield x; }
          } catch (e) {
            await trail.result(key, errorText(e), true);
            throw e;
          }
          await trail.result(key, last);
        },
      };
      continue;
    }
    out[name] = {
      ...tool,
      execute: async (input: unknown, options: { toolCallId?: string; [k: string]: unknown }) => {
        const key = keyOf(options);
        await trail.call(key, name, input);
        let result: unknown;
        try {
          result = await execute(input, options);
        } catch (e) {
          await trail.result(key, errorText(e), true);
          throw e;
        }
        await trail.result(key, result);
        return result;
      },
    };
  }
  return out as T;
}
