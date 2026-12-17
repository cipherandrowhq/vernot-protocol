// Claims follow src/vernot/wrap/mastra.ts and src/vernot/__tests__/mastra.node-test.ts.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT, NEXT_RELEASE, rows } from "./_shared.mjs";

const TS = `import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { Observability } from "@mastra/observability";
import { Stamper, Trail, vernotMastraTools }
  from "@vernotprotocol/sdk";

const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
});
const trail = new Trail({ identity, peers: [] },
  { stamper, stamp: "required" });

const agent = new Agent({
  id: "weather", name: "Weather",
  instructions: "Answer with the weather.",
  model,
  tools: vernotMastraTools({ getWeather }, trail),
});
const mastra = new Mastra({
  agents: { agent },
  observability: new Observability({
    configs: { app: { serviceName: "app", exporters } },
  }),
});
await mastra.getAgent("agent").generate("Weather in Paris?");
await trail.flush();`;

const ROWS = [
  ["Inside each signed call and result", "<code>vernot.trace_id</code> and <code>vernot.span_id</code> (the tool's span), <code>vernot.tool_call_id</code>, <code>vernot.mastra_agent_id</code> and <code>vernot.mastra_run_id</code>"],
  ["Mastra tracing on", "Mastra's own <code>tool_call</code> span. The vernot facts go in its metadata: <code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, receipt ids"],
  ["Mastra tracing off, OpenTelemetry on", "An <code>execute_tool &lt;name&gt;</code> span under your active span, with <code>gen_ai.tool.call.id</code> and the same vernot attributes"],
  ["Best effort stamping", "The tool never waits; each receipt arrives as a <code>vernot.receipt</code> span under the tool span"],
  ["Sent to VERNOT Cloud", "A blind stamp: key id, a 64 byte digest and the signature. No trace ids, no tool arguments"],
];

export default {
  slug: "mastra-agents-signed-tool-calls-tracing",
  title: "Signed receipts for Mastra tool calls, linked to Mastra's tool spans",
  seoTitle: "Mastra agents with signed VERNOT receipts and tracing ids",
  description: "One wrapper signs every tool call and result a Mastra agent runs with VERNOT, and links each receipt to Mastra's tool_call span or an OpenTelemetry span, both ways.",
  summary: "Mastra tracing shows your team which tools ran. A signed receipt per tool call shows it to someone who cannot read your traces.",
  date: d,
  tldr: `<p>Wrap the tools you give a Mastra agent with <code>vernotMastraTools</code>. Each call is signed with the agent's key into a hash chained trail before the tool runs, and each result after. The tool's span ids and Mastra's tool call id go inside the signature, and the receipt ids go back on the span. With Mastra tracing on, that is Mastra's own <code>tool_call</code> span; without it, an OpenTelemetry span. No change to your tools.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need Mastra tracing?", "No. Without it the wrapper starts an execute_tool OpenTelemetry span when @opentelemetry/api and a tracer provider are there, else it uses TRACEPARENT from the environment, else it signs with no trace ids."],
    ["Does stamp required stop the tool?", "Yes. If the call cannot be stamped, execute throws before your tool runs, and Mastra hands the model a tool error."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default. The wrapper refuses a trail whose stamper sends full messages unless you set allowTraceIdsToCloud."],
    ["Does it import Mastra?", "No. It reads the tool's execute and the context Mastra passes, so the SDK has no Mastra dependency. The wrapped tools keep Mastra's Tool class."],
    ["Can I use this today?", `The wrapper is in the SDK source and ships in the next release; ${SITE.sdkPublished} on npm does not have it yet.`],
  ],
  body: `
<h2>What Mastra's traces show</h2>
<p>With observability configured, Mastra records a span tree for each agent run: the run, each model step, and a <code>tool_call</code> span for each tool, with the model's tool call id. It hands that span to the tool as <code>context.tracingContext.currentSpan</code>. That tells your engineers what ran. A customer or an auditor who cannot read your trace store has to take your word for it.</p>

<h2>One wrapper, both directions</h2>
${NEXT_RELEASE}
${pre(TS)}
<p>Mastra calls each tool's <code>execute(input, context)</code>. The wrapper reads the tool call id from <code>context.agent.toolCallId</code> and the span from <code>context.tracingContext.currentSpan</code>. It signs the call with the span's trace id and span id, runs the tool, signs the result or the error, and writes the trail id, both record hashes and the receipt ids into the span's metadata. From the span you can find the receipt; from the receipt you can find the span.</p>
<p>With best effort stamping the tool span has usually ended by the time VERNOT Cloud answers, so each receipt arrives as a small <code>vernot.receipt</code> event span under it. Call <code>flushMastraReceiptSpans()</code> after <code>trail.flush()</code> in short scripts.</p>
<p>Without Mastra tracing the wrapper starts its own <code>execute_tool &lt;name&gt;</code> OpenTelemetry span under whatever span is active, runs the tool inside it, and links that span the same way.</p>

<h2>How we tested it</h2>
<p>The tests run a real <code>@mastra/core</code> 1.89.0 <code>Agent</code> with tools made by <code>createTool</code>, over a scripted AI SDK v2 model that asks for one tool call and then answers. No model was called. A fake VERNOT Cloud answers the stamps. With the real OpenTelemetry SDK they check that the signed trace and span ids match the <code>execute_tool</code> span, that its parent is the caller's span, that the receipt ids land on it (stamp required) or on <code>vernot.receipt</code> child spans (best effort), that a throwing tool is signed as an error and its error reaches the model, and that stamps are blind and hold no trace id. With <code>@mastra/observability</code> 1.25.1 and its <code>TestExporter</code> they check the same links on Mastra's own <code>tool_call</code> span and its <code>vernot.receipt</code> event spans.</p>

<h2>Limits</h2>
<ul>
<li>A span is not proof. The signed record and its receipt are; the span points at them.</li>
<li>Only tools are signed. Model calls are not, and the final answer is signed only if you call <code>trail.output</code>.</li>
<li>Late metadata cannot be added to a Mastra span once it has ended, which is why best effort receipts come as event spans.</li>
<li>Not yet tested: Mastra's OpenTelemetry bridge and exporters, workflows, MCP tools, and tools that suspend and resume.</li>
<li>The <code>@mastra/observability</code> tests run only where that package is installed; it is not a dev dependency of the SDK yet.</li>
</ul>
<p>Earlier post: ${post("ai-agent-observability-logs-dispute-signed-receipts", "why observability logs won't hold up in a dispute")}.</p>
${PILOT}`,
};
