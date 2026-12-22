import { describe, it, expect } from "vitest";
import { createIdentity } from "../sdk";
import { Trail } from "../trail";
import { vernotTools } from "../wrap/vercelAi";

// Shaped like what the AI SDK's tool() returns: a typed execute with a ToolExecutionOptions parameter, other
// properties, and tools with no execute. This file must compile (tsc) as well as run: it guards the types.
interface ToolOptions { toolCallId: string; messages: unknown[]; abortSignal?: AbortSignal }
interface TypedTool<I, O> { description?: string; inputSchema: unknown; execute?: (input: I, options: ToolOptions) => PromiseLike<O>; toModelOutput?: (o: { output: O }) => unknown }
const typed = <I, O>(t: TypedTool<I, O>) => t;
type ToolSet = Record<string, TypedTool<any, any>>;

describe("vernotTools types", () => {
  it("accepts typed AI SDK tools, with and without execute, and returns the same tool types", async () => {
    const getRate = typed({ inputSchema: {}, execute: async ({ origin }: { origin: string }, _o: ToolOptions) => ({ origin, rateUsd: 1850 }) });
    const clientSide = typed({ inputSchema: {} } as TypedTool<{ q: string }, string>);
    const trail = new Trail({ identity: await createIdentity(), peers: [] });
    const tools = vernotTools({ getRate, clientSide }, trail);
    const asSet: ToolSet = tools; // what generateText({ tools }) needs
    expect(Object.keys(asSet)).toEqual(["getRate", "clientSide"]);
    expect(await tools.getRate.execute!({ origin: "CHI" }, { toolCallId: "c1", messages: [] })).toEqual({ origin: "CHI", rateUsd: 1850 });
  });
});
