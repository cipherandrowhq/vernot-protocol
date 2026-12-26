// Posts for the 0.4.0 integrations (frameworks, coding agents, voice agents). Facts follow kit/vernot-py and kit/vernot-voice.
// Open wrappers only sign and stamp: no holds, approvals or kill here (those are Phase 2, paid gateway). Nothing was run against a live
// voice platform; the framework hooks were tested with SDK-shaped events. The Python hooks shipped in 0.4.0; the voice and chat kits are packages of their own.
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const REPO = SITE.repo || "/sdks.html";

export const INTEGRATION_POSTS = [
{
  slug: "signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor",
  title: "Signed trails for the Claude Agent SDK, PydanticAI, LiteLLM, Claude Code and Cursor",
  seoTitle: "Sign Claude Agent SDK, PydanticAI, LiteLLM, Claude Code and Cursor tool calls | VERNOT",
  description: "Hooks that sign every tool call and result with ML-DSA-44 into a hash-chained trail: Claude Agent SDK, PydanticAI, LiteLLM, Claude Code and Cursor.",
  summary: "Five new ways to get a signed, checkable record of what an agent did, with no change to how the agent runs.",
  date: d,
  tldr: `<p>From VERNOT 0.4.0, the Python package has hooks for the Claude Agent SDK, PydanticAI and LiteLLM, and a small local daemon that records Claude Code and Cursor sessions. Each tool call and result is signed with ML-DSA-44 and chained into a trail that anyone can check offline. The hooks sign and stamp. They never block, hold or approve a call. A trail can also be resumed by another process, which is how the coding-agent hooks keep one chain. Signing a call and its result takes about 1.5 ms in Python on 4 cores.</p>`,
  faq: [
    ["Do these hooks change what my agent does?", "No. They record each tool call and result and let the call go ahead. If signing fails the tool still runs; with stamping set to required, a call that could not be stamped is refused before the tool runs."],
    ["How does it work for Claude Code and Cursor?", "Both run hooks as short-lived separate processes, and a trail is a chain one process must keep writing. So one local daemon on 127.0.0.1 holds a trail for each session and the hooks only send it events. Run it with vernot hooks serve."],
    ["How much time does signing add?", "Measured on 4 cores with no network and stamping off: about 1.2 to 1.8 ms for a Python call plus its result, about 10 ms for the TypeScript SDK, and 2.7 ms for a hook round trip to the daemon. A required stamp adds a network round trip, which we have not measured yet."],
    ["Are these released?", "Yes. They are in VERNOT 0.4.0 on PyPI."],
  ],
  body: `
<h2>What you get</h2>
<p>Each of these produces the same thing: a trail of ML-DSA-44 signed records, one for every tool call and one for every result, each pointing at the one before it. A person who gets the trail and the agent's public record can check it offline: who signed each step, in what order, and whether anything was cut from the end (once it is sealed). A trail proves what the agent said and did. It does not prove a tool's answer was true.</p>
<div class="scroll"><table><thead><tr><th scope="col">Where your agent runs</th><th scope="col">How it plugs in</th></tr></thead><tbody>
<tr><td>Claude Agent SDK</td><td><code>ClaudeAgentOptions(hooks=VernotClaudeHooks(v, path="trail.jsonl").hooks())</code></td></tr>
<tr><td>PydanticAI</td><td><code>VernotCapability</code>, a capability that wraps tool execution</td></tr>
<tr><td>LiteLLM</td><td><code>VernotLogger</code>, a callback that signs each model call and its result</td></tr>
<tr><td>Claude Code</td><td>HTTP hooks in <code>.claude/settings.json</code> that point at the local daemon</td></tr>
<tr><td>Cursor</td><td>Command hooks on <code>afterShellExecution</code>, <code>afterFileEdit</code> and <code>stop</code> in <code>.cursor/hooks.json</code> that talk to the same daemon</td></tr>
</tbody></table></div>

<h2>Coding agents: one daemon, one chain per session</h2>
<p>Claude Code and Cursor start a new process for every hook. A trail is a chain, so one process has to keep writing it. Start the daemon once:</p>
<pre><code>vernot hooks serve --dir ~/.vernot/trails</code></pre>
<p>It listens on 127.0.0.1 only, keeps a trail for each session and writes <code>&lt;session&gt;.jsonl</code>. Claude Code sends events with HTTP hooks, so no script is needed. Cursor runs <code>vernot hooks cursor</code> after a shell command, after a file edit and at stop, and it passes the event to the daemon. You can set a token with <code>VERNOT_HOOKS_TOKEN</code>. Check a session later with <code>verify_trail</code> and the daemon's public key.</p>
<p>The daemon never blocks or approves anything. Claude Code gets an empty reply and Cursor gets <code>{}</code>, so your own permission settings decide. If you register it on <code>beforeShellExecution</code> anyway, <code>vernot hooks cursor</code> exits 1 and Cursor goes on. Tool names, commands and edits are signed into the trail; with <code>--redactable</code>, the trail signs salted digests, and a copy without the values still verifies.</p>

<h2>Trails can be resumed</h2>
<p>To make the daemon possible, the Python and TypeScript SDKs gained <code>Trail.resume</code>. It reads an existing trail, checks it, and carries on the chain from the last record, with the same sequence numbers. It refuses a trail that fails to verify or is already sealed. A trail started in TypeScript can be continued in Python and the other way round. The signed format did not change.</p>

<h2>What these do not do</h2>
<ul>
<li>They sign and stamp. Holds, approvals, a kill switch and undo are agent controls, which run in your own gateway.</li>
<li>The framework hooks were tested with events shaped like each SDK's own, not by a live model run. The Cursor hooks were tested the same way, not inside Cursor itself.</li>
<li>A hook that fails does not stop your agent. If you need a call refused unless it was stamped, set stamping to required.</li>
</ul>
<p>Source: <a href="${REPO}">the open repository</a>, <code>kit/vernot-py</code>. All integrations in one place: <a href="/integrations.html">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
{
  slug: "signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs",
  title: "A signed record of every voice agent call: Vapi, Retell, Deepgram and ElevenLabs",
  seoTitle: "Signed records for voice agents: Vapi, Retell, Deepgram, ElevenLabs | VERNOT",
  description: "Wrap your voice agent's tools and get one signed, hash-chained trail per phone call. Works with Vapi, Retell, Deepgram Voice Agent and ElevenLabs Agents.",
  summary: "One trail per call, signed with ML-DSA-44, that you can hand to a customer or a court without handing over the call.",
  date: d,
  tldr: `<p>A voice agent books a table, moves money or changes a record, and later someone asks what it actually did. The new <code>@vernotprotocol/voice</code> kit gives each call its own trail: every tool call and result signed with ML-DSA-44 and chained. It has handlers for Vapi, Retell, Deepgram Voice Agent and ElevenLabs Agents. What leaves your server is salted digests of arguments and results, not the values. The kit signs and stamps, and has one hook, <code>beforeTool</code>, where your own code can refuse a call. In December 2026 one live test session passed on each of the four platforms; they were not customer calls.</p>`,
  faq: [
    ["Which voice platforms does it support?", "Vapi, Retell, Deepgram Voice Agent and ElevenLabs Agents. Each has a small handler that reads the platform's own tool-call message, runs your tool and returns the reply in the shape the platform expects."],
    ["Does it store the phone number or what was said?", "No. Signed messages hold salted digests of arguments and results. The caller label is an HMAC keyed with a secret you hold, and the number is never signed or stored. A shareable copy has no values and no salts and still verifies."],
    ["Has it been tested on real calls?", "In December 2026 one live test session passed on each of the four platforms; they were not customer calls. It is tested against each platform's documented message shapes. The ElevenLabs docs do not say what id a webhook tool sends, so you add one yourself."],
    ["Can it block or approve a call?", "Not in the open kit. It has one hook, beforeTool, which runs after the call is signed and before the tool. If your code throws there, the tool does not run and the error is signed as the result. Holds and approvals are part of the gateway with agent controls."],
  ],
  body: `
<h2>One trail for each call</h2>
<p>You create one <code>VoiceHub</code> with the agent's key and your tools. For each phone call it opens a trail, signs every tool call and result into it, and closes it with a sealing record when the call ends. The shareable copy leaves out the values and still verifies, so you can show a customer the shape of what happened without handing over what was said.</p>
<pre><code>const hub = new VoiceHub({
  agent: await createIdentity(),
  tools: { lookup_balance: { run: ({ acct }) =&gt; ({ balance: 120 }) } },
  publicUrl: "https://voice.example.com",
});
const vapi = vapiHandler(hub, { verify: (h) =&gt; h["x-vapi-secret"] === process.env.VAPI_SECRET });</code></pre>

<h2>How each platform plugs in</h2>
<div class="scroll"><table><thead><tr><th scope="col">Platform</th><th scope="col">Hook</th><th scope="col">Call ends on</th></tr></thead><tbody>
<tr><td>Vapi</td><td><code>vapiHandler(hub, { verify })</code> on your server URL</td><td><code>end-of-call-report</code></td></tr>
<tr><td>Retell</td><td><code>retellFunction(hub, { verify })</code> as the custom function, <code>retellWebhook(hub, { verify })</code> as the agent webhook</td><td><code>call_ended</code></td></tr>
<tr><td>Deepgram Voice Agent</td><td><code>deepgramSession(hub, id).handle(msg)</code> for each socket message</td><td><code>session.end()</code></td></tr>
<tr><td>ElevenLabs Agents</td><td><code>elevenLabsClientTools(hub, id)</code> or a webhook tool</td><td>your call to <code>hub.end(id)</code></td></tr>
</tbody></table></div>

<h2>Cost in time</h2>
<p>We measured <code>VoiceHub.invoke</code> at about 10 ms median and 20 ms at the 95th percentile for one tool call plus its result, on 4 cores with no network and stamping off. The TypeScript SDK signs in pure JavaScript, which is the main part of that. A required stamp adds a round trip to VERNOT Cloud that we have not measured.</p>

<h2>Honest limits</h2>
<ul>
<li>In December 2026 one live test session passed on each of the four platforms; they were not customer calls. Each handler follows that platform's documentation as read on 14 December 2026.</li>
<li>Retell and Vapi sign or authenticate their requests in ways you configure, so a <code>verify</code> function is required: building a handler without one throws, and a request that fails it gets 401. Retell signs the raw body.</li>
<li>ElevenLabs warns that client tools can be seen and changed by the user. For them the trail is a record, not a control.</li>
<li>A trail shows what your server was asked and what it answered. It does not show what the caller said, and it does not prove a tool's answer was true.</li>
<li>The package is on npm as <code>@vernotprotocol/voice</code>, version 0.2.0. Treat it as new.</li>
</ul>
<p>All integrations in one place: <a href="/integrations.html">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
{
  slug: "signed-chat-agent-conversations-customer-support",
  title: "A signed record of every support chat: what the agent was given, and what it said",
  seoTitle: "Sign chatbot and support agent conversations: inputs, answers, redactable | VERNOT",
  description: "Sign each turn of a chat or support agent with ML-DSA-44: the customer's message, retrieved documents, tool results and the answer, in one redactable trail. Vercel AI SDK and help desk webhooks.",
  summary: "When a customer says the bot promised something, you can show what it was given and what it answered, and show it without showing the rest of the chat.",
  date: d,
  tldr: `<p>A support bot tells a customer something, and later the customer, a regulator or your own team asks what it said and why. The new <code>@vernotprotocol/chat</code> kit signs one hash-chained trail per conversation. Before each model call it signs what the agent is given: the customer's message, the system prompt's hash, retrieved documents with their source and hash, fetched pages and tool results. Then it signs the answer. Redactable: a copy with no text still verifies, and one turn can be shown on its own. It is new (0.1.0). In December 2026 it passed all 13 checks on a live OpenAI model. It has not been run against a live help desk.</p>`,
  faq: [
    ["Does this prove the answer was right?", "No. It proves what was sent to the model and what came back, in order, and that none of it was edited, dropped or reordered afterwards. A wrong answer stays wrong; you can now show exactly what produced it."],
    ["Is the time in a record trustworthy?", "The time inside a record is the agent's own clock. A VERNOT Cloud receipt, from stamping, gives a time a third party witnessed. By default the kit stamps the first and the closing record, so two receipts cover the conversation."],
    ["Do I have to keep customer text and retrieved documents?", "No. Customer messages and tool results are kept in the record by default, retrieved documents and web pages are kept as source, SHA-256 and size only, and the system prompt is only hashed. You choose which kinds keep their text. A copy without any text still verifies."],
    ["Can I show one message to a customer or regulator without the rest of the chat?", "Yes. discloseTurns keeps the text of the records you name and removes it from the others, and the copy still verifies. The hidden records still show who spoke, when, and which model."],
    ["Which platforms does it work with?", "The Vercel AI SDK through a language model middleware, tested with the real ai package's mock models. For help desks such as Intercom or Zendesk there is a webhook handler where you supply the parsing and signature check for the platform's payload. It has passed on a live OpenAI model (December 2026), and has not been run against live Intercom or Zendesk."],
  ],
  body: `
<h2>What gets signed</h2>
<p>Per model call, two records. The first is signed <em>before</em> the model answers and holds everything it was given. The second is the answer, paired to the first. Messages from people outside the model loop (the customer, a human agent who takes over) are signed as they arrive.</p>
<div class="scroll"><table><thead><tr><th scope="col">What the agent was given</th><th scope="col">What the record holds</th></tr></thead><tbody>
<tr><td>Customer message</td><td>Text (kept by default), SHA-256, size</td></tr>
<tr><td>System prompt</td><td>SHA-256 only. The text is never signed.</td></tr>
<tr><td>Retrieved documents (RAG chunks)</td><td>Source, SHA-256, size; text only if you choose</td></tr>
<tr><td>Web pages it fetched</td><td>URL, SHA-256, size; text only if you choose</td></tr>
<tr><td>Tool results</td><td>Tool name, SHA-256, size, text (kept by default)</td></tr>
</tbody></table></div>
<p>The model's provider and name, and the hash of the full prompt, are signed in the clear on every record, so even a copy with all text removed shows which model answered what it was given.</p>

<h2>Vercel AI SDK</h2>
<pre><code>const chat = new ChatRecorder({ agent, conversationId: "conv-1042", model: { provider: "anthropic", model: "claude-sonnet-5-5" } });
const model = wrapLanguageModel({ model: anthropic("claude-sonnet-5-5"), middleware: vernotChat(chat) });
chat.attach({ kind: "document", source: "kb/returns-2", text });   // goes into the next model call's record
const { text } = await generateText({ model, system, prompt });
const { report, records } = await chat.end();                       // seal and check</code></pre>
<p>The middleware never changes the request or the response. If signing fails the model call goes ahead and you are told through <code>onError</code>. Streaming is recorded when the stream ends. A model error is signed as that turn's answer and rethrown.</p>

<h2>Help desk webhooks</h2>
<p>For Intercom, Zendesk and similar, <code>chatWebhook</code> signs each customer and human agent message as the platform sends it, keeps one trail per conversation in your store, ignores repeat deliveries, and seals the conversation when you tell it the conversation closed. You write the parser that checks the platform's request signature and maps its payload, because the payload is the platform's, not ours.</p>

<h2>Check it, redact it, show one turn</h2>
<ul>
<li><code>verifyConversation</code> checks every signature, the chain, the pairing of inputs to answers, and that the conversation was sealed.</li>
<li>An edited answer, a removed turn or a cut-off end each fail the check. The tests cover all three.</li>
<li><code>redactConversation</code> removes all text and still verifies. <code>discloseTurns</code> keeps text for the records you name.</li>
</ul>

<h2>Honest limits</h2>
<ul>
<li>Only what you hand to the kit is signed. Retrieval you do not attach, anything the model fetches on its own, and what the customer saw on screen are not in it.</li>
<li>Stamping a record later proves only that it existed then.</li>
<li>Passed on a live OpenAI model in December 2026. Not run against live Intercom or Zendesk. The webhook example payload is illustrative.</li>
<li>Voice calls are a separate kit and do not record the audio. The kit signs and stamps; it does not hold, approve or block anything. The package is new, at version 0.1.0.</li>
</ul>
<p>Source: <a href="${REPO}">the open repository</a>, <code>kit/vernot-chat</code>. All integrations: <a href="/integrations.html">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
