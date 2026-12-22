// SPDX-License-Identifier: Apache-2.0
// Mock agents: a computer-use agent (Anthropic tool_use shape), a Stagehand-like agent, and a session replayer.
import type { ComputerAction } from "../../src";
import type { SignedPage } from "../../src";

export interface ToolUse { type: "tool_use"; id: string; name: "computer"; input: ComputerAction }

/** Emits click / type / key / screenshot actions the way Anthropic's computer tool does. */
export function mockComputerAgent(script: ComputerAction[]): ToolUse[] {
  return script.map((input, i) => ({ type: "tool_use" as const, id: `toolu_${i}`, name: "computer" as const, input }));
}

/** act("click Next") -> one SignedPage call; a page-controlled instruction never changes what the wrapper does. */
export class MockStagehand {
  constructor(private readonly sp: SignedPage) {}
  async act(instruction: string, why?: string) {
    const m = /^(click|type|goto) (\S+)(?: (.*))?$/.exec(instruction);
    if (!m) throw new Error("cannot parse: " + instruction.slice(0, 40));
    const [, verb, target, rest] = m;
    if (verb === "goto") return this.sp.goto(target, { why });
    if (verb === "click") return this.sp.click(target, { why });
    return this.sp.type(target, rest ?? "", { why });
  }
}

/** A recorded session: a list of page-level steps that can be run again against any SignedPage. */
export type Step = { op: "goto"; url: string } | { op: "click"; selector: string } | { op: "type"; selector: string; value: string };
export async function replay(sp: SignedPage, steps: Step[]) {
  for (const s of steps) {
    if (s.op === "goto") await sp.goto(s.url);
    else if (s.op === "click") await sp.click(s.selector);
    else await sp.type(s.selector, s.value);
  }
}
