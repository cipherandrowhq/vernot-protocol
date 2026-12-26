// Claims follow kit/vernot-py/examples/frameworks/crewai_agent.py (run on vernot 0.5.0, scripted model, trail ok)
// and kit/vernot-py/vernot/crewai.py. Live run with real stamps: kit/live-tests, Dec 2026.
import { d, pre, PILOT } from "./_shared.mjs";
import { SITE } from "../site.mjs";

const CODE = `from vernot import Vernot, create_identity, public_record
from vernot.crewai import VernotCrewHooks
from vernot.trail import verify_trail

me = create_identity()
peers = [public_record(me)]

with VernotCrewHooks(Vernot(me, peers), path="trail.jsonl") as hooks:
    out = crew.kickoff()
    hooks.output(out.raw)
print(verify_trail(hooks.trail.records, peers).ok)   # True`;

export default {
  slug: "crewai-agent-signed-receipts-vernot-cloud",
  title: "Give your CrewAI crew a receipt for every tool call, in one file",
  seoTitle: "CrewAI agent with signed tool call receipts and VERNOT Cloud, one example file",
  description: "A complete CrewAI agent that signs every tool call with ML-DSA-44 and checks its own trail. Set one environment variable and VERNOT Cloud stamps each record.",
  summary: "One runnable file: a CrewAI agent signs each tool call and result, then verifies the trail. A VERNOT Cloud key turns on hosted receipts.",
  date: d,
  tldr: `<p>The example <code>crewai_agent.py</code> is a whole CrewAI agent with a refund tool. It signs each tool call and result with the agent's own key, writes a trail and verifies it, offline and free. Set <code>VERNOT_API_KEY</code> and <a href="${SITE.cloud}/">VERNOT Cloud</a> also stamps each record, so you have a receipt from a log you do not run. Install it with <code>pip install "vernot[crewai]"</code>.</p>`,
  faq: [
    ["Do I need a VERNOT Cloud account?", "No. Signing and checking a trail are free and run in your process. Cloud adds a hosted receipt for each record."],
    ["What leaves my machine when I stamp?", "By default only a digest of each record and its signature. The arguments and results stay in your process."],
    ["Does it slow the agent down?", "A little. From 0.7.5, a tool call waits up to 2 seconds for its receipt, so Stop in the dashboard can halt the agent before the tool runs. If Cloud cannot be reached, the tool runs. With stamp=\"required\" the call is stamped before the tool runs."],
    ["Which versions?", "Run on vernot 0.5.0 with crewai 1.15, using a scripted model. In December 2026 the same CrewAI hook ran on a live OpenAI model with real VERNOT Cloud stamps and passed all 10 checks. That run used our test agent, not this example file."],
  ],
  body: `
<h2>What you get</h2>
<p>A crew whose agent calls a refund tool leaves behind three signed records: the call, the result and the final answer, chained so that none can be cut out or reordered unnoticed. Anyone with the agent's public key can check the trail, offline.</p>
${pre(CODE)}

<h2>Add Cloud receipts</h2>
<p>Signing proves who wrote each record. A stamp from <a href="${SITE.cloud}/">VERNOT Cloud</a> adds a time and a place in a receipt log. The example does it when <code>VERNOT_API_KEY</code> is set: it registers the agent's public key, then stamps in the background. Unset, it says so and carries on, signed but not stamped.</p>
<p>The full explanation, with the Cloud snippet, is on the <a href="/crewai.html">CrewAI page</a>.</p>

<h2>Limits</h2>
<ul>
<li>The example uses a scripted model so it runs with no keys. Put your own model where the file says.</li>
<li>A signed record shows what the agent did, not that a tool's result was true.</li>
<li>CrewAI's tool hooks are process wide: while installed they see every crew in the process, so the example removes them when the <code>with</code> block ends.</li>
<li>The live run with VERNOT Cloud used our test agent, with the same hook and the same stamper as this example file.</li>
</ul>
${PILOT}`,
};
