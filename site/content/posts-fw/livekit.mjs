// Claims follow kit/vernot-py/vernot/livekit.py and kit/vernot-py/tests/test_livekit.py.
import { d, pre, post, PILOT, rows } from "./_shared.mjs";

const PY = `from livekit.agents import Agent, function_tool
from vernot import Vernot, create_identity, public_record
from vernot.livekit import VernotLiveKit

me = create_identity()
vk = VernotLiveKit(Vernot(me, [public_record(me)]), path="call.jsonl")

@vk.tool
async def lookup_balance(context, account: str) -> dict:
    """Look up an account balance."""
    return {"balance": 120}

class Assistant(Agent):
    def __init__(self):
        super().__init__(instructions="You help callers.",
                         tools=[lookup_balance])

# in the entrypoint, when the session ends:
ctx.add_shutdown_callback(vk.close)`;

const ROWS = [
  ["Signed", "Every tool call before the tool runs, and its result or error after"],
  ["Chained", "Each record carries its position and the hash of the one before; the closing record names the count, so cut-off records show"],
  ["Kept out of the record", "Arguments and results are signed as salted digests, not values. The shareable copy has no values and no salts and still verifies"],
  ["Stamped (optional)", "With a Stamper, VERNOT Cloud stamps each record blind: a key id, a digest and the signature"],
  ["Not done", "Nothing is held, approved or blocked. The one hook, <code>before_call</code>, is where the gateway plugs in"],
];

export default {
  slug: "livekit-agents-signed-tool-calls",
  title: "Signed, checkable tool calls for LiveKit Agents voice agents",
  seoTitle: "LiveKit Agents plugin: post-quantum signed receipts for voice agent tool calls",
  description: "VernotLiveKit signs every tool call and result of a LiveKit Agents voice agent into a hash-chained trail, and can stamp it with VERNOT Cloud.",
  summary: "A voice agent books, refunds and looks things up while someone talks to it. This signs each of those tool calls so you can show later what it did.",
  date: d,
  tldr: `<p><code>VernotLiveKit</code> wraps the tools of a LiveKit Agents voice agent. Each call is signed with the agent's post-quantum key (ML-DSA-44) before the tool runs, and its result or error after, into one hash-chained trail per call. Use <code>@vk.tool</code> instead of <code>@function_tool</code>, or <code>vk.wrap_all(tools)</code> on tools you already have. Optionally, VERNOT Cloud stamps the records with a trusted time.</p>
${rows(ROWS)}`,
  faq: [
    ["Does it change how my LiveKit agent behaves?", "No. The tool keeps its name, description and parameters, so the model sees the same schema. The call is signed, the tool runs, the result is signed."],
    ["Can it block a tool call?", "The open package only signs and stamps. It has one hook, before_call, that runs after the call is signed and before the tool; anything it raises stops the tool and the error is signed as the result. Holds, approvals and kill are VERNOT Cloud gateway features."],
    ["Does it store what the caller said?", "No. It records tool calls and results as salted digests. It does not record audio or the transcript."],
    ["Do I need VERNOT Cloud?", "No. Signing and checking work offline with your own key. Cloud adds stamping with a trusted time and a receipt log, and is open in early access."],
    ["Is this an official LiveKit plugin?", "No. It is a package from Cipher & Row that works with LiveKit Agents. It is not part of livekit-agents and LiveKit has not reviewed or endorsed it."],
    ["Does it work with Node?", "Not yet. This is the Python package only."],
  ],
  body: `
<h2>What a voice agent leaves behind</h2>
<p>A LiveKit voice agent can look up an account, move a booking or issue a refund while the caller is still talking. The room recording shows what was said. It does not show which tools ran with which arguments, and a log your own server wrote is something you could have changed.</p>

<h2>One wrapper around the tools</h2>
<p>This is coming in the Python package in 0.6.0 (install <code>vernot[livekit]</code>). It is not on PyPI yet: 0.5.0, the current release, does not have it.</p>
${pre(PY)}
<p>LiveKit runs a function tool with the arguments the model chose and, if the tool asks for it, a <code>RunContext</code>. The wrapper reads the call id from that context, signs the call, runs your function, and signs what came back. If your function raises, the error is signed and then raised as before. Tools you already defined can be wrapped: <code>tools=vk.wrap_all([lookup_balance, book_slot])</code>, including methods on an <code>Agent</code> subclass. Provider tools, which run on the model provider's side, are left alone; they are not signed.</p>
<p>Check the trail later with <code>vernot.trail.verify_trail</code> and the agent's public record. With <code>stamp="required"</code> and a <code>Stamper</code>, a call that could not be stamped does not run and the model is told.</p>

<h2>Stamping what was said (optional)</h2>
<p>By default only tool calls are signed. Add <code>stamp_scope="conversation"</code> and call <code>vk.attach(session)</code> once, and each finished spoken turn and the transcript are stamped as one record bundle when the call closes (<code>vk.record</code>). That is one extra receipt per call. The bundle holds names and SHA-256 hashes, never the words, so the stamp is blind. It shows the text is unchanged since the stamp. It does not show the transcript matches the audio, or that speech-to-text was right.</p>

<h2>What leaves your server</h2>
<p>Voice calls carry personal data, so the trail signs salted digests of arguments and results, not the values. The values stay in your own file beside each record. The shareable copy has none of them and still verifies. A blind stamp sends VERNOT Cloud only a key id, a hash and a signature.</p>

<h2>How we tested it</h2>
<p>The tests use the real <code>livekit-agents</code> 1.9.6 tool types: tools built with <code>function_tool</code>, argument preparation through LiveKit's own <code>prepare_function_arguments</code>, and the JSON schema LiveKit sends the model (it matches the unsigned tool). They check a signed trail verifies and is sealed, that arguments are the model's named arguments, that a tool method on an <code>Agent</code> subclass works, that a raised error is signed, that a raw-schema tool and a sync tool work, that a <code>before_call</code> that raises stops the tool, and that required stamping stops it too.</p>

<h2>Limits</h2>
<ul>
<li>On 21 December 2026 one run in a real LiveKit Cloud room, with a live speech model, passed: the tool call was signed, the conversation was stamped and changed copies were refused. The agent and the caller joined from one test process. A deployed agent worker is not tested yet.</li>
<li>By default only tool calls are signed. Turns and the transcript are stamped with <code>stamp_scope</code>; audio only if you save a recording yourself (for example with LiveKit Egress) and pass it to <code>vk.add_recording(path)</code>. Turns come from the session's <code>conversation_item_added</code> event.</li>
<li>Python only. No latency number: not measured for this package.</li>
<li>A tool that updates progress through <code>RunContext</code> or runs in the background was not tested.</li>
<li>"Post-quantum signature" means ML-DSA-44 (FIPS 204). It is not a certified product.</li>
</ul>
<p>Related: ${post("pydantic-ai-signed-tool-calls-opentelemetry", "signed tool calls for PydanticAI")}.</p>
${PILOT}`,
};
