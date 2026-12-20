// Docs page: signed handoff chains (the trail drop-ins for LangChain and the OpenAI Agents SDK),
// what non-repudiation covers, and the protocol comparison.
import { SITE, CTA, OPEN_AS } from "./site.mjs";
import { handoffCompareTable, handoffCompareNote } from "./handoff-compare.mjs";

const avail = SITE.launch ? `<span class="tag live">Available</span>` : `<span class="tag soon">At launch</span>`;

export const handoffs = {
  path: "handoff-chains.html", side: true,
  title: "Signed handoff chains: non-repudiation for multi-agent work",
  description: "An audit trail for AI agents: VERNOT signs every tool call, result, handoff and answer an agent makes and chains each to the one before, so a changed, missing or reordered step is caught. Drop-ins for LangChain and the OpenAI Agents SDK, optional stamps into a tamper-evident receipt log.",
  schema: ["org", "techarticle"], crumbs: [["Signed handoff chains"]],
  body: `
<h1>Signed handoff chains</h1>
<p class="lede">When agents hand work to each other, every step should be provable later. VERNOT signs each tool call, tool result, handoff and final answer with the agent's ML-DSA key and chains it to the step before. A changed, missing or reordered step is caught by anyone who checks. Add stamps and each step also goes into a tamper-evident receipt log.</p>

<h2 id="why">Why it matters</h2>
<p>An agent that approves a payment, books a load or settles a claim leaves behind a log. Today that log is usually plain text, kept by the party with the most reason to edit it. When something goes wrong, nobody can show which agent did what, in what order, and with which arguments.</p>
<p>A signed handoff chain gives you <b>non-repudiation for what the agent signed</b>: the key holder cannot later deny signing those exact records, in that order. Enterprises, freight insurers and banks will need this kind of evidence before they let agents move real money. No regulation requires it today; it is what an auditor, a court or a counterparty will ask for when a decision is disputed.</p>

<h2 id="record">Record a run in one line</h2>
<p>${avail} The open SDK has drop-ins for LangChain and the OpenAI Agents SDK, in Python and TypeScript. Nothing else in your agent changes.</p>
<pre><code>from vernot import Vernot
from vernot.langchain import VernotCallbackHandler      # pip install "vernot[langchain]"
from vernot.openai_agents import VernotRunHooks          # pip install "vernot[openai-agents]"

v = Vernot(me, [])        # me: your agent's key, made on your machine
agent.invoke({"messages": [...]}, config={"callbacks": [VernotCallbackHandler(v, path="trail.jsonl")]})
result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))</code></pre>
<pre><code>import { vernotCallbacks, withVernotAgents, verifyTrail, publicRecord } from "@vernotprotocol/sdk";

// LangChain.js or LangGraph.js
await agent.invoke(input, { callbacks: [vernotCallbacks({ identity: me, peers: [] })] });

// OpenAI Agents SDK
const runner = new Runner();
const trail = withVernotAgents(runner, { identity: me, peers: [] });
await runner.run(agent, "Quote Chicago to Dallas");
await trail.seal();   // signs a closing record: a copy cut short no longer verifies as complete
await trail.flush();</code></pre>
<p>Each record is one VERNOT message signed by the agent's key. It carries the trail id, its sequence number and the SHA-256 of the previous record, so the records form a chain. Handoffs between agents in the run are records too, with who handed to whom.</p>

<h2 id="check">Check a trail</h2>
<pre><code>from vernot import load_trail, verify_trail, public_record
handler.trail.seal()     # at the end of the run: signs a closing record with the record count
report = verify_trail(load_trail("trail.jsonl"), [public_record(me)], require_sealed=True)
report.ok, report.problems, report.unanswered_calls</code></pre>
<p>Anyone with the agent's public record can check a trail, offline, with no account. The check fails if a record was changed, removed from the middle, reordered, copied in from another trail or signed by another key, and if the key has since been revoked. A chain alone cannot show records cut off the end, so seal the trail when the run finishes and check with <code>require_sealed=True</code> (<code>requireSealed</code> in TypeScript); if you kept the last record's hash, pass it as <code>head=</code> instead. Calls with no recorded result are listed. Python and TypeScript verify each other's trails, sealed or not.</p>

<h2 id="stamps">Add stamps for a third party record</h2>
<p>A trail you keep yourself proves the records were not changed after signing. It cannot prove when they were made, or that you did not throw a whole trail away and sign a new one. For that, add a stamper: each record is sent to a receipt log run by someone else, and the receipt comes back.</p>
<pre><code>VernotCallbackHandler(v, path="trail.jsonl", stamper=Stamper(api_url, api_key), stamp="required")</code></pre>
<p>With <code>stamp="required"</code> a call is stamped before the tool runs, and a failed stamp stops the run (<code>stamp_failed</code>). The default stamps beside the agent and never holds it up. The OpenAI Agents SDK for JavaScript does not wait for its event listeners, so there only the default is available. The receipt log is an RFC 9162 Merkle log with signed checkpoints: an entry that is changed or removed after the fact shows up when anyone checks the log. You can run your own log, or use <a href="${SITE.cloud}/">VERNOT Cloud</a>, ${SITE.cloudOpen ? `${OPEN_AS} for sign up` : `which opens in ${SITE.cloudOpens ?? "Q1 2027"}`}.</p>

<h2 id="across">Across agents and companies</h2>
<p>A trail is one key's record of one run. When agents belong to different teams or companies, each signs its own messages with its own key, and every reply names the message it answers (<code>in_reply_to</code>) inside the signature. Each side keeps its own trail; stamping both into the same receipt log puts the whole exchange on one timeline that neither side controls.</p>

<h2 id="limits">What it proves, and what it does not</h2>
<ul class="ticks">
<li>Proves: these records were signed by this key, in this order, for this recipient, and none were changed or removed from before the last record. Records cut off the end are caught only if the trail was sealed, or if the last record's hash was kept elsewhere (<code>head=</code>).</li>
<li>Proves, with stamps and receipt checks: the key was valid when each record was stamped, so the trail still checks after the key expires. A key reported compromised before the stamps still fails.</li>
<li>Proves, with stamps: when each record reached the log, from a party other than the sender.</li>
<li>Does not prove the content is true, or that a tool did what its result says.</li>
<li>Does not prove the agent recorded every step. An agent holding its own key could leave something out. Required stamping before a tool runs narrows that gap.</li>
<li>Tamper-evident, not immutable: nothing stops someone deleting a file, but a deleted or changed record is detected.</li>
</ul>

<h2 id="compare">Compared with other protocols</h2>
${handoffCompareTable()}
${handoffCompareNote()}

<div class="actions"><a class="btn" href="/quickstart.html">Quickstart</a><a class="btn ghost" href="/industries.html#handoffs">Finance, freight and insurance</a><a class="btn ghost" href="${CTA.href}">${CTA.label}</a></div>`,
};
