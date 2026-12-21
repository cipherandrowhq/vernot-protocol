// Post on VERNOT for Grok on the xAI API. Facts follow src/vernot/wrap/xai.ts, kit/vernot-py/vernot/xai.py and their tests (real openai clients,
// mocked transport; xAI's live API and Grok Voice not run). Ships with SDK 0.7.0 (SITE.v070Grok).
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const GROK_POSTS = SITE.v070Grok ? [
{
  slug: "grok-xai-api-signed-model-and-tool-calls",
  title: "Signed receipts for Grok on the xAI API: model calls, tool calls and Grok Voice",
  seoTitle: "Grok / xAI API agents: tamper-evident signed receipts for model and tool calls | VERNOT",
  description: "Wrap the OpenAI compatible client you point at xAI and every Grok request, reply and tool call is signed into a hash-chained trail you can check offline. TypeScript and Python; npx create-vernot-app --grok.",
  summary: "A two-line change for agents that call Grok directly on the xAI API, with no agent framework, and what it signs, tests and limits.",
  date: d,
  tldr: `<p>xAI serves Grok through an OpenAI compatible API, so most developers call it with the <code>openai</code> client pointed at <code>https://api.x.ai/v1</code>. <code>withVernotGrok</code> (TypeScript) and <code>with_vernot_grok</code> (Python) wrap that client so each request and reply is signed with the agent's ML-DSA-44 key into a hash-chained trail, and <code>runGrokToolCalls</code> signs each tool call before your function runs and its result after. Chat completions and the Responses API are both covered, and streamed replies are signed when the stream ends. <code>VernotGrokVoice</code> does the same for the function calls in a Grok Voice session. Anyone with the public key can check the trail offline, and a changed value is refused. <code>npx create-vernot-app my-agent --grok</code> makes a working starter that runs with no key. We tested with the real <code>openai</code> clients over a mocked transport; xAI's live API and the live Voice WebSocket have not been run.</p>`,
  faq: [
    ["Is this an xAI or Grok product?", "No. It is a package from Cipher & Row. xAI has not reviewed or endorsed it."],
    ["Does VERNOT call xAI or see my prompts?", "No. Your code calls xAI. VERNOT signs what passes through your own process. If you add a VERNOT Cloud key, each record is stamped blind: a key id, a digest and a signature, never the messages."],
    ["Can it block a Grok tool call?", "The open package signs and stamps. Its one hook, beforeCall, runs after the call is signed and before your function, and what it throws stops the function. Holds, approvals and kill are VERNOT Cloud gateway features."],
    ["Does it sign Grok Voice audio or what was said?", "No. It signs the function calls Grok Voice makes and their results. Audio and transcripts are not recorded."],
    ["I already use the OpenAI Agents SDK with Grok.", "The Agents SDK wrappers cover that already. This is for code that calls the xAI API directly."],
    ["Does it work with Responses and streaming?", "Yes for both, in tests with the real client over a mocked transport. Tools that xAI runs on its own servers (web search, X search) are not signed."],
  ],
  body: `
<h2>The gap</h2>
<p>A Grok agent's log usually lives with whoever runs it. If a tool call is disputed (what was Grok asked, which tool did it request, with what arguments, and what did your code send back?), the answer is a file the same party could edit. A signed, hash-chained trail changes that: it shows an edited, dropped or reordered record, and an optional VERNOT Cloud stamp adds when each record existed.</p>

<h2>Two lines</h2>
<pre><code>const grok = withVernotGrok(new OpenAI({ baseURL: XAI_BASE_URL, apiKey: process.env.XAI_API_KEY }), trail);
...
messages.push(res.choices[0].message, ...await runGrokToolCalls(trail, res, { lookup }));</code></pre>
<p>The wrapped client signs every model call: the request before it is sent (model, messages, tool names) and the reply after, including the tool calls Grok asks for. <code>runGrokToolCalls</code> signs each of those tool calls before your function runs, with the call id Grok gave (<code>vernot.grok_call_id</code>), then its result or error, and returns the messages to send back in the shape you called (<code>role: "tool"</code> for chat completions, <code>function_call_output</code> for Responses). Calls are signed in order before any function runs. A function that throws, an unknown tool and arguments that are not JSON are each signed as an error and sent back to Grok as text. With redactable on, messages and arguments are signed as salted digests and the values stay in your own file, so a shared copy has no values and still verifies.</p>
<p>The Python names are <code>with_vernot_grok</code>, <code>run_grok_tool_calls</code> and, for async handlers, <code>arun_grok_tool_calls</code>.</p>

<h2>Grok Voice</h2>
<pre><code>ws.on("message", async (raw) => { for (const e of await voice.handle(JSON.parse(String(raw)))) ws.send(JSON.stringify(e)); });</code></pre>
<p>You own the WebSocket. <code>VernotGrokVoice</code> takes each server event; a <code>response.function_call_arguments.done</code> event is signed, run through your handler, signed again with the result, and answered with a <code>conversation.item.create</code> holding the <code>function_call_output</code>. The next <code>response.done</code> is answered with one <code>response.create</code>, so parallel calls get all their outputs first, as xAI's docs describe. It signs tool calls only.</p>

<h2>Try it</h2>
<pre><code>npx create-vernot-app my-grok-agent --grok</code></pre>
<p>The starter runs with no key, using a built-in stand-in for xAI, signs the model calls and the tool call, checks the trail offline, and shows a changed value refused. Set <code>XAI_API_KEY</code> for the real API. <code>--python</code> gives the Python version.</p>

<h2>How we tested it</h2>
<p>The tests use the real <code>openai</code> client, TypeScript and Python (sync and async), over a mocked HTTP transport, so nothing left the machine. They check the requests went to <code>https://api.x.ai/v1/chat/completions</code> or <code>/responses</code> with the bearer key, a full tool loop, streaming where the tool call arrives in pieces, a failed request, stamp "required" stopping a request, tampering with one value, and Grok Voice events in the shape xAI documents. Every trail verifies and is sealed.</p>

<h2>Limits</h2>
<ul>
<li>Not run against xAI's live API or the live Grok Voice WebSocket. If a live response differs from the documented format in a case we did not cover, the wrapper may need a fix. Model names change; the starter reads <code>XAI_MODEL</code>.</li>
<li>Only model calls through the wrapped client and tools your code runs are signed. Tools xAI runs on its side are not.</li>
<li>Streams are signed when they end. A stream that is dropped halfway is signed as an error with what had arrived.</li>
<li>It signs and stamps; it does not block. It shows what your process sent and received, not that Grok's answer was right.</li>
<li>xAI has not reviewed or endorsed this. "Post-quantum signature" means ML-DSA-44 (FIPS 204); this is not a certified product.</li>
</ul>
<p>Related: ${"<a href=\"/blog/grok-xai-agents-signed-tool-calls.html\">Grok through the OpenAI Agents SDK</a>"}, and <a href="/grok.html">the Grok page</a>.</p>`,
},
] : [];
