// LangChain and LangGraph page: the docs URL for LangChain's integration listing.
// Facts follow kit/vernot-py/vernot/langchain.py, kit/vernot-py/examples/frameworks/langchain_agent.py (run on vernot 0.4.0 and 0.5.0, scripted model, trail ok)
// and the existing LangGraph post. Live run with real stamps: kit/live-tests, Dec 2026.
import { SITE, CTA } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";
import { langchainVernotPage } from "./langchain-vernot.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const PY = `from vernot import Vernot, load_or_create_identity, public_record
from vernot.langchain import VernotCallbackHandler
from vernot.trail import verify_trail

me = load_or_create_identity()           # the agent's ML-DSA-44 key, made on the first run
handler = VernotCallbackHandler(Vernot(me, [public_record(me)]), path="trail.jsonl")

agent.invoke({"messages": [("user", "Refund $18 on order A-1042")]},
             config={"callbacks": [handler]})
handler.flush()

print(verify_trail(handler.trail.records, [public_record(me)]).ok)   # True`;

const CLOUD = `import os
from vernot import Stamper, register_agent_key

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Once per agent key. Agent names are shared by every account, so make yours unique.
register_agent_key(url, key, me, f"my-langchain-agent-{me.key_id[:8]}")
stamper = Stamper(url, key, signer_public_key=me.public_key, mode="background")

handler = VernotCallbackHandler(Vernot(me, [public_record(me)]), path="trail.jsonl", stamper=stamper)`;

const currentPage = {
  path: "langchain.html", side: true,
  title: "VERNOT for LangChain and LangGraph: signed tool calls, receipts with VERNOT Cloud",
  seoTitle: "Signed tool calls for LangChain and LangGraph agents | VERNOT",
  description: "Add one callback handler to a LangChain or LangGraph agent. Every tool call and result is signed with ML-DSA-44 and chained. VERNOT Cloud adds hosted receipts.",
  schema: ["org", "techarticle"], crumbs: [["LangChain and LangGraph"]],
  body: `
<h1>VERNOT for LangChain and LangGraph</h1>
<p class="lede">Give the tool calls of an agent you connect a receipt that someone else can check. <code>VernotCallbackHandler</code> signs each call and result with the agent's own post-quantum key (ML-DSA-44, NIST FIPS 204) and chains them into a trail. <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a hosted receipt for each record: a time and a place in a receipt log that you do not run.</p>
<p class="small">Python: <code>pip install "vernot[langchain]"</code>. TypeScript: <code>vernotCallbacks</code> in <code>@vernotprotocol/sdk</code>. Tested with <code>langchain-core</code> 1.9 and <code>langgraph</code> 1.3 on <code>vernot</code> 0.5.0. Signing and checking need no account and no API key.</p>

<h2 id="cloud">With VERNOT Cloud: receipts for every call</h2>
<p>Set <code>VERNOT_API_KEY</code>, register the agent's public key once, and pass a <code>Stamper</code>. Each record is then also stamped. Stamps are blind by default: only a digest of the record and its signature leave your process, never the arguments or results. ${STOP_WAIT} <code>stop_check=False</code> turns the wait off.</p>
${pre(CLOUD)}
<p>With <code>stamp="required"</code> a tool does not run unless its call was stamped. <a href="${CTA.href}">${CTA.label}</a> to get a key. Without one, everything below still works, signed but not stamped.</p>

<h2 id="free">Free, open and offline: sign and check a trail</h2>
${pre(PY)}
<p>Per tool call the trail holds the signed call and its signed result, plus the final answer. Each record carries the model's tool call id and the LangChain run id, so a receipt can be matched to the run in LangSmith. See <a href="/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html">the full list of ids and how they are checked</a>.</p>

<h2 id="example">A whole agent in one file</h2>
<p><a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/examples/frameworks/langchain_agent.py"><code>langchain_agent.py</code></a> in the open repo is a complete LangGraph agent with a refund tool. It runs offline with a scripted model, writes <code>trail-langchain.jsonl</code>, and checks it. Put your own model where it says so.</p>

<h2 id="notes">Good to know</h2>
<ul>
<li>A trail proves who signed each record and in what order. It does not prove a tool's result is true.</li>
<li>Only tool calls are signed one by one. Model calls are not; the final answer is.</li>
<li>Pass the handler at the top call, not to a single tool, so the run ids are the root's.</li>
<li>Stamps that send full messages are refused when run ids would reach VERNOT Cloud, unless you opt in with <code>allow_trace_ids_to_cloud=True</code>.</li>
</ul>
<p>Other frameworks: <a href="/integrations.html">Integrations</a>. <a href="/vercel-ai-sdk.html">Vercel AI SDK</a>.</p>
<p class="next"><a href="/handoff-chains.html">Next: Signed handoff chains →</a></p>`,
};

// The langchain-vernot package page takes over this URL once the package is on PyPI.
export const langchainPage = SITE.v070Langchain ? langchainVernotPage : currentPage;
