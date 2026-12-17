// Claims follow src/vernot/wrap/openaiAgents.ts, kit/vernot-py/vernot/openai_agents.py and the Grok tests in
// src/vernot/__tests__/openaiAgentsTracing.node-test.ts and kit/vernot-py/tests/test_openai_agents_tracing.py.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT, NEXT_RELEASE, rows } from "./_shared.mjs";

const PY = `import os
from openai import AsyncOpenAI
from agents import (
    Agent, OpenAIChatCompletionsModel, Runner)
from vernot.openai_agents import VernotRunHooks

xai = AsyncOpenAI(
    base_url="https://api.x.ai/v1",
    api_key=os.environ["XAI_API_KEY"])
agent = Agent(
    name="pricing", tools=[quote],
    model=OpenAIChatCompletionsModel(
        model="grok-4", openai_client=xai))
hooks = VernotRunHooks(v, stamper=stamper,
                       stamp="required")
await Runner.run(agent, "Quote CHI to DAL",
                 hooks=hooks)`;

const TS = `import OpenAI from "openai";
import { Agent, Runner } from "@openai/agents-core";
import * as agents from "@openai/agents-core";
import {
  OpenAIChatCompletionsModel,
} from "@openai/agents-openai";
import { withVernotAgents } from "@vernotprotocol/sdk";

const xai = new OpenAI({
  baseURL: "https://api.x.ai/v1",
  apiKey: process.env.XAI_API_KEY,
});
const model = new OpenAIChatCompletionsModel(xai, "grok-4");
const agent = new Agent({
  name: "pricing", tools: [quote], model,
});
const runner = new Runner();
const trail = withVernotAgents(runner, v, {
  stamper, tracing: agents,
});
await runner.run(agent, "Quote CHI to DAL");
await trail.flush();`;

const ROWS = [
  ["How Grok is reached", "Through xAI's OpenAI compatible API: the Agents SDK's chat completions model on an OpenAI client with base URL <code>https://api.x.ai/v1</code>"],
  ["What is signed", "Every tool call and result the agent's code runs, each handoff and the final answer, hash chained and optionally stamped"],
  ["Inside each tool record", "<code>vernot.tool_call_id</code> (the id Grok gave the call) and, with tracing on, the Agents SDK trace and function span ids"],
  ["What is new code", "Nothing: the same <code>VernotRunHooks</code> and <code>withVernotAgents</code> as for OpenAI models"],
];

export default {
  slug: "grok-xai-agents-signed-tool-calls",
  title: "Signed receipts for Grok tool calls, through xAI's OpenAI compatible API",
  seoTitle: "Grok agents with signed VERNOT receipts via the OpenAI Agents SDK",
  description: "xAI serves Grok through an OpenAI compatible API, so the OpenAI Agents SDK can run a Grok agent. The VERNOT wrappers for the Agents SDK sign its tool calls the same way.",
  summary: "Point the Agents SDK at xAI's endpoint and the VERNOT wrappers sign Grok's tool calls with no new code.",
  date: d,
  tldr: `<p>xAI serves Grok through an OpenAI compatible API. The OpenAI Agents SDK can run an agent on it with its chat completions model and an OpenAI client pointed at <code>https://api.x.ai/v1</code>. The VERNOT wrappers read the Runner, not the model, so <code>VernotRunHooks</code> (Python) and <code>withVernotAgents</code> (TypeScript) sign a Grok agent's tool calls exactly as they do for an OpenAI model.</p>
${rows(ROWS)}`,
  faq: [
    ["Is there a separate Grok wrapper?", "No. Grok support here is the Agents SDK wrappers, through xAI's OpenAI compatible API."],
    ["Does VERNOT call xAI?", "No. Your agent calls xAI. VERNOT signs the tool calls your code runs and, if you set a stamper, sends a blind stamp to VERNOT Cloud."],
    ["Do traces still link?", "Yes. The Agents SDK traces a Grok run like any other, and the receipt spans land under each tool's function span. Where those traces are exported is the SDK's setting."],
    ["Can I use this today?", `The wrappers are in the SDK source and ship in the next release; ${SITE.sdkPublished} on npm and PyPI does not have them yet.`],
  ],
  body: `
<h2>Python</h2>
${NEXT_RELEASE}
${pre(PY)}
<p><code>quote</code> is your <code>@function_tool</code> and <code>v</code> your <code>Vernot</code>. Use any Grok model id xAI lists; <code>grok-4</code> is the one in our tests. With <code>stamp="required"</code> a tool does not run unless its call was stamped.</p>

<h2>TypeScript</h2>
${pre(TS)}
<p>Records are signed beside the run, in order; <code>stamp: "required"</code> is not available in the JS wrapper because the SDK does not wait for event listeners.</p>

<h2>How we tested it</h2>
<p>The tests run the real Runner with the real chat completions model and OpenAI client (<code>@openai/agents-core</code> and <code>@openai/agents-openai</code> 0.23.2 with <code>openai</code> 7.77.0; <code>openai-agents</code> 0.27.0 with <code>openai</code> 3.72.0 for Python). xAI's endpoint is mocked at the HTTP layer, so no request left the machine. They check that both requests went to <code>https://api.x.ai/v1/chat/completions</code> with the Grok model id, that the tool ran once, that the result went back under the call id Grok gave, and that the signed records carry that id and the function span ids and verify.</p>

<h2>Limits</h2>
<ul>
<li>We tested against a mocked endpoint, not xAI's live service. If xAI's API differs from OpenAI's chat completions format in a case we did not cover, that is between the SDK and xAI.</li>
<li>Only tools your code runs are signed. Grok's own messages and any tools xAI runs on its side are not.</li>
<li>The Agents SDK's default trace exporter sends traces to OpenAI. Set your own trace processor if you do not want that.</li>
</ul>
<p>How the trace link works: ${post("openai-agents-sdk-tracing-signed-tool-calls", "signed receipts for OpenAI Agents SDK tool calls, linked to the SDK's traces")}.</p>
${PILOT}`,
};
