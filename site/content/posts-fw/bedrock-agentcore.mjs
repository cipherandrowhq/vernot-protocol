// Strands Agents and AgentCore Runtime post. Claims follow kit/vernot-py/vernot/strands.py, kit/vernot-py/vernot/agentcore.py
// and their tests kit/vernot-py/tests/test_strands.py, test_agentcore.py (strands-agents 1.70.0, bedrock-agentcore 1.30.0,
// opentelemetry-sdk 1.46.1; scripted model, fake Cloud, no AWS). The code blocks were run against that source on 17 Dec 2026.
import { d, pre, post, PILOT, IN_040_PY, rows } from "./_shared.mjs";

const STRANDS_PY = `from strands import Agent, tool
from vernot import Stamper, Vernot, create_identity
from vernot.strands import VernotStrandsHooks

me = create_identity()
stamper = Stamper("https://api.vernot.dev", "API_KEY")

@tool
def quote(lane: str, miles: float) -> dict:
    """Price a freight lane."""
    return {"price": round(2.15 * miles, 2)}

hooks = VernotStrandsHooks(
    Vernot(me, []), path="trail.jsonl",
    stamper=stamper, stamp="required")
agent = Agent(tools=[quote], hooks=[hooks])
agent("Quote CHI-DAL, 100 miles")`;

const AGENTCORE_PY = `from bedrock_agentcore.runtime import BedrockAgentCoreApp
from vernot.agentcore import VernotAgentCoreTrails

app = BedrockAgentCoreApp()
trails = VernotAgentCoreTrails(
    Vernot(me, []), dir="/tmp/vernot", stamper=stamper)

@app.entrypoint
def invoke(payload, context):
    agent = Agent(tools=[quote],
                  hooks=[trails.hooks(context)])
    return {"result": str(agent(payload["prompt"]))}`;

export default {
  slug: "strands-agents-bedrock-agentcore-signed-tool-calls",
  title: "Signed receipts for Strands Agents tool calls, per AgentCore session",
  seoTitle: "Strands Agents and Bedrock AgentCore Runtime with signed VERNOT receipts",
  description: "One Strands hook signs every tool call and result with VERNOT, links each receipt to the execute_tool span, and keeps one trail per AgentCore Runtime session.",
  summary: "A Strands hook signs each tool call inside its own span. On AgentCore, each session gets its own signed trail.",
  date: d,
  tldr: `<p>Strands Agents is the agent framework AWS builds, and AgentCore Runtime is where AWS hosts agents. <code>VernotStrandsHooks</code> is a Strands hook provider: add it to <code>Agent(hooks=[...])</code> and every tool call and result the agent runs is signed with the agent's key into a hash chained trail, optionally stamped. The <code>execute_tool</code> span's ids go inside the signature and the receipt ids go back on that span. <code>VernotAgentCoreTrails</code> keeps one trail per AgentCore session and signs the session id into each tool record. Python only for now.</p>
${rows([
    ["Inside each signed call and result", "<code>vernot.trace_id</code>, <code>vernot.span_id</code> (the Strands <code>execute_tool</code> span), <code>vernot.tool_use_id</code>, and on AgentCore <code>vernot.agentcore_session_id</code>"],
    ["On the execute_tool span", "<code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, <code>vernot.receipt_id</code>, <code>vernot.result_receipt_id</code>"],
    ["Best effort stamping", "From 0.7.5 the tool waits up to 2 seconds for its receipt; a receipt that comes later arrives as a finished <code>vernot.receipt</code> span under the tool span"],
    ["Sent to VERNOT Cloud", "A blind stamp: key id, a 64 byte digest and the signature. No trace ids, no session id, no tool arguments"],
  ])}`,
  faq: [
    ["Did you deploy this to AgentCore?", "No. We ran the real BedrockAgentCoreApp in process, posting to /invocations with the session header through Starlette's test client. Nothing was deployed and no AWS API was called."],
    ["Does it work with a model other than Bedrock?", "Yes. The hook sits on the tool calls, not the model. Our tests use a scripted model that never leaves the process."],
    ["What happens when a stamp fails with stamp=\"required\"?", "The tool does not run. The model gets an error tool result saying the call could not be stamped, and the reason is kept in hooks.blocked."],
    ["Is there a TypeScript version?", "Not yet. A TypeScript Strands SDK exists on npm, but we have not built or tested a VERNOT hook for it."],
    ["Can I use this today?", `Yes, in the Python package on PyPI since 0.4.0. Install: <code>pip install "vernot[strands]"</code> or <code>pip install "vernot[agentcore]"</code>.`],
  ],
  body: `
<h2>Why a hook is not enough by itself</h2>
<p>Strands fires <code>BeforeToolCallEvent</code> before a tool and <code>AfterToolCallEvent</code> after it. Its <code>execute_tool &lt;name&gt;</code> span opens after the first and closes before the second, so a hook that signed there could not name the span. <code>VernotStrandsHooks</code> uses the before hook to swap <code>selected_tool</code> for a thin wrapper around the same tool. The wrapper signs the call inside the tool span, runs the tool, and signs the result before the span ends. From a span you can find the receipt; from a receipt you can find the span.</p>

<h2>Strands Agents</h2>
${IN_040_PY}
${pre(STRANDS_PY)}
<p>With <code>stamp="required"</code> each record is stamped before the agent moves on, and a call that cannot be stamped never reaches the tool. With best effort stamping, the default, stamps run in the background. Tools that run in parallel are paired by Strands' <code>toolUseId</code>. The agent's final answer is signed as the last record of each invocation.</p>

<h2>AgentCore Runtime</h2>
${pre(AGENTCORE_PY)}
<p><code>trails.hooks(context)</code> reads the session id AgentCore passes in the <code>X-Amzn-Bedrock-AgentCore-Runtime-Session-Id</code> header and returns hooks bound to that session's trail. Every invocation in a session extends the same chain. With <code>dir=</code> each session writes <code>agentcore-&lt;session id&gt;.jsonl</code>, and a restarted process picks the chain up where it stopped. A request without a session id gets a trail of its own. For agents built with another framework, <code>trails.trail(context)</code> gives the bare trail to pass to the other VERNOT wrappers.</p>

<h2>How we tested it</h2>
<p>The tests run a real Strands <code>Agent</code> (<code>strands-agents</code> 1.70.0) with its real hook registry and both the sequential and concurrent tool executors, the real OpenTelemetry SDK (1.46.1) with an in memory exporter, a scripted model and a fake VERNOT Cloud. They check that the trace and span ids in each signed record match the <code>execute_tool</code> span, that the receipt ids are on that span, that best effort receipts land as child spans, that stamps sent to Cloud are blind, that a failed required stamp keeps the tool from running, and that a failing tool is signed as an error. The AgentCore tests run <code>BedrockAgentCoreApp</code> from <code>bedrock-agentcore</code> 1.30.0 in process: two sessions, three invocations, then a simulated restart that resumes a session's trail. 12 tests, no AWS credentials, no Bedrock calls.</p>

<h2>Limits</h2>
<ul>
<li>Not deployed to AgentCore. The runtime code path we ran is the same app, called in process, not a hosted microVM.</li>
<li>AgentCore keeps a session's files only while its microVM lives. Ship the trail file somewhere, or rely on the stamped receipts, if it must outlive the session.</li>
<li>Only tools that run are signed. A tool another hook cancels, or an unknown tool name, leaves no record. A tool Strands runs in the background (an experimental feature) was not tested.</li>
<li>Register the VERNOT hook after any hook that replaces <code>selected_tool</code>, so it signs the tool that really runs.</li>
<li>The result signed is what the tool returned, before any after hook rewrites it.</li>
<li>The final answer record does not carry the session id; the tool records do, and all of them share one chain.</li>
<li>A full stamp (not blind) is refused unless you pass <code>allow_trace_ids_to_cloud=True</code>, because the trace ids would reach VERNOT Cloud.</li>
</ul>
<p>Earlier post: ${post("claude-api-managed-agents-opentelemetry-signed-tool-calls", "signed receipts for Claude tool calls, linked to Claude's traces")}.</p>
${PILOT}`,
};
