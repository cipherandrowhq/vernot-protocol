// Claims follow kit/vernot-py/examples/frameworks/llamaindex_agent.py (run on vernot 0.5.0, scripted model, trail ok)
// and kit/vernot-py/vernot/llamaindex.py. Live run with real stamps: kit/live-tests, Dec 2026.
import { d, pre, PILOT } from "./_shared.mjs";
import { SITE } from "../site.mjs";

const CODE = `from vernot import Trail, Vernot, create_identity, public_record
from vernot.llamaindex import vernot_tools
from vernot.trail import verify_trail

me = create_identity()
peers = [public_record(me)]
trail = Trail(Vernot(me, peers), path="trail.jsonl")

agent = ReActAgent(tools=vernot_tools([issue_refund], trail), llm=llm)
out = await agent.run("Refund $18 on order A-1042")
trail.output(str(out))
trail.flush()
print(verify_trail(trail.records, peers).ok)   # True`;

export default {
  slug: "llamaindex-agent-signed-receipts-vernot-cloud",
  title: "Give your LlamaIndex agent a receipt for every tool call, in one file",
  seoTitle: "LlamaIndex agent with signed tool call receipts and VERNOT Cloud, one example file",
  description: "A complete LlamaIndex agent that signs every tool call with ML-DSA-44 and checks its own trail. Set one environment variable and VERNOT Cloud stamps each record.",
  summary: "One runnable file: a LlamaIndex agent signs each tool call and result, then verifies the trail. A VERNOT Cloud key turns on hosted receipts.",
  date: d,
  tldr: `<p>The example <code>llamaindex_agent.py</code> is a whole LlamaIndex agent with a refund tool. It signs each tool call and result with the agent's own key, writes a trail and verifies it, offline and free. Set <code>VERNOT_API_KEY</code> and <a href="${SITE.cloud}/">VERNOT Cloud</a> also stamps each record, so you have a receipt from a log you do not run. Install it with <code>pip install "vernot[llamaindex]"</code>.</p>`,
  faq: [
    ["Do I need a VERNOT Cloud account?", "No. Signing and checking a trail are free and run in your process. Cloud adds a hosted receipt for each record."],
    ["What leaves my machine when I stamp?", "By default only a digest of each record and its signature. The arguments and results stay in your process."],
    ["Does it slow the agent down?", "A little. From 0.7.5, a tool call waits up to 2 seconds for its receipt, so Stop in the dashboard can halt the agent before the tool runs. If Cloud cannot be reached, the tool runs. With stamp=\"required\" the call is stamped before the tool runs."],
    ["Which versions?", "Run on vernot 0.5.0 with llama-index-core 0.14, using a scripted model. In December 2026 the same LlamaIndex hook ran on a live OpenAI model with real VERNOT Cloud stamps and passed all 10 checks. That run used our test agent, not this example file."],
  ],
  body: `
<h2>What you get</h2>
<p>An agent that calls a refund tool leaves behind three signed records: the call, the result and the final answer, chained so that none can be cut out or reordered unnoticed. Anyone with the agent's public key can check the trail, offline.</p>
${pre(CODE)}

<h2>Add Cloud receipts</h2>
<p>Signing proves who wrote each record. A stamp from <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a time and a place in a receipt log. The example does it when <code>VERNOT_API_KEY</code> is set: it registers the agent's public key, then stamps in the background. Unset, it says so and carries on, signed but not stamped.</p>
<p>The full explanation, with the Cloud snippet, is on the <a href="/llamaindex.html">LlamaIndex page</a>.</p>

<h2>Limits</h2>
<ul>
<li>The example uses a scripted model so it runs with no keys. Put your own model where the file says.</li>
<li>A signed record shows what the agent did, not that a tool's result was true.</li>
<li>Only tools wrapped with <code>vernot_tools</code> are signed; a tool you forget to wrap is not in the trail.</li>
<li>The live run with VERNOT Cloud used our test agent, with the same hook and the same stamper as this example file.</li>
</ul>
${PILOT}`,
};
