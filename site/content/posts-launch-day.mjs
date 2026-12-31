// Launch-day posts (Jack, 8 Dec 2026): the launch announcement and the non-repudiation explainer.
// Facts mirror the press kit (press.mjs) and the handoff chains page (handoffs.mjs).
import { SITE, PRICE } from "./site.mjs";

const d = SITE.postDate;
const n = x => x.toLocaleString("en-US");
const L = SITE.launch;

export const LAUNCH_DAY_POSTS = [
{
  slug: "vernot-is-open-prove-what-ai-agents-said-and-did",
  title: L ? "VERNOT is open: prove what your AI agents said and did" : "VERNOT opens: prove what your AI agents said and did",
  seoTitle: "VERNOT launch: an open protocol to prove what AI agents said and did",
  description: "VERNOT is an open protocol that signs every AI agent message with ML-DSA, the post-quantum signature NIST standardized in 2024. What is open today, what it costs, what it does not do yet, and how to start.",
  summary: L ? "The spec, SDKs, MCP server, test kit and checker are open today. Signing and verifying are free." : "The spec, SDKs, MCP server, test kit and checker open at launch. Signing and verifying are free.",
  date: d,
  tldr: `<p>VERNOT (Verified Notation) is an open protocol for proving what AI agents said and did. Every message an agent sends is signed with ML-DSA-44 (NIST FIPS 204) on the agent's own machine, and the receiver checks the sender, the recipient, the time and replay before it acts. ${L ? "Today" : "At launch"} the spec (v0.1), the TypeScript and Python SDKs, an MCP server, the test vectors and an in-browser checker are open and free to use. VERNOT Cloud, the optional hosted service with a free plan, adds agent limits, approvals, a kill switch and signed receipts. It ${SITE.cloudOpen ? "is open" : "opens soon"}.</p>`,
  faq: [
    ["What is VERNOT?", "VERNOT (Verified Notation) is an open protocol that signs the messages an AI agent sends with ML-DSA-44, the post-quantum signature in NIST FIPS 204, so the receiver can check who sent them, that nothing changed and that they are not replays. It works with MCP, A2A and x402."],
    ["Is VERNOT free?", `Yes. The spec, SDKs, test kit and checker are free, and signing and verifying are free with no cap. VERNOT Cloud is free up to ${n(PRICE.free)} receipts a month, with unlimited protected agents; you pay above that.`],
    ["How do I start with VERNOT?", L ? "Install the TypeScript SDK with npm install @vernotprotocol/sdk or the Python SDK with pip install vernot, then follow the Quickstart. For Claude Code or another MCP client, add the server with claude mcp add --scope user vernot -- npx -y @vernotprotocol/mcp." : "Read the Quickstart. The SDKs and the MCP server are published at launch; until then you can sign with ML-DSA directly using the open source @noble/post-quantum library."],
    ["Has VERNOT been audited?", "Not by an outside firm yet. It has had internal blind reviews, known answer and Wycheproof vector tests, formal models and fuzzing. An outside audit is planned and its report will be published."],
    ["Who makes VERNOT?", "Cipher & Row, a two person US company founded by John Nowlan and Louis Gendron. It writes the spec and runs VERNOT Cloud, the optional hosted service."],
  ],
  body: `
<h2>Why we built it</h2>
<p>AI agents now send each other refunds, purchase orders, tool calls and payment instructions. Most of those messages carry no proof of who sent them. When something goes wrong, the only record is a log written by one of the systems involved, and a log can be edited by whoever runs it.</p>
<p>VERNOT gives each message a signature from the agent that sent it. The receiver refuses anything forged, changed, sent to someone else or replayed, and the signed message stays checkable by anyone, years later. Because the signature is ML-DSA, it is designed to hold up after large quantum computers arrive.</p>

<h2>What is open ${L ? "today" : "at launch"}</h2>
<ul>
<li><b>The spec</b>, <a href="/spec.html">version 0.1</a>, also written as an individual IETF Internet-Draft. It is not an IETF standard.</li>
<li><b>SDKs</b> for TypeScript (<code>@vernotprotocol/sdk</code>) and Python (<code>vernot</code>), with the same wire, so each verifies the other. See <a href="/sdks.html">SDKs and MCP</a>.</li>
<li><b>An MCP server</b> (<code>@vernotprotocol/mcp</code>) with four tools: sign, verify, encrypt and check. Keys stay on your machine.</li>
<li><b>Test vectors</b>, including 76 negative vectors, so another implementation can prove it matches. See <a href="/test-vectors.html">Test vectors</a>.</li>
<li><b>A verifier</b> that checks a signed message in your browser, with no upload. See <a href="/verify.html">Verify</a>.</li>
<li><b>A royalty free patent pledge</b> for anyone who implements the spec.</li>
</ul>

<h2>How it works, in three steps</h2>
<ol>
<li><b>Sign.</b> The sending agent signs each message on its own machine with ML-DSA-44. The secret key never leaves it.</li>
<li><b>Send.</b> The signed message travels inside MCP, A2A or x402 as it normally would.</li>
<li><b>Verify.</b> The receiver looks up the sender's key in a source it trusts, then checks the signature, that it is the recipient, and that the message is fresh and not seen before.</li>
</ol>
<p>Signed handoffs chain together, so a multi-agent job leaves a record of who asked for what, who passed it on and what came back. That is <a href="/blog/non-repudiation-for-ai-agents.html">non-repudiation for what each agent signed</a>.</p>

<h2>What it costs</h2>
<p>Signing and verifying are free, with no cap, and need no network call. VERNOT Cloud, the optional hosted service from Cipher &amp; Row, adds limits, approvals and a kill switch for your agents, plus stamps (the time it first saw each message), a key registry and a receipt log. Receipts are free up to ${n(PRICE.free)} a month, then $${PRICE.base.toFixed(2)} per 1,000. ${SITE.cloudOpen ? `VERNOT Cloud is open: <a href="${SITE.portal}/">sign up free</a>, no card needed.` : `VERNOT Cloud opens soon; <a href="${SITE.cloud}/early-access.html">join the early access list</a> for a free sandbox key before then.`}</p>

<h2>What it does not do yet</h2>
<ul>
<li>The spec is at version 0.1, before 1.0. The wire may still change, with notice.</li>
<li>It has had no outside security audit yet. Read <a href="/security.html">Security</a> before relying on it.</li>
<li>It signs with ML-DSA-44. That is not CNSA 2.0, which asks for ML-DSA-87, and the reference code is not a FIPS 140-3 validated module.</li>
<li>A signature proves which key signed a message, not that what it says is true, and not that a person approved it.</li>
</ul>

<h2>Start here</h2>
<ul>
<li><a href="/quickstart.html">Quickstart</a>: sign and verify your first message.</li>
<li><a href="/agent-setup.html">Set up with your agent</a>: copy one prompt into Claude Code, Cursor or Codex.</li>
<li><a href="/how-it-works.html">How it works</a>: keys, formats, replay and receipts.</li>
<li><a href="/press.html">Press kit</a>: facts, logos and contacts.</li>
</ul>`,
},
{
  slug: "non-repudiation-for-ai-agents",
  title: "Non-repudiation for AI agents: what a signature proves, and what it does not",
  seoTitle: "Non-repudiation for AI agents: what a signed message proves (and what it doesn't)",
  description: "Non-repudiation means evidence of which key signed a message. For AI agents that takes a per-agent key, a signature over the exact bytes, a trusted key record and a stamp time. What it proves, what it cannot, and how to get it.",
  summary: "When an agent's decision is disputed, a log is your word against theirs. A signature over the exact message is evidence. Here is what it covers.",
  date: d,
  tldr: `<p>Non-repudiation for AI agents means anyone can check that an agent's key signed a given message. It needs four things: a key held only by that agent, a signature over the exact bytes sent, a record of which key belonged to whom and when, and a stamp time set by a third party, not the signer. It proves which key signed what. It does not prove the content was true, that a person approved it, or that the key was not stolen. The key's owner can report a theft late, so compare the date of that report with the stamp's.</p>`,
  faq: [
    ["What is non-repudiation for AI agents?", "It means anyone can check that an AI agent's key signed a specific message. It rests on a per-agent signing key, a signature over the exact message, a trusted record of the key, and a stamp time set by a third party, not the signer."],
    ["Do logs give non-repudiation?", "No. A log is written by one of the parties, so the other side can say it was changed. A signature over the message, checked by anyone with the sender's public key, does not depend on trusting whoever kept the log."],
    ["Does a signature prove when a message was sent?", `No. A signature proves who signed, not when; the sender sets the time inside the message. For time you need a stamp: it shows when VERNOT Cloud first saw the signed message${SITE.anchoring ? ", backed hourly by outside timestamp services" : ""}. It does not prove when the work ran: the time inside the message is the signer's own claim, and a message signed Monday can be stamped Friday.`],
    ["Does non-repudiation prove a person approved the action?", "No. It proves what the agent's key signed. If you need proof of a human approval, the person must sign the approval with their own key."],
    ["Is non-repudiation the same as being legally binding?", "No. It is evidence. Whether a signed record is admissible or binding is a question for a court and the contract between the parties. Nothing here is legal advice."],
  ],
  body: `
<h2>Why it matters now</h2>
<p>When two companies' agents agree a rate, approve a refund or hand a task on, someone will one day dispute it. "Our agent never sent that" is easy to say when the only record is a log on the other side's server. Banks, insurers and large buyers will need better evidence before they let agents move real money.</p>

<h2>The four parts</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Part</th><th>Why it is needed</th><th>In VERNOT</th></tr></thead>
<tbody>
<tr><td data-l="Part">One key per agent</td><td data-l="Why">A shared key cannot say which agent signed</td><td data-l="In VERNOT">Each agent has its own ML-DSA-44 key pair; the secret key stays on its machine</td></tr>
<tr><td data-l="Part">A signature over the exact bytes</td><td data-l="Why">Any change, even one byte, must show</td><td data-l="In VERNOT">Every message is signed, including sender, recipient, id and time</td></tr>
<tr><td data-l="Part">A trusted key record</td><td data-l="Why">You must show the key was that agent's, and not revoked</td><td data-l="In VERNOT">A key registry or pinned list, looked up by key id; revocations are dated</td></tr>
<tr><td data-l="Part">A time the signer does not set</td><td data-l="Why">The signer sets its own clock</td><td data-l="In VERNOT">Optional stamps from VERNOT Cloud, kept in a tamper evident receipt log</td></tr>
</tbody></table></div>
<p>The first three are free and open. The fourth needs a party other than the two in the dispute, which is why it is a hosted service. See <a href="${SITE.cloud}/learn/signature-proves-who-not-when.html">A signature proves who, not when</a>.</p>

<h2>What it proves</h2>
<ul>
<li>Which key signed the message, and so which agent, if the key record shows it was that agent's.</li>
<li>That the message has not changed by a single byte since it was signed.</li>
<li>Who it was addressed to, and its signed id and time.</li>
<li>With a stamp, that VERNOT Cloud, not the sender, saw it at a given time, and that the key was valid then.</li>
</ul>

<h2>What it does not prove</h2>
<ul>
<li><b>That the content is true.</b> An agent can sign a wrong number.</li>
<li><b>That a person approved it.</b> If you need that, the person signs the approval with their own key.</li>
<li><b>That the key was not stolen.</b> Keep keys in a KMS or HSM where you can, and revoke fast. A stamp shows whether the key was still valid at the time. The key's owner can report a theft late, so compare the date of that report with the stamp's.</li>
<li><b>That it is legally binding.</b> It is evidence; admissibility is for the court.</li>
</ul>

<h2>For multi-agent work</h2>
<p>When agents hand work to each other, each handoff is a signed message that points to the one before it. The chain shows who asked for what, who passed it on and what came back, in order, and no one can quietly drop or reorder a step. See <a href="/handoff-chains.html">Signed handoff chains</a>.</p>

<h2>Try it</h2>
<p>The <a href="/quickstart.html">Quickstart</a> signs and verifies a message in a few lines. The <a href="/verify.html">checker</a> verifies a signed message in your browser, and shows exactly what fails when one byte changes.</p>`,
},
];
