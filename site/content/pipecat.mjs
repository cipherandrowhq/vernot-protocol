// "Sign what your Pipecat voice agent does and says": vernot.pipecat in kit/vernot-py (draft PR 823, 0.6.0). Built only
// with PIPECAT_PAGE=1 until the package is published. Claims follow kit/vernot-py/vernot/pipecat.py and its tests
// (tests/test_pipecat.py, tests/test_pipecat_pipeline.py). Tested on pipecat-ai 1.19 in a real PipelineTask with a
// scripted model and a stand-in TTS; not run on a live call or with a live speech provider.
// Wording: "tamper-evident". Never certified, notarized or first. Not an official Pipecat or Daily plugin.
import { SITE } from "./site.mjs";

export const PIPECAT_ON = process.env.PIPECAT_PAGE === "1";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const CODE = `from vernot import Vernot, create_identity, public_record
from vernot.pipecat import VernotPipecat

me = create_identity()
vp = VernotPipecat(Vernot(me, [public_record(me)]), path="call.jsonl")

# was: llm.register_function("lookup_balance", lookup_balance)
vp.register(llm, {"lookup_balance": lookup_balance})

task = PipelineTask(pipeline)          # your pipeline, unchanged
# when the call ends:
vp.close()`;

const WORDS = `vp = VernotPipecat(v, stamper=stamper, stamp_scope="conversation")
vp.register(llm, {"lookup_balance": lookup_balance})

task = PipelineTask(pipeline, observers=[vp.observer()])   # records finished caller and agent turns
# ... when the call ends, vp.close() stamps one blind bundle: vp.record`;

const ROWS = [
  ["Signed", "Every function call before your handler runs, and its result or error after"],
  ["Chained", "Each record carries its position and the hash of the one before; the closing record names the count, so cut-off records show"],
  ["Kept out of the record", "Arguments and results are signed as salted digests, not values. The shareable copy has no values and no salts and still verifies"],
  ["Stamped (optional)", "With a stamper, VERNOT Cloud stamps each record blind: a key id, a digest and a signature"],
  ["Spoken turns (optional)", "With <code>stamp_scope=\"conversation\"</code>, each finished caller and agent turn is hashed into one stamped bundle when the call closes. Hashes and names only, never the words"],
  ["Not done", "Nothing is held, approved or blocked. The one hook, <code>before_call</code>, is where the paid gateway plugs in. Audio is not signed"],
];
const table = list => `<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
${list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`;

const FAQ = [
  ["Does it change how my Pipecat agent behaves?", "No. Your handler runs as before with the same parameters. The call is signed first, your handler runs, and what it returns through result_callback is signed on its way to the model. If your handler raises, the error is signed and the model is told, as Pipecat would tell it."],
  ["Can it block a function call?", "The open package only signs and stamps. It has one hook, before_call, that runs after the call is signed and before your handler; anything it raises stops the handler and the error is signed as the result. With stamp=\"required\", a call that could not be stamped does not run. Holds, approvals and kill are VERNOT Cloud gateway features."],
  ["Does it record what the caller said?", "Not by default. By default only function calls and results are signed, as salted digests. If you set stamp_scope=\"conversation\" and add vp.observer() to the PipelineTask, each finished turn is hashed into one stamped bundle when the call closes. The bundle holds names and SHA-256 hashes, never the words. Audio is not recorded or signed."],
  ["Do I need VERNOT Cloud?", "No. Signing and checking work offline with your own key. Cloud adds stamping with a trusted time and a receipt log, and is in early access (opening in " + SITE.cloudOpens + ")."],
  ["Is this an official Pipecat plugin?", "No. It is a package from Cipher & Row that works with Pipecat. It is not part of pipecat-ai, and Pipecat and Daily have not reviewed or endorsed it."],
  ["Which Pipecat versions?", "Tested on pipecat-ai 1.19. The extra asks for pipecat-ai 1.0 or later; earlier versions are untested."],
  ["Does it work with Node?", "Not for Pipecat, which is a Python framework. The package is Python only."],
];

export const pipecatPage = {
  path: "pipecat.html", side: true,
  title: "Sign what your Pipecat voice agent does and says",
  seoTitle: "Pipecat plugin: tamper-evident signed record of voice agent function calls | VERNOT",
  description: "A one-line drop-in for Pipecat. Every function call your voice agent makes and what it returns is signed into a hash-chained trail, with optional blind stamps for the spoken turns.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Pipecat voice agents"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>Sign what your Pipecat voice agent does and says</h1>
<p class="lede">A Pipecat voice agent can look up an account, move a booking or issue a refund while the caller is still talking. The recording shows what was said. It does not show which functions ran with which arguments, and a log your own server wrote is something you could have changed.</p>
<p class="small">Python package, <code>vernot.pipecat</code> (install <code>vernot[pipecat]</code>), in 0.6.0. It is not on PyPI yet: 0.5.0, the current release, does not have it. Tested in a running Pipecat pipeline with a scripted model and a stand-in speech service. Not yet run on a live call.</p>
<h2 id="how">One line per tool</h2>
${pre(CODE)}
<p><code>vp.register(llm, {...})</code> takes the place of <code>llm.register_function</code>. For each call, the wrapper signs the function name and arguments with the agent's post-quantum key (ML-DSA-44), runs your handler, and signs what your handler gives to <code>params.result_callback</code> before it reaches the model. Already holding a handler? <code>vp.wrap(name, handler)</code> returns one with the signature Pipecat expects.</p>
${table(ROWS)}
<h2 id="words">The spoken words (optional)</h2>
${pre(WORDS)}
<p>The observer watches the frames, changes none, and sits nowhere in the pipeline. Caller turns come from final transcriptions. Agent turns come from the text the speech service spoke, so a turn cut off by an interruption keeps the words spoken so far. At close, one bundle of names and SHA-256 hashes is stamped; the words stay in your own files. It shows the text is unchanged since the stamp. It does not show the transcript matches the audio, or that speech-to-text was right.</p>
<h2 id="check">Check it later</h2>
<p>Check a call with <code>vernot.trail.verify_trail</code> and the agent's public record, offline, with no account. A copy shared without values still verifies the chain, the signatures and the stamps.</p>
<h2 id="tested">How it was tested</h2>
<p>The tests run on pipecat-ai 1.19: registration through the real <code>LLMService.register_function</code>, real <code>FunctionCallParams</code>, and a running <code>PipelineTask</code> with a real <code>LLMContext</code> and its aggregators, where a scripted model asks for one function, Pipecat runs it, and the answer is spoken. They check the trail verifies and is sealed, that an error is signed and reaches the model, that <code>before_call</code> stops the handler, that required stamping fails closed, that progress updates are not signed as the result, and that a stamped spoken-turn bundle verifies and fails when a turn is edited.</p>
<h2 id="limits">What it proves, and what it does not</h2>
<ul>
<li>It is a tamper-evident record of the function calls and results, in this order, signed by this key.</li>
<li>It holds, approves and blocks nothing by itself.</li>
<li>It does not sign audio, and does not show what the model was thinking.</li>
<li>The agent's key can sign a false trail. The stamp shows when a record existed, not that the agent was honest.</li>
<li>Not run on a live call or with a live speech or model provider. No latency number: not measured for this package.</li>
<li>Python only. Function calls that run on the client side are not wrapped.</li>
</ul>
__FAQ__
<p class="next"><a href="/integrations.html">Next: all integrations →</a></p>`,
};

export const PIPECAT_POSTS = PIPECAT_ON ? [
{
  slug: "pipecat-signed-function-calls-voice-agents",
  title: "Signed, checkable function calls for Pipecat voice agents",
  seoTitle: "Pipecat plugin: tamper-evident signed receipts for voice agent function calls",
  description: "VernotPipecat signs every function call and result of a Pipecat voice agent into a hash-chained trail, and can stamp the spoken turns with VERNOT Cloud.",
  summary: "A voice agent books, refunds and looks things up while someone talks to it. This signs each of those function calls so you can show later what it did.",
  date: SITE.postDate,
  tldr: `<p><code>VernotPipecat</code> replaces <code>llm.register_function</code> in a Pipecat voice agent. Each call is signed with the agent's post-quantum key (ML-DSA-44) before your handler runs, and its result or error after, into one hash-chained trail per call. Optionally, VERNOT Cloud stamps the records with a trusted time, and each finished spoken turn is hashed into one stamped bundle.</p>
${table(ROWS)}`,
  faq: FAQ.slice(0, 5),
  body: `
<h2>What a voice agent leaves behind</h2>
<p>A Pipecat agent can look up an account, move a booking or issue a refund mid-call. The audio shows what was said. It does not show which functions ran, with which arguments, or what they returned, and a log on your own server is one you could have edited.</p>

<h2>One line per tool</h2>
<p>This is coming in the Python package in 0.6.0 (install <code>vernot[pipecat]</code>). It is not on PyPI yet: 0.5.0, the current release, does not have it.</p>
${pre(CODE)}
<p>Pipecat hands each handler its arguments and a <code>result_callback</code>. The wrapper signs the call, runs your handler with a callback that signs what comes back, then passes the result on unchanged. Progress updates sent with <code>is_final=False</code> are not signed as the result. If your handler raises, the error is signed and the model is told.</p>

<h2>Stamping what was said (optional)</h2>
<p>Set <code>stamp_scope="conversation"</code> and pass <code>observers=[vp.observer()]</code> to the <code>PipelineTask</code>. Each finished caller turn and agent turn is hashed into one record bundle when the call closes. The bundle holds names and SHA-256 hashes, never the words. It shows the text is unchanged since the stamp. It does not show the transcript matches the audio.</p>

<h2>How we tested it</h2>
<p>On pipecat-ai 1.19, in a running pipeline: a scripted model asks for one function, Pipecat runs it through the real function-call machinery, and a stand-in speech service speaks the answer. The trail verifies and is sealed, and the stamped spoken-turn bundle verifies and fails when a turn is edited.</p>

<h2>Limits</h2>
<ul>
<li>Not run on a live call or with a live speech or model provider.</li>
<li>Signs and stamps only. Nothing is held, approved or blocked by the open package.</li>
<li>Audio is not signed. Python only. No latency number: not measured.</li>
<li>"Post-quantum signature" means ML-DSA-44 (FIPS 204). It is not a certified product, and this is not an official Pipecat plugin.</li>
</ul>
<p class="next"><a href="/pipecat.html">Next: the guide →</a></p>`,
},
] : [];
