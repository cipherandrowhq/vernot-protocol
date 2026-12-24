// SPDX-License-Identifier: Apache-2.0
import type { Trail } from "@vernotprotocol/sdk";

const errorText = (e: unknown) => `${(e as Error)?.name ?? "Error"}: ${(e as Error)?.message ?? String(e)}`;

/** Flowise agents run a tool with `tool.call(args, ...)`. The original stays the prototype, so nothing else changes.
 * `saved` throws while signed records cannot be saved: then the tool does not run. */
export function signTool(tool: any, trail: Trail, saved: () => void = () => {}, warn: (m: string) => void = console.error): any {
  if (typeof tool?.call !== "function" || !tool.name) throw new Error("VERNOT Signed Tools takes tools with a name and a call method");
  return Object.create(tool, {
    call: {
      value: async (input: unknown, ...rest: unknown[]) => {
        const key = Symbol(tool.name);
        saved();
        await trail.call(key, tool.name, input);
        saved();
        // The tool has run by then: its outcome comes first, and a result that can't be recorded is reported.
        const record = async (value: unknown, isError = false) => {
          try { await trail.result(key, value, isError); saved(); } catch (e) { warn(`VERNOT could not fully record a tool result: ${errorText(e)}`); }
        };
        let out: unknown;
        try { out = await tool.call(input, ...rest); } catch (e) { await record(errorText(e), true); throw e; }
        await record(out);
        return out;
      },
    },
  });
}
