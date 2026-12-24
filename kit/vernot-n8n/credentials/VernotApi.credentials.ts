// SPDX-License-Identifier: MIT
import type { ICredentialTestRequest, ICredentialType, INodeProperties } from "n8n-workflow";

export class VernotApi implements ICredentialType {
  name = "vernotApi";
  displayName = "VERNOT API";
  icon = { light: "file:vernot.svg", dark: "file:vernot.dark.svg" } as const;
  documentationUrl = "https://github.com/cipherandrowhq/vernot-protocol/tree/main/kit/vernot-n8n#set-up";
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

  /**
   * n8n runs this itself, so it can only look at the agent key's shape; the node checks the key fully when it runs.
   * An agent key of the wrong shape asks for a page that does not exist, so the 404 rule can say so. The key is not sent.
   */
  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{ ($credentials.apiUrl || "https://api.vernot.dev").replace(/\\/+$/, "") }}',
      url: '={{ [/"vernot_identity"\\s*:\\s*1\\b/, /"alg"\\s*:\\s*"ML-DSA-44"/, /"seed"\\s*:\\s*"[0-9a-f]{64}"/].every((r) => r.test($credentials.agentKey || "")) ? (($credentials.apiKey || "").trim() ? "/v1/account/usage" : "/health") : "/agent-key-not-valid" }}',
      headers: { "X-API-Key": '={{ ($credentials.apiKey || "").trim() }}' },
    },
    rules: [
      { type: "responseCode", properties: { value: 404, message: "The agent key is not an ML-DSA-44 VERNOT identity file, or the API URL is wrong" } },
      { type: "responseCode", properties: { value: 401, message: "VERNOT Cloud did not accept the API key" } },
    ],
  };
}
