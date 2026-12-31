// Guide: VERNOT with Claude and OpenTelemetry (src/vernot/otel.ts, kit/vernot-py/vernot/otel.py,
// src/vernot/wrap/anthropic.ts, kit/vernot-py/vernot/anthropic.py, the gateway's vernot.approval_hold span and
// the hook daemon's links). English only, like the other docs pages.
// Anthropic SDK facts checked on 17 Dec 2026 against platform.claude.com/docs/en/manage-claude/opentelemetry/sdk and the
// OpenTelemetry tracing cookbook; the SDK samples mirror anthropicOtel.node-test.ts and test_anthropic_otel.py, which run
// the real SDK tool runners (TypeScript 1.22.0, Python 2.22.0) over a mocked API.
// Claude facts checked on 17 Dec 2026 against code.claude.com/docs/en/monitoring-usage, .../agent-sdk/observability
// and .../hooks; GenAI names against the OTel GenAI semantic conventions (execute-tool.md). Both code samples were
// run against the source with a mock stamp service. Say only what the code does.
import { SITE, esc } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";

// The hold span belongs to agent controls (guard in the gateway); its text follows the same switches.
const CONTROLS = SITE.agentControls && SITE.features;

const pre = s => `<pre><code>${esc(s)}</code></pre>`;

const ENV = `export CLAUDE_CODE_ENABLE_TELEMETRY=1
export CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1  # beta
export OTEL_TRACES_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`;

const TS = `import { trace } from "@opentelemetry/api";
import {
  loadOrCreateIdentity, publicRecord, vernot, newMessage,
  Stamper, readTraceContext, traceMetadata, stampTraced,
} from "@vernotprotocol/sdk";

const me = await loadOrCreateIdentity();
const v = vernot({ identity: me, peers: [publicRecord(me)] });
const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
  signerPublicKey: me.publicKey, // blind stamps, the default
});

const tracer = trace.getTracer("billing-agent");
await tracer.startActiveSpan("refund", async (span) => {
  // This span's ids, else TRACEPARENT.
  const t = await readTraceContext();
  const body = JSON.stringify({ tool: "refund", id: "A-1182" });
  const msg = newMessage("tool_call", body, {
    metadata: traceMetadata(t), // inside the signature
  });
  const env = await v.sign(msg, me.keyId);
  await stampTraced(stamper, env, {
    trace: t, decision: "allowed",
  });
  span.end();
});`;

const PY = `import json, os
from vernot import (Vernot, Stamper, load_or_create_identity,
                    new_message, public_record)
from vernot.otel import (read_trace_context, trace_metadata,
                         stamp_traced)

me = load_or_create_identity()
v = Vernot(me, [public_record(me)])
stamper = Stamper(
    "https://api.vernot.dev", os.environ["VERNOT_API_KEY"],
    signer_public_key=me.public_key,  # blind stamps (default)
)

t = read_trace_context()  # the current span, else TRACEPARENT
body = json.dumps({"tool": "refund", "order": "A-1182"})
msg = new_message("tool_call", body,
                  metadata=trace_metadata(t))
env = v.sign(msg, me.key_id)
out = stamp_traced(stamper, env, trace=t, decision="allowed")`;


const SDK_TS = `import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import {
  loadOrCreateIdentity, publicRecord, Stamper, Trail, vernotClaudeTools,
} from "@vernotprotocol/sdk";

const me = await loadOrCreateIdentity();
const trail = new Trail({ identity: me, peers: [publicRecord(me)] }, {
  stamper: new Stamper({
    apiUrl: "https://api.vernot.dev",
    apiKey: process.env.VERNOT_API_KEY!,
    signerPublicKey: me.publicKey, // blind stamps, the default
  }),
  stamp: "required", // receipts land on the tool span
});

const weather = betaTool({
  name: "get_weather",
  description: "Get the current weather for a city.",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
  run: async ({ city }) => JSON.stringify({ city, temp_c: 18 }),
});

// Register your tracer provider first, as in Anthropic's guide.
const client = new Anthropic();
await client.beta.messages.toolRunner({
  model: "claude-opus-5-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Weather in San Francisco?" }],
  tools: vernotClaudeTools([weather], trail),
});`;

const SDK_MA_TS = `// Managed Agents: tools your code runs for a session
const tools = vernotClaudeTools([lookup], trail, {
  sessionId: session.id,
});
const runner = client.beta.sessions.events.toolRunner(
  session.id, { tools },
);
for await (const call of runner) {
  console.log(call.name, call.isError ? "error" : "ok");
}

// Your own event loop: an agent.custom_tool_use event in,
// the user.custom_tool_result to send back out.
// Only an allowed call may run. saidYes is yours: on "ask" it
// sends a user.tool_confirmation and returns the person's answer,
// on anything else it returns false.
const asked = event.evaluated_permission !== "allow";
if (asked && !(await saidYes(event))) return;
const result = await runClaudeToolUse(
  trail, event, (input) => lookup(input),
  { sessionId: session.id${SITE.managedAgents ? ", confirmed: asked" : ""} },
);
await client.beta.sessions.events.send(session.id, {
  events: [result],
});`;

const SDK_PY = `import anthropic, json, os
from vernot import Stamper, Trail, Vernot, load_or_create_identity, public_record
from vernot.anthropic import vernot_claude_tools, run_claude_tool_use

me = load_or_create_identity()
trail = Trail(Vernot(me, [public_record(me)]),
              stamper=Stamper("https://api.vernot.dev", os.environ["VERNOT_API_KEY"],
                              signer_public_key=me.public_key),
              stamp="required")

@anthropic.beta_tool
def get_weather(city: str) -> str:
    """Get the current weather for a city."""
    return json.dumps({"city": city, "temp_c": 18})

client = anthropic.Anthropic()  # after trace.set_tracer_provider(...)
client.beta.messages.tool_runner(
    model="claude-opus-5-5", max_tokens=1024,
    messages=[{"role": "user", "content": "Weather in San Francisco?"}],
    tools=vernot_claude_tools([get_weather], trail),
).until_done()

# Managed Agents, your own loop: answer one agent.custom_tool_use event.
# Only an allowed call may run. said_yes is yours: on "ask" it
# sends a user.tool_confirmation and returns the person's answer,
# on anything else it returns False.
asked = event.evaluated_permission != "allow"
if not asked or said_yes(event):
    result = run_claude_tool_use(trail, event, lambda args: lookup(**args),
                                 session_id=session.id${SITE.managedAgents ? ", confirmed=asked" : ""})
    client.beta.sessions.events.send(session.id, events=[result])`;

const MCP = `// In an HTTP MCP server. Claude Code sends a traceparent
// header with each request when its tracing is on.
const t = await readTraceContext({
  traceparent: req.headers.get("traceparent"),
});`;

const HOOKS = `vernot hooks serve --dir ~/.vernot/trails

// .claude/settings.json
{
  "hooks": {
    "PreToolUse": [{ "hooks": [{
      "type": "http",
      "url": "http://127.0.0.1:4322/claude-code"
    }] }],
    "PostToolUse": [{ "hooks": [{
      "type": "http",
      "url": "http://127.0.0.1:4322/claude-code"
    }] }],
    "SessionEnd": [{ "hooks": [{
      "type": "http",
      "url": "http://127.0.0.1:4322/claude-code"
    }] }]
  }
}`;

export const PROMPT = `Wire VERNOT receipts into this project's OpenTelemetry traces.

1. Read https://vernot.dev/claude-opentelemetry.md and follow it.
2. Find where this code makes an agent tool call or sends an agent message, and where an OpenTelemetry span is active there.
3. Where it uses the Anthropic SDK tool runner (Messages or Managed Agents sessions), wrap the tools with vernotClaudeTools (Python: vernot.anthropic.vernot_claude_tools) and a Trail. Where it answers tool_use blocks or agent.custom_tool_use events in its own loop, use runClaudeToolUse (Python: run_claude_tool_use). Anywhere else: readTraceContext() (Python: read_trace_context()), put traceMetadata(t) in the message metadata before signing, and stamp with stampTraced (Python: stamp_traced) so vernot.receipt_id lands on the span.
4. Keep stamps blind (the default). Never set allowTraceIdsToCloud or blind: false unless I say so.
5. Do not log tool arguments or results on spans, and do not change OTEL_LOG_TOOL_DETAILS.
6. Read the API key from VERNOT_API_KEY. Never print or commit a secret key. Never sign up, accept terms or pay.
7. Add one test that checks vernot.trace_id is in the signed metadata, then show me the diff before you commit.`;

const ROWS = [
  ["What it is for", "Debugging and performance, inside the company", "Proof of what an agent sent and when, for other companies and auditors"],
  ["Who vouches", "Your own logs, written by one party", `Messages signed with the agent's key; receipts countersigned and kept in an append only log${SITE.anchoring ? " anchored hourly to outside timestamp services" : ""}`],
  ["Shareable outside", "Rarely; traces hold internal detail", "Yes: a receipt checks offline with public keys"],
  ["When it acts", "Records after the fact", CONTROLS ? "Records too; the gateway can also hold a call routed through it until a person approves" : "Records too"],
  ["Tamper evident", "No", "Yes: any change breaks the signature"],
];

export const claudeOtel = {
  path: "claude-opentelemetry.html", side: true,
  title: "VERNOT with Claude and OpenTelemetry: link signed receipts to your traces",
  seoTitle: "Link VERNOT receipts to OpenTelemetry traces from Claude | VERNOT",
  description: "Keep your tracing tools. Put trace ids inside signed VERNOT messages and receipt ids on the span, for the Claude API, Managed Agents, Claude Code, the Claude Agent SDK and MCP servers.",
  schema: ["org", "techarticle"], crumbs: [["Claude and OpenTelemetry"]],
  body: `
<h1>VERNOT with Claude and OpenTelemetry</h1>
<p class="lede">Keep the tracing tools you have. VERNOT signs the trace id into each agent message and puts the receipt id back on the span, so an engineer can jump from a trace to its proof and an auditor from a receipt to the trace. Works with the Claude API, Managed Agents, Claude Code and MCP servers.</p>
<p class="note"><span class="tag live">0.4.0</span> The helpers below are in the TypeScript and Python SDKs on npm and PyPI since 0.4.0 (17 December 2026).</p>

<h2 id="what-lands">What lands where</h2>
<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
<tr><td>Inside the signed message</td><td><code>vernot.trace_id</code> and <code>vernot.span_id</code>: the span that was active when the message was made. Covered by the signature, so they cannot be swapped later.</td></tr>
<tr><td>On your active span, after stamping</td><td><code>vernot.receipt_id</code> (log id and index), <code>vernot.stamp_hash</code> (the receipt's message hash), <code>vernot.stamp_status</code>, and when you pass them <code>vernot.policy_decision</code> (allowed, held or blocked) and <code>vernot.verify_url</code> (for example a receipt link you made).</td></tr>
${CONTROLS ? `<tr><td>Gateway, when a call is held</td><td>A finished child span <code>vernot.approval_hold</code> under the caller's <code>traceparent</code>, with <code>vernot.approval_id</code>, <code>vernot.hold_reason</code>, <code>vernot.payload_sha256</code> and <code>gen_ai.tool.name</code>.</td></tr>` : ""}
<tr><td>Anthropic SDK tool runs (Claude API and Managed Agents)</td><td>In each signed call and result: the tool span's trace and span ids, <code>vernot.tool_use_id</code> (the same id as the span's <code>gen_ai.tool.call.id</code>) and, when you pass it, <code>vernot.claude_session_id</code>. On the tool span: <code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, and <code>vernot.receipt_id</code> and <code>vernot.result_receipt_id</code> once stamped.</td></tr>
<tr><td>Claude Code hook daemon</td><td>Each signed trail record carries <code>vernot.tool_use_id</code> and <code>vernot.prompt_id</code>, which Claude Code documents as matching its own telemetry, plus the trace ids when a <code>traceparent</code> reaches the daemon.</td></tr>
</tbody></table></div>
<p>VERNOT puts no tool arguments or results on spans. Without OpenTelemetry installed nothing breaks: the helpers fall back to a <code>TRACEPARENT</code> variable or header, and do nothing if there is none or it is malformed.</p>

<h2 id="claude">Turn on Claude tracing</h2>
${pre(ENV)}
<p>Claude Code traces are beta and off by default. With them on:</p>
<ul>
<li>Bash and PowerShell commands Claude runs get <code>TRACEPARENT</code> for the active tool span, so a script that signs with VERNOT links to that tool call.</li>
<li>The Agent SDK passes your active span to the CLI as <code>TRACEPARENT</code>, so the agent run nests under your trace.</li>
<li>HTTP MCP requests carry a <code>traceparent</code> header. Both are sent by default only when Claude talks to the Anthropic API directly; behind a custom <code>ANTHROPIC_BASE_URL</code> set <code>CLAUDE_CODE_PROPAGATE_TRACEPARENT=1</code>.</li>
<li>Interactive sessions ignore an inbound <code>TRACEPARENT</code>; only the Agent SDK and <code>claude -p</code> read it.</li>
</ul>

<h2 id="claude-api">Claude API and Managed Agents</h2>
<p>The Anthropic SDK emits a span per request and per tool its tool runner runs, and sends a <code>traceparent</code> header to the API. <code>vernotClaudeTools</code> (Python <code>vernot_claude_tools</code>) wraps your tools. While Claude's tool span is current, VERNOT signs the call and the result into a trail, and each points to the other:</p>
<ul>
<li>the trail records carry the tool span's ids and the <code>tool_use</code> id, inside the signature;</li>
<li>the tool span (<code>anthropic.custom_tool_use &lt;name&gt;</code>) gets the trail id, the two records' wire hashes and, once stamped, their receipt ids.</li>
</ul>
<p><b>Required stamping.</b> With <code>stamp: "required"</code> each record is stamped before the tool runs, so the receipt ids are on the tool span itself. A call that cannot be stamped does not run, and the runner sends Claude an error result.</p>
<p><b>Best effort stamping (the default).</b> ${STOP_WAIT} <code>stopCheck: false</code> turns the wait off. The receipt is on the tool span. One that comes later, such as the result's, arrives as a finished child span <code>vernot.receipt</code> under it.</p>
<p><b>Short scripts.</b> Call <code>trail.flush()</code>, then <code>flushClaudeReceiptSpans()</code>, before your tracer provider shuts down. In Python <code>trail.flush()</code> is enough.</p>
<h3>TypeScript</h3>
${pre(`npm install @vernotprotocol/sdk @anthropic-ai/sdk \\
  @opentelemetry/api`)}
${pre(SDK_TS)}
${pre(SDK_MA_TS)}
<h3>Python</h3>
${pre("pip install vernot anthropic opentelemetry-sdk")}
${pre(SDK_PY)}
<p>The same wrapper works for the Messages tool runner and the Managed Agents session tool runner, because both run a tool with their tool span current. For a loop you write yourself, <code>runClaudeToolUse</code> (Python <code>run_claude_tool_use</code> and <code>arun_claude_tool_use</code>) takes one <code>tool_use</code> block or one <code>agent.custom_tool_use</code> or <code>agent.tool_use</code> event, runs your function inside an <code>execute_tool &lt;name&gt;</code> span, and returns the result block or event to send back. A function that throws becomes an error result, signed as an error.${SITE.managedAgents ? ` A Managed Agents call that the permission policy denied never runs, and one marked "ask" runs only with <code>confirmed</code>: see <a href="/managed-agents.html#approvals">ask a person first</a>.` : ""}</p>
<p>Managed Agents tools that run in Anthropic's cloud (the agent toolset, MCP servers) are not run by your code, so ${SITE.managedAgents ? `VERNOT cannot hold them back. It can sign what the session reported about them: see <a href="/managed-agents.html">Claude Managed Agents</a>` : "VERNOT does not sign them here"}. Their spans come from API tracing, which an organization admin turns on in the Claude Console. With it on, the API nests its turn and tool spans under the SDK request that started them, in the same trace as the tool spans VERNOT links to.</p>
<p>In Python the wrapper reads the <code>tool_use</code> id from the tool span's <code>gen_ai.tool.call.id</code>, which needs the OpenTelemetry SDK (<code>opentelemetry-sdk</code>) to be recording; TypeScript gets it from the tool runner directly.</p>

<h2 id="typescript">Any message: TypeScript</h2>
${pre("npm install @vernotprotocol/sdk @opentelemetry/api")}
${pre(TS)}
<p><code>@opentelemetry/api</code> is optional and loaded only if present. Your own OpenTelemetry SDK exports the span as usual.</p>

<h2 id="python">Any message: Python</h2>
${pre("pip install vernot opentelemetry-api")}
${pre(PY)}

<h2 id="mcp">MCP servers</h2>
${pre(MCP)}
<p>Then sign and stamp as above. A stdio MCP server gets no trace context from Claude Code; pass one in yourself if you need it.</p>

<h2 id="hooks">Claude Code hooks</h2>
${pre(HOOKS)}
<p>The daemon signs each tool call and result into a trail per session. It never blocks a call. Claude Code documents <code>TRACEPARENT</code> for Bash and PowerShell, not for hooks, so the reliable link is <code>tool_use_id</code>: the same value is on Claude's <code>claude_code.tool</code> span and <code>tool_result</code> event. A command hook, <code>vernot hooks claude-code</code>, forwards <code>TRACEPARENT</code> to the daemon when one is set.</p>

<h2 id="privacy">Privacy</h2>
<ul>
<li><b>Ids stay local by default.</b> Blind stamps send VERNOT Cloud only a hash and the signature, never the message, so the trace ids never reach Cloud. <code>stampTraced</code> refuses a full stamp of a message that carries them unless you set <code>allowTraceIdsToCloud</code> (Python <code>allow_trace_ids_to_cloud=True</code>).</li>
<li><b>Tool input stays redacted.</b> Claude Code leaves tool input out of spans unless you set <code>OTEL_LOG_TOOL_DETAILS=1</code>, and the OpenTelemetry GenAI conventions mark <code>gen_ai.tool.call.arguments</code> as opt in. VERNOT adds no content to spans either way.</li>
</ul>

${CONTROLS ? `<h2 id="gateway">Holds in the gateway</h2>
<p>When the agent controls guard holds a call for approval, the gateway emits <code>vernot.approval_hold</code> under the request's <code>traceparent</code>, so the wait shows in the same trace. It needs <code>@opentelemetry/api</code> and a tracer provider loaded in the gateway's process; the stock image has neither, so add them in your own image layer. Without them the hold works the same and no span is made.</p>` : ""}

<h2 id="prompt">Let Claude Code wire it up</h2>
<p class="small">Open Claude Code in your project and paste:</p>
<pre class="agent-prompt"><code>${esc(PROMPT)}</code></pre>

<h2 id="vs">OpenTelemetry and VERNOT</h2>
<div class="scroll"><table>
<thead><tr><th></th><th>OpenTelemetry</th><th>VERNOT</th></tr></thead>
<tbody>
${ROWS.map(([a, b, c]) => `<tr><th scope="row">${a}</th><td>${b}</td><td>${c}</td></tr>`).join("\n")}
</tbody></table></div>
<p>Use both: OpenTelemetry to find out what went wrong, VERNOT to show someone else what happened.</p>

<h2 id="limits">Limits</h2>
<ul>
${CONTROLS ? `<li>Holds apply only to calls routed through your gateway. Rewind works only for writes made through a supported rollback adapter.</li>` : ""}
<li>A span is not proof. The receipt is; the span only points at it.</li>
<li><code>vernot.verify_url</code> is set only when you pass a URL; VERNOT has no public page per receipt.</li>
<li>Claude Code tracing is beta; its span names and attributes may change between releases. The OpenTelemetry GenAI conventions are in development status.</li>
<li>The Anthropic SDK wrappers sign only tools your own code runs. They were tested against <code>@anthropic-ai/sdk</code> 1.22.0 and <code>anthropic</code> 2.22.0 over a mocked API.${SITE.managedAgents ? ` The TypeScript wrapper was also run <a href="/managed-agents.html#tested">against live Managed Agents sessions</a>.` : ""}</li>
</ul>

<h2 id="sources">Sources</h2>
<ul>
<li><a href="https://platform.claude.com/docs/en/manage-claude/opentelemetry/sdk">OpenTelemetry with the Anthropic SDK</a> (tool spans, <code>traceparent</code>, Managed Agents) and the <a href="https://platform.claude.com/cookbook/observability-opentelemetry-tracing">tracing cookbook</a></li>
<li><a href="https://code.claude.com/docs/en/monitoring-usage">Claude Code monitoring</a> (traces, <code>TRACEPARENT</code>, redaction)</li>
<li><a href="https://code.claude.com/docs/en/agent-sdk/observability">Agent SDK observability</a> (trace context into the CLI)</li>
<li><a href="https://code.claude.com/docs/en/hooks">Claude Code hooks</a> (hook input, <code>tool_use_id</code>, <code>prompt_id</code>)</li>
<li><a href="https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md">OpenTelemetry GenAI execute tool span</a> and <a href="https://www.w3.org/TR/trace-context/">W3C Trace Context</a></li>
</ul>
${SITE.features ? `<p class="next"><a href="/gateway.html">Next: Self hosted gateway →</a></p>` : `<p class="next"><a href="/quickstart.html">Next: Quickstart →</a></p>`}`,
};
