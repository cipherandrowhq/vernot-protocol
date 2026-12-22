// Integrations overview (docs). Facts follow kit/vernot-py, kit/vernot-voice, kit/vernot-mcp/BROWSER-AGENTS.md and kit/vernot-ros2.
// Open wrappers only sign and stamp. Rows marked 0.4.0 follow the 0.4.0 CHANGELOG; the voice kit is still a private draft.
import { SITE } from "./site.mjs";

const REPO = SITE.repo || "/sdks.html";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

export const integrations = {
  path: "integrations.html", side: true,
  title: "VERNOT integrations: agent frameworks, coding agents, voice, browser agents and robots",
  seoTitle: "VERNOT integrations: Claude Agent SDK, PydanticAI, LiteLLM, Claude Code, Cursor, Vapi, Retell, ROS 2",
  description: "Where VERNOT plugs in: signed trails for agent frameworks, coding agents, voice agents, browser agents, procurement and ROS 2 robots, and what each does and does not do.",
  schema: ["org", "techarticle"], crumbs: [["Integrations"]],
  body: `
<h1>Integrations</h1>
<p class="lede">Most of the time you do not change your agent. You wrap its tools, add a hook, or put a small proxy in front of its server, and every call and result is signed with ML-DSA-44 into a trail that anyone can check offline.</p>
<p class="small">Status on 21 December 2026: everything marked 0.4.0, 0.5.0 or 0.6.0 is on npm and PyPI. The voice kit is a private draft, not published, and none of it has been run against a live voice platform. These pieces sign and stamp. They do not block, hold or approve a call: that is the job of agent controls, which run in your own gateway.</p>

<h2 id="table">At a glance</h2>
<div class="scroll"><table><thead><tr><th scope="col">Where your agent runs</th><th scope="col">How it plugs in</th><th scope="col">Since</th></tr></thead><tbody>
<tr><td>Vercel AI SDK, LangChain.js, OpenAI Agents SDK</td><td><a href="/vercel-ai-sdk.html">Wrappers in the SDK</a>; <a href="/blog/vercel-ai-sdk-agent-example-signed-tool-calls-vernot-cloud.html">a runnable Vercel AI SDK example with Vernot Cloud stamps</a>${SITE.v070Vercel ? `; <a href="/blog/vercel-ai-sdk-signed-model-answers-vernot.html"><code>vernotModel</code> signs the model's answers too</a> (0.7.0)` : ""}</td><td>0.2.0</td></tr>
<tr><td>n8n workflows</td><td><a href="/blog/n8n-ai-agent-signed-tool-calls-vernot-cloud.html">A community node that signs and stamps a tool call</a> (private draft, not yet run in n8n)</td><td>Draft</td></tr>
<tr><td>OpenAI Agents SDK tracing (TypeScript and Python)</td><td><code>withVernotAgents</code> / <code>VernotRunHooks</code>, <a href="/blog/openai-agents-sdk-tracing-signed-tool-calls.html">trace and span ids signed, a <code>vernot.receipt</code> span in the SDK trace</a></td><td>0.4.0</td></tr>
<tr><td>Grok (xAI)</td><td>The OpenAI Agents wrappers <a href="/blog/grok-xai-agents-signed-tool-calls.html">through xAI's OpenAI compatible API</a></td><td>0.4.0</td></tr>
${SITE.v070Grok ? `<tr><td>Grok on the xAI API, no framework (chat completions, Responses, Grok Voice events)</td><td><a href="/grok.html"><code>withVernotGrok</code> / <code>with_vernot_grok</code></a>: signs each model call and each tool call; <code>npx create-vernot-app --grok</code></td><td>0.7.0 (not yet published)</td></tr>\n` : ""}<tr><td>Google Gen AI SDK (Gemini), outside ADK</td><td><code>vernotGeminiTool</code> / <code>vernot_gemini_tools</code>, <a href="/blog/gemini-google-genai-sdk-signed-function-calls.html">linked to OTel tool spans</a></td><td>0.4.0</td></tr>
${SITE.v070Langchain ? `<tr><td>LangChain agents (Python)</td><td><code>VernotMiddleware</code> in <code>langchain-vernot</code>, <a href="/langchain.html">signs each call before the tool runs; can stop an unstamped call</a></td><td><code>langchain-vernot</code> 0.1.0</td></tr>\n` : ""}<tr><td>LangChain and LangGraph (TypeScript and Python), <a href="/langchain.html">guide</a></td><td><code>vernotCallbacks</code> / <code>VernotCallbackHandler</code>, <a href="/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html">LangSmith run ids and OTel ids signed</a></td><td>0.4.0</td></tr>
<tr><td>CrewAI (Python), <a href="/crewai.html">guide</a></td><td><code>VernotCrewHooks</code>, <a href="/blog/crewai-agent-signed-receipts-vernot-cloud.html">one example file with Cloud receipts</a></td><td>0.2.0</td></tr>
<tr><td>LlamaIndex (Python), <a href="/llamaindex.html">guide</a></td><td><code>vernot_tools</code>, <a href="/blog/llamaindex-agent-signed-receipts-vernot-cloud.html">one example file with Cloud receipts</a></td><td>0.2.0</td></tr>
<tr><td>Strands Agents, AWS Bedrock AgentCore (Python)</td><td><code>VernotStrandsHooks</code>, <code>VernotAgentCoreTrails</code>, <a href="/blog/strands-agents-bedrock-agentcore-signed-tool-calls.html">one trail per AgentCore session</a></td><td>0.4.0</td></tr>
<tr><td>Microsoft Agent Framework, Semantic Kernel (Python)</td><td><code>VernotFunctionMiddleware</code>, <code>VernotKernelFilter</code>, <a href="/blog/microsoft-agent-framework-semantic-kernel-signed-tool-calls.html">linked to the tool trace</a></td><td>0.4.0</td></tr>
<tr><td>Mastra</td><td><code>vernotMastraTools</code>, <a href="/blog/mastra-agents-signed-tool-calls-tracing.html">linked to Mastra's tool_call span or an OTel span</a></td><td>0.4.0</td></tr>
<tr><td>MCP servers, A2A agents</td><td>Signed tool calls and cards; <code>vernot-mcp run -- &lt;server&gt;</code> for zero code</td><td>0.1.0</td></tr>
<tr><td>Claude Agent SDK</td><td><code>VernotClaudeHooks</code></td><td>0.4.0</td></tr>
<tr><td>PydanticAI</td><td><code>VernotCapability</code>, <a href="/blog/pydantic-ai-signed-tool-calls-opentelemetry.html">linked to its execute_tool spans</a></td><td>0.4.0</td></tr>
<tr><td>LiveKit Agents (Python voice agents)</td><td><code>VernotLiveKit</code>, <a href="/blog/livekit-agents-signed-tool-calls.html">signs each tool call and result, optional Cloud stamps</a></td><td>0.6.0</td></tr>
${process.env.OPENAI_REALTIME_PAGE === "1" || SITE.v070 ? `<tr><td>OpenAI Realtime (voice agents)</td><td><code>openaiRealtimeSession</code>, <a href="/openai-realtime.html">signs each function call and result, optional stamps for spoken turns and audio</a>; tested with scripted events and one session on the live API</td><td>0.7.0 kits</td></tr>\n` : ""}${process.env.PIPECAT_PAGE === "1" ? `<tr><td>Pipecat (Python voice agents)</td><td><code>VernotPipecat</code>, <a href="/pipecat.html">signs each function call and result, optional stamps for spoken turns</a>; tested in a running pipeline, not on a live call</td><td>0.6.0</td></tr>\n` : ""}<tr><td>LiteLLM</td><td><code>VernotLogger</code></td><td>0.4.0</td></tr>
<tr><td>Claude Code, Cursor</td><td>Local daemon <code>vernot hooks serve</code> and hooks</td><td>0.4.0</td></tr>
<tr><td>Claude API and Managed Agents (Anthropic SDK tool runners)</td><td><code>vernotClaudeTools</code> and <code>runClaudeToolUse</code>, <a href="/claude-opentelemetry.html#claude-api">linked to Claude's tool spans</a></td><td>0.4.0</td></tr>
<tr><td>OpenTelemetry traces (Claude Code, Agent SDK, MCP)</td><td><a href="/claude-opentelemetry.html">Trace ids in signed messages, receipt ids on spans</a></td><td>0.4.0</td></tr>
<tr><td>Vapi, Retell, Deepgram Voice Agent, ElevenLabs Agents</td><td><code>@vernotprotocol/voice</code> (private draft)</td><td>Draft</td></tr>
<tr><td>AgentJam agent network</td><td><code>@vernotprotocol/agentjam</code> (private draft): <a href="/blog/agentjam-signed-delegation-grants-receipts.html">signed grants, spend limits and receipts</a> around task delegation. Tested offline only</td><td>Draft</td></tr>
<tr><td>Chat and support agents (Vercel AI SDK, help desk webhooks)</td><td><code>@vernotprotocol/chat</code> (private draft), <a href="/blog/signed-chat-agent-conversations-customer-support.html">what the agent was given and what it said</a></td><td>Draft</td></tr>
<tr><td>Browser and computer-use agents</td><td><code>@vernotprotocol/browser</code> (private draft): Playwright pages and computer-use loops, <a href="/blog/signed-browser-agent-actions-playwright-computer-use.html">every action, the agent's why and screenshot hashes</a>; or Playwright MCP behind <code>vernot-mcp run --</code></td><td>Draft</td></tr>
<tr><td>Payments and procurement</td><td>Example agent with a redacted shareable trail</td><td>Example</td></tr>
<tr><td>ROS 2 robots</td><td>Signed ROS 2 topics, optional robot trail</td><td>Draft</td></tr>
<tr><td>Robots and self-driving vehicles (ROS 2, MCAP)</td><td><a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">Signed sensor and decision evidence</a>: hash-chained log, signed checkpoints, occasional stamps</td><td>Draft</td></tr>
${SITE.v060 ? `<tr><td>Drones (MAVLink; ArduPilot and PX4)</td><td><a href="/blog/signed-flight-log-mavlink-drones-ardupilot-px4.html">Signed flight log</a>: a proxy that records every order and all telemetry; tested on the ArduCopter and PX4 simulators only</td><td>Draft</td></tr>\n` : ""}</tbody></table></div>

<h2 id="frameworks">Agent frameworks (Python)</h2>
${pre(`from vernot import Vernot, load_or_create_identity
from vernot.claude_agent_sdk import VernotClaudeHooks

me = load_or_create_identity()
v = Vernot(me, [])
hooks = VernotClaudeHooks(v, path="trail.jsonl")
options = ClaudeAgentOptions(hooks=hooks.hooks())`)}
<p>The Claude Agent SDK hooks pair each tool call with its result by tool use id. PydanticAI uses a capability that wraps tool execution. LiteLLM uses a callback and records every model call as a signed call and result. Each takes an optional <code>before_call(name, args)</code> where your own code can refuse a call by raising. Install the extras <code>vernot[claude-agent-sdk]</code>, <code>vernot[pydantic-ai]</code> or <code>vernot[litellm]</code>. These were tested with events shaped like each SDK's own, not with a live model.</p>

<h2 id="coding">Coding agents: Claude Code and Cursor</h2>
${pre(`vernot hooks serve --dir ~/.vernot/trails`)}
<p>One local daemon on 127.0.0.1 keeps a trail for each session; the hooks only send it events. It never blocks or approves a tool call; in Cursor it is registered on <code>afterShellExecution</code>, <code>afterFileEdit</code> and <code>stop</code>, so it only records. Details and the <code>.claude/settings.json</code> and <code>.cursor/hooks.json</code> examples are in <a href="/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html">the post</a>.</p>

<h2 id="voice">Voice agents</h2>
<p>The voice kit gives each phone call its own signed trail for Vapi, Retell, Deepgram Voice Agent and ElevenLabs Agents, and keeps salted digests rather than the values. A required stamp is optional. It has one hook, <code>beforeTool</code>. It passed one live agent session on each of the four (December 2026). Read <a href="/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html">the post</a> for the limits.</p>

<h2 id="chat">Chat and support agents</h2>
<p>The chat kit signs a customer conversation as one trail: before each model call, what the agent was given (the customer's message, the system prompt's hash, retrieved documents with source and hash, pages and tool results), then its answer. It plugs into the Vercel AI SDK as a model middleware, and a webhook handler signs customer and human agent messages from help desks such as Intercom or Zendesk. A copy with the text removed still verifies, and one turn can be shown alone. It is a private draft, tested with the AI SDK's mock models and not run against a live model or help desk. <a href="/blog/signed-chat-agent-conversations-customer-support.html">Read how it works</a>.</p>

<h2 id="browser">Browser and computer-use agents</h2>
<p>Put <code>vernot-mcp run --</code> in front of a browser MCP server such as Playwright MCP and each tool call and result is signed, with no change to the agent. We ran it end to end with <code>@playwright/mcp</code> and headless Chromium: initialize, list tools, open a page and take a snapshot gave 4 signed records that export and verify. We have not tested a model driving it, real websites or forms.</p>

<p>For a page object or a computer-use loop, <code>@vernotprotocol/browser</code> signs each navigate, click, typed value and form submit, the reason the agent gave, and a SHA-256 of the screen before and after. Passwords, one-time codes and card numbers are never signed or kept. With Vernot Cloud the trail is stamped. It is a private draft; we ran it on Playwright with headless Chromium, not with a model on a real site. Read <a href="/blog/signed-browser-agent-actions-playwright-computer-use.html">the post</a> for the limits.</p>

<h2 id="procurement">Payments and procurement</h2>
<p>The example agent requests a quote and places an order. It records both in a redactable trail, seals it, and makes a copy for the vendor that has no SKU, quantity, price or purchase order number and still verifies. There is a place in the code for a spend cap or approval; those checks are agent controls and are not in the open kit.</p>

<h2 id="robots">ROS 2 robots</h2>
<p>The operator signs each command. The robot runs only commands that verify, come from an allowed key, have not been seen and are not stale. With a trail on the subscription, the robot also keeps its own signed log of what it ran and what it refused. It is a draft, tested with a stand-in node and on ROS 2 Jazzy driving an e-puck in Webots. How streaming robot traffic would be billed is not decided.</p>

<h2 id="cost">How much time it adds</h2>
<p>One tool call plus its result, two signatures, measured on 4 cores with no network and stamping off, 200 runs each:</p>
<div class="scroll"><table><thead><tr><th scope="col">Path</th><th scope="col">Median</th><th scope="col">95th percentile</th></tr></thead><tbody>
<tr><td>Python trail</td><td>1.2 to 1.8 ms</td><td>2.3 to 3.3 ms</td></tr>
<tr><td>TypeScript trail</td><td>about 9.8 ms</td><td>18 to 19 ms</td></tr>
<tr><td>Voice kit, one tool call</td><td>about 10 ms</td><td>about 20 ms</td></tr>
<tr><td>Hook daemon round trip, loopback HTTP</td><td>2.7 ms</td><td>6.4 ms</td></tr>
</tbody></table></div>
<p>Python signs through OpenSSL; the TypeScript SDK signs in pure JavaScript, which is why it is slower. Not measured: a required stamp (a network round trip), keys held in KMS, and production hardware.</p>
<p class="next"><a href="/sdks.html">Next: SDKs and MCP →</a></p>`,
};
