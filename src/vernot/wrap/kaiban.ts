// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for KaibanJS (0.24): every tool a KaibanJS agent runs is signed into a hash chained Trail.
 *
 *   const trail = new Trail(v, { stamper, stamp: "required" });
 *   const agent = new Agent({ name, role, goal, background, tools: vernotKaibanTools([search, refund], trail) });
 *
 * KaibanJS finds a tool by `name` and runs `tool.invoke(input)`, so that is what is wrapped: the call is signed
 * before the tool runs and its result after. A failed required stamp throws first, and the agent gets the error
 * as the tool's answer. Nothing here imports kaibanjs.
 */
import { Trail } from "../trail";

/** The part of a KaibanJS (LangChain style) tool the wrapper uses. Everything else is kept. */
export interface KaibanToolLike {
  name: string;
  invoke: (input: any, ...rest: any[]) => unknown;
}

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;
const signed = new WeakSet<object>();

/** Wraps the tools you give a KaibanJS `Agent`. Returns new tools; the originals are unchanged. */
export function vernotKaibanTools<T extends KaibanToolLike>(tools: readonly T[], trail: Trail, warn: (m: string) => void = console.error): T[] {
  return tools.map((tool) => {
    if (typeof tool?.invoke !== "function" || !tool.name) throw new TypeError("vernotKaibanTools takes tools with a name and an invoke method");
    if (signed.has(tool)) throw new TypeError(`the tool "${tool.name}" is already signed`);
    const invoke = async (input: unknown, ...rest: unknown[]) => {
      const key = Symbol(tool.name);
      // The tool has run by then: its outcome comes first, and a result that can't be recorded is reported.
      const record = (out: unknown, isError = false) => trail.result(key, out, isError)
        .catch((e) => warn(`VERNOT could not fully record a tool result: ${errorText(e)}`));
      await trail.call(key, tool.name, input);
      let value: unknown;
      try {
        value = await tool.invoke(input, ...rest);
      } catch (e) {
        await record(errorText(e), true);
        throw e;
      }
      await record(value);
      return value;
    };
    // The original stays the prototype, so LangChain's getters, schema and private state keep working.
    const copy = Object.create(tool, { invoke: { value: invoke, enumerable: true } }) as T;
    signed.add(copy);
    return copy;
  });
}
