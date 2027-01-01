// SPDX-License-Identifier: MIT
/** The Agreement part of the VERNOT node: work on an agreement that both companies have signed. */
import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { NodeOperationError } from "n8n-workflow";
import { agreementStep, type AgreementAction } from "../../../shared/agreementStep";
import { readJson } from "../../../shared/signStep";

type Operation = AgreementAction["do"];

const forOps = (...operation: Operation[]) => ({ show: { resource: ["agreement"], operation } });
const money = { type: "string", default: "", placeholder: "e.g. 48.00 USD" } as const;

const agreementFields: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: { show: { resource: ["agreement"] } },
    default: "read",
    options: [
      { name: "Add Note", value: "note", action: "Add a note", description: "Sign a note the other company will read" },
      { name: "Check Result", value: "check", action: "Check a result", description: "Say if the other company's result is right" },
      { name: "Confirm", value: "confirm", action: "Confirm finished work", description: "Say that all the work you asked for is done" },
      { name: "Dispute", value: "dispute", action: "Open a dispute", description: "Say that something is wrong. People settle it." },
      { name: "Finish", value: "finish", action: "Finish the work", description: "Say that you did all of your work" },
      { name: "Hand In Step", value: "submit", action: "Hand in a step", description: "Sign the result of a step, with its files" },
      { name: "Read", value: "read", action: "Read an agreement", description: "Get its status, its steps and whether it is okay to pay. Signs nothing." },
      { name: "Record Payment Received", value: "received", action: "Record a payment you received", description: "Say that the money arrived" },
      { name: "Record Payment Sent", value: "paid", action: "Record a payment you sent", description: "Say that your payment system sent the money. VERNOT never moves money." },
      { name: "Start Step", value: "start", action: "Start a step", description: "Check the step against the agreed limits, before you do the work" },
      { name: "Step Failed", value: "failed", action: "Say that a step failed", description: "Say that a step you started did not work" },
    ],
  },
  {
    displayName: "Agreement Link",
    name: "link",
    type: "string",
    typeOptions: { password: true },
    default: "",
    required: true,
    displayOptions: { show: { resource: ["agreement"] } },
    description: "The agreement's private link, which signs for your company in this agreement only. Keep it secret: n8n saves it with the workflow and its runs. If your company pays, the usual link works too, with the agent key that sent the offer and its account's API key in the credential.",
  },
  {
    displayName: "Step",
    name: "step",
    type: "string",
    default: "",
    required: true,
    placeholder: "e.g. dropoff",
    description: "The step's ID, as Read shows it under steps",
    displayOptions: forOps("start", "submit", "failed", "check"),
  },
  {
    displayName: "Result Is Right",
    name: "right",
    type: "boolean",
    default: false,
    description: "Whether the other company's result is right. Yes can make the money owed, so check in your own system, not from what the result says.",
    displayOptions: forOps("check"),
  },
  {
    displayName: "How You Know",
    name: "how",
    type: "string",
    default: "",
    required: true,
    placeholder: "e.g. Matches order 1042 in our shop",
    description: "How you checked it, or what is wrong with it. The other company reads this.",
    displayOptions: forOps("check"),
  },
  {
    displayName: "Reason",
    name: "why",
    type: "string",
    default: "",
    required: true,
    description: "Why the step did not work. The other company reads this.",
    displayOptions: forOps("failed"),
  },
  {
    displayName: "Text",
    name: "text",
    type: "string",
    default: "",
    required: true,
    description: "What the other company will read",
    displayOptions: forOps("note", "dispute"),
  },
  {
    displayName: "Reference",
    name: "reference",
    type: "string",
    default: "",
    description: "Your bank's or payment system's reference for the money",
    displayOptions: forOps("paid", "received"),
  },
  {
    displayName: "Price",
    name: "price",
    ...money,
    description: "What the step costs. Needed when the step may cost something.",
    displayOptions: forOps("start", "submit"),
  },
  {
    displayName: "Additional Options",
    name: "startOptions",
    type: "collection",
    placeholder: "Add option",
    default: {},
    displayOptions: forOps("start"),
    options: [
      { displayName: "Details (JSON)", name: "details", type: "string", default: "", description: "Values the agreed limits are checked against, such as {\"weight_kg\": 14}" },
    ],
  },
  {
    displayName: "Files",
    name: "files",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    placeholder: "Add File",
    default: {},
    description: "Files the step has to come with. They stay in n8n: only their fingerprints are shared.",
    displayOptions: forOps("submit"),
    options: [{
      displayName: "File",
      name: "file",
      values: [
        { displayName: "Name in the Agreement", name: "label", type: "string", default: "", placeholder: "e.g. photo", description: "The name the agreement gives this file" },
        { displayName: "Input Binary Field", name: "binary", type: "string", default: "data", hint: "The name of the input field that holds the file" },
      ],
    }],
  },
  {
    displayName: "Additional Options",
    name: "submitOptions",
    type: "collection",
    placeholder: "Add option",
    default: {},
    displayOptions: forOps("submit"),
    options: [
      { displayName: "Code From the Place", name: "code", type: "string", typeOptions: { password: true }, default: "", description: "The one-time code, when the step needs one" },
      { displayName: "Details (JSON)", name: "details", type: "string", default: "", description: "Values the agreed limits are checked against, such as {\"weight_kg\": 14}" },
      { displayName: "Result (JSON)", name: "result", type: "string", default: "", description: "A small value the other company will read" },
    ],
  },
];

/** The node's fields with the choice between a tool call and an agreement. A workflow saved before has no choice, so it stays a tool call. */
export const withAgreements = (toolCall: INodeProperties[]): INodeProperties[] => [
  {
    displayName: "Resource",
    name: "resource",
    type: "options",
    noDataExpression: true,
    default: "toolCall",
    options: [
      { name: "Agreement", value: "agreement" },
      { name: "Tool Call", value: "toolCall" },
    ],
  },
  ...toolCall.map((p) => ({ ...p, displayOptions: { ...p.displayOptions, show: { ...p.displayOptions?.show, resource: ["toolCall"] } } })),
  ...agreementFields,
];

async function actionOf(this: IExecuteFunctions, i: number): Promise<AgreementAction> {
  const text = (name: string) => String(this.getNodeParameter(name, i, "") ?? "");
  const details = (o: { details?: unknown }) => {
    const args = readJson(o.details, "Details", undefined);
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) throw new NodeOperationError(this.getNode(), "Details is an object, such as {\"weight_kg\": 14}", { itemIndex: i });
    return args ? { args: args as Record<string, unknown> } : {};
  };
  const op = this.getNodeParameter("operation", i) as Operation;
  switch (op) {
    case "start": return { do: op, step: text("step"), price: text("price"), ...details(this.getNodeParameter("startOptions", i, {}) as IDataObject) };
    case "submit": {
      const more = this.getNodeParameter("submitOptions", i, {}) as { code?: string; details?: unknown; result?: unknown }, files: Record<string, Uint8Array> = {};
      for (const { label, binary } of (this.getNodeParameter("files.file", i, []) as { label?: string; binary?: string }[])) {
        if (!label || !binary) throw new NodeOperationError(this.getNode(), "Each file needs its name in the agreement and its input binary field", { itemIndex: i });
        files[label] = new Uint8Array(await this.helpers.getBinaryDataBuffer(i, binary));
      }
      return { do: op, step: text("step"), price: text("price"), ...details(more), result: readJson(more.result, "Result", undefined), files, code: more.code };
    }
    case "failed": return { do: op, step: text("step"), why: text("why") };
    case "check": return { do: op, step: text("step"), right: this.getNodeParameter("right", i, false) === true, how: text("how") };
    case "note": case "dispute": return { do: op, text: text("text") };
    case "paid": case "received": return { do: op, text: text("reference") };
    default: return { do: op };
  }
}

/** Does what each item asks for, and adds how its agreement stands now. */
export async function runAgreements(this: IExecuteFunctions, cred: { agentKey?: string; apiKey?: string; apiUrl?: string }): Promise<INodeExecutionData[]> {
  const items = this.getInputData(), out: INodeExecutionData[] = [];
  for (let i = 0; i < items.length; i++) {
    try {
      const now = await agreementStep({ link: this.getNodeParameter("link", i, "") as string, agentKey: cred.agentKey, apiKey: cred.apiKey, apiUrl: cred.apiUrl }, await actionOf.call(this, i));
      out.push({ json: { ...items[i].json, agreement: now as unknown as IDataObject }, pairedItem: { item: i } });
    } catch (error) {
      if (!this.continueOnFail()) throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
      out.push({ json: { ...items[i].json, error: (error as Error).message }, pairedItem: { item: i } });
    }
  }
  return out;
}
