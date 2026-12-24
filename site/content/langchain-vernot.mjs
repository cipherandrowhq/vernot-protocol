// langchain-vernot guide (kit/langchain-vernot). Claims follow kit/langchain-vernot/langchain_vernot/middleware.py and its tests.
// Tested with langchain 1.7.1, langchain-core 1.9.6, langgraph 1.3.5, vernot 0.6.0 and a scripted chat model (no model called).
// Replaces the page in langchain.mjs when SITE.v070Langchain is on.
import { SITE } from "./site.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const USE = `from langchain.agents import create_agent
from langchain_vernot import VernotMiddleware
from vernot import Vernot, create_identity

me = create_identity()
mw = VernotMiddleware(Vernot(me, []), path="run-1.jsonl")   # a new file for each run
agent = create_agent(model, tools, middleware=[mw])
agent.invoke({"messages": [("user", "Quote CHI to DAL")]})
mw.seal()   # when the agent is finished for good`;

const CHECK = `from langchain_vernot import load_trail, verify_trail
from vernot import public_record

report = verify_trail(load_trail("run-1.jsonl"), [public_record(me)],
                      require_sealed=True)
assert report.ok, report.problems`;

const STAMP = `import os
from vernot import Stamper, Vernot, register_agent_key

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Agent names are shared by every account, so make yours unique: here, part of the key id.
register_agent_key(url, key, me, f"my-agent-{me.key_id[:8]}")  # once per agent key
stamper = Stamper(url, key)
mw = VernotMiddleware(
    Vernot(me, [], format="binary"),
    stamper=stamper, stamp="required")`;

export const langchainVernotPage = {
  path: "langchain.html", side: true,
  title: "langchain-vernot: tamper-evident records of LangChain tool calls",
  seoTitle: "langchain-vernot: sign LangChain agent tool calls with ML-DSA-44 | VERNOT",
  description: "Add VernotMiddleware to a LangChain agent and every tool call and result is signed with ML-DSA-44 and chained, so a changed, missing or reordered step is caught. Optional stamps into VERNOT Cloud.",
  schema: ["org", "techarticle"], crumbs: [["LangChain"]],
  body: `
<h1>langchain-vernot</h1>
<p class="lede">A tamper-evident record of what your LangChain agent did. <code>VernotMiddleware</code> signs each tool call before the tool runs and each result after it, with the agent's ML-DSA-44 key (NIST FIPS 204). Every record carries the hash of the one before, so anyone with the agent's public key can check the run offline.</p>
<p class="small">LangChain 1.0 and later, Python. Tested with <code>langchain</code> 1.7, <code>langgraph</code> 1.3 and <code>vernot</code> 0.6.0 on a scripted model, and once with a live model and the VERNOT Cloud sandbox. Signing needs no account and no API key. For LangChain.js use <code>vernotCallbacks</code> in <a href="/blog/langchain-langgraph-signed-tool-calls-langsmith-run-ids.html">the LangChain and LangGraph post</a>.</p>
<h2 id="install">Install</h2>
${pre("pip install langchain-vernot")}
<h2 id="use">Use</h2>
${pre(USE)}
<p>The trail holds one signed record per tool call, one per result and one for the final answer. Tool names, arguments and results do not change.</p>
<h2 id="check">Check it later</h2>
${pre(CHECK)}
<p>Edit a record, drop one or swap two, and <code>verify_trail</code> reports it. <code>seal()</code> signs a closing record, and <code>require_sealed=True</code> checks for it, so records cut from the end are caught too. Share <code>public_record(me)</code> with whoever checks: it holds only the public key.</p>
<h2 id="stamp">Stop a tool unless its call was stamped</h2>
${pre(STAMP)}
<p>With <code>stamp="required"</code>, a call that cannot be stamped does not run: the model gets an error <code>ToolMessage</code> instead, and the refused call stays in the trail with no result. Once a tool has run, its answer always reaches the agent; if the stamp on the result is refused, the record says so. A stamp is a timestamped receipt from <a href="${SITE.cloud}/">VERNOT Cloud</a> or your own stamping service, and it is blind: the service sees a hash, not your arguments. The default, <code>"best_effort"</code>, stamps in the background and never holds the agent up.</p>
<h2 id="handler">Callback handler</h2>
<p>Not on LangChain 1.0 agents, or want a chain or a LangGraph graph? <code>VernotCallbackHandler</code> is in the same package: pass it in <code>config={"callbacks": [h]}</code>. It also signs the LangChain run id, the LangGraph thread, node and step, and OpenTelemetry ids when present.</p>
<h2 id="notes">Good to know</h2>
<ul>
<li>Async agents work: signing runs off the event loop.</li>
<li>One file holds one trail. After a restart, use a new file or continue the old one, with the same key, using <code>Trail.resume</code>.</li>
<li>With <code>redactable=True</code>, records sign salted digests of arguments and outputs, so a trail can be shared without its content.</li>
<li>A trail proves which key signed each call and result, and in what order. It does not prove a tool's answer is true.</li>
<li>Only the stamp gate can stop a call, and only when stamping fails. Rules that hold or approve calls are agent controls, which run in your own gateway.</li>
</ul>
<h2 id="more">More</h2>
<p>Source: <code>kit/langchain-vernot</code> in the <a href="${SITE.repo || "/sdks.html"}">open repo</a>. Other frameworks: <a href="/integrations.html">Integrations</a>.</p>
<p class="next"><a href="/quickstart.html">Next: Quickstart →</a></p>`,
};
