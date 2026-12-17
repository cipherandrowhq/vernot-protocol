// Claims follow src/vernot/wrap/openaiAgents.ts, kit/vernot-py/vernot/openai_agents.py and their tests
// src/vernot/__tests__/openaiAgentsTracing.node-test.ts, kit/vernot-py/tests/test_openai_agents_tracing.py.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT, NEXT_RELEASE, rows } from "./_shared.mjs";

const PY = `from agents import Runner
from vernot import Stamper, Vernot
from vernot.openai_agents import VernotRunHooks

v = Vernot(identity, peers)
hooks = VernotRunHooks(
    v, stamper=Stamper(api_url, api_key),
    stamp="required",
)
result = await Runner.run(
    agent, "Quote CHI to DAL", hooks=hooks)`;

const TS = `import * as agents from "@openai/agents-core";
import { Runner } from "@openai/agents-core";
import {
  withVernotAgents, flushAgentsReceiptSpans,
} from "@vernotprotocol/sdk";

const runner = new Runner();
const trail = withVernotAgents(runner, v, {
  stamper, tracing: agents,
});
await runner.run(agent, "Quote CHI to DAL");
await trail.flush();
await flushAgentsReceiptSpans();`;

const ROWS = [
  ["Inside each signed call and result", "<code>vernot.openai_trace_id</code> and <code>vernot.openai_span_id</code> (the SDK's trace and the tool's function span), and <code>vernot.tool_call_id</code>"],
  ["In the SDK's trace", "A finished custom span <code>vernot.receipt</code> under the function span, per record: trail id, the record's wire hash, tool call id, and the receipt id and stamp hash once stamped"],
  ["Python, stamp required", "The tool does not run unless its call was stamped; the call's receipt span is in the trace before the tool runs"],
  ["Sent to VERNOT Cloud", "A blind stamp: no trace ids, no tool arguments"],
];

export default {
  slug: "openai-agents-sdk-tracing-signed-tool-calls",
  title: "Signed receipts for OpenAI Agents SDK tool calls, linked to the SDK's own traces",
  seoTitle: "OpenAI Agents SDK tracing with signed VERNOT receipts",
  description: "The OpenAI Agents SDK traces every run with a function span per tool. VERNOT now signs the trace and span ids into each tool record and puts the receipt back in the trace.",
  summary: "The Agents SDK trace shows what ran. A signed receipt beside each tool span shows it to someone who cannot read your traces.",
  date: d,
  tldr: `<p>The OpenAI Agents SDK traces each run on its own, with a function span for every tool call. <code>VernotRunHooks</code> (Python) and <code>withVernotAgents</code> (TypeScript) already sign every tool call, result, handoff and final answer into a hash chained trail. Now each tool record also signs the SDK's trace id and function span id, and each record adds a <code>vernot.receipt</code> span to the trace under that function span. From a span you can find the receipt; from a receipt you can find the span.</p>
${rows(ROWS)}`,
  faq: [
    ["Why new keys and not vernot.trace_id?", "vernot.trace_id and vernot.span_id hold W3C OpenTelemetry ids (32 and 16 hex). The Agents SDK has its own ids (trace_... and span_...), so they get their own keys and an app with both kinds keeps both."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default. Both wrappers refuse a stamper that sends full messages unless you set allowTraceIdsToCloud (Python allow_trace_ids_to_cloud=True)."],
    ["What goes into the trace?", "Only the vernot.receipt spans: trail id, record kind, wire hash, tool call id, stamp status, receipt id and stamp hash. No tool arguments or results."],
    ["Does it work with other models?", "Yes. The wrappers read the runner, not the model. We test Grok through xAI's OpenAI compatible API; see the Grok post."],
    ["Can I use this today?", `The wrappers are in the SDK source and ship in the next release; ${SITE.sdkPublished} on npm and PyPI does not have them yet.`],
  ],
  body: `
<h2>What the SDK's trace already shows</h2>
<p>Every <code>Runner.run</code> makes a trace, with an agent span, a generation span per model call and a function span per tool call. It tells your engineers what ran. It does not give a customer or an auditor anything to check without trusting your trace store.</p>

<h2>Python</h2>
${NEXT_RELEASE}
${pre(PY)}
<p>The SDK runs <code>on_tool_start</code> and <code>on_tool_end</code> inside the tool's function span. The hooks read it with <code>get_current_span()</code>, sign its trace and span ids into the call and result records, and add a <code>vernot.receipt</code> custom span under it once each record is final. With <code>stamp="required"</code> a call that cannot be stamped stops the run before the tool runs. With best effort stamping, call <code>hooks.trail.flush()</code> so the last receipt spans land. Pass <code>link_trace=False</code> to turn the link off.</p>

<h2>TypeScript</h2>
${pre(TS)}
<p>The Runner emits its tool events inside the function span, so the wrapper reads it with <code>getCurrentSpan()</code> from the module you pass as <code>tracing</code> and adds each receipt span with <code>createCustomSpan</code>. Without <code>tracing</code> it works as before. The JS SDK does not wait for event listeners, so <code>stamp: "required"</code> is not available here.</p>

<h2>How we tested it</h2>
<p>The tests run the real Runner, <code>@openai/agents-core</code> and <code>@openai/agents-openai</code> 0.23.2 and <code>openai-agents</code> 0.27.0 for Python, with a scripted model and a mocked VERNOT Cloud. A collecting trace processor replaces the default exporter, so nothing went to OpenAI and no model was called. They check that the ids in each signed record match the function span, that each receipt span's parent is that span, that its receipt id matches the record's stamp, and that the stamps sent to Cloud are blind and hold no trace id.</p>

<h2>Limits</h2>
<ul>
<li>A span is not proof. The signed record and its receipt are; the span points at them.</li>
<li>Only tool calls and results carry the ids. Handoffs and final answers are signed without them.</li>
<li>Where traces go is the SDK's setting. Its default exporter sends them to OpenAI, receipt spans included.</li>
<li>With tracing disabled the records are still signed, without the ids, and no spans are added.</li>
</ul>
<p>Earlier post: ${post("claude-api-managed-agents-opentelemetry-signed-tool-calls", "signed receipts for Claude tool calls, linked to Claude's traces")}.</p>
${PILOT}`,
};
