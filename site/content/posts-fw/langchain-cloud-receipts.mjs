// Claims follow kit/vernot-py/examples/frameworks/langchain_agent.py (run on vernot 0.4.0 and 0.5.0, scripted model, trail ok)
// and kit/vernot-py/vernot/langchain.py. The Cloud stamping path is not yet run against the live service.
import { d, pre, post, PILOT } from "./_shared.mjs";
import { SITE } from "../site.mjs";

const CODE = `from vernot import Vernot, create_identity, public_record
from vernot.langchain import VernotCallbackHandler
from vernot.trail import verify_trail

me = create_identity()
peers = [public_record(me)]
handler = VernotCallbackHandler(Vernot(me, peers), path="trail.jsonl")

out = agent.invoke({"messages": [("user", "Refund $18 on order A-1042")]},
                   config={"callbacks": [handler]})
handler.flush()
print(verify_trail(handler.trail.records, peers).ok)   # True`;

export default {
  slug: "langchain-agent-signed-receipts-vernot-cloud",
  title: "Give your LangChain agent a receipt for every tool call, in one file",
  seoTitle: "LangChain agent with signed tool call receipts and VERNOT Cloud, one example file",
  description: "A complete LangGraph agent that signs every tool call with ML-DSA-44 and checks its own trail. Set one environment variable and VERNOT Cloud stamps each record.",
  summary: "One runnable file: a LangGraph agent signs each tool call and result, then verifies the trail. A VERNOT Cloud key turns on hosted receipts.",
  date: d,
  tldr: `<p>The example <code>langchain_agent.py</code> is a whole LangGraph agent with a refund tool. It signs each tool call and result with the agent's own key, writes a trail and verifies it, offline and free. Set <code>VERNOT_API_KEY</code> and <a href="${SITE.cloud}/">VERNOT Cloud</a> also stamps each record, so you have a receipt from a log you do not run. Install it with <code>pip install "vernot[langchain]" langgraph</code>.</p>`,
  faq: [
    ["Do I need a VERNOT Cloud account?", "No. Signing and checking a trail are free and run in your process. Cloud adds a hosted receipt for each record."],
    ["What leaves my machine when I stamp?", "By default only a digest of each record and its signature. The arguments and results stay in your process."],
    ["Does it slow the agent down?", "Background stamping queues the stamp and returns at once, so the tool does not wait. With stamp=\"required\" the call is stamped before the tool runs."],
    ["Which versions?", "Run on vernot 0.5.0 with langchain-core 1.9 and langgraph 1.3, using a scripted model. The Cloud path uses the same stamper our tests cover with a fake service; the example file has not been run against the live service."],
  ],
  body: `
<h2>What you get</h2>
<p>An agent that calls a refund tool leaves behind three signed records: the call, the result and the final answer, chained so that none can be cut out or reordered unnoticed. Anyone with the agent's public key can check the trail, offline.</p>
${pre(CODE)}

<h2>Add Cloud receipts</h2>
<p>Signing proves who wrote each record. A stamp from <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a time and a place in a receipt log. The example does it when <code>VERNOT_API_KEY</code> is set: it registers the agent's public key, then stamps in the background. Unset, it says so and carries on, signed but not stamped.</p>
<p>The full explanation, with the Cloud snippet, is on the <a href="/langchain.html">LangChain and LangGraph page</a>. The run and trace ids inside each record are in ${post("langchain-langgraph-signed-tool-calls-langsmith-run-ids", "the LangSmith run ids post")}.</p>

<h2>Limits</h2>
<ul>
<li>The example uses a scripted model so it runs with no keys. Put your own model where the file says.</li>
<li>A signed record shows what the agent did, not that a tool's result was true.</li>
<li>The Cloud path has not been run against the live service by this example; it uses the same stamper the tests cover with a fake one.</li>
</ul>
${PILOT}`,
};
