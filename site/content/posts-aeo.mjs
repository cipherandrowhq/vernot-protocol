// Two posts that answer, in the words people ask it, what AI assistants get asked about agent evidence.
// Facts about other projects come from their own README or spec, linked in the table and read on CHECKED.
// The code sample was run against the published @vernotprotocol/sdk 0.6.0.
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const CHECKED = "21 December 2026";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const PROVE_CODE = `import { createIdentity, publicRecord, Trail, verifyTrail } from "@vernotprotocol/sdk";

const agent = await createIdentity();                       // the key stays on this machine
const trail = new Trail({ identity: agent, peers: [] });
await trail.call("c1", "refund", { order: "7731", amount: 48.2 });
await trail.result("c1", { ok: true });
await trail.flush();

// Anyone with the records and the agent's public key can run this part.
const peers = [publicRecord(agent, "refund-agent", "company-a")];
console.log((await verifyTrail(trail.records, peers)).ok);           // true
console.log((await verifyTrail(trail.records.slice(1), peers)).ok);  // false: a record is missing`;

export const AEO_POSTS = [
{
  slug: "how-to-prove-what-an-ai-agent-did",
  title: "How to prove what an AI agent did",
  seoTitle: "How to prove what an AI agent did: signed records, step by step",
  description: "To prove what an AI agent did, sign each action when it happens, chain the records, record who allowed it, and have someone else set the time. What each step proves, what it does not, and working code.",
  summary: "Logs are your word. Proof is a record someone else can check without trusting you. Here are the four parts, and the limits of each.",
  date: d,
  tldr: `<p>To prove what an AI agent did, sign each message, tool call and result at the moment it happens, with a key only that agent holds. Link each record to the one before, so a missing or changed record shows. Carry a signed grant that says who allowed the action and within what limits. Then have a party outside your company set the time. Anyone with the public key can check the result without trusting your logs. It proves which key signed what, and when. It does not prove the action was right, or that something outside the record happened.</p>`,
  faq: [
    ["Are ordinary logs enough to prove what an AI agent did?", "Not to someone who doubts you. The company being questioned wrote them, stores them and can edit them. They are good for debugging and weak as evidence."],
    ["Can I prove what an agent did after the fact, if nothing was signed?", "No signature can be added later that proves the earlier moment. You can sign the logs you have today, which shows they have not changed since today."],
    ["Does a signature prove a person approved the action?", "Only if the person signed too. A delegation grant or a signed approval carries that. The agent's own signature shows only that the agent's key signed."],
    ["Does the other company need the same software?", "They need something that can check the signature. With VERNOT that is a free web page or the open SDK, with no account."],
  ],
  body: `
<h2>The four parts of proof</h2>
<div class="scroll"><table><thead><tr><th scope="col">Part</th><th scope="col">The question it answers</th><th scope="col">What it does not show</th></tr></thead><tbody>
<tr><td>A signature on each action</td><td>Which key sent exactly these bytes?</td><td>That the content is true or wise</td></tr>
<tr><td>A chain between records</td><td>Is a step missing, changed or out of order?</td><td>Steps the agent never recorded</td></tr>
<tr><td>A signed grant or approval</td><td>Who allowed it, and up to what limit?</td><td>That the person read it with care</td></tr>
<tr><td>A time set by someone else</td><td>When did it exist, by a clock you do not run?</td><td>When the action finished in the outside world</td></tr>
</tbody></table></div>

<h2>Sign and check a tool call</h2>
<p>This records a refund and its result, then checks both. Dropping the first record makes the check fail.</p>
${pre(PROVE_CODE)}
<p>Install it with <code>npm install @vernotprotocol/sdk</code>. It runs on your machine with no account.</p>

<h2>Who allowed it</h2>
<p>A person or service signs a grant to the agent's key with limits: an amount, a recipient, an end time. The grant travels inside each signed message, so the receiver checks it before acting. See <a href="/delegation.html">Delegation</a>.</p>

<h2>When it happened</h2>
<p>Your own clock is still your word. An RFC 3161 timestamp authority can set a time, and so can a receipt log run by another party. <a href="${SITE.cloud}/">VERNOT Cloud</a> does the second: it checks the signature, adds its own signed time and keeps the receipt at least 7 years. We hold those log keys, so the time rests on us and on the hourly outside timestamps over the log.</p>

<h2>Where proof stops</h2>
<p>If an agent acts without going through the code that signs, there is no record. A signed record of a payment request shows the request, not that the bank moved the money; for that you need the bank's own signed answer. And a stolen key signs as well as the real one until it is revoked.</p>
<p>Next: <a href="/blog/signed-receipts-for-ai-agents-compared.html">signed receipts for AI agents, compared</a>, and <a href="/blog/prove-ai-agent-action-to-partner-offline.html">prove one action to a partner, offline</a>.</p>`,
},
{
  slug: "signed-receipts-for-ai-agents-compared",
  title: "Signed receipts for AI agents, compared: Agent Receipts, Signet, Pipelock, asqav and VERNOT",
  seoTitle: "Signed receipts for AI agents compared: Agent Receipts, Signet, Pipelock, asqav, VERNOT",
  description: "Five projects that sign what AI agents do, side by side: who holds the key, which signature, how the log is kept, the licence, and when to pick each. From each project's own docs.",
  summary: "They all sign what an agent did. They differ in who holds the key, which signature they use and whether they can stop the action.",
  date: d,
  tldr: `<p>Agent Receipts (its tools are called Obsigna), Signet, Pipelock, asqav and VERNOT all produce signed records of what an AI agent did. Pick Pipelock if you mainly want to block bad traffic and keep signed evidence of each decision. Pick Signet or Agent Receipts for an open, local audit trail of tool calls with Ed25519. Pick asqav if you want a hosted service that signs with ML-DSA-65. Pick VERNOT when messages cross between companies and you want quantum safe signatures made on your own machine. We make VERNOT, so check the links.</p>`,
  faq: [
    ["What is a signed receipt for an AI agent?", "A small record of one action, such as a tool call, signed so that anyone with the public key can check who signed it and that it has not changed."],
    ["Which of these use post-quantum signatures?", "VERNOT signs with ML-DSA-44 by default. asqav's hosted service signs with ML-DSA-65. Agent Receipts, Signet and Pipelock describe Ed25519 signatures."],
    ["Which of these can stop an action?", "Pipelock is a firewall and blocks traffic. Signet can check a policy before it signs. VERNOT Cloud agent controls (closed source, in your own gateway) can hold or refuse calls routed through them."],
    ["Can I use more than one?", "Yes. For example, a firewall can block bad calls while signed messages carry proof to the other company. They sign different things and do not read each other's receipts."],
  ],
  body: `
<h2>Side by side</h2>
<p>From each project's own README or spec, read on ${CHECKED}. We have not tested the others.</p>
<div class="scroll"><table><thead><tr><th scope="col">Project</th><th scope="col">What it signs</th><th scope="col">Who holds the signing key</th><th scope="col">Signature</th><th scope="col">How the record is kept</th><th scope="col">Licence</th></tr></thead><tbody>
<tr><td><a href="https://github.com/agent-receipts/obsigna">Agent Receipts (Obsigna)</a></td><td>Each action, as a W3C Verifiable Credential</td><td>A separate daemon on your machine, or the agent itself when you use the SDK alone</td><td>Ed25519</td><td>Hash chained, on your machine</td><td>Apache 2.0</td></tr>
<tr><td><a href="https://github.com/Prismer-AI/signet">Signet</a></td><td>Each tool call; the server can co-sign</td><td>The agent, and the server when it co-signs</td><td>Ed25519</td><td>Hash chained, on your machine</td><td>Apache 2.0 and MIT</td></tr>
<tr><td><a href="https://github.com/pipelab-org/pipelock">Pipelock</a></td><td>Each decision its firewall makes</td><td>The firewall, outside the agent</td><td>Ed25519</td><td>Hash chained, with an optional Rekor anchor</td><td>Apache 2.0 core; separate Enterprise licence</td></tr>
<tr><td><a href="https://github.com/jagmarques/asqav-sdk">asqav</a></td><td>Each action, and the hand-off between agents</td><td>Its hosted service; local signing is also offered</td><td>ML-DSA-65 hosted; Ed25519 or ES256 local</td><td>Hash chained, timestamped</td><td>Elastic License 2.0 SDK; Apache 2.0 verifier</td></tr>
<tr><td><a href="${SITE.repo || "/spec.html"}">VERNOT</a></td><td>Each message, tool call and result, for one named recipient</td><td>The agent, on your machine or in AWS KMS</td><td>ML-DSA-44; optional hybrid with Ed25519</td><td>Hash chained trail; optional RFC 9162 receipt log run by you or by VERNOT Cloud</td><td>Apache 2.0</td></tr>
</tbody></table></div>

<h2>When each one fits</h2>
<ul>
<li><b>Agent Receipts</b> if you want records in a W3C format, or a Go SDK. With its daemon, the signing key sits outside the agent's process, so a misbehaving agent cannot reach it. Its chain logic is also model checked.</li>
<li><b>Signet</b> if you want both the caller and the MCP server to sign, with delegation and policy in one tool.</li>
<li><b>Pipelock</b> if your first worry is leaked secrets or prompt injection. Signing is the evidence; blocking is the point. VERNOT does not detect prompt injection.</li>
<li><b>asqav</b> if you want a hosted signer with compliance profiles for the EU AI Act and DORA.</li>
<li><b>VERNOT</b> if your agents deal with other companies: each message names its recipient, replays are refused, and a grant inside the message shows who allowed it.</li>
</ul>

<h2>Where VERNOT is behind</h2>
<p>The spec is version 0.1 and may change before 1.0. There has been no outside audit. SDKs are TypeScript and Python only. ML-DSA-44 signatures are 2,420 bytes, against 64 for Ed25519. And because the agent holds its own key by default, a compromised agent can sign false statements until the key is revoked; run the <a href="/gateway.html">gateway</a> or AWS KMS to keep the key away from it.</p>

<h2>Three questions to ask any of them</h2>
<ol>
<li><b>Who holds the key?</b> If the agent signs its own record, the record is the agent's word, made hard to change. A separate signer says more.</li>
<li><b>Can the other side check it without you?</b> Look for an offline check that needs only the public key.</li>
<li><b>Who sets the time?</b> A chain on your own disk can be rebuilt from the start unless someone outside has seen it.</li>
</ol>
<p>For identity products and transparency logs such as Okta, Web Bot Auth and Sigstore, see <a href="${SITE.cloud}/how-vernot-compares.html">how VERNOT compares</a>. Something wrong here about your project? Write to <a href="mailto:${SITE.contact}">${SITE.contact}</a> and we will fix it.</p>`,
},
];
