// SPDX-License-Identifier: Apache-2.0
/** Chatflows: put it between your tools and the agent. Each tool call is signed before the tool runs, its result after. */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Trail, publicRecord } from "@vernotprotocol/sdk";
import { TrailFile } from "../../vernot-pi/src/trailFile";
import { signTool } from "./signTool";
import { credentialInput, signer, type NodeData } from "./common";

class VernotSignedTools {
  label = "VERNOT Signed Tools";
  name = "vernotSignedTools";
  version = 1.0;
  type = "VernotSignedTools";
  icon = "vernot.svg";
  category = "Utilities";
  description = "Signs every call to the tools you connect, before it runs, as tamper-evident records";
  baseClasses = [this.type, "Tool"];
  credential = credentialInput;
  inputs = [
    { label: "Tools", name: "tools", type: "Tool", list: true },
    { label: "Trail Folder", name: "trailDir", type: "string", optional: true, additionalParams: true, placeholder: "/root/.flowise/vernot-trails",
      description: "One JSONL file of signed records per run" },
    { label: "Stop If Stamping Fails", name: "requireStamp", type: "boolean", default: false, optional: true, additionalParams: true,
      description: "A tool whose call VERNOT Cloud could not stamp does not run. Needs an API key" },
  ];

  async init(nodeData: NodeData, _input: string, options: any): Promise<any[]> {
    const tools = (nodeData.inputs?.tools ?? []).flat();
    const required = Boolean(nodeData.inputs?.requireStamp);
    const { identity, stamper } = await signer(nodeData, options);
    if (required && !stamper) throw new Error("Stop If Stamping Fails needs a VERNOT Cloud API key in the credential");
    const dir = nodeData.inputs?.trailDir || join(process.env.FLOWISE_VERNOT_DIR || join(homedir(), ".flowise"), "vernot-trails");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = new TrailFile();
    const trail = new Trail({ identity, peers: [publicRecord(identity)] }, {
      ...(stamper ? { stamper } : {}), stamp: required ? "required" : "best_effort",
      onRecord: file.add,
    });
    file.path = join(dir, `${trail.trailId}.jsonl`);
    return tools.map((t: any) => signTool(t, trail, () => file.flush()));
  }
}
module.exports = { nodeClass: VernotSignedTools };
