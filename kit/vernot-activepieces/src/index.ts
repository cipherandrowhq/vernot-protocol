// SPDX-License-Identifier: Apache-2.0
import { createPiece, createAction, PieceAuth, Property } from "@activepieces/pieces-framework";
import { cloudStamper, identityFromText, readIdentity, readJson, signStep } from "../../shared/signStep";

export const vernotAuth = PieceAuth.CustomAuth({
  required: true,
  description: "Signing is free and needs no account. The piece's README shows how to make the key.",
  props: {
    agentKey: PieceAuth.SecretText({ displayName: "Agent Key", description: "The text of a VERNOT identity file. It signs for this agent, so keep it secret.", required: true }),
    apiKey: PieceAuth.SecretText({ displayName: "VERNOT Cloud API Key", description: "Optional. Adds a receipt to each record.", required: false }),
    apiUrl: Property.ShortText({ displayName: "API URL", description: "Leave empty for https://api.vernot.dev", required: false }),
  },
  validate: async ({ auth }) => {
    try { await identityFromText((auth as { agentKey: string }).agentKey); return { valid: true }; } catch (e) { return { valid: false, error: (e as Error).message }; }
  },
});

export const signToolCall = createAction({
  name: "sign_tool_call",
  auth: vernotAuth,
  displayName: "Sign Tool Call",
  description: "Sign an agent's tool call, and its result if it has run, as tamper-evident records",
  props: {
    toolName: Property.ShortText({ displayName: "Tool Name", required: true }),
    toolArguments: Property.Json({ displayName: "Arguments", required: false, defaultValue: {} }),
    toolResult: Property.LongText({ displayName: "Result", description: "What the tool returned, as JSON or text. Leave empty to sign the call before the tool runs.", required: false }),
    isError: Property.Checkbox({ displayName: "Result Is an Error", required: false, defaultValue: false }),
    requireStamp: Property.Checkbox({
      displayName: "Stop If Stamping Fails", required: false, defaultValue: false,
      description: "Fail this step when VERNOT Cloud cannot stamp the call, so the steps after it do not run. Needs an API key.",
    }),
  },
  async run({ auth, propsValue: p }) {
    const cred = ((auth as { props?: unknown }).props ?? auth) as { agentKey: string; apiKey?: string; apiUrl?: string };
    const identity = await readIdentity({ text: cred.agentKey });
    const stamper = await cloudStamper(identity, { apiKey: cred.apiKey, apiUrl: cred.apiUrl, agentId: "activepieces", required: p.requireStamp, warn: (m) => console.warn(m) });
    let result: unknown;
    if (p.toolResult) { try { result = JSON.parse(p.toolResult); } catch { result = p.toolResult; } }
    return signStep(identity, stamper, {
      toolName: p.toolName, args: readJson(p.toolArguments, "Arguments", {}), result, isError: p.isError, requireStamp: p.requireStamp,
    });
  },
});

export const vernot = createPiece({
  displayName: "VERNOT",
  description: "Tamper-evident records of what your AI agents did",
  auth: vernotAuth,
  minimumSupportedRelease: "0.30.0",
  logoUrl: "https://cipherandrow.com/apple-touch-icon.png",
  authors: ["CipherAndRow"],
  actions: [signToolCall],
  triggers: [],
});
