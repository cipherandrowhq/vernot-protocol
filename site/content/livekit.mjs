// "How to sign and verify tool calls in a voice agent": vernot.livekit in kit/vernot-py, for LiveKit Agents. Title and
// opening follow LiveKit's own suggestion (email, 24 Dec 2026). The agent on the page is content/code/livekit-agent.py,
// which kit/vernot-py/tests/test_livekit_sample.py runs. Not a LiveKit product or endorsement: keep that note.
import { readFileSync } from "node:fs";
import { SITE } from "./site.mjs";

// The day `npm run live -- livekit-deployed` (kit/live-tests) passed, as "24 December 2026". Empty until it has.
export const DEPLOYED = "24 December 2026";
export const TESTED = `On 21 December 2026 one run in a real LiveKit Cloud room, with a live speech model, passed: the tool call was signed, the conversation was stamped and changed copies were refused. ` +
  (DEPLOYED ? `On ${DEPLOYED} an agent deployed on LiveKit Cloud passed too: two calls at once, each with its own signed and stamped trail.`
    : `The agent and the caller joined from one test process. A deployed agent worker is not tested yet.`);

export const LIVEKIT = "https://livekit.com";
export const LK_QUICKSTART = "https://docs.livekit.io/agents/start/voice-ai";
const LK_AGENTS = "https://github.com/livekit/agents";
const POST = "/blog/livekit-agents-signed-tool-calls.html";
const pre = s => `<pre><code>${s.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
export const AGENT_PY = readFileSync(new URL("./code/livekit-agent.py", import.meta.url), "utf8");

const INSTALL = `pip install "vernot[livekit]"

# a secret for the agent's signing key: make it once, keep it in your secret store
export VERNOT_AGENT_SEED=$(python3 -c "import secrets; print(secrets.token_hex(32))")`;

const CHECK = `from vernot import load_trail, verify_trail

# agent = the agent's public record: public_record(me)
report = verify_trail(load_trail("call.jsonl"), [agent], require_sealed=True)
print(report.ok, report.problems)`;

const STAMP = `from vernot import Stamper, register_agent_key

api, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
register_agent_key(api, key, me, f"support-{me.key_id[:8]}")  # once per signing key

vk = VernotLiveKit(Vernot(me, [public_record(me)]), path=path,
                   stamper=Stamper(api, key), stamp_scope="conversation")
vk.attach(session)   # right after AgentSession(...)`;

const ROWS = [
  ["Signed", "Every tool call before the tool runs, and its result or error after"],
  ["Chained", "Each record holds the hash of the one before. The closing record names the count, so a missing record shows"],
  ["Kept private", "Arguments and results are signed as salted digests. The values stay in your own file"],
  ["Stamped (optional)", "VERNOT Cloud adds a trusted time to each record without seeing its content"],
  ["Not signed", "Audio, unless you save a recording and add it. Tools the model provider runs on its own side"],
];

const FAQ = [
  ["Does it change how my LiveKit agent behaves?", "No. The tool keeps its name, description and parameters, so the model sees the same schema. The call is signed, your tool runs, and the result is signed."],
  ["Does it record what the caller said?", "Not by default. Only tool calls and results are signed. With stamp_scope=\"conversation\", each finished turn is hashed and the hashes are stamped when the call ends. The words stay with you."],
  ["Can it stop a tool call?", "The free package signs and stamps. It has one hook, before_call, that can refuse a call before the tool runs. Spending and tool limits, human approvals and the kill switch are part of VERNOT Cloud, for calls that go through its gateway."],
  ["Do I need VERNOT Cloud?", "No. Signing and checking work offline with your own key."],
  ["Does it work with LiveKit Agents for Node.js?", "Not yet. The package is Python only."],
  ["Is this an official LiveKit plugin?", "No. It is a package from Cipher & Row that works with LiveKit Agents. LiveKit has not reviewed or endorsed it."],
];

export const livekitPage = {
  path: "livekit.html", side: true,
  title: "How to sign and verify tool calls in a voice agent",
  seoTitle: "How to sign and verify tool calls in a LiveKit voice agent | VERNOT",
  description: "Sign every tool call and result of a LiveKit Agents voice agent, then check the record offline. Install, a complete Python agent, one use case and answers.",
  schema: ["org", "techarticle", "faq"], crumbs: [["LiveKit voice agents"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>How to sign and verify tool calls in a voice agent</h1>
<p class="lede">VERNOT works with <a href="${LIVEKIT}">LiveKit</a>, the platform for building and running voice agents and physical AI agents in production. The VERNOT package for the open source <a href="${LK_AGENTS}">LiveKit Agents</a> framework signs each tool call and result, and LiveKit runs the voice agent around it: turn taking, interruptions, telephony, deployment and observability. Use it to build a voice agent for customer service with a record you can verify.</p>
<p class="small">Python package <code>vernot.livekit</code>, on PyPI since 0.6.0. LiveKit has not reviewed or endorsed it.</p>
<h2 id="install">Install</h2>
<p>New to LiveKit? Start with its <a href="${LK_QUICKSTART}">Voice AI quickstart</a>, then add VERNOT to that project.</p>
${pre(INSTALL)}
<h2 id="agent">A voice agent that signs its tool calls</h2>
<p>This is a complete <code>agent.py</code>. The speech and language models come from LiveKit Inference, so it needs only your <code>LIVEKIT_URL</code>, <code>LIVEKIT_API_KEY</code> and <code>LIVEKIT_API_SECRET</code>. Run it with <code>python agent.py dev</code>.</p>
${pre(AGENT_PY)}
<p><code>vk.tool</code> takes the place of LiveKit's <code>function_tool</code>. Tools you already have go through <code>vk.wrap_all([...])</code>. Each call gets its own trail, signed with ML-DSA-44, a quantum safe signature.</p>
<p>Deploying? Set <code>VERNOT_AGENT_SEED</code> as a <a href="https://docs.livekit.io/deploy/agents/secrets">secret on LiveKit Cloud</a> so every copy of the agent signs with the same key, and save the trail to your own storage in <code>finish</code>. Don't count on files in the agent's container being there later.</p>
<h2 id="check">Check the record</h2>
${pre(CHECK)}
<p>Anyone with the file and the agent's public record can run this, offline and with no account. A changed, missing or reordered record fails.</p>
${`<div class="scroll"><table>
<thead><tr><th>Part</th><th>What happens</th></tr></thead>
<tbody>
${ROWS.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`}
<h2 id="use-case">Use case: a refund the customer disputes</h2>
<p>A customer calls about an order. The voice agent looks it up, issues a $40 refund and says so. A week later the customer says they were promised $400. The recording shows what was said. The signed trail shows what the agent did: the refund tool ran once, with 40, and returned a confirmation. Change that number and the check fails.</p>
<h2 id="cloud">Add VERNOT Cloud</h2>
<p>VERNOT Cloud helps companies trust each other's AI agents: delegation, controls and receipts. For this voice agent, start with stamps: a trusted time on every record, and a receipt kept for 7 years.</p>
${pre(STAMP)}
<p>Spending and tool limits, human approvals and a kill switch come with its <a href="${SITE.cloud}/gateway.html">gateway</a>, for calls that go through it.</p>
<h2 id="limits">Tested, and not tested</h2>
<ul>
<li>${TESTED}</li>
<li>Not tested: phone calls through LiveKit telephony, and tools that run in the background.</li>
<li>The trail shows what this key signed, in this order. It does not show that a transcript matches the audio.</li>
</ul>
__FAQ__
<p class="next"><a href="${POST}">Next: how it works inside, on the blog →</a></p>`,
};
