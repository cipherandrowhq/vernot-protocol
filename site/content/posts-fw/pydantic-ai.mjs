// Claims follow kit/vernot-py/vernot/pydantic_ai.py and kit/vernot-py/tests/test_pydantic_ai_otel.py
// (and tests/test_pydantic_ai.py for the capability itself).
import { d, pre, post, PILOT, IN_040_PY, rows } from "./_shared.mjs";

const PY = `from pydantic_ai import Agent
from pydantic_ai.capabilities.instrumentation import (
    Instrumentation)
from pydantic_ai.models.instrumented import (
    InstrumentationSettings)
from vernot import Stamper, Vernot
from vernot.pydantic_ai import VernotCapability

cap = VernotCapability(
    Vernot(identity, []), path="trail.jsonl",
    stamper=Stamper(url, api_key),
    stamp="required")
agent = Agent(model, capabilities=[
    Instrumentation(settings=InstrumentationSettings()),
    cap])

result = await agent.run("Quote CHI to DAL")
cap.output(result.output)
cap.trail.flush()`;

const ROWS = [
  ["Inside each signed call and result", "<code>vernot.trace_id</code> and <code>vernot.span_id</code> (the <code>execute_tool</code> span), and <code>vernot.tool_call_id</code>, the same id as the span's <code>gen_ai.tool.call.id</code>"],
  ["On the execute_tool span", "<code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, <code>vernot.receipt_id</code>, <code>vernot.result_receipt_id</code>"],
  ["Best effort stamping", "From 0.7.5 the tool waits up to 2 seconds for its receipt; a receipt that comes later arrives as a <code>vernot.receipt</code> span under the tool span"],
  ["Sent to VERNOT Cloud", "A blind stamp: key id, a 64 byte digest and the signature. No trace ids, no tool arguments"],
];

export default {
  slug: "pydantic-ai-signed-tool-calls-opentelemetry",
  title: "Signed receipts for PydanticAI tool calls, linked to PydanticAI's OpenTelemetry spans",
  seoTitle: "PydanticAI agents with signed VERNOT receipts and OpenTelemetry tool spans",
  description: "VernotCapability now links each signed PydanticAI tool call to the execute_tool span PydanticAI emits, and puts the receipt ids back on that span.",
  summary: "PydanticAI's tool spans say which tools ran. A signed receipt next to each one shows it to someone who cannot read your traces.",
  date: d,
  tldr: `<p><code>VernotCapability</code> already signed every PydanticAI tool call and result into a hash chained trail. Now, when the agent is instrumented, it also signs the ids of the <code>execute_tool</code> span PydanticAI opens for each tool, and writes the trail id, record hashes and receipt ids onto that span. Same one line as before; nothing to change in your tools.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need instrumentation turned on?", "No. Without a span each record still carries the tool call id, plus TRACEPARENT from the environment when it is set. With the Instrumentation capability or agent.instrument, the tool span is linked."],
    ["Does it change trails I already write?", "The records gain vernot.tool_call_id and, with a span, the trace ids in their signed metadata. Trails still verify the same way and the constructor arguments you use keep working."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default. With a Stamper that sends full messages the trace ids are left out of the records unless you pass allow_trace_ids_to_cloud=True."],
    ["Can I turn the span link off?", "Yes: VernotCapability(v, api=None). Records then carry only the tool call id."],
    ["Can I use this today?", "Yes, in the Python package on PyPI since 0.4.0."],
  ],
  body: `
<h2>What PydanticAI's traces show</h2>
<p>An instrumented PydanticAI agent emits OpenTelemetry spans for the run, each model request and each tool, with the model's tool call id as <code>gen_ai.tool.call.id</code> on the tool span. That tells your engineers what ran. A customer or an auditor who cannot read your trace store has to take your word for it.</p>

<h2>The capability, now linked both ways</h2>
${IN_040_PY}
${pre(PY)}
<p>PydanticAI runs <code>wrap_tool_execute</code> with the tool's <code>execute_tool</code> span current. The capability signs the call with that span's trace id and span id and the tool call id, runs the tool, signs the result or the error, and sets the trail id, both record hashes and the receipt ids on the span. From the span you can find the receipt; from the receipt you can find the span.</p>
<p>With <code>stamp="required"</code> a call that cannot be stamped does not run and the model is told to retry, as before. From 0.7.5, a tool call waits up to 2 seconds for its receipt, so Stop in the dashboard can halt the agent before the tool runs. If Cloud can't be reached, the tool runs. <code>stop_check=False</code> turns the wait off. A receipt that comes later arrives as a small <code>vernot.receipt</code> span under the tool span once VERNOT Cloud answers.</p>

<h2>How we tested it</h2>
<p>The tests run a real PydanticAI agent, <code>pydantic-ai-slim</code> 2.82.0, with <code>TestModel</code> and a scripted <code>FunctionModel</code>, instrumented through the Instrumentation capability and through <code>agent.instrument</code>, with <code>opentelemetry-sdk</code> 1.46.1 and an in memory span exporter. No model was called. A fake VERNOT Cloud answers the stamps. They check that the signed trace and span ids match the <code>execute_tool</code> span, that the tool call id matches its <code>gen_ai.tool.call.id</code>, that the receipt ids land on the span (stamp required) or on <code>vernot.receipt</code> child spans (best effort), that a failing tool is signed as an error, that blind stamps hold no trace id, and that full stamps leave the trace ids out unless allowed. The earlier capability tests still pass unchanged.</p>

<h2>Limits</h2>
<ul>
<li>A span is not proof. The signed record and its receipt are; the span points at them.</li>
<li>Only tools are signed per call. Model requests are not; the final answer is signed when you call <code>cap.output</code>.</li>
<li>Tested with the Instrumentation capability and <code>agent.instrument</code>. Logfire and durable execution were not tested.</li>
<li>A tool that is deferred or waits for approval leaves a signed call with no result at that point. That path was not tested with spans.</li>
</ul>
<p>Earlier post: ${post("ai-agent-observability-logs-dispute-signed-receipts", "why observability logs won't hold up in a dispute")}.</p>
${PILOT}`,
};
