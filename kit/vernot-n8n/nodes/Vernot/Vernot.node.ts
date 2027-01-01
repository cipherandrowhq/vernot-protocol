// SPDX-License-Identifier: MIT
import type {
  IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, INodeType, INodeTypeDescription,
} from "n8n-workflow";
import { NodeConnectionTypes, NodeOperationError } from "n8n-workflow";
import { runAgreements, withAgreements } from "./agreement";
import { cloudStamper, identityFromText, readJson, signStep } from "../../../shared/signStep";

interface VernotCredential { agentKey?: string; apiKey?: string; apiUrl?: string }

/** Where version 1 kept its optional fields. n8n drops a saved value that has no field, so workflows made then need these. */
const version1Fields: INodeProperties[] = [
  {
    displayName: "Result (JSON)",
    name: "toolResult",
    type: "string",
    default: "",
    description: "What the tool returned. Leave empty to sign the call only.",
    displayOptions: { show: { "@version": [1] } },
  },
  {
    displayName: "Result Is an Error",
    name: "isError",
    type: "boolean",
    default: false,
    description: "Whether the tool failed and the result is its error",
    displayOptions: { show: { "@version": [1] }, hide: { toolResult: [""] } },
  },
  {
    displayName: "Stop If Stamping Fails",
    name: "requireStamp",
    type: "boolean",
    default: false,
    description: "Whether to fail the item when VERNOT Cloud cannot stamp the call, so nothing after this node runs unstamped. Needs an API key.",
    displayOptions: { show: { "@version": [1] } },
  },
];

interface Options { toolResult?: unknown; isError?: boolean; requireStamp?: boolean }

export class Vernot implements INodeType {
  description: INodeTypeDescription = {
    displayName: "VERNOT",
    name: "vernot",
    icon: { light: "file:vernot.svg", dark: "file:vernot.dark.svg" },
    group: ["transform"],
    version: [1, 2],
    defaultVersion: 2,
    subtitle: '={{$parameter["toolName"] || $parameter["operation"]}}',
    description: "Sign an AI agent's tool call and its result as tamper-evident records",
    defaults: { name: "VERNOT" },
    usableAsTool: true,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: "vernotApi", required: true }],
    properties: withAgreements([
      {
        displayName: "Operation",
        name: "operation",
        type: "options",
        noDataExpression: true,
        default: "sign",
        options: [{
          name: "Sign Tool Call", value: "sign", action: "Sign a tool call",
          description: "Sign a tool call, and its result if it has run",
        }],
      },
      {
        displayName: "Tool Name",
        name: "toolName",
        type: "string",
        default: "",
        required: true,
        placeholder: "e.g. issue_refund",
        description: "The tool the agent called",
      },
      {
        displayName: "Arguments (JSON)",
        name: "toolArguments",
        type: "string",
        required: true,
        default: "={{ $json.toolInput ?? {} }}",
        description: "What the agent passed to the tool. n8n refuses expressions that read a field called arguments, so give the field another name.",
      },
      {
        displayName: "Additional Options",
        name: "additionalOptions",
        type: "collection",
        placeholder: "Add option",
        default: {},
        displayOptions: { show: { "@version": [{ _cnd: { gte: 2 } }] } },
        options: [
          {
            displayName: "Result (JSON)",
            name: "toolResult",
            type: "string",
            default: "",
            description: "What the tool returned. Leave it out to sign the call only.",
          },
          {
            displayName: "Result Is an Error",
            name: "isError",
            type: "boolean",
            default: false,
            description: "Whether the tool failed and the result is its error",
          },
          {
            displayName: "Stop If Stamping Fails",
            name: "requireStamp",
            type: "boolean",
            default: false,
            description: "Whether to fail the item when VERNOT Cloud cannot stamp the call, so nothing after this node runs unstamped. Needs an API key.",
          },
        ],
      },
      ...version1Fields,
    ]),
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const out: INodeExecutionData[] = [];
    const cred = await this.getCredentials<VernotCredential>("vernotApi");
    if (this.getNodeParameter("resource", 0, "toolCall") === "agreement") return [await runAgreements.call(this, cred)];
    const identity = await identityFromText(cred.agentKey ?? "").catch((e: Error) => { throw new NodeOperationError(this.getNode(), e.message); });
    let notRegistered = "";
    const cloud = { apiKey: cred.apiKey, apiUrl: cred.apiUrl, agentId: `n8n-${this.getWorkflow().id ?? "workflow"}` };
    const stamper = await cloudStamper(identity, { ...cloud, required: true })
      .catch((e: Error) => { notRegistered = e.message; return cloudStamper(identity, { ...cloud, warn: (m) => this.logger.warn(m) }); }); // only stops items that must be stamped

    // Tries a stamp that is still waiting once more, then stops: nothing may keep running after the node ends.
    const done = async () => { await stamper?.close({ timeoutMs: 0 }).catch(() => undefined); };

    for (let i = 0; i < items.length; i++) {
      try {
        const options: Options = this.getNode().typeVersion >= 2
          ? this.getNodeParameter("additionalOptions", i, {}) as Options
          : {
            toolResult: this.getNodeParameter("toolResult", i, ""),
            isError: this.getNodeParameter("isError", i, false) as boolean,
            requireStamp: this.getNodeParameter("requireStamp", i, false) as boolean,
          };
        const requireStamp = Boolean(options.requireStamp);
        if (requireStamp && notRegistered) throw new NodeOperationError(this.getNode(), notRegistered, { itemIndex: i });
        // One trail per item: each tool call is its own signed, checkable record chain.
        const signed = await signStep(identity, stamper, {
          toolName: this.getNodeParameter("toolName", i) as string,
          args: readJson(this.getNodeParameter("toolArguments", i, ""), "Arguments", {}),
          result: readJson(options.toolResult, "Result", undefined),
          isError: Boolean(options.isError),
          requireStamp,
        });
        out.push({ json: { ...items[i].json, vernot: signed as unknown as IDataObject }, pairedItem: { item: i } });
      } catch (error) {
        if (this.continueOnFail()) {
          out.push({ json: { ...items[i].json, error: (error as Error).message }, pairedItem: { item: i } });
          continue;
        }
        await done();
        throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
      }
    }
    await done();
    return [out];
  }
}
