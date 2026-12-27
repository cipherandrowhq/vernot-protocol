// "VERNOT vs A2A and MCP" post (draft, 8 Dec 2026). Every claim about A2A and MCP was checked against A2A 1.0
// (sections 7 and 8.4), MCP 2026-07-28 (authorization) and NIST IR 8547 (final, Oct 2026). No customers claimed.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const VS_POSTS = [
{
  slug: "vernot-vs-a2a-and-mcp",
  title: "VERNOT vs A2A and MCP: why you use them together",
  seoTitle: "VERNOT vs A2A vs MCP: what each one does for AI agent security",
  description: "A2A and MCP move messages between agents and tools. VERNOT proves who signed each message. What A2A 1.0 and MCP sign today, what they leave out, and why teams run VERNOT inside both.",
  summary: "A2A and MCP are how agents talk. VERNOT is how a message proves who sent it, later. They are not rivals.",
  date: d,
  tldr: `<p>A2A and MCP define how agents and tools exchange messages, and both secure the connection. Neither signs the individual message. VERNOT does that, with a post-quantum signature that travels inside the message, so it still checks out after it leaves the connection, crosses into another protocol, or sits in storage. You run VERNOT inside A2A and MCP, not instead of them.</p>`,
  faq: [
    ["Is VERNOT an alternative to A2A or MCP?", "No. A2A and MCP define how agents and tools talk. VERNOT is a signature that rides inside their messages, so a message proves who sent it and that nothing changed. You keep your A2A or MCP setup."],
    ["Does A2A sign messages?", "Not on its own. A2A 1.0 says an Agent Card may be signed with JWS (section 8.4). Requests are authenticated over the connection with the schemes the card declares (section 7). The messages and tasks themselves are not signed."],
    ["Does MCP sign tool calls?", "Not in the core protocol. MCP's authorization spec uses OAuth 2.1 for HTTP transports and is optional. Stdio servers are told to take credentials from the environment. Tool calls and results are not signed."],
    ["Does VERNOT replace OAuth?", "No. OAuth answers who may connect now. VERNOT answers who signed this message, and keeps answering later. Use both."],
  ],
  body: `
<h2>What do A2A and MCP do?</h2>
<p><b>MCP</b> (Model Context Protocol) connects a model to tools and data. <b>A2A</b> (Agent2Agent) connects one agent to another and lets them share tasks. Both are open, and both are about moving messages. They are the HTTP of the agent world, which is why you want them.</p>

<h2>What do they sign today?</h2>
<ul>
<li><b>A2A 1.0</b> runs over HTTPS. The client logs in with a scheme the Agent Card declares (OAuth, OpenID Connect, mutual TLS or others), and the server checks it on every request (section 7). The Agent Card <i>may</i> be signed with JWS (section 8.4). Messages and tasks are not signed.</li>
<li><b>MCP</b> (spec dated 2026-07-28) has an optional authorization spec built on OAuth 2.1 for HTTP, with tokens tied to one server. Over stdio it tells you to read credentials from the environment. Tool calls and tool results are not signed.</li>
</ul>
<p>That is the right design for a connection. It answers "who may talk to this server right now". It does not answer "who signed this exact message", and the answer is gone once the connection closes. A message that is forwarded, queued, copied into a log or replayed looks the same as the original.</p>

<h2>What does VERNOT add?</h2>
<p>VERNOT signs each message with the sending agent's own ML-DSA-44 key (NIST FIPS 204). The signature covers the recipient, a unique id and the time, so a receiver refuses a message that was changed, sent to someone else, too old or already seen. It is carried inside the message, in A2A metadata or MCP request metadata, so it works over whatever moves the message. See <a href="/blog/sign-a2a-agent-messages.html">how A2A messages are signed</a>.</p>
<ul>
<li><b>One proof across protocols.</b> An approval over A2A, a tool call over MCP and a webhook can carry the same kind of signature. You do not depend on one vendor's extension to keep the proof.</li>
<li><b>Checkable later.</b> The signature, the sender's key id and the time travel with the message. Anyone with the sender's public key can check it offline, years on. A hosted receipt log is optional. A receipt from it records when VERNOT Cloud first saw the message, and it checks offline against public keys.</li>
<li><b>Post-quantum.</b> ML-DSA is a NIST standard built to resist quantum attacks. NIST IR 8547 (final, October 2026) says quantum-vulnerable signatures are deprecated after 2030 and disallowed after 2035 under NIST standards. Long-lived records signed today are the ones that will be checked then.</li>
<li><b>Private when you need it.</b> VERNOT-BQE can encrypt a message for its recipient and still be signed, so a relay can check the signature without reading the contents.</li>
<li><b>Bound to the task.</b> For A2A the signature covers the context id, task id and the message it replies to. For MCP it can cover the tool name and arguments. A signed message cannot be moved into a different conversation.</li>
</ul>

<h2>Side by side</h2>
<table>
<thead><tr><th>Question</th><th>A2A or MCP on their own</th><th>With VERNOT inside</th></tr></thead>
<tbody>
<tr><td>Who may connect now?</td><td>Yes: OAuth, OpenID Connect, mutual TLS and others</td><td>Same, unchanged</td></tr>
<tr><td>Who signed this message?</td><td>Not recorded in the message</td><td>Yes, the sender's key id and signature</td></tr>
<tr><td>Was it changed or replayed?</td><td>Only checked in transit</td><td>Refused by the receiver, even later</td></tr>
<tr><td>Can I prove it years later?</td><td>Only from logs the operator keeps</td><td>Yes, offline, with the sender's public key</td></tr>
<tr><td>Does it survive a protocol hop?</td><td>No</td><td>Yes: the same signed message can travel over A2A, MCP or a webhook</td></tr>
<tr><td>Post-quantum signature?</td><td>Agent Card examples use classical algorithms</td><td>ML-DSA-44 by default</td></tr>
</tbody>
</table>

<h2>Could A2A or MCP add this themselves?</h2>
<p>They could add message signing, and A2A already has an extension system for it. VERNOT is built as one such extension. If they add their own, you still want the proof to work across both and across storage, and you can use their signing or ours. We would rather match a standard than fight one.</p>

<h2>What does it not do?</h2>
<ul>
<li>A signature proves which key signed a message. It does not prove the message is true, and it does not prove a person approved it. Delegation grants can show which person's key allowed an agent to act, but VERNOT does not check who that person is.</li>
<li>It has had internal review only, no outside audit yet, and it is not at 1.0.</li>
<li>ML-DSA-44 is not CNSA 2.0 (that asks for ML-DSA-87), and the reference code is not a FIPS 140-3 validated module.</li>
</ul>

<h2>Start here</h2>
<p>Wrap an A2A or MCP client or server in one line with the TypeScript or Python SDK. See the <a href="/quickstart.html">Quickstart</a>, <a href="/blog/non-repudiation-for-ai-agents.html">non-repudiation for AI agents</a> and the <a href="/spec.html">spec</a>.</p>
<p class="small">Sources: A2A specification 1.0 (sections 7 and 8.4), MCP specification 2026-07-28 (authorization), NIST IR 8547 (final). Read December 2026.</p>
<p class="small">VERNOT proves who signed a message, that it was not changed, who it was for and when a third party saw it. It does not make an agent's decision correct, and it does not by itself make you compliant with any regulation. It is not yet at 1.0, has had internal review only, no outside audit yet, and has no customers yet. To set limits, hold a call for a person's yes or stop an agent, route its calls through your own gateway with VERNOT Cloud agent controls.</p>
`,
},
];
