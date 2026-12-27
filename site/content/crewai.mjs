// CrewAI page: docs URL for the CrewAI example. Facts follow kit/vernot-py/vernot/crewai.py and
// kit/vernot-py/examples/frameworks/crewai_agent.py (run on vernot 0.5.0, scripted model, trail ok).
// Live run with real stamps: kit/live-tests, Dec 2026.
import { SITE, CTA } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const PY = `from vernot import Vernot, load_or_create_identity, public_record
from vernot.crewai import VernotCrewHooks
from vernot.trail import verify_trail

me = load_or_create_identity()           # the agent's ML-DSA-44 key, made on the first run
peers = [public_record(me)]

with VernotCrewHooks(Vernot(me, peers), path="trail.jsonl") as hooks:
    out = crew.kickoff()
    hooks.output(out.raw)                # the crew's final answer, signed

print(verify_trail(hooks.trail.records, peers).ok)   # True`;

const CLOUD = `import os
from vernot import Stamper, Vernot, load_or_create_identity, public_record, register_agent_key
from vernot.crewai import VernotCrewHooks
from vernot.trail import verify_trail

me = load_or_create_identity()           # the agent's ML-DSA-44 key, made on the first run
peers = [public_record(me)]

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Once per agent key. Agent names are shared by every account, so make yours unique.
reg = register_agent_key(url, key, me, f"my-crewai-agent-{me.key_id[:8]}")
if reg["status"] == "failed":
    raise SystemExit(reg.get("next") or reg["error"])
stamper = Stamper(url, key, signer_public_key=me.public_key, mode="background")

with VernotCrewHooks(Vernot(me, peers), path="trail.jsonl", stamper=stamper) as hooks:
    out = crew.kickoff()
    hooks.output(out.raw)                # the crew's final answer, signed

# After the block, never inside it: leaving it waits for the receipts and fills in the records.
records = hooks.trail.records
print(len(records), verify_trail(records, peers).ok)`;

export const crewaiPage = {
  path: "crewai.html", side: true,
  title: "VERNOT for CrewAI: signed tool calls, receipts with VERNOT Cloud",
  seoTitle: "Signed tool calls for CrewAI crews | VERNOT",
  description: "Add VernotCrewHooks to a CrewAI crew. Every tool call and result is signed with ML-DSA-44 and chained. VERNOT Cloud adds hosted receipts.",
  schema: ["org", "techarticle"], crumbs: [["CrewAI"]],
  body: `
<h1>VERNOT for CrewAI</h1>
<p class="lede">Give the tool calls of a crew you connect a receipt that someone else can check. <code>VernotCrewHooks</code> installs CrewAI's tool-call hooks and signs each call and result with the agent's own post-quantum key (ML-DSA-44, NIST FIPS 204), chained into a trail. <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a hosted receipt for each record: a time and a place in a receipt log that you do not run.</p>
<p class="small">Python: <code>pip install "vernot[crewai]"</code>. Tested with <code>crewai</code> 1.15 on <code>vernot</code> 0.7.2. Signing and checking need no account and no API key.</p>

<h2 id="cloud">With VERNOT Cloud: receipts for every call</h2>
<p>Set <code>VERNOT_API_KEY</code>, register the agent's public key once, and pass a <code>Stamper</code>. Each record is then also stamped. Stamps are blind by default: only a digest of the record and its signature leave your process, never the arguments or results. ${STOP_WAIT} <code>stop_check=False</code> turns the wait off.</p>
${pre(CLOUD)}
<p>With <code>stamp="required"</code> a tool does not run unless its call was stamped. <a href="${CTA.href}">${CTA.label}</a> to get a key. Without one, everything below still works, signed but not stamped.</p>

<h2 id="free">Free, open and offline: sign and check a trail</h2>
${pre(PY)}
<p>For a crew with a refund tool the trail holds the signed tool call, its signed result and the crew's final answer, each naming the one before by hash.</p>

<h2 id="example">A whole agent in one file</h2>
<p><a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/examples/frameworks/crewai_agent.py"><code>crewai_agent.py</code></a> in the open repo is a complete crew with one agent and a refund tool. It runs offline with a scripted model, writes <code>trail-crewai.jsonl</code>, and checks it. Put your own model where it says so.</p>

<h2 id="notes">Good to know</h2>
<ul>
<li>CrewAI's tool hooks are process wide: while the hooks are installed they see every crew in the process. Use the <code>with</code> block so they are removed afterwards.</li>
<li>Read <code>hooks.trail.records</code> after the <code>with</code> block. Inside it, records still waiting for a receipt are not in the list yet, and an empty list passes the check because there is nothing in it to fail.</li>
<li>A trail proves who signed each record and in what order. It does not prove a tool's result is true.</li>
<li>With <code>stamp="required"</code> a call that could not be stamped is blocked, and CrewAI hands the agent a blocked result, which is recorded as an error.</li>
<li>Only tool calls are signed one by one; the crew's final answer is signed when you pass it to <code>hooks.output</code>.</li>
</ul>
<p>Other frameworks: <a href="/integrations.html">Integrations</a>. <a href="/langchain.html">LangChain and LangGraph</a>. <a href="/vercel-ai-sdk.html">Vercel AI SDK</a>.</p>`,
};
