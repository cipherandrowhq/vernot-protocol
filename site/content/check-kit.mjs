// The check kit: what lets an Enterprise customer check exports if VERNOT Cloud is gone. Page, post and crawler lines.
// Built only with SITE.checkKit (VERNOT_CHECK_KIT=1), which needs the 0.7.0 pages. Facts follow src/vernot/pack/checkKit.ts,
// src/vernot/portal/exportKeys.ts and kit/check-kit. The plan customers get is kit/check-kit/plan/continuity-plan.html.
import { SITE } from "./site.mjs";

const LIMITS = "VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.";
const table = (head, rows) => `<div class="scroll"><table>
<thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>
${rows.map(([h, ...c]) => `<tr><th scope="row">${h}</th>${c.map(x => `<td>${x}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;

const page = {
  path: "check-without-vernot.html", side: true,
  title: "Check your receipts without us, even if VERNOT Cloud is gone",
  description: "Each scheduled export to your own storage carries the receipts, our public keys and an offline checker. Open one page with the network off and see what is genuine. VERNOT Cloud Enterprise.",
  schema: ["org", "techarticle"], crumbs: [["Audit exports", "audit-exports.html"], ["Check without VERNOT"]],
  body: `
<h1>Check your receipts without us</h1>
<p class="lede">If VERNOT Cloud closed tomorrow, you could still prove every receipt we had already sent you. With Enterprise, the proof, the keys and the checker all sit in your own storage.</p>

<h2>What lands in your storage</h2>
${table(["File", "What it is for"], [
  ["Audit packs", "Your receipts, up to 2,000 in each file, with the proof that each one is in our log and the outside timestamps that date it."],
  ["Index", "Lists every file of the period with its SHA-256. It is sent last, so when it is there, the period is complete."],
  ["Keys file", "Our public keys, a signed record of each agent key used in the period, and the list of cancelled keys that day."],
  ["Check kit", "The offline checker, as a web page and as a command, with a two-page continuity plan for your security team. Sent again only when it changes."],
])}
<p>Nothing extra to set up: these come with <a href="/audit-exports.html">scheduled exports</a>. We need a key that can add files, and no right to read or delete them.</p>

<h2>Check with the network off</h2>
<ol>
<li>Copy the export folder to a computer and unzip the check kit.</li>
<li>Turn the network off and open <code>check-receipts.html</code> in a browser. Choose the folder.</li>
<li>Add the signed messages you kept. Each one is matched to its receipt, with the agent that signed it and the time.</li>
</ol>
<p>The same check runs as one command with Node 20 or newer. There is nothing to install:</p>
<pre><code>node check-receipts.mjs ./exports ./messages --keys trust-keys.json</code></pre>
<p><code>--keys</code> uses the <a href="https://api.vernot.dev/api/vernot/trust-keys">public keys</a> you saved on day one, kept somewhere other than the export folder. That way the result does not rest on the folder alone.</p>

<h2>If we are gone</h2>
${table(["Keeps working", "Stops"], [
  ["Checking every receipt already in your storage", "New receipts and new outside timestamps"],
  ["Matching a message you kept to its receipt", "Live key status: you know what the newest keys file says"],
  ["The outside timestamps that date a receipt", "The dashboard, shared receipt links and the key registry"],
  ["Signing and verifying with the open source SDK", "Exports of anything stamped after the last one"],
])}

<h2>What a pass does not show</h2>
<ul>
<li>That no receipt was left out. Every listed file is there, but which receipts belong to your account is what VERNOT Cloud said at the time.</li>
<li>What a message said, unless you kept the message. A receipt holds only its fingerprint.</li>
<li>Keys cancelled after the newest keys file was saved.</li>
<li>Bitcoin confirmation of a timestamp, which needs the free OpenTimestamps tool.</li>
</ul>
<p>Not on Enterprise? Every plan can save a receipt and check it offline with the open source tools. Here is <a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/docs/vernot/VERIFY-WITHOUT-CLOUD.md">what to save and the commands</a>, and <a href="/proof-package.html">proof packages</a> put it in one file.</p>
<p><a href="${SITE.cloud}/pricing.html">See VERNOT Cloud Enterprise</a></p>
<p class="small">By John Nowlan, Cipher &amp; Row. ${LIMITS}</p>`,
};

const post = {
  slug: "can-you-still-verify-if-your-vendor-shuts-down",
  title: "Can you still check the evidence if your vendor shuts down?",
  seoTitle: "Vendor shutdown and audit evidence: how to keep AI agent records you can check alone",
  description: "Audit evidence that needs its vendor online is only as durable as the vendor. What to hold yourself, how to test it with the network off, and what still stops working.",
  summary: "The question to ask any evidence vendor, and what we now put in your own storage so the answer is yes.",
  date: SITE.postDate,
  tldr: `<p>Ask any vendor that holds proof for you what happens when its servers are off. If the check needs them, you hold a link and not evidence. VERNOT Cloud Enterprise now sends the receipts, the public keys and the checker to your own storage, so your team can check everything with the network off.</p>`,
  faq: [
    ["Does the checker contact VERNOT?", "No. The page is one file with a rule that blocks network requests, and the command only opens the files you give it. We test both with the network cut."],
    ["Do we need to install anything?", "The page needs a browser. The command needs Node 20 or newer and no packages."],
    ["What if someone changes the files in our bucket?", "The checker names the file. Turn on Object Lock so that files cannot be replaced early, and keep a copy of our public keys outside the bucket."],
    ["Is this only for Enterprise?", "The automatic copies are. On every plan you can save a receipt and check it offline with the open source tools."],
  ],
  body: `
<h2>A link is not evidence</h2>
<p>Many tools show proof on a page they host. It looks convincing, with a green tick and a date. Then the contract ends, or the company does, and the page is gone. An audit question can arrive years after the event, so this is worth settling on the first day.</p>
<p>We are a small company. A buyer who asks what happens if we disappear is asking a fair question, and "trust us" is a poor answer.</p>

<h2>What you need to hold</h2>
<p>To check a signed record alone, you need four things in a place you control:</p>
<ul>
<li><strong>The record and its proof.</strong> For us that is the receipt, its place in the log and the outside timestamps.</li>
<li><strong>The public keys.</strong> Ours, and a signed record of each agent key, with the list of cancelled keys at that date.</li>
<li><strong>The checker.</strong> A tool you would have to download later is one more thing that can be gone.</li>
<li><strong>The message itself.</strong> A receipt holds a fingerprint. By default we never see the text, so only you can keep it.</li>
</ul>
<p>With Enterprise, the first three arrive in your bucket with every scheduled export. The fourth is your part.</p>

<h2>Test it with the network off</h2>
<p>A continuity plan nobody has run is a guess. Ours is two pages, and it asks you to do one drill a quarter: turn the network off, open the checker, choose the newest export and add one real message.</p>
<p>We did the same before writing this. We ran the exporter with sample data, cut the network, and checked the folder with both the page and the command. Then we removed a file, edited one, swapped two and renamed an agent in the keys file. Each time the checker failed the folder and named the file.</p>

<h2>What still stops</h2>
<p>If we were gone you would get no new receipts and no news of keys cancelled after your last copy. The dashboard and shared links would stop. And a pass cannot show that a receipt was left off the list, because the list is what our service said at the time. We would rather you read that here than find it out later.</p>
<p>${LIMITS}</p>
<p>Next: <a href="/check-without-vernot.html">how to check without us</a>, or <a href="/audit-exports.html">how scheduled exports work</a>.</p>`,
};

export const CHECK_KIT_PAGES = SITE.checkKit ? [page] : [];
export const CHECK_KIT_POSTS = SITE.checkKit ? [post] : [];
/** For the agent instructions in llms-cloud.txt. */
export const checkKitAgentLine = () => (SITE.checkKit ? ` Each export also carries our public keys and an offline checker, so it can be checked if VERNOT Cloud is gone: ${SITE.url}/check-without-vernot.md` : "");
