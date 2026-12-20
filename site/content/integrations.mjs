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
<p class="small">Status on 17 December 2026: everything marked 0.4.0 is on npm and PyPI. The voice kit is a private draft, not published, and none of it has been run against a live voice platform. These pieces sign and stamp. They do not block, hold or approve a call: that is the job of agent controls, which run in your own gateway.</p>

<h2 id="table">At a glance</h2>
<div class="scroll"><table><thead><tr><th scope="col">Where your agent runs</th><th scope="col">How it plugs in</th><th scope="col">Since</th></tr></thead><tbody>
<tr><td>Vercel AI SDK, LangChain.js, OpenAI Agents SDK</td><td><a href="/vercel-ai-sdk.html">Wrappers in the SDK</a></td><td>0.2.0</td></tr>
<tr><td>OpenAI Agents SDK tracing (TypeScript and Python)</td><td><code>withVernotAgents</code> / <code>VernotRunHooks</code>, <a href="/blog/openai-agents-sdk-tracing-signed-tool-calls.html">trace and span ids signed, a <code>vernot.receipt</code> span in the SDK trace</a></td><td>0.4.0</td></tr>
<tr><td>Grok (xAI)</td><td>The OpenAI Agents wrappers <a href="/blog/grok-xai-agents-signed-tool-calls.html">through xAI's OpenAI compatible API</a></td><td>0.4.0</td></tr>
<tr><td>Google Gen AI SDK (Gemini), outside ADK</td><td><code>vernotGeminiTool</code> / <code>vernot_gemini_tools</code>, <a href="/blog/gemini-google-genai-sdk-signed-function-calls.html">linked to OTel tool spans</a></td><td>0.4.0</td></tr>
<tr><td>LangChain and LangGraph (TypeScript and Python)</td><td><code>vernotCallbacks</code> / <code>VernotCallbackHandler</code>, <a href="/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html">LangSmith run ids and OTel ids signed</a></td><td>0.4.0</td></tr>
<tr><td>Strands Agents, AWS Bedrock AgentCore (Python)</td><td><code>VernotStrandsHooks</code>, <code>VernotAgentCoreTrails</code>, <a href="/blog/strands-agents-bedrock-agentcore-signed-tool-calls.html">one trail per AgentCore session</a></td><td>0.4.0</td></tr>
<tr><td>Microsoft Agent Framework, Semantic Kernel (Python)</td><td><code>VernotFunctionMiddleware</code>, <code>VernotKernelFilter</code>, <a href="/blog/microsoft-agent-framework-semantic-kernel-signed-tool-calls.html">linked to the tool trace</a></td><td>0.4.0</td></tr>
<tr><td>Mastra</td><td><code>vernotMastraTools</code>, <a href="/blog/mastra-agents-signed-tool-calls-tracing.html">linked to Mastra's tool_call span or an OTel span</a></td><td>0.4.0</td></tr>
<tr><td>MCP servers, A2A agents</td><td>Signed tool calls and cards; <code>vernot-mcp run -- &lt;server&gt;</code> for zero code</td><td>0.1.0</td></tr>
<tr><td>Claude Agent SDK</td><td><code>VernotClaudeHooks</code></td><td>0.4.0</td></tr>
<tr><td>PydanticAI</td><td><code>VernotCapability</code>, <a href="/blog/pydantic-ai-signed-tool-calls-opentelemetry.html">linked to its execute_tool spans</a></td><td>0.4.0</td></tr>
<tr><td>LiteLLM</td><td><code>VernotLogger</code></td><td>0.4.0</td></tr>
<tr><td>Claude Code, Cursor</td><td>Local daemon <code>vernot hooks serve</code> and hooks</td><td>0.4.0</td></tr>
<tr><td>Claude API and Managed Agents (Anthropic SDK tool runners)</td><td><code>vernotClaudeTools</code> and <code>runClaudeToolUse</code>, <a href="/claude-opentelemetry.html#claude-api">linked to Claude's tool spans</a></td><td>0.4.0</td></tr>
<tr><td>OpenTelemetry traces (Claude Code, Agent SDK, MCP)</td><td><a href="/claude-opentelemetry.html">Trace ids in signed messages, receipt ids on spans</a></td><td>0.4.0</td></tr>
<tr><td>Vapi, Retell, Deepgram Voice Agent, ElevenLabs Agents</td><td><code>@vernotprotocol/voice</code> (private draft)</td><td>Draft</td></tr>
<tr><td>Browser and computer-use agents</td><td>Playwright MCP behind <code>vernot-mcp run --</code></td><td>Docs</td></tr>
<tr><td>Payments and procurement</td><td>Example agent with a redacted shareable trail</td><td>Example</td></tr>
<tr><td>ROS 2 robots</td><td>Signed ROS 2 topics, optional robot trail</td><td>Draft</td></tr>
</tbody></table></div>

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
<p>The voice kit gives each phone call its own signed trail for Vapi, Retell, Deepgram Voice Agent and ElevenLabs Agents, and keeps salted digests rather than the values. A required stamp is optional. It has one hook, <code>beforeTool</code>. It is a private draft that we have not run against a live agent: read <a href="/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html">the post</a> for the limits.</p>

<h2 id="browser">Browser and computer-use agents</h2>
<p>Put <code>vernot-mcp run --</code> in front of a browser MCP server such as Playwright MCP and each tool call and result is signed, with no change to the agent. We ran it end to end with <code>@playwright/mcp</code> and headless Chromium: initialize, list tools, open a page and take a snapshot gave 4 signed records that export and verify. We have not tested a model driving it, real websites or forms.</p>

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
