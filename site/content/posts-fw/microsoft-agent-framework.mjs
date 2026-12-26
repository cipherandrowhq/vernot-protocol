// Microsoft Agent Framework and Semantic Kernel post. Claims follow kit/vernot-py/vernot/agent_framework.py,
// kit/vernot-py/vernot/semantic_kernel.py and their tests kit/vernot-py/tests/test_agent_framework.py,
// test_semantic_kernel.py (agent-framework-core 1.28.0 with agent-framework-openai 1.19.0, semantic-kernel 1.48.0,
// openai 3.72.0, opentelemetry-sdk 1.46.1; mocked OpenAI HTTP API, fake Cloud). The code blocks were run against that
// source on 17 Dec 2026 with the OpenAI API and VERNOT Cloud mocked.
import { d, pre, post, PILOT, IN_040_PY, rows } from "./_shared.mjs";

const AF_PY = `import asyncio
from agent_framework import Agent, tool
from agent_framework_openai import OpenAIChatCompletionClient
from vernot import Stamper, Vernot, create_identity
from vernot.agent_framework import VernotFunctionMiddleware

me = create_identity()
stamper = Stamper("https://api.vernot.dev", "API_KEY")

@tool
def quote(lane: str, miles: float) -> dict:
    """Price a freight lane."""
    return {"price": round(2.15 * miles, 2)}

mw = VernotFunctionMiddleware(
    Vernot(me, []), path="trail.jsonl",
    stamper=stamper, stamp="required")
agent = Agent(
    client=OpenAIChatCompletionClient(model="gpt-5"),
    tools=[quote], middleware=[mw])
result = asyncio.run(agent.run("Quote CHI-DAL, 100 miles"))
mw.output(result.text)`;

const SK_PY = `import asyncio
from semantic_kernel import Kernel
from semantic_kernel.connectors.ai import FunctionChoiceBehavior
from semantic_kernel.connectors.ai.open_ai import (
    OpenAIChatCompletion, OpenAIChatPromptExecutionSettings)
from semantic_kernel.contents import ChatHistory
from semantic_kernel.functions import kernel_function
from vernot import Stamper, Vernot, create_identity
from vernot.semantic_kernel import VernotKernelFilter

me = create_identity()
stamper = Stamper("https://api.vernot.dev", "API_KEY")

class Freight:
    @kernel_function(description="Price a freight lane.")
    def quote(self, lane: str, miles: float) -> dict:
        return {"price": round(2.15 * miles, 2)}

kernel = Kernel()
chat = OpenAIChatCompletion(ai_model_id="gpt-5")
kernel.add_service(chat)
kernel.add_plugin(Freight(), "freight")
vf = VernotKernelFilter(
    Vernot(me, []), path="trail.jsonl",
    stamper=stamper, stamp="required")
vf.register(kernel)

history = ChatHistory()
history.add_user_message("Quote CHI-DAL, 100 miles")
settings = OpenAIChatPromptExecutionSettings(
    function_choice_behavior=FunctionChoiceBehavior.Auto())
answer = asyncio.run(chat.get_chat_message_content(
    history, settings, kernel=kernel))
vf.output(str(answer))`;

export default {
  slug: "microsoft-agent-framework-semantic-kernel-signed-tool-calls",
  title: "Signed receipts for Microsoft Agent Framework and Semantic Kernel function calls",
  seoTitle: "Microsoft Agent Framework and Semantic Kernel with signed VERNOT receipts",
  description: "A function middleware for Agent Framework and a filter for Semantic Kernel sign every function call and result with VERNOT and link each receipt to the OpenTelemetry trace.",
  summary: "One middleware for Agent Framework, one filter for Semantic Kernel. Each function call and result is signed, chained and linked to the trace.",
  date: d,
  tldr: `<p>Microsoft Agent Framework and Semantic Kernel both let you hook every function the model calls. <code>VernotFunctionMiddleware</code> is Agent Framework function middleware and <code>VernotKernelFilter</code> adds Semantic Kernel filters. Each signs every function call and result with the agent's key into a hash chained trail, optionally stamped, puts the trace ids and the call id inside the signature, and puts the receipt ids back in the trace. Python only: neither framework has a supported TypeScript SDK to cover.</p>
${rows([
    ["Inside each signed call and result", "<code>vernot.trace_id</code>, <code>vernot.span_id</code>, <code>vernot.tool_use_id</code> (the model's call id, the same value as <code>gen_ai.tool.call.id</code> on the <code>execute_tool</code> span)"],
    ["Semantic Kernel span", "On <code>execute_tool &lt;plugin-function&gt;</code>: <code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, <code>vernot.receipt_id</code>, <code>vernot.result_receipt_id</code>"],
    ["Agent Framework span", "A finished <code>vernot.receipt</code> span per record under the span around the call (<code>invoke_agent</code>), carrying <code>gen_ai.tool.call.id</code> and the receipt id"],
    ["Sent to VERNOT Cloud", "A blind stamp: key id, a 64 byte digest and the signature. No trace ids, no arguments"],
  ])}`,
  faq: [
    ["Why do the two link differently?", "Where each framework lets you in. Semantic Kernel runs function filters inside its execute_tool span, so the receipts go on that span. Agent Framework opens its execute_tool span inside call_next(), around the function body only, so the middleware signs in the span around it and the call id joins the two."],
    ["What happens when a stamp fails with stamp=\"required\"?", "The function does not run. Agent Framework: the middleware raises MiddlewareTermination, the run stops, and the blocked text is that call's result. Semantic Kernel: the call's result is the blocked text and the auto invocation loop terminates. Called through kernel.invoke, it raises. The reason is kept in blocked."],
    ["Is there a TypeScript or .NET version?", "No. Both frameworks are Python and .NET. On npm, @microsoft/agent-framework is a single 0.0.1 beta and the semantic-kernel package is a community port, so there is no supported TypeScript SDK to wrap. We have not built a .NET version."],
    ["Does it need a particular model provider?", "No. It sits on the function calls, not the model. Our tests use each framework's OpenAI chat completion client against a mocked API."],
    ["Can I use this today?", `Yes, in the Python package on PyPI since 0.4.0. Install: <code>pip install "vernot[agent-framework]" agent-framework-openai</code> or <code>pip install "vernot[semantic-kernel]"</code>.`],
  ],
  body: `
<h2>Microsoft Agent Framework</h2>
${IN_040_PY}
${pre(AF_PY)}
<p><code>VernotFunctionMiddleware</code> signs the call before <code>call_next()</code> and the result after it, paired by the call id Agent Framework gives each function call. Calls the model makes in parallel stay paired. A function that raises is signed as an error result. Put the middleware last in the list, after any middleware that repairs arguments, so it signs what the function really gets.</p>
<p>Agent Framework opens its <code>execute_tool &lt;name&gt;</code> span around the function body, inside <code>call_next()</code>. Middleware cannot run in that span, so the signed records carry the ids of the span around the call (<code>invoke_agent</code> when the Agent is traced) and the call id, which is the same value as <code>gen_ai.tool.call.id</code> on the <code>execute_tool</code> span. Each receipt lands as a small finished <code>vernot.receipt</code> span under that span, with the same call id. With best effort stamping these arrive after the run, once Cloud answers.</p>

<h2>Semantic Kernel</h2>
${pre(SK_PY)}
<p><code>register(kernel)</code> adds two filters. The auto function invocation filter hands the model's call id inward. The function invocation filter runs inside Semantic Kernel's <code>execute_tool</code> span and signs the call before the function and the result after it, with that span's ids in the signed metadata. Then it sets the trail id, both hashes and, with <code>stamp="required"</code>, both receipt ids on the span. With best effort stamping each receipt arrives as a <code>vernot.receipt</code> child span. Calls through <code>kernel.invoke</code> are signed too, without a call id. Register it after your own filters so it runs closest to the function.</p>

<h2>How we tested it</h2>
<p>The tests run a real Agent Framework <code>Agent</code> (<code>agent-framework-core</code> 1.28.0 with <code>agent-framework-openai</code> 1.19.0) and a real Semantic Kernel <code>Kernel</code> (<code>semantic-kernel</code> 1.48.0) with automatic function calling, each through its OpenAI chat completion client (<code>openai</code> 3.72.0) over a mocked HTTP transport, with the real OpenTelemetry SDK (1.46.1) and a fake VERNOT Cloud. No model was called. They check that two parallel calls are signed and paired by call id, that the trail verifies, that a failing function is signed as an error, that the signed trace ids match the framework's spans, that receipt ids land where the table above says, that stamps sent to Cloud are blind, that a failed required stamp keeps the function from running and stops the loop with no further model turn, and that a full stamp is refused unless allowed. 13 tests, run in two separate virtual environments (Semantic Kernel pins pydantic below 2.14). We did not test both packages in one environment.</p>

<h2>Limits</h2>
<ul>
<li>In Agent Framework the signed span id is the span around the call, not the <code>execute_tool</code> span; the call id joins them.</li>
<li>A call blocked by a failed required stamp stays in the trail as a call with no result, and its stamp failure is recorded on it.</li>
<li>Only functions the framework runs are signed: Agent Framework function tools and Semantic Kernel kernel functions. Hosted tools that run at the model provider are not. MCP tools, Agent Framework approval flows and streaming runs were not tested.</li>
<li>The result signed is what the function returned before middleware or filters outside VERNOT change it. In Agent Framework it is the list of content items, as dicts.</li>
<li>No arguments or results go on spans from VERNOT. A full stamp (not blind) is refused unless you pass <code>allow_trace_ids_to_cloud=True</code>, because the trace ids would reach VERNOT Cloud.</li>
</ul>
<p>Earlier post: ${post("claude-api-managed-agents-opentelemetry-signed-tool-calls", "signed receipts for Claude tool calls, linked to Claude's traces")}.</p>
${PILOT}`,
};
