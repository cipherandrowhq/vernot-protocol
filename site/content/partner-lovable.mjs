// Lovable: one message to paste, for people who don't write code. The message, its code and its SQL are in
// content/code/lovable; test/lovable.nodetest.mjs keeps them the same.
import { readFileSync } from "node:fs";
import { SITE, CTA, PRICE } from "./site.mjs";

export const PROMPT = readFileSync(new URL("./code/lovable/prompt.txt", import.meta.url), "utf8").trim();
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const rows = list => list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n");

const FAQ = [
  ["Do I need to know how to code?", "No. You paste one message and fill in two boxes. Lovable writes the rest."],
  ["What does it cost?", `VERNOT Cloud is free up to ${PRICE.free.toLocaleString("en-US")} receipts a month. Each action uses two: one before it runs and one that closes its record. Lovable charges its own credits for the message, as for any change.`],
  ["Does my customers' data go to VERNOT?", "No. Only a key id, a hash and a signature leave your app. The arguments and results stay in your app's own database."],
  ["What happens if VERNOT Cloud can't be reached?", "The action does not run, and your agent says so. Nothing happens without a receipt."],
  ["Is this an official Lovable integration?", "No. It is made by Cipher &amp; Row and works with Lovable. Lovable has not reviewed or endorsed it."],
];

export const LOVABLE = {
  path: "lovable.html", side: true,
  title: "How to control and prove what your Lovable app's AI agent does",
  seoTitle: "Lovable AI agents: limits, a stop and signed receipts | VERNOT",
  description: "Paste one message into Lovable. Your app's AI agent gets spending limits, a way to stop it, and a signed receipt for every action you connect.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Integrations", "integrations.html"], ["Lovable"]],
  faq: FAQ.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
  body: `
<h1>How to control and prove what your Lovable app's AI agent does</h1>
<p class="lede"><a href="https://lovable.dev">Lovable</a> builds apps from plain words, including apps with an AI agent inside. Paste one message and that agent gets spending limits, a way to stop it, and a signed receipt for every action you connect.</p>
<p>Use it to build a refund desk, a booking assistant or an ordering agent that can't overspend, and that you can answer for later.</p>
<p class="small">New to Lovable? Start with <a href="https://docs.lovable.dev/introduction/getting-started">its quickstart</a>, then come back here.</p>

<h2 id="install">Set it up</h2>
<ol>
<li><b>Get a key.</b> In your <a href="${CTA.href}">VERNOT Cloud</a> dashboard, make an API key and pick <b>Connect an agent</b>. Keep it ready, and don't paste it in the chat.</li>
<li><b>Copy the message below</b> and paste it into your app's chat in Lovable.</li>
<li><b>Fill in two boxes.</b> Lovable asks for <code>VERNOT_API_KEY</code>, the key from step 1, and <code>VERNOT_AGENT_SECRET</code>. For the second, press Generate.</li>
<li><b>Try it.</b> Ask your agent for something small, then for something over the limit. The first goes through and the second is refused.</li>
</ol>
<pre class="prompt" tabindex="0" aria-label="The message to paste into Lovable"><code id="lovable-prompt">${esc(PROMPT)}</code></pre>
<p>The message sets 100 for one action and 500 for one day. Change the numbers before you paste, or ask Lovable to change them later.</p>

<h2 id="does">What your agent does from then on</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">When</th><th scope="col">What happens</th></tr></thead>
<tbody>
${rows([
    ["The agent wants to act", "The amount is checked against your limits. Over the limit, it stops there."],
    ["Before the action", "The action and its details are signed with your agent's own quantum safe key, and VERNOT Cloud gives a receipt. No receipt, no action."],
    ["After the action", "The result, or the error, is signed. Then the record is closed with a second receipt, so a missing end shows."],
    ["Every time", "The full record is saved in your app's database, in a table called <code>vernot_records</code>."],
  ])}
</tbody></table></div>

<h2 id="control">Stop the agent</h2>
<p>Open Agents in your VERNOT Cloud dashboard, choose Manage beside the agent, then <b>Retire key</b>. Its next action gets no receipt, so it does not run. Its earlier receipts still check out. This can't be undone. To start again, give <code>VERNOT_AGENT_SECRET</code> a new value in Lovable and publish your app again.</p>
<p>Want a person to say yes to large amounts, or one limit shared by many agents? <a href="${SITE.cloud}/gateway.html">The VERNOT Cloud gateway</a> does that, with a kill switch. It runs on your own server, outside Lovable.</p>

<h2 id="check">Check a record</h2>
<p>Open <code>vernot_records</code> in your app's database, copy the <code>record</code> value and paste it into the <a href="/receipts.html">receipt viewer</a>. It shows each step and says if anything was changed. Anyone you send it to can do the same, with no account. Tell them your agent's key ID, which is in your dashboard under Agents, so they know the key is yours.</p>

<h2 id="use">Example: a refund a customer says never came</h2>
<p>A customer writes that their 40 dollar refund was never sent. The record shows the agent asked for it, for that order and that amount, when, and what your payment service answered. You can send the customer that record, and they can check that nobody wrote it afterwards.</p>

<h2 id="tested">How we tested it</h2>
<p>On 24 December 2026 we ran this code in a new Lovable app with a refund agent, connected to the live VERNOT Cloud. Refunds within the limits went through. One of 250 was refused, and so was one that would have passed 500 for the day. After we retired the key, the next refund was refused. The saved records checked out in the receipt viewer, and an edited one was caught. The refunds were pretend, so no money moved. The app ran in Lovable's preview and was not published.</p>

<h2 id="limits">Good to know</h2>
<ul>
<li>Only the tools Lovable wraps are covered. It lists them when it is done, so read that list. After you add a new tool, ask Lovable to wrap it too.</li>
<li>The limits run inside your app. They stop an agent that asks for too much. They do not stop a person who can edit the app.</li>
<li>Limits are plain numbers with no currency, and a day is a UTC day. An amount stays counted if the action fails, because it may have gone through.</li>
<li>Your app needs Lovable's built in database, or your own Supabase project.</li>
<li>A signature shows who signed and that nothing changed since. It does not show that a tool's answer was true.</li>
</ul>

<h2 id="questions">Questions</h2>
__FAQ__
<p class="next"><a href="/integrations.html">All integrations</a> · <a href="${SITE.cloud}/">VERNOT Cloud</a></p>`,
};
