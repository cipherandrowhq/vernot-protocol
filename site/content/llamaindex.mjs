// LlamaIndex page: docs URL for the LlamaIndex example. Facts follow kit/vernot-py/vernot/llamaindex.py and
// kit/vernot-py/examples/frameworks/llamaindex_agent.py (run on vernot 0.5.0, scripted model, trail ok).
// Live run with real stamps: kit/live-tests, Dec 2026.
import { SITE, CTA } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const PY = `from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.llamaindex import vernot_tools
from vernot.trail import verify_trail

me = load_or_create_identity()           # the agent's ML-DSA-44 key, made on the first run
peers = [public_record(me)]
trail = Trail(Vernot(me, peers), path="trail.jsonl")

agent = ReActAgent(tools=vernot_tools([issue_refund], trail), llm=llm)
out = await agent.run("Refund $18 on order A-1042")
trail.output(str(out))                   # the final answer, signed
trail.flush()

print(verify_trail(trail.records, peers).ok)   # True`;

const CLOUD = `import os
from vernot import Stamper, Trail, Vernot, load_or_create_identity, public_record, register_agent_key
from vernot.llamaindex import vernot_tools
from vernot.trail import verify_trail

me = load_or_create_identity()           # the agent's ML-DSA-44 key, made on the first run
peers = [public_record(me)]

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Once per agent key. Agent names are shared by every account, so make yours unique.
reg = register_agent_key(url, key, me, f"my-llamaindex-agent-{me.key_id[:8]}")
if reg["status"] == "failed":
    raise SystemExit(reg.get("next") or reg["error"])
stamper = Stamper(url, key, signer_public_key=me.public_key, mode="background")

trail = Trail(Vernot(me, peers), path="trail.jsonl", stamper=stamper)
agent = ReActAgent(tools=vernot_tools([issue_refund], trail), llm=llm)
out = await agent.run("Refund $18 on order A-1042")
trail.output(str(out))                   # the final answer, signed

trail.flush()                            # waits for the receipts: keep this in a short script
print(verify_trail(trail.records, peers).ok)   # True`;

export const llamaindexPage = {
  path: "llamaindex.html", side: true,
  title: "VERNOT for LlamaIndex: signed tool calls, receipts with VERNOT Cloud",
  seoTitle: "Signed tool calls for LlamaIndex agents | VERNOT",
  description: "Wrap your LlamaIndex tools with vernot_tools. Every tool call and result is signed with ML-DSA-44 and chained. VERNOT Cloud adds hosted receipts.",
  schema: ["org", "techarticle"], crumbs: [["LlamaIndex"]],
  body: `
<h1>VERNOT for LlamaIndex</h1>
<p class="lede">Give the tool calls you connect in a LlamaIndex agent a receipt that someone else can check. <code>vernot_tools</code> wraps each tool, keeping its name and schema, and signs each call and result with the agent's own post-quantum key (ML-DSA-44, NIST FIPS 204), chained into a trail. <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a hosted receipt for each record: a time and a place in a receipt log that you do not run.</p>
<p class="small">Python: <code>pip install "vernot[llamaindex]"</code>. Tested with <code>llama-index-core</code> 0.14 on <code>vernot</code> 0.7.2. Signing and checking need no account and no API key.</p>

<h2 id="cloud">With VERNOT Cloud: receipts for every call</h2>
<p>Set <code>VERNOT_API_KEY</code>, register the agent's public key once, and pass a <code>Stamper</code>. Each record is then also stamped. Stamps are blind by default: only a digest of the record and its signature leave your process, never the arguments or results. ${STOP_WAIT} <code>stop_check=False</code> turns the wait off.</p>
${pre(CLOUD)}
<p>With <code>stamp="required"</code> a tool does not run unless its call was stamped. <a href="${CTA.href}">${CTA.label}</a> to get a key. Without one, everything below still works, signed but not stamped.</p>

<h2 id="free">Free, open and offline: sign and check a trail</h2>
${pre(PY)}
<p>For an agent with a refund tool the trail holds the signed tool call, its signed result and the final answer, each naming the one before by hash.</p>

<h2 id="example">A whole agent in one file</h2>
<p><a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/examples/frameworks/llamaindex_agent.py"><code>llamaindex_agent.py</code></a> in the open repo is a complete ReAct agent with a refund tool. It runs offline with a scripted model, writes <code>trail-llamaindex.jsonl</code>, and checks it. Put your own model where it says so.</p>

<h2 id="notes">Good to know</h2>
<ul>
<li>Each tool keeps its name, description and schema, and the call is signed before the tool runs. Plain functions are accepted and turned into tools first.</li>
<li>A trail proves who signed each record and in what order. It does not prove a tool's result is true.</li>
<li>With <code>stamp="required"</code> on the trail, a call that could not be stamped raises before the tool runs.</li>
<li>Only tool calls are signed one by one; the final answer is signed when you pass it to <code>trail.output</code>.</li>
</ul>
<p>Other frameworks: <a href="/integrations.html">Integrations</a>. <a href="/langchain.html">LangChain and LangGraph</a>. <a href="/vercel-ai-sdk.html">Vercel AI SDK</a>.</p>`,
};
