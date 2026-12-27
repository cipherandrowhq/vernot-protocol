// "Sign what your OpenAI Realtime voice agent does and says": openaiRealtimeSession in kit/vernot-voice (0.7.0).
// Claims follow kit/vernot-voice/src/openai-realtime.ts
// and test/openai-realtime.spec.ts: event names checked against the OpenAI Realtime reference on 21 Dec 2026, tested
// with scripted server events, plus one live WebSocket session (kit/live-tests/openai-realtime.ts, 21 Dec 2026).
// Wording: "tamper-evident". Never certified, notarized or first. Not an OpenAI product or endorsement.
import { SITE } from "./site.mjs";

export const REALTIME_ON = process.env.VERNOT_V070 !== "0" || process.env.OPENAI_REALTIME_PAGE === "1";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const CODE = `import { VoiceHub, openaiRealtimeSession } from "@vernotprotocol/voice";

const hub = new VoiceHub({
  agent: identity,
  tools: { lookup_balance: { run: ({ acct }) => getBalance(acct) } },
  // your own database: the full record, kept private
  onClosed: (id, call) => save(id, { records: call.records, keys: call.keys }),
});
const s = openaiRealtimeSession(hub, "call-123");   // your own id for this session

ws.on("message", async (raw) => {
  for (const out of await s.handle(JSON.parse(String(raw)))) ws.send(JSON.stringify(out));
});
ws.on("close", () => s.end());                      // seals the trail`;

const WORDS = `const hub = new VoiceHub({ agent, tools, stamper, stamp: { scope: "everything" } });
const s = openaiRealtimeSession(hub, "call-123", undefined, { audioMime: "audio/pcm;rate=24000" });
// the same loop as above, plus the audio your app already handles:
s.audio("caller", callerBytes);   // what you send with input_audio_buffer.append, decoded
s.audio("agent", agentBytes);     // what arrives in response.output_audio.delta, decoded`;

const ROWS = [
  ["Signed", "Every function call before your tool runs, and its result or error after. The arguments come from <code>response.function_call_arguments.done</code>"],
  ["Answered for you", "Returns the <code>conversation.item.create</code> with the <code>function_call_output</code>, and one <code>response.create</code> after the last call of a response, so the model speaks the answer"],
  ["Chained", "Each record carries its position and the hash of the one before; the closing record names the count, so cut-off records show"],
  ["Kept out of the record", "Arguments and results are signed as salted digests, not values. The shareable copy has no values and no salts and still verifies"],
  ["Spoken turns (optional)", "With stamp scope <code>conversation</code>, each finished caller turn (input transcription) and agent turn (output transcript) is hashed into one stamped bundle when the session ends. Hashes and names only, never the words"],
  ["Audio (optional)", "With scope <code>everything</code>, the audio you pass to <code>s.audio()</code> is hashed as it goes by and never kept. Caller and agent are two recordings"],
  ["Not done", "Nothing is held, approved or blocked. The one hook, <code>beforeTool</code>, is where you add your own check, such as a call to the gateway"],
];
const table = list => `<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
${list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`;

const FAQ = [
  ["Does it change how my Realtime agent behaves?", "No. Your tool runs as before. The call is signed first, your tool runs, and what it returns is signed and sent back as the function output. If your tool throws, the error is signed and the model is told."],
  ["Does it work over WebRTC and SIP, not only WebSocket?", "It takes parsed server events and returns client events, so it does not care about the transport. For WebRTC, feed it the events from the data channel and send what it returns back on that channel. Only the WebSocket event names were checked against the documentation; it has not been run over WebRTC or SIP."],
  ["Can it block a function call?", "The open kit only signs and stamps. It has one hook, beforeTool, that runs after the call is signed and before your tool; anything it throws stops the tool and the error is signed as the result. Holds, approvals and kill are VERNOT Cloud gateway features."],
  ["Does it record what the caller said?", "Not by default. By default only function calls and results are signed, as salted digests. With stamp scope conversation, each finished turn is hashed into one stamped bundle when the session ends. The bundle holds names and SHA-256 hashes, never the words. Audio is only hashed if you choose scope everything and pass it in."],
  ["Do I need VERNOT Cloud?", "No. Signing and checking work offline with your own key. Cloud adds stamping with a trusted time and a receipt log."],
  ["Is this an official OpenAI integration?", "No. It is a kit from Cipher & Row that works with the OpenAI Realtime API. OpenAI has not reviewed or endorsed it."],
  ["Is there a Python version?", "Not yet. The kit is TypeScript. In Python, the Pipecat plugin covers voice agents built on Pipecat."],
];

export const realtimePage = {
  path: "openai-realtime.html", side: true,
  title: "Sign what your OpenAI Realtime voice agent does and says",
  seoTitle: "OpenAI Realtime voice agents: tamper-evident signed record of function calls and turns | VERNOT",
  description: "A drop-in for the OpenAI Realtime API. Every function call your voice agent makes and what it returns is signed into a hash-chained trail, with optional blind stamps for the spoken turns and audio.",
  schema: ["org", "techarticle", "faq"], crumbs: [["OpenAI Realtime voice agents"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>Sign what your OpenAI Realtime voice agent does and says</h1>
<p class="lede">A Realtime voice agent can look up an account, move a booking or issue a refund while the caller is still talking. The recording shows what was said. It does not show which functions ran with which arguments, and a log your own server wrote is something you could have changed.</p>
<p class="small">TypeScript, <code>openaiRealtimeSession</code> in the voice kit: <code>npm install @vernotprotocol/voice @vernotprotocol/sdk</code>. Tested with scripted server events in the shapes the OpenAI documentation describes. One session on the live Realtime API over WebSocket passed too.</p>
<h2 id="how">One loop</h2>
${pre(CODE)}
<p>For each function call the model makes, the kit signs the name and arguments with the agent's post-quantum key (ML-DSA-44), runs your tool, signs what it returns, and hands you the <code>function_call_output</code> to send. When the response is done it hands you one <code>response.create</code>, so the model carries on. A call that comes twice, for example in <code>response.done</code> after its arguments event, runs once. A response the caller talked over (cancelled) gets no <code>response.create</code>.</p>
${table(ROWS)}
<h2 id="words">The spoken words and audio (optional)</h2>
${pre(WORDS)}
<p>Caller turns come from the input transcription events, so they exist only if you turned input transcription on in the session. Agent turns come from the output transcript. At the end one bundle of names and SHA-256 hashes is stamped; the words stay in your own files. It shows the text is unchanged since the stamp. It does not show the transcript matches the audio, or that speech recognition was right.</p>
<h2 id="check">Check it later</h2>
<p>Check a session with <code>verifyTrail</code> and the agent's public record, offline, with no account. A copy shared without values still verifies the chain, the signatures and the stamps.</p>
<p>Save <code>call.records</code> when a session closes, as above. It holds the arguments and results in full, so keep it private. You need it to prove a detail later, such as an amount.</p>
<h2 id="limits">What it proves, and what it does not</h2>
<ul>
<li>It is a tamper-evident record of the function calls and results, in this order, signed by this key.</li>
<li>It holds, approves and blocks nothing by itself.</li>
<li>The agent's key can sign a false trail. The stamp shows when a record existed, not that the agent was honest.</li>
<li>Not run on the live Realtime API over WebRTC or SIP. One live session over WebSocket passed. Event names are from the OpenAI documentation as read on 21 December 2026 and may change.</li>
<li>Calls that OpenAI runs for you (remote MCP tools in the session) never reach your code, so they are not signed here.</li>
<li>No latency number: not measured for this kit.</li>
</ul>
__FAQ__
<p class="next"><a href="/integrations.html">Next: all integrations →</a></p>`,
};

export const REALTIME_POSTS = REALTIME_ON ? [
{
  slug: "openai-realtime-signed-function-calls-voice-agents",
  title: "Signed, checkable function calls for OpenAI Realtime voice agents",
  seoTitle: "OpenAI Realtime: tamper-evident signed receipts for voice agent function calls",
  description: "openaiRealtimeSession signs every function call and result of an OpenAI Realtime voice agent into a hash-chained trail, and can stamp the spoken turns and audio with VERNOT Cloud.",
  summary: "A voice agent books, refunds and looks things up while someone talks to it. This signs each of those function calls so you can show later what it did.",
  date: SITE.postDate,
  tldr: `<p><code>openaiRealtimeSession</code> sits on the event loop of an OpenAI Realtime session. Each function call is signed with the agent's post-quantum key (ML-DSA-44) before your tool runs, and its result or error after, into one hash-chained trail per session. Optionally, VERNOT Cloud stamps the records with a trusted time, and each finished spoken turn is hashed into one stamped bundle.</p>
${table(ROWS)}`,
  faq: FAQ.slice(0, 5),
  body: `
<h2>What a voice agent leaves behind</h2>
<p>A Realtime agent can look up an account, move a booking or issue a refund mid-call. The audio shows what was said. It does not show which functions ran, with which arguments, or what they returned, and a log on your own server is one you could have edited.</p>

<h2>One loop</h2>
<p>This is in the voice kit: <code>npm install @vernotprotocol/voice @vernotprotocol/sdk</code>.</p>
${pre(CODE)}
<p>Realtime sends the arguments of a function call in <code>response.function_call_arguments.done</code>. The kit signs the call, runs your tool, signs the result, and returns the <code>conversation.item.create</code> that carries it back as a <code>function_call_output</code>, then one <code>response.create</code> when the response is done. A call that shows up twice runs once. If your tool throws, the error is signed and the model is told.</p>

<h2>Stamping what was said (optional)</h2>
<p>Set the stamp scope to <code>conversation</code> and each finished caller turn and agent turn is hashed into one record bundle when the session ends. With <code>everything</code>, audio you pass in is hashed too, as it goes by, and never kept. The bundle holds names and SHA-256 hashes, never the words. It shows the text and bytes are unchanged since the stamp. It does not show the transcript matches the audio.</p>

<h2>How we tested it</h2>
<p>With scripted server events in the shapes the OpenAI Realtime reference documents: one call, several calls in one response, a call repeated in <code>response.done</code>, a cancelled response, an unknown tool, and a call that arrives after the session ended. The trail verifies and is sealed, and a stamped bundle verifies and fails when a word or an audio byte is changed.</p>

<h2>Limits</h2>
<ul>
<li>Not run on the live Realtime API over WebRTC or SIP. One live session over WebSocket passed. Event names are from the documentation as read on 21 December 2026.</li>
<li>Signs and stamps only. Nothing is held, approved or blocked by the open kit.</li>
<li>Tools OpenAI runs for you, such as remote MCP tools, never reach your code and are not signed. TypeScript only. No latency number: not measured.</li>
<li>"Post-quantum signature" means ML-DSA-44 (FIPS 204). It is not a certified product, and this is not an official OpenAI integration.</li>
</ul>
<p class="next"><a href="/openai-realtime.html">Next: the guide →</a></p>`,
},
] : [];
