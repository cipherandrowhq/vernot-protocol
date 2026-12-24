// SPDX-License-Identifier: MIT
import type { ICredentialType, INodeProperties } from "n8n-workflow";

export class VernotApi implements ICredentialType {
  name = "vernotApi";
  displayName = "VERNOT API";
  icon = { light: "file:vernot.svg", dark: "file:vernot.dark.svg" } as const;
  documentationUrl = "https://github.com/cipherandrowhq/vernot-protocol/tree/main/kit/vernot-n8n#set-up";
  testedBy = "vernotKeyTest";
  properties: INodeProperties[] = [
    {
      displayName: "Agent Key",
      name: "agentKey",
      type: "string",
      typeOptions: { password: true },
      required: true,
      default: "",
      placeholder: '{"vernot_identity":1,"alg":"ML-DSA-44",...}',
      description: "The text of a VERNOT identity file. It signs for this agent, so keep it secret. The documentation shows how to make one.",
    },
    {
      displayName: "VERNOT Cloud API Key",
      name: "apiKey",
      type: "string",
      typeOptions: { password: true },
      default: "",
      description: "Optional. Adds a receipt to each record. Leave empty to sign only: signing is free and needs no account.",
    },
    { displayName: "API URL", name: "apiUrl", type: "string", default: "https://api.vernot.dev" },
  ];
}
