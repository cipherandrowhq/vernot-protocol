// Page: VERNOT for Grok on the xAI API (src/vernot/wrap/xai.ts, kit/vernot-py/vernot/xai.py, create-vernot-app --grok). Ships with SDK 0.7.0 (SITE.v070Grok).
// Facts follow src/vernot/__tests__/xai.node-test.ts and kit/vernot-py/tests/test_xai.py: the real openai clients over a mocked transport. Live run: kit/live-tests/grok.ts, 21 Dec 2026.
export const grokPage = {
  path: "grok.html", side: true,
  title: "VERNOT for Grok: signed model calls and tool calls on the xAI API",
  seoTitle: "Grok and xAI API: tamper-evident signed receipts for model calls and tool calls | VERNOT",
  description: "A small wrapper for the xAI API (the OpenAI compatible endpoint Grok runs on) that signs every model call and every tool call into a hash-chained trail anyone can check offline. TypeScript and Python, chat completions and Responses, plus Grok Voice events.",
  schema: ["org", "techarticle"], crumbs: [["Grok (xAI API)"]],
  body: `
<h1>VERNOT for Grok on the xAI API</h1>
<p class="lede">If your agent calls Grok through xAI's API, two small changes make a signed, tamper-evident record of what it asked, what Grok answered and which tools your code ran for it. Anyone with the agent's public key can check the record offline.</p>

<h2>Try it in one command</h2>
<pre><code>npx create-vernot-app my-grok-agent --grok            # TypeScript
npx create-vernot-app my-grok-agent --grok --python   # Python
</code></pre>
<p>It runs with no key, using a built-in stand-in for xAI. Set <code>XAI_API_KEY</code> to use the real API. It signs the calls, checks the record offline, then changes one value in a copy and shows the check refuse it.</p>

<h2>The change to your code</h2>
<pre><code>import OpenAI from "openai";
import { Trail, withVernotGrok, runGrokToolCalls, XAI_BASE_URL } from "@vernotprotocol/sdk";

const trail = new Trail(v, { redactable: true });
const grok = withVernotGrok(new OpenAI({ baseURL: XAI_BASE_URL, apiKey: process.env.XAI_API_KEY }), trail);

const res = await grok.chat.completions.create({ model, messages, tools });   // signed: request, reply
messages.push(res.choices[0].message, ...await runGrokToolCalls(trail, res, { lookup }));  // signed: each tool call and result</code></pre>
<pre><code>from vernot.xai import XAI_BASE_URL, run_grok_tool_calls, with_vernot_grok

grok = with_vernot_grok(OpenAI(base_url=XAI_BASE_URL, api_key=...), trail)
res = grok.chat.completions.create(model=model, messages=messages, tools=tools)
messages += [res.choices[0].message, *run_grok_tool_calls(trail, res, {"lookup": lookup})]</code></pre>

<div class="scroll"><table>
<thead><tr><th scope="col">What</th><th scope="col">How it is recorded</th></tr></thead>
<tbody>
<tr><td>Each model call</td><td>The request (model, messages, tool names) is signed before it is sent; the reply, including the tool calls Grok asks for, after. Streamed replies are signed when the stream ends.</td></tr>
<tr><td>Each tool call your code runs for Grok</td><td>The call is signed before your function runs, with the call id Grok gave it; the result or error after. Unknown tools and unparseable arguments are signed as errors.</td></tr>
<tr><td>Chat completions and Responses</td><td>Both endpoints are wrapped; the messages sent back are in the shape you called.</td></tr>
<tr><td>Grok Voice (realtime WebSocket)</td><td><code>VernotGrokVoice</code> takes each server event and signs the function calls Grok Voice makes. Tool calls only: no audio, no transcript.</td></tr>
<tr><td>Stamping (optional)</td><td>With a VERNOT Cloud key each record is stamped blind. With <code>stamp: "required"</code>, a request is not sent, and a tool does not run, unless its record was stamped.</td></tr>
</tbody></table></div>

<p>It signs and stamps. It holds, approves or blocks nothing; <code>beforeCall</code> is the one hook, and what it throws stops the tool. Already using the OpenAI Agents SDK with Grok? The <a href="/blog/grok-xai-agents-signed-tool-calls.html">Agents SDK wrappers</a> already cover that.</p>

<h2>Tested, and not tested</h2>
<ul>
<li><strong>Tested:</strong> the real <code>openai</code> client (TypeScript and Python, sync and async) over a mocked HTTP transport: a full tool loop on chat completions, the Responses API, streaming with tool calls arriving in pieces, a failed request, required stamping, tampering, and Grok Voice events in the shape xAI documents. Each trail verifies and a changed value is refused.</li>
<li><strong>Live:</strong> one run on xAI's API passed: chat completions, the Responses API, a streamed reply and one Grok Voice turn, from TypeScript. Not tested on the live API: the Python wrapper. If xAI's responses differ from the documented OpenAI compatible format in a case we did not cover, the wrapper may need a fix. Model names change, so the starter reads <code>XAI_MODEL</code>.</li>
<li><strong>Not covered:</strong> tools xAI runs on its side (web search, X search); Grok's own text beyond what is in the signed reply.</li>
</ul>
<p>This is a VERNOT package. It is not an xAI product, and xAI has not reviewed or endorsed it. See <a href="/integrations.html">all integrations</a>.</p>
<p class="small">By John Nowlan, Cipher &amp; Row. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet. "Post-quantum signature" means ML-DSA-44 (FIPS 204).</p>
`,
};
