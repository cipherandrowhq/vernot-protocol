// Integrations overview: a grid of what VERNOT plugs into, split into what installs today and what is tested but unpublished.
// A card is in READY only if its hook is in a package on npm or PyPI: the SDKs, @vernotprotocol/mcp or a signing kit.
// Live results follow kit/live-tests. No release dates or version numbers for unpublished kits.
import { SITE } from "./site.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
const PIPECAT_ON = process.env.PIPECAT_PAGE === "1";

const VOICE_POST = "/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html";
const REALTIME = process.env.OPENAI_REALTIME_PAGE === "1" || SITE.v070 ? "/openai-realtime.html" : "/kits.html#voice";

// [name, logo file or "", one line, hook, guide, id]
const READY = [
  ["frameworks", "Agent frameworks", "Signs every tool call and its result.", [
    ["OpenAI Agents SDK", "openai-agents-sdk", "Linked to the SDK's own traces.", "withVernotAgents · VernotRunHooks", "/blog/openai-agents-sdk-tracing-signed-tool-calls.html"],
    ["Claude API and Agent SDK", "claude", "Hooks and tool runners, linked to tool spans.", "vernotClaudeTools · VernotClaudeHooks", "/claude-opentelemetry.html"],
    ...(SITE.v070Langchain ? [["LangChain agents (Python)", "langchain", "langchain-vernot signs each call before the tool runs.", "VernotMiddleware", "/langchain.html"]] : []),
    ["LangChain", "langchain", "One callback handler.", "vernotCallbacks · VernotCallbackHandler", "/langchain.html"],
    ["LangGraph", "langgraph", "The same handler, with LangSmith run ids signed.", "vernotCallbacks · VernotCallbackHandler", "/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html"],
    ["Vercel AI SDK", "vercel", "Wrap your tools in one line.", "vernotTools", "/vercel-ai-sdk.html"],
    ...(SITE.v070Vercel ? [["Vercel AI SDK answers", "vercel", "Signs what the model says, not only its tools.", "vernotModel", "/blog/vercel-ai-sdk-signed-model-answers-vernot.html"]] : []),
    ["Gemini", "gemini", "For the Google Gen AI SDK.", "vernotGeminiTool · vernot_gemini_tools", "/blog/gemini-google-genai-sdk-signed-function-calls.html"],
    ["Google ADK", "google-adk", "One plugin sees every agent a runner drives.", "VernotAdkPlugin", "/blog/python-agent-frameworks-signed-trails.html"],
    ["CrewAI", "crewai", "Covers every crew in the process.", "VernotCrewHooks", "/crewai.html"],
    ["LlamaIndex", "llamaindex", "Wraps each tool, same name and schema.", "vernot_tools", "/llamaindex.html"],
    ["PydanticAI", "pydanticai", "One capability on the agent.", "VernotCapability", "/blog/pydantic-ai-signed-tool-calls-opentelemetry.html"],
    ["Mastra", "mastra", "Linked to Mastra's own tool spans.", "vernotMastraTools", "/blog/mastra-agents-signed-tool-calls-tracing.html"],
    ["Microsoft Agent Framework", "microsoft-agent-framework", "Semantic Kernel too.", "VernotFunctionMiddleware · VernotKernelFilter", "/blog/microsoft-agent-framework-semantic-kernel-signed-tool-calls.html"],
    ["AWS Bedrock AgentCore", "aws-bedrock-agentcore", "One trail per AgentCore session.", "VernotAgentCoreTrails", "/blog/strands-agents-bedrock-agentcore-signed-tool-calls.html"],
    ["Strands Agents", "strands-agents", "One hook on the agent.", "VernotStrandsHooks", "/blog/strands-agents-bedrock-agentcore-signed-tool-calls.html"],
    ["AutoGen", "autogen", "Reads the run's message stream.", "vernot_stream", "/blog/python-agent-frameworks-signed-trails.html"],
    ["Grok", "grok", "Through the OpenAI Agents SDK.", "withVernotAgents · VernotRunHooks", "/blog/grok-xai-agents-signed-tool-calls.html"],
    ...(SITE.v070Grok ? [["Grok on the xAI API", "grok", "No framework: each model call and tool call.", "withVernotGrok · with_vernot_grok", "/grok.html"]] : []),
    ["LiteLLM", "", "Signs every model call and its result.", "VernotLogger", "/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html"],
  ]],
  ["coding", "Coding agents", "A small local service keeps one signed trail per session. It only records.", [
    ["Claude Code", "claude", "Records each tool call.", "vernot hooks serve", "/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html"],
    ["Cursor", "cursor", "Records shell commands and file edits.", "vernot hooks serve", "/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html"],
  ]],
  ["voice", "Voice agents", "Signs what a phone or voice agent does during a call.", [
    ["LiveKit", "livekit", "Tested in a live LiveKit room.", "VernotLiveKit", "/blog/livekit-agents-signed-tool-calls.html"],
    ["Twilio", "twilio", "Calls on ConversationRelay.", "VernotLine", process.env.TWILIO_PAGE === "0" ? "/kits.html#voice" : "/twilio.html"],
    ["Vapi", "vapi", "Passed on a live online call.", "vapiHandler", VOICE_POST],
    ["Retell AI", "retell", "Passed on a live online call.", "retellFunction · retellWebhook", VOICE_POST],
    ["Deepgram", "deepgram", "Passed on the live Voice Agent service.", "deepgramSession", VOICE_POST],
    ["ElevenLabs", "elevenlabs", "Passed on the live Agents service.", "elevenLabsClientTools", VOICE_POST],
    ["OpenAI Realtime", "openai-realtime", "Passed on the live API.", "openaiRealtimeSession", REALTIME],
    ...(PIPECAT_ON ? [["Pipecat", "pipecat", "Each function call and result.", "VernotPipecat", "/pipecat.html"]] : []),
  ]],
  ["kits", "Browser, chat and email agents", "Each is a kit of its own, and new.", [
    ["Browser and computer-use agents", "", "Tested in headless Chromium, not yet with a model on a real site.", "signedPage · SignedComputer", "/blog/signed-browser-agent-actions-playwright-computer-use.html", "browser"],
    ["Chat and support agents", "", "Tested with stand-in models, not yet on a live help desk.", "vernotChat · chatWebhook", "/blog/signed-chat-agent-conversations-customer-support.html", "chat"],
    ["Email, Slack and Teams agents", "slack", "Tested against local mail and Slack servers.", "gmailSender · slackSender · teamsSender", process.env.EMAIL_PAGE === "0" ? "/kits.html#email" : "/email.html"],
  ]],
  ["field", "Robots, vehicles and drones", "New, and tested in simulation only.", [
    ["Robot and vehicle sensor logs", "ros", "ROS 2 and MCAP. Not run on a real vehicle.", "pip install vernot-evidence", "/blog/signed-sensor-and-decision-evidence-robots-self-driving.html"],
    ...(SITE.v060 ? [["Drones (MAVLink)", "", "Run in ArduPilot and PX4 simulators, not on a real drone.", "pip install vernot-mavlink", "/blog/signed-flight-log-mavlink-drones-ardupilot-px4.html"]] : []),
  ]],
  ["protocols", "Servers and protocols", "For agents and tools that talk to each other.", [
    ["MCP servers", "mcp", "Put it in front of any server. No code change.", "vernot-mcp run -- <server>", "/quickstart-mcp.html"],
    ["Playwright MCP", "playwright", "Signs browser actions through the MCP proxy.", "vernot-mcp run -- npx @playwright/mcp", "/blog/signed-browser-agent-actions-playwright-computer-use.html"],
    ["A2A agents", "a2a", "Signed messages and agent cards.", "vernot/envelope", "/blog/sign-a2a-agent-messages.html"],
    ["OpenTelemetry", "opentelemetry", "Trace ids in signed messages, receipt ids on spans.", "vernot.otel", "/claude-opentelemetry.html"],
  ]],
];
// Unpublished. The line says how each was tested, and nothing more.
const TESTED = [
  ["n8n", "n8n", "Run inside a real self-hosted n8n.", "/blog/n8n-ai-agent-signed-tool-calls-vernot-cloud.html"],
  ...(SITE.moreTools ? [
    ["Haystack", "haystack", "The real framework, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["smolagents", "smolagents", "The real framework, with a scripted model. Local runs only.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["DSPy", "", "The real framework, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["Instructor", "", "The real library, with scripted answers.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["Upsonic", "", "The real framework, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["Letta", "", "The real client, with scripted server replies.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#python"],
    ["KaibanJS", "", "A real team, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#kaibanjs"],
    ["Pi", "", "The real command line tool, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#pi"],
    ["Flowise", "", "Inside a real Flowise server.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#builders"],
    ["Langflow", "langflow", "The real engine and Agent, with a scripted model.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#builders"],
    ["Dify", "dify", "In Dify's own plugin runner, not a full server.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#builders"],
    ["Activepieces", "", "With its own framework, not a full server.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#builders"],
    ["Chatbase", "", "With requests made from its docs, not a live account.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#hosted"],
    ["Attio", "", "With requests made from its docs, not a live account.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#hosted"],
    ["Chrome extension", "", "In a real Chromium, on a test page.", "/blog/signed-tool-calls-haystack-dify-flowise-langflow-pi.html#extension"],
  ] : []),
  ["AgentJam", "", "Tested offline.", "/blog/agentjam-signed-delegation-grants-receipts.html"],
  ["ROS 2 robots", "ros", "Tested in simulation, not on a real robot.", "/robots.html", "robots"],
];

const LOGO = { "openai-realtime": "openai-agents-sdk" };
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const card = ([name, logo, line, hook, href, id]) => `<li${id ? ` id="${id}"` : ""}><a href="${href}"><span class="ig-n">${logo ? `<img class="ig-l" src="/assets/integrations/${LOGO[logo] || logo}.svg" alt="" width="20" height="20" loading="lazy">` : ""}<b>${esc(name)}</b></span> <span class="ig-p">${esc(line)}</span>${hook ? ` <code>${esc(hook)}</code>` : ""}</a></li>`;
const grid = cards => `<ul class="ig">\n${cards.map(card).join("\n")}\n</ul>`;

export const INTEGRATIONS = { READY, TESTED };
export const integrations = {
  path: "integrations.html", side: true,
  title: "VERNOT integrations: agent frameworks, coding agents, voice agents and MCP",
  seoTitle: "VERNOT integrations: OpenAI Agents, Claude, LangChain, CrewAI, LiveKit, Claude Code, Cursor, MCP",
  description: "Every tool VERNOT plugs into: agent frameworks, coding agents, voice agents, MCP and A2A. What you can install today, and what is tested but not released yet.",
  schema: ["org", "techarticle"], crumbs: [["Integrations"]],
  body: `
<h1>Integrations</h1>
<p class="lede">Add one hook to the agent you already have. Every tool call and result is signed, and anyone can check it offline.</p>
<p>Install <code>@vernotprotocol/sdk</code> from npm or <code>vernot</code> from PyPI, then pick your tool. The TypeScript voice, browser, chat and email tools come from <a href="/kits.html">the signing kits</a>.</p>

${READY.map(([id, h, p, cards]) => `<h2 id="${id}">${h}</h2>\n<p>${p}</p>\n${grid(cards)}`).join("\n\n")}

<h2 id="tested">Tested, not released yet</h2>
<p>These work in our tests, but you cannot install them today.</p>
${grid(TESTED.map(([n, l, p, href, id]) => [n, l, p, "", href, id]))}

<h2 id="more">Good to know</h2>
<details class="ig-d"><summary>What a hook looks like</summary>
${pre(`from vernot import Vernot, load_or_create_identity
from vernot.claude_agent_sdk import VernotClaudeHooks

me = load_or_create_identity()
v = Vernot(me, [])
hooks = VernotClaudeHooks(v, path="trail.jsonl")
options = ClaudeAgentOptions(hooks=hooks.hooks())`)}
</details>
<details class="ig-d" id="cost"><summary>How much time it adds</summary>
<p>One tool call plus its result, two signatures, measured on 4 cores with no network and stamping off, 200 runs each:</p>
<div class="scroll"><table><thead><tr><th scope="col">Path</th><th scope="col">Median</th><th scope="col">95th percentile</th></tr></thead><tbody>
<tr><td>Python trail</td><td>1.2 to 1.8 ms</td><td>2.3 to 3.3 ms</td></tr>
<tr><td>TypeScript trail</td><td>about 9.8 ms</td><td>18 to 19 ms</td></tr>
<tr><td>Voice kit, one tool call</td><td>about 10 ms</td><td>about 20 ms</td></tr>
<tr><td>Hook daemon round trip, loopback HTTP</td><td>2.7 ms</td><td>6.4 ms</td></tr>
</tbody></table></div>
<p>Python signs through OpenSSL; the TypeScript SDK signs in pure JavaScript, which is why it is slower. Not measured: a required stamp (a network round trip), keys held in KMS, and production hardware.</p>
</details>
<details class="ig-d"><summary>What it does not do</summary>
<p>These integrations sign and record. Holding, approving or blocking a call is the job of <a href="${SITE.cloud}/agent-controls/">agent controls</a>, which run in your own gateway.</p>
<p>Our automated framework tests use scripted models. In December 2026 we also ran LangGraph, CrewAI, LlamaIndex, Google ADK, AutoGen, Strands Agents, PydanticAI, LiteLLM, Microsoft Agent Framework and the OpenAI Agents SDK once each with a live OpenAI model, and LiveKit in a live room.</p>
</details>
<p class="small">Names and logos belong to their owners. No partnership or endorsement is implied.</p>
<p class="next"><a href="/sdks.html">Next: SDKs and MCP →</a></p>`,
};
