// Claims follow src/vernot/wrap/langchain.ts, kit/vernot-py/vernot/langchain.py and their tests:
// src/vernot/__tests__/langgraph.node-test.ts and kit/vernot-py/tests/test_langgraph_trace.py.
import { SITE } from "../site.mjs";
import { d, pre, post, PILOT, NEXT_RELEASE, rows } from "./_shared.mjs";

const TS = `import { createReactAgent }
  from "@langchain/langgraph/prebuilt";
import { Stamper, vernotCallbacks }
  from "@vernotprotocol/sdk";

const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
});
const h = vernotCallbacks(
  { identity, peers: [] },
  { stamper, stamp: "required" });

const agent = createReactAgent({ llm, tools });
await agent.invoke(
  { messages: [{ role: "user",
                 content: "Quote CHI to DAL" }] },
  { callbacks: [h],
    configurable: { thread_id: "t7" } });
await h.flush();`;

const PY = `from langgraph.prebuilt import create_react_agent
from vernot import Stamper, Vernot
from vernot.langchain import VernotCallbackHandler

h = VernotCallbackHandler(
    Vernot(identity, []), path="trail.jsonl",
    stamper=Stamper(url, api_key),
    stamp="required")
agent = create_react_agent(llm, tools)
agent.invoke(
    {"messages": [("user", "Quote CHI to DAL")]},
    config={"callbacks": [h],
            "configurable": {"thread_id": "t7"}})
h.flush()`;

const ROWS = [
  ["vernot.tool_call_id", "The model's tool call id, the same id as the ToolMessage's <code>tool_call_id</code>. Signed on the call and its result."],
  ["vernot.langchain.run_id", "The tool run's LangChain run id, as LangSmith shows it."],
  ["vernot.langchain.parent_run_id", "The run that started the tool, for a LangGraph agent the <code>tools</code> node."],
  ["vernot.langchain.trace_id", "The root run id. LangSmith uses it as the trace id."],
  ["vernot.langgraph.*", "<code>thread_id</code>, <code>node</code> and <code>step</code> when LangGraph passes them."],
  ["vernot.trace_id, vernot.span_id", "The OTel span current when the tool ran, else <code>TRACEPARENT</code>."],
];

export default {
  slug: "langchain-langgraph-signed-tool-calls-langsmith-run-ids",
  title: "Signed receipts for LangChain and LangGraph tool calls, linked to LangSmith run ids",
  seoTitle: "LangChain and LangGraph agents with signed VERNOT receipts, in TypeScript and Python",
  description: "One callback handler signs every LangChain and LangGraph tool call and result with VERNOT, pairs them by tool call id, and puts the LangSmith run and trace ids inside the signature.",
  summary: "LangSmith shows what your graph did. A signed receipt per tool call, carrying the same run ids, shows it to someone who cannot read your LangSmith project.",
  date: d,
  tldr: `<p>Pass <code>vernotCallbacks</code> (Python <code>VernotCallbackHandler</code>) in <code>callbacks</code> and every tool call and result in a LangChain or LangGraph run is signed with the agent's key into a hash chained trail, along with the final answer. Each record carries the model's tool call id, the LangChain run id and the root run id that LangSmith uses as the trace id, so a receipt points at the exact run in LangSmith. When an OpenTelemetry span is current, its ids are signed too and each receipt lands on a <code>vernot.receipt</code> span.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need LangSmith?", "No. LangChain makes the run ids whether or not LangSmith tracing is on. With it on, the ids in each receipt are the ones LangSmith shows."],
    ["Are receipt ids written back to the LangSmith run?", "No. LangChain has no supported way for a callback handler to add metadata to a run after it started. The link runs from the receipt to the run, and to an OTel span when one is current."],
    ["Does stamp required really stop a tool?", "Yes: LangChain awaits the handler and raises its error (in TypeScript even with LANGCHAIN_CALLBACKS_BACKGROUND=true), so a tool whose call was not stamped does not run. ToolNode may turn that error into an error ToolMessage and let the agent go on; the final answer then fails to stamp and the run raises. In TypeScript, pass handleToolErrors: false to stop at the tool."],
    ["Do the run ids reach VERNOT Cloud?", "Not with blind stamps, the default. The handler refuses a stamper that sends full messages unless you set allowTraceIdsToCloud (Python allow_trace_ids_to_cloud=True)."],
    ["Can I use this today?", `The handlers are in the SDK source and ship in the next release; ${SITE.sdkPublished} on npm and PyPI does not have the run ids yet.`],
  ],
  body: `
<h2>What LangSmith shows, and what it cannot</h2>
<p>LangChain gives every step a run id: the graph, each node, each model call, each tool. LangSmith stores them as a tree under one trace, and can export it as OpenTelemetry. That tells your engineers what ran. A customer or an auditor who cannot read your LangSmith project has to take your word for it.</p>

<h2>TypeScript: LangChain.js and LangGraph.js</h2>
${NEXT_RELEASE}
${pre(TS)}
<p>The handler is a plain callbacks object, so the SDK does not import LangChain. Before a tool runs it signs the call; after, it signs the result or the error; when the top run ends it signs the answer. Records chain in the order LangChain reports them. With best effort stamping the tool never waits for VERNOT Cloud; <code>h.flush()</code> waits for the stamps.</p>

<h2>Python: LangChain and LangGraph</h2>
${pre(PY)}
<p>The same records and ids, in sync and async graphs. The handler runs inline, on the thread that runs the tool. With <code>stamp="required"</code> in an async graph the stamp is a blocking call on the event loop.</p>

<h2>How we tested it</h2>
<p>TypeScript: <code>@langchain/core</code> 1.5.6 and <code>@langchain/langgraph</code> 1.8.1, with <code>createReactAgent</code> and a <code>StateGraph</code> with <code>ToolNode</code>. Python: <code>langchain-core</code> 1.9.5 and <code>langgraph</code> 1.3.4, sync and async. A scripted chat model asks for two tool calls, one of which throws; no model was called. A fake VERNOT Cloud answers the stamps, and the real OpenTelemetry SDK records spans. The tests check that each call and result verify and pair by tool call id, that the root run id in each record is the graph's own, that the span ids match the span around the run, that each receipt lands on a <code>vernot.receipt</code> span under it, that stamps are blind and hold neither trace nor run ids, and that a refused stamp stops the tool.</p>

<h2>Limits</h2>
<ul>
<li>A run id or a span is not proof. The signed record and its receipt are; the ids point at them.</li>
<li>Only tools are signed per call. Model calls are not; the final answer is signed, without run ids.</li>
<li><code>vernot.langchain.trace_id</code> is the highest run the handler saw. Pass the handler at the top call, not to one tool, or it names a lower run.</li>
<li>Receipts do not go back on LangSmith runs. Receipt spans sit under the span that was current when the tool ran, usually your own.</li>
</ul>
<p>Earlier post: ${post("ai-agent-observability-logs-dispute-signed-receipts", "why observability logs won't hold up in a dispute")}.</p>
${PILOT}`,
};
