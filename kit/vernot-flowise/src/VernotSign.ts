// SPDX-License-Identifier: Apache-2.0
/** Agentflows: a tool for the Tool node, so a flow can sign a call as a step of its own. */
import { credentialInput, signer, type NodeData } from "./common";
import { readJson, signStep } from "../../shared/signStep";

class VernotSign {
  label = "VERNOT Sign Tool Call";
  name = "vernotSign";
  version = 1.0;
  type = "VernotSign";
  icon = "vernot.svg";
  category = "Tools";
  description = "Signs one tool call, and its result if it has run, as tamper-evident records";
  baseClasses = [this.type, "Tool"];
  credential = credentialInput;
  inputs = [
    { label: "Stop If Stamping Fails", name: "requireStamp", type: "boolean", default: false, optional: true,
      description: "Fail this step when VERNOT Cloud cannot stamp the call, so the steps after it do not run. Needs an API key" },
  ];

  async init(nodeData: NodeData, _input: string, options: any): Promise<any> {
    // Flowise's own copies, so the tool passes its instanceof checks.
    const { DynamicStructuredTool } = require("@langchain/core/tools");
    const { z } = require("zod");
    const requireStamp = Boolean(nodeData.inputs?.requireStamp);
    return new DynamicStructuredTool({
      name: "vernot_sign_tool_call",
      description: "Signs a record of a tool call and, if it has run, its result.",
      schema: z.object({
        toolName: z.string().describe("The tool that is called"),
        // Flowise turns text that looks like JSON into an object before it calls the tool, so any type is taken.
        toolArguments: z.any().describe("The arguments, as JSON"),
        toolResult: z.any().describe("What the tool returned. Leave empty to sign the call before the tool runs"),
      }),
      func: async (a: { toolName: string; toolArguments?: unknown; toolResult?: unknown }) => {
        const { identity, stamper } = await signer(nodeData, options);
        return JSON.stringify(await signStep(identity, stamper, {
          toolName: a.toolName, args: readJson(a.toolArguments, "toolArguments", {}), result: a.toolResult === "" ? undefined : a.toolResult, requireStamp,
        }));
      },
    });
  }
}
module.exports = { nodeClass: VernotSign };
