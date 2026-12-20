// The 0.4.0 release post (17 Dec 2026). Every item follows release/vernot-open/template/CHANGELOG.md "## 0.4.0";
// nothing here goes beyond it. Links go to the page or post that explains each feature.
import { SITE } from "./site.mjs";

const d = SITE.launch ? "2026-12-17" : SITE.postDate;
const R = SITE.repo;

export const POSTS_040 = [
{
  slug: "vernot-0-4-0-release",
  title: "VERNOT 0.4.0: stamp any record, trace links, coding agent trails and receipt links",
  seoTitle: "VERNOT 0.4.0 release: stamp any record, OpenTelemetry links, coding agent trails, SLH-DSA keys, receipt links",
  description: "VERNOT 0.4.0 is on npm and PyPI. Stamp a whole record as one blind stamp, link receipts to OpenTelemetry traces, keep signed trails for Claude Code and Cursor, and send receipt links.",
  summary: "No wire format changed and every older receipt still verifies. Two defaults got safer.",
  date: d,
  tldr: `<p>VERNOT 0.4.0 is published on npm (<code>@vernotprotocol/sdk</code>, <code>@vernotprotocol/mcp</code>, <code>create-vernot-app</code>) and PyPI (<code>vernot</code>). It changes no wire format, signing context or error code, and receipts made with 0.3.x verify unchanged. It adds record stamping, OpenTelemetry links, signed tool runs for the Claude API, signed trails for coding agents, optional SLH-DSA keys, offline verify with a registry snapshot (Python), receipt links (TypeScript) and MCP tools that let agents sign people up for VERNOT Cloud. Two defaults got safer: full stamps with trace ids, and the Cursor hooks. Tool calls in OpenAI Agents, Gemini, LangGraph, Mastra and more agent frameworks are signed too.</p>`,
  faq: [
    ["Do I have to upgrade?", "No. Nothing that verifies today stops verifying, and no wire format changed. Upgrade for the new features."],
    ["What changes when I upgrade from 0.3.x?", "Two things. Full stamps with trace ids are refused unless you opt in: stampTraced with trace_ids_need_blind, and the LangChain and LangGraph handlers unless you set allowTraceIdsToCloud. And the Cursor hooks only record now. Blind stamps, the default, work as before."],
    ["Is offline verify with a snapshot in TypeScript?", "No. In 0.4.0 it is in the Python package: load_trust and the vernot command."],
    ["Is VERNOT 1.0?", "No. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet."],
  ],
  body: `
<h2>What is new</h2>
<ul>
<li><b>Stamp any record.</b> <code>stampRecord</code> and <code>stamp_record</code> sign one bundle that lists each file's name, kind, size and SHA-256, never its content, and stamp it as one blind stamp. <code>verifyRecord</code> checks it later. Python adds <code>vernot stamp</code> and <code>vernot verify record</code>. See <a href="/records.html">stamp any record</a>.</li>
<li><b>OpenTelemetry link.</b> Trace and span ids go inside the signed message, and the receipt id goes back on the span. Optional, with no new dependency. See <a href="/claude-opentelemetry.html">Claude and OpenTelemetry</a>.</li>
<li><b>Claude API tool runs.</b> <code>vernotClaudeTools</code> and <code>runClaudeToolUse</code> (TypeScript) and <code>vernot.anthropic</code> (Python) sign each tool call and result into a trail with the tool span's ids and the <code>tool_use_id</code>. See <a href="/claude-opentelemetry.html#claude-api">the Claude API section</a>.</li>
<li><b>Signed trails for coding agents (Python).</b> <code>vernot hooks serve</code> keeps one signed trail per Claude Code or Cursor session. It never blocks or approves a tool call. Also hooks for the Claude Agent SDK, PydanticAI and LiteLLM. See <a href="/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html">signed trails for coding agents</a>.</li>
<li><b>More agent frameworks.</b> Each signs every tool call and result into a trail and links the framework's own trace where it has one: <a href="/blog/openai-agents-sdk-tracing-signed-tool-calls.html">OpenAI Agents SDK</a> (also <a href="/blog/grok-xai-agents-signed-tool-calls.html">Grok</a> through xAI's OpenAI compatible API), <a href="/blog/gemini-google-genai-sdk-signed-function-calls.html">Gemini</a>, <a href="/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html">LangChain and LangGraph</a>, <a href="/blog/mastra-agents-signed-tool-calls-tracing.html">Mastra</a> and <a href="/blog/pydantic-ai-signed-tool-calls-opentelemetry.html">PydanticAI</a>. Python also gets <a href="/blog/strands-agents-bedrock-agentcore-signed-tool-calls.html">Strands Agents and Bedrock AgentCore</a>, and <a href="/blog/microsoft-agent-framework-semantic-kernel-signed-tool-calls.html">Microsoft Agent Framework and Semantic Kernel</a>, with extras such as <code>pip install "vernot[gemini]"</code>.</li>
<li><b>Resume and settle.</b> <code>Trail.resume</code> carries on a saved trail after a restart, once its records verify. <code>whenSettled</code> and <code>on_settled</code> report when a background stamp lands. <code>ephemeralStamper</code> stamps blind in the background for short jobs and flushes on shutdown.</li>
<li><b>SLH-DSA-SHAKE-128f keys.</b> An optional hash-based signature, NQ version 7. Python needs <code>pip install "vernot[slh]"</code>. See <a href="/blog/crypto-agility-post-quantum-roadmap.html">crypto agility</a>.</li>
<li><b>Offline verify with a registry snapshot (Python, draft).</b> <code>vernot snapshot pull</code> saves one, and <code>vernot verify --snapshot --max-age</code> refuses it when it is too old. See <a href="/blog/fail-closed-registry-snapshot-max-age.html">fail closed</a> and <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">verify without VERNOT Cloud</a>.</li>
<li><b>Receipts after a key revocation.</b> A receipt whose attester or log key was revoked later still verifies when a public timestamp anchor dated its checkpoint before the revocation. Nothing else is loosened.</li>
<li><b>Receipt links (TypeScript).</b> <code>createReceiptLink</code> makes a link you mail with a record. The reader checks the signed receipt in a browser and can acknowledge it. Links are made on VERNOT Cloud. See <a href="/records.html#link">send it to a partner</a>.</li>
<li><b>MCP kit.</b> Three receipt link tools, off unless <code>VERNOT_CLOUD=1</code> or <code>VERNOT_API_KEY</code> is set, and <code>peer remove</code> to drop a pinned sender with no restart.</li>
<li><b>Agents can sign people up for VERNOT Cloud.</b> <code>@vernotprotocol/mcp</code> adds <code>vernot_cloud_prices</code>, <code>vernot_cloud_signup</code>, <code>vernot_cloud_upgrade</code> and <code>vernot_cloud_upgrade_status</code>, off unless <code>VERNOT_CLOUD=1</code> or <code>VERNOT_API_KEY</code> is set, and the same steps as <code>npx @vernotprotocol/mcp cloud signup|prices|upgrade|status|withdraw</code>. No tool takes or prints an API key, and agents never accept terms or pay: the account owners confirm and pay in the dashboard. <code>create-vernot-app --email &lt;address&gt; --login</code> emails a sign up link, then signs in from the browser and saves the API key. See <a href="/blog/ai-agents-sign-up-people-confirm.html">your agent can sign you up</a>.</li>
<li><b>Gateway pilot.</b> <code>npm run pilot:gateway</code> runs the design partner checks with no Docker and no account. Also a Docker Compose demo, arm64 images, a single file build and local routes. See <a href="/blog/vernot-gateway-pilot-step-by-step.html">the gateway pilot</a>. New gateway commands: <code>doctor</code> checks a gateway and names the fix for each failure, <code>login</code> saves an API key after a browser sign in, <code>register --remote</code> registers the gateway key by API, and <code>AGENT-PROMPT.md</code> is one setup prompt for a coding agent. A refused call now returns 502 <code>peer_refused</code> with the partner's reason. A json route can sign named headers, such as x402 <code>X-PAYMENT</code>. Each stamp can name its route in a <code>Vernot-Route</code> header, and <code>pilot/refuse.mjs</code> checks that a partner refuses unsigned, forged, tampered and replayed calls.</li>
</ul>

<h2>What changed</h2>
<div class="scroll"><table><thead><tr><th scope="col">Call</th><th scope="col">Now</th></tr></thead><tbody>
<tr><td><code>stampTraced</code> / <code>stamp_traced</code>, full stamp with trace ids</td><td>Refused with <code>trace_ids_need_blind</code> unless you opt in to sending trace ids to VERNOT Cloud. Blind stamps, the default, are unchanged</td></tr>
<tr><td>Framework wrappers and the LangChain / LangGraph handlers, full stamper</td><td>Refused when trace ids would go to VERNOT Cloud, unless <code>allowTraceIdsToCloud</code> (Python <code>allow_trace_ids_to_cloud=True</code>). PydanticAI drops the ids instead, as before</td></tr>
<tr><td>Cursor hooks</td><td>The daemon answers Cursor with <code>{}</code> and is registered on <code>afterShellExecution</code>, <code>afterFileEdit</code> and <code>stop</code>, so it only records. On <code>beforeShellExecution</code>, <code>vernot hooks cursor</code> exits 1 and Cursor goes on</td></tr>
</tbody></table></div>
<p>Also fixed: the browser receipt checker shows a key revoked after a receipt's verified time as a caution, not "Not valid", and Python <code>vernot verify</code> refuses an option it does not take.</p>
<p>${R ? `Every change is in the <a href="${R}/blob/main/CHANGELOG.md">changelog</a>.` : "Every change is in the changelog."}</p>

<h2>What did not change</h2>
<p>No NQ, SJ or receipt byte changed. The frozen format list only gains the NQ7 key type and reserves three version bytes. Nothing was removed from the API.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
