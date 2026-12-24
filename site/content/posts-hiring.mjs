// A worked hiring record: what a screening agent was given, what it recommended, what the recruiter decided.
// The code is content/code/record-examples.mjs, run on the published SDK. Rules read at their sources on 22 December 2026.
import { SITE } from "./site.mjs";

export const HIRING_POSTS = [
{
  slug: "ai-agents-hiring-screening-record",
  title: "Hiring: a signed record of what a screening agent was given and recommended",
  seoTitle: "AI hiring agents: keep a signed record of each screening decision",
  description: "When an AI agent screens applicants, sign the request, the recommendation and the recruiter's decision. Working code, what the record proves, and what New York, California and the EU ask for.",
  summary: "Three signed messages show which application and criteria the agent was given, what it recommended and what the recruiter decided. With code.",
  date: SITE.postDate,
  tldr: `<p>If an AI agent helps screen applicants, someone may ask months later why one person was turned down. Sign three messages to be able to answer: the request with a fingerprint of the application and the version of the criteria, the agent's recommendation, and the recruiter's decision with a separate key. Anyone with the public keys can then check that none of them changed. The record shows what was given, said and decided. It does not show that the decision was fair, and it is not a bias audit.</p>`,
  faq: [
    ["Does a signed record prove a hiring decision was fair?", "No. It proves what the agent was given, what it recommended and what the recruiter's key signed. Whether the criteria or the result were fair needs a separate review, such as a bias audit."],
    ["Does this meet New York City's Local Law 144?", "No. That law asks for an independent bias audit, a public summary and notice to candidates. A signed record can help show which version of a tool screened which application, and when."],
    ["Does the applicant's data leave our systems?", "Not through signing. The SDK runs on your machines and the example signs a fingerprint of the application, not the application. The fingerprint can still count as personal data, so set a retention period for it."],
    ["Does the recruiter's signature prove a named person decided?", "It proves the recruiter's key signed. Linking that key to a person is the job of your sign-in system."],
  ],
  body: `
<h2>What you need to be able to show</h2>
<p>A screening agent reads an application, compares it with a job's criteria and recommends an interview or not. If the candidate, a lawyer or a regulator asks about it later, four questions come up.</p>
<ul>
<li>Which application did the agent read?</li>
<li>Which version of the criteria, and which model, did it use?</li>
<li>What did it recommend?</li>
<li>Who decided, and did they follow the recommendation?</li>
</ul>
<p>The answers often sit in an applicant tracking system, a prompt file and a chat history. Each can be edited, and none of them points to the others.</p>

<h2>Three signed messages</h2>
<p>The example uses made-up data. First, each party gets a key, and everyone holds the others' public keys.</p>
<pre><code>__CODE:record-examples:5-12__</code></pre>
<p>Then the recruiter's tool asks, the agent recommends and the recruiter decides. Each reply carries the id of the message it answers.</p>
<pre><code>__CODE:record-examples:16-37__</code></pre>
<p>Install the SDK with <code>npm install @vernotprotocol/sdk</code>. It runs on your machine with no account.</p>

<h2>What the checks catch</h2>
<p>We ran this on version 0.6.1 of the SDK and then tried to break it.</p>
<div class="scroll"><table><thead><tr><th scope="col">What we changed</th><th scope="col">Result</th></tr></thead><tbody>
<tr><td>Nothing</td><td>Verified</td></tr>
<tr><td>One byte of the signed recommendation</td><td>Refused, <code>bad_signature</code></td></tr>
<tr><td>Sent the recommendation to a different agent</td><td>Refused, <code>recipient_mismatch</code></td></tr>
<tr><td>Edited the application after screening</td><td>The fingerprint no longer matches</td></tr>
</tbody></table></div>
<p>A signature does not set the time, because the clock is your own. For a time from another party, stamp each message with <a href="${SITE.cloud}/">VERNOT Cloud</a>. By default it receives a key id, a fingerprint and a signature, not the message.</p>

<h2>What the rules ask for</h2>
<p>These are short summaries, not legal advice.</p>
<ul>
<li><strong>New York City.</strong> <a href="https://www.nyc.gov/site/dca/about/automated-employment-decision-tools.page">Local Law 144</a> asks for an independent bias audit from the past year, a public summary of it, and notice to candidates who live in the city at least 10 business days ahead. Signing does none of these.</li>
<li><strong>California.</strong> Since 1 October 2025, employers must keep employment records, <a href="https://calcivilrights.ca.gov/2025/06/30/civil-rights-council-secures-approval-for-regulations-to-protect-against-employment-discrimination-related-to-artificial-intelligence/">including automated-decision data</a>, for at least four years. You still have to keep the records. A signature shows whether a kept record changed.</li>
<li><strong>European Union.</strong> The <a href="https://eur-lex.europa.eu/eli/reg/2024/1689/oj">AI Act</a> lists AI used to select applicants as high-risk. Under the <a href="https://eur-lex.europa.eu/eli/reg/2026/1744/oj">2026 amendment</a> those duties apply from 2 December 2027. Employers will need human oversight, logs kept for at least six months, and to tell candidates the system is in use.</li>
</ul>

<h2>Where the record stops</h2>
<ul>
<li>It does not show that the criteria, the recommendation or the decision were fair, accurate or lawful.</li>
<li>It shows the model name you wrote down. It does not prove which model ran.</li>
<li>If a tool screens someone without signing, there is no record of it.</li>
<li>A stolen key signs as well as the real one until it is revoked.</li>
</ul>
<p>Keep names, contact details and anything about health, age or background out of the message. Use an application number and keep the file in your own system.</p>
<p>Next: <a href="${SITE.cloud}/industries/hiring.html">VERNOT Cloud for hiring</a>, <a href="/blog/ai-agents-hr-payroll-change-requests.html">signed change requests for HR and payroll</a>, and <a href="/blog/how-to-prove-what-an-ai-agent-did.html">how to prove what an AI agent did</a>.</p>`,
},
];
