// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { homedir } from "node:os";
import { cloudStamper, readIdentity } from "../../shared/signStep";

export interface NodeData { credential?: string; inputs?: Record<string, any> }

/** Flowise's own helpers, found next to where these files are installed (flowise-components/dist/nodes/tools/Vernot). */
export function flowiseUtils(): { getCredentialData(id: string, options: any): Promise<Record<string, any>> } {
  return require("../../../src/utils");
}

export async function signer(nodeData: NodeData, options: any) {
  const cred = nodeData.credential ? await flowiseUtils().getCredentialData(nodeData.credential, options) : {};
  const identity = await readIdentity({ path: cred.vernotIdentityPath || join(process.env.FLOWISE_VERNOT_DIR || join(homedir(), ".flowise"), "vernot-agent.json") });
  const stamper = await cloudStamper(identity, { apiKey: cred.vernotApiKey, apiUrl: cred.vernotApiUrl, agentId: `flowise-${options?.chatflowid ?? "flow"}`.slice(0, 64), required: Boolean(nodeData.inputs?.requireStamp), warn: (m) => console.warn(m) });
  return { identity, stamper, hasKey: Boolean(cred.vernotApiKey) };
}

export const credentialInput = { label: "VERNOT Credential", name: "credential", type: "credential", credentialNames: ["vernotApi"], optional: true };
