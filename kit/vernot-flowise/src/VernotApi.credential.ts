// SPDX-License-Identifier: Apache-2.0
class VernotApi {
  label = "VERNOT";
  name = "vernotApi";
  version = 1.0;
  description = "Signing is free and needs no account. A VERNOT Cloud key adds a receipt to each record.";
  inputs = [
    { label: "VERNOT Cloud API Key", name: "vernotApiKey", type: "password", optional: true },
    { label: "API URL", name: "vernotApiUrl", type: "string", optional: true, placeholder: "https://api.vernot.dev" },
    { label: "Agent Key File", name: "vernotIdentityPath", type: "string", optional: true, placeholder: "/root/.flowise/vernot-agent.json",
      description: "Made on first use. Keep it on a volume that lasts" },
  ];
}
module.exports = { credClass: VernotApi };
