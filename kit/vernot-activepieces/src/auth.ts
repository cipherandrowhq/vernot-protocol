// SPDX-License-Identifier: Apache-2.0
import { PieceAuth, Property } from "@activepieces/pieces-framework";
import { identityFromText } from "../../shared/signStep";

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
