// Claims follow kit/vernot-sdk/examples/frameworks/vercel-ai (agent.ts, agent.test.ts) and src/vernot/wrap/vercelAi.ts.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT } from "./_shared.mjs";

const CODE = `import { generateText, tool, stepCountIs } from "ai";
import { Trail, Stamper, loadOrCreateIdentity, publicRecord,
  registerAgentKey, verifyTrail, vernotTools }
  from "@vernotprotocol/sdk";

const identity = await loadOrCreateIdentity();
const peers = [publicRecord(identity)];

// Vernot Cloud: register the agent key once, then stamp every record.
// Agent names are shared by every account, so make yours unique.
await registerAgentKey({ apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!, identity,
  agentId: \`refund-agent-\${identity.keyId.slice(0, 8)}\` });
const stamper = new Stamper({ apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
  signerPublicKey: identity.publicKey, mode: "background" });
const trail = new Trail({ identity, peers }, { stamper });

const result = await generateText({
  model,                                       // any AI SDK model
  tools: vernotTools({ issueRefund }, trail),  // signs each call and result
  stopWhen: stepCountIs(3),
  prompt: "Refund $18 on order A-1042",
});
await trail.output(result.text);
await trail.flush();
console.log((await verifyTrail(trail.records, peers)).ok);`;

export default {
  slug: "vercel-ai-sdk-agent-example-signed-tool-calls-vernot-cloud",
  title: "A Vercel AI SDK agent with signed, stamped tool calls: a runnable example",
  seoTitle: "Vercel AI SDK agent with signed tool calls and Vernot Cloud receipts (example)",
  description: "A one-file Vercel AI SDK agent that signs every tool call and result with Vernot, then stamps each one with Vernot Cloud. Runs offline with a scripted model; 4 tests.",
  summary: "One file, one wrapper line, and each tool call your AI SDK agent makes has a signed record and a receipt from a log you do not run.",
  date: d,
  tldr: `<p>The Vercel AI SDK agent in <code>kit/vernot-sdk/examples/frameworks/vercel-ai</code> wraps its tools with <code>vernotTools</code>. Each tool call is signed with the agent's own post-quantum key before the tool runs, and each result after. Set <code>VERNOT_API_KEY</code> from <a href="${SITE.cloud}/">Vernot Cloud</a> and every record is also stamped by a receipt log you do not run, so a customer or auditor can check the receipt without trusting your logs. Without a key it still signs and checks the trail, offline, free, with no account. It uses the published <code>@vernotprotocol/sdk</code> 0.5.0.</p>`,
  faq: [
    ["Do I need Vernot Cloud?", "No. Signing and checking a trail is free and needs no account. Vernot Cloud adds the receipt: a stamp from a log you do not run, so the record does not depend on your own say-so."],
    ["Does the model see anything from Vernot?", "No. Only the tools are wrapped. The model, its prompts and its answers are not changed."],
    ["What leaves my process when I stamp?", "A digest of each record and its signature, with the agent's public key. Not the tool arguments or results."],
    ["Can it stop a tool that could not be stamped?", "Yes. Pass stamp: \"required\" in the Trail options and a call that could not be stamped throws before the tool runs; the AI SDK hands the model a tool error."],
    ["Does it work with streaming tools and client-side tools?", "A streaming tool (an async generator execute) is recorded with its last value. Tools with no execute pass through untouched, so they are not signed."],
  ],
  body: `
<h2>The example</h2>
<p>A refund agent with one tool, <code>issueRefund</code>. The model is scripted so the file runs offline as shipped; replace it with your own provider's model and nothing else changes.</p>
${pre(CODE)}
<p>Run it from the example folder with <code>npm install</code>, then <code>npm start</code>. Without <code>VERNOT_API_KEY</code> it prints that records are signed but not stamped, then the answer and <code>trail: ok=true records=3 kinds=tool_call,tool_result,agent_output</code>. The wrapper itself is described on the <a href="/vercel-ai-sdk.html">Vercel AI SDK page</a>.</p>

<h2>Why add Vernot Cloud</h2>
<p>A signed trail shows who signed each step and that nothing was reordered. It cannot show when it was signed, because the signer holds the clock. A Vernot Cloud receipt is a stamp from a log run by someone else, so a buyer, a regulator or a counterparty can check the record without taking your word for it. <a href="${SITE.cloud}/">Get a Vernot Cloud key at cipherandrow.com</a>; the example registers the agent's public key with your account on its first run, and stamps in the background so the agent never waits.</p>

<h2>How we tested it</h2>
<p>Four tests run offline with Node's test runner: with a scripted model and the real AI SDK 7.1.15 they check that the call, its result and the answer are signed and the trail verifies, that the tool ran once with the arguments the model chose, that with an API key the key is registered and each record is stamped (against a fake Vernot Cloud that records what it receives), and that a refused registration stops before any stamping.</p>

<h2>Limits</h2>
<ul>
<li>Not run against the live Vernot Cloud service or against a real model provider. The Cloud path is tested only against a fake service.</li>
<li>Only tools are signed. Model calls are not, and the answer is signed only if you call <code>trail.output</code>.</li>
<li>A trail proves what the agent said and did. It does not prove a tool's answer was true.</li>
<li>Written for AI SDK 7. The wrapper reads each tool's <code>execute</code> and has no <code>ai</code> import.</li>
</ul>
<p>Related: ${post("signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor", "signed trails for the Claude Agent SDK, PydanticAI, LiteLLM, Claude Code and Cursor")}.</p>
${PILOT}`,
};
