// Everything VERNOT does, on one page: the protocol, the gateway and agent controls, and VERNOT Cloud.
// Each row names a feature that ships in this repository and links to the page or post that explains it.
// Keep it to shipped features. Planned work stays off this page.
import { ASK_TOOLS } from "./ask-first.mjs";
import { SITE } from "./site.mjs";
import { AGREEMENTS, AGREEMENTS_ITEM } from "./agreements.mjs";

const live = `<span class="tag live">Available</span>`;
const soon = `<span class="tag soon">Coming</span>`;
// The hosted MCP connector (src/vernot/mcp/hosted.ts) answers only where the worker has VERNOT_MCP_HOSTED=on.
const MCP_HOSTED = process.env.MCP_HOSTED_LIVE !== "0";
const post = slug => `/blog/${slug}.html`;
const row = ([name, what, href, tag = live]) => `<tr><th scope="row">${href ? `<a href="${href}">${name}</a>` : name}</th><td>${what}</td><td>${tag}</td></tr>`;
const table = rows => `<div class="scroll"><table><thead><tr><th>Feature</th><th>What it does</th><th>Status</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`;

const PROTOCOL = [
  ["Signed messages", "Every agent message carries a post-quantum signature (ML-DSA-44) that anyone with the sender's public key can check, offline, years later.", "/how-it-works.html"],
  ["Replay refusal", "A captured message sent a second time is refused by the verifier.", "/security.html"],
  ["Delegation grants", "A signed grant says who allowed an agent to act, and how far: caps, allowed values, chains of up to 8 hops.", post("delegation-grants-signed-limits-for-agents")],
  ...(AGREEMENTS ? [AGREEMENTS_ITEM] : []),
  ["Human approval receipts", "A person's approval is signed into the message it approves, so the receiver can check it was really given.", post("human-approval-receipts-ai-agent-actions")],
  ["Batch and stream signing", "One signature covers many log lines, or a live feed about every second. Actions are still signed one by one.", "/high-volume.html"],
  ["Several approvers", "A call can need a signed yes from two or more different people.", "/several-approvers.html"],
  ["Spending limit", "A cap per call, day and month, set in your agent's code. A call over it is refused before the tool runs. It runs inside the agent's own process.", "/sdks.html#spending-limit"],
  ["Signed handoff chains", "Each agent in a chain signs its step and the one before it, so a dropped or edited step shows.", "/handoff-chains.html"],
  ["Model provenance", "The model that produced a message is signed into it. Prompts are never carried, only their hash.", post("model-provenance-which-model-signed-ai-agent-messages")],
  ["Signed agent trails", "Every tool call, result, handoff and final answer becomes a signed, hash-chained record, with drop-ins for LangChain, OpenAI Agents, PydanticAI and the Claude Agent SDK.", post("signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor")],
  ["MCP and A2A signing", "One line wrappers sign MCP tool calls and A2A messages, including the tool list, so a poisoned tool list is caught.", post("sign-mcp-and-a2a-traffic")],
  ["SPIFFE and WAG binding", "A message is accepted only when the mTLS workload or the access token names the same agent as the signing key.", post("spiffe-mtls-signed-agent-messages")],
  ["Agentic commerce evidence", "Signed x402 requests, AP2 mandate chains (SD-JWT) checked hop by hop, and evidence for ACP and UCP checkouts.", post("ap2-mandate-receipts")],
  ["Proof packages", "One zip for a dispute: the receipts, your messages and a cover page a lawyer can read.", "/proof-package.html"],
  ["File timestamps", "Outside services date any file. Only its hash leaves your machine.", "/file-timestamps.html"],
  ["Key custody", "Shows where an agent's key is held, with proofs from Android, Apple and TPM chips.", "/key-custody.html"],
  ["Signing kits", "Voice calls, chat, email, browser agents, robots and drones. Robots and drones are tested in simulation only.", "/kits.html"],
  ["Receipt viewer", "Open a trail or an approval in a browser and see who did what. Nothing is uploaded.", "/receipts.html"],
  ["Signed webhooks", "Public key webhooks in the Standard Webhooks headers, bound to one endpoint, with no shared secret.", "/signed-webhooks.html"],
];

const GATEWAY = [
  ["Self-hosted gateway", "A sidecar that signs what your agents send and refuses unsigned or tampered calls coming in. One Docker command to try.", "/gateway.html"],
  ["Blind stamping", "Only a signature and a fingerprint leave your network. VERNOT Cloud never sees the message.", post("blind-stamping-only-a-fingerprint-leaves")],
  ["Per-agent tokens", "Each agent reaches the gateway with its own token, so \"the procurement agent sent this\" means exactly that.", `${SITE.cloud}/agent-controls/`],
  ["Limits and held calls", "Rules hold a risky call until a person approves it, from the dashboard, Slack, the gateway console or the command line.", `${SITE.cloud}/agent-controls/held-calls.html`],
  ["Stop repeats", "Name what makes a call unique, like the vendor and the invoice number. If an agent sends it again, the second one is refused.", `${SITE.cloud}/agent-controls/stop-repeats.html`],
  ["Test rules first", "See which of the last day's calls a set of rules would have held or refused, before you switch to it.", `${SITE.cloud}/agent-controls/change-rules.html`],
  ["Intent firewall", "Refuses calls that do not match what the agent was started to do, with a shadow mode to try rules first.", post("agent-controls-guardrails-kill-switch-undo-firewall")],
  ["Undo and rewind", "Holds a chosen call for 10 to 60 seconds so you can cancel it, and rewinds supported writes in Slack and GitHub, on every plan.", post("agent-controls-guardrails-kill-switch-undo-firewall")],
  ["Flight recorder", "A signed, hash-chained log of every allow, hold and deny decision. Editing or deleting an entry breaks it.", `${SITE.cloud}/agent-controls/`],
  ["Kill switch", "Stops a key or a delegation grant on your own gateways at once.", post("agent-controls-guardrails-kill-switch-undo-firewall")],
  ["Keys in AWS KMS", "The gateway signs with a key held in AWS KMS instead of a file.", "/gateway.html"],
];

const CLOUD = [
  ["One prompt setup", "Paste one prompt into your coding agent. It adds VERNOT Cloud to your project, and you approve once.", `${SITE.cloud}/connect-your-agent.html`],
  ["Test side", "Every account has one, with its own keys and agents and 10,000 free test receipts a month."],
  ["Stop from the dashboard", "Stops an agent that uses only the SDK, within about a minute. It runs inside the agent's own program."],
  ["See and stop agents from a chat", "Ask your coding assistant to list your agents, explain a blocked call or stop an agent. Only a person can start it again.", "/sdks.html#mcp"],
  ["Receipts", "An outside, timestamped receipt for each stamped message, with a link a partner can open.", "/receipts.html"],
  ["Readable report", "Open a proof file and read each step in plain words, free and with no account. Nothing is uploaded.", "/report/"],
  ["Integration check and alerts", "A free check finds setup problems and writes a prompt to fix each one. We email you when an agent goes quiet. Paid plans can also set an alert for each API key.", `${SITE.cloud}/integration-health.html`],
  ["Alerts for limits, blocked calls and stops", "Your team hears when an agent has used 80% or 95% of a limit, when a call is blocked and when an agent is stopped. By email, Slack or a signed webhook.", `${SITE.cloud}/agent-controls/alerts.html`],
  ["Practice agent", "Ask it to pay a bill in your dashboard, and see it allowed, held or refused. No real money moves."],
  ["n8n, Zapier and Vapi", "Your dashboard makes the steps to paste in, with nothing to install. They check your limits and get a receipt.", "/integrations.html"],
  ...(ASK_TOOLS ? [["Ask first in n8n, Vapi and Claude Code", "An action waits for your yes, with no code to write. n8n and Vapi then do it by themselves. Claude Code asks before it pushes, deploys or deletes.", `${SITE.cloud}/ask-me-first-tools.html`]] : []),
  ["Outside timestamps", "Every hour the receipt log is anchored with outside timestamp services (RFC 3161, Sigstore Rekor). Seven outside witnesses cosign it too, on a network that is still in staging.", post("receipt-log-anchored-hourly-outside-timestamps")],
  ["Checkpoint watch", "Hand VERNOT Cloud the log checkpoints you received and it warns you if anyone was shown a different log.", post("catch-a-split-view-of-the-receipt-log-witness-and-monitor")],
  ["Verify without VERNOT Cloud", "The <code>vernot verify</code> command checks a receipt from saved files, even if the service is gone.", post("prove-ai-agent-action-to-partner-offline")],
  ["Audit pack", "One zip for a date range: a PDF summary, every receipt with its proofs, and a README on checking it offline.", post("ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence")],
  ["SIEM export", "Streams your account's audit log to Splunk, Datadog or any signed https webhook.", `${SITE.cloud}/vernot-cloud.html`],
  ["Serverless stamping", "<code>ephemeralStamper</code> in the TypeScript SDK stamps from short-lived functions, CI jobs and sandboxes, sends only a fingerprint, and flushes before the process stops.", "/sdks.html"],
  ["Claude and ChatGPT connector", "A hosted MCP server at <code>api.vernot.dev/mcp</code>. Add it as a custom connector and sign in with OAuth, then check signed messages, look up agents and read your usage and receipts from chat. Every tool only reads.", "/claude.html", MCP_HOSTED ? live : soon],
];

export const capabilities = {
  path: "capabilities.html", side: true,
  title: "Everything VERNOT does: protocol, gateway and VERNOT Cloud",
  description: "Every VERNOT feature on one page: signed messages, delegation grants, approvals, model provenance and signed trails; the gateway's holds, firewall, undo, flight recorder and kill switch; and VERNOT Cloud receipts, anchors, audit packs and SIEM export.",
  schema: ["org", "techarticle"], crumbs: [["Everything VERNOT does"]],
  body: `
<h1>Everything VERNOT does</h1>
<p class="lede">VERNOT does more than sign a message. This page lists every feature that ships today, in three parts: the open protocol, the gateway that runs next to your agents, and VERNOT Cloud, the hosted service.</p>

<h2>The protocol</h2>
<p>Open, free, and in the SDKs for TypeScript and Python.</p>
${table(PROTOCOL)}

<h2>The gateway and agent controls</h2>
<p>The gateway is open source. Holds, the firewall, undo, the flight recorder and per-agent tokens are part of agent controls, which are closed source. The core controls come with every VERNOT Cloud plan.</p>
${table(GATEWAY)}

<h2>VERNOT Cloud</h2>
<p>The hosted service from Cipher &amp; Row: a third party record of what your agents sent. <a href="${SITE.cloud}/vernot-cloud.html">Plans and prices</a>.</p>
${table(CLOUD)}
`,
};
