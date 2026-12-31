// Post for the API keys page in VERNOT Cloud (src/auth/vernotKeys.ts, src/vernot/portal/apiKeys.ts). On since that page
// went live, 30 Dec 2026. API_KEYS_PAGE=0 hides it.
import { SITE } from "./site.mjs";

const d = "2026-12-30";

export const API_KEYS_POSTS = process.env.API_KEYS_PAGE !== "0" ? [
{
  slug: "rotate-an-ai-agent-api-key-without-downtime",
  title: "Rotate an AI agent's API key without downtime",
  seoTitle: "How to rotate an AI agent's API key without downtime | VERNOT Cloud",
  description: "VERNOT Cloud now shows when each API key was last used, lets you set an end date and allowed addresses, and rotates a key while the old one keeps working for up to 7 days.",
  summary: "Make the new key, deploy it, watch the old one go quiet, then stop it. The API keys page now does the watching for you.",
  date: d,
  tldr: `<p>The hard part of rotating an API key is knowing when the old one is safe to stop. The API keys page in VERNOT Cloud now gives you a new key while the old one keeps working for 1 hour, 24 hours, 3 days or 7 days, and tells you if anything used the old key after the swap. Each key also shows when it was last used, can expire, and can be limited to your own addresses. It is on every plan.</p>`,
  faq: [
    ["What happens to my receipts when I rotate an API key?", "Nothing. The API key only lets your code ask for stamps. Your agent's signatures come from its own signing key, so every receipt you already have still verifies."],
    ["How long can the old key keep working?", "1 hour, 24 hours, 3 days or 7 days. You can give it more time later, at most 7 days from that moment. If a key has leaked, choose Stop it now: it is refused everywhere within about a minute."],
    ["Does noting the last use slow down stamping?", "It is saved after your request is answered, and at most every 10 minutes for each key, so your request never waits for it."],
    ["Do keys expire by default?", "No. A key you make in the dashboard lasts until you revoke it, unless you pick an end date. Keys that the VERNOT setup command makes last 90 days and renew themselves while they are in use."],
  ],
  body: `
<h2>Why old keys stay around</h2>
<p>Everyone agrees that API keys should be replaced now and then. Few teams do it, because nobody is sure what still uses the old one. A forgotten batch job reads the same key as the main service, someone revokes it on a Friday, and the job stops.</p>
<p>For an agent that signs its work the cost is quiet: the agent carries on, and its receipts stop.</p>
<h2>Swap first, stop later</h2>
<ol>
<li><strong>Rotate.</strong> On the API keys page, open Manage, choose Rotate and pick how long the old key should keep working. You get a new key with the same name, rights and allowed addresses. It is shown once.</li>
<li><strong>Deploy.</strong> Put the new key where your agents read <code>VERNOT_API_KEY</code>. Both keys work, so services can move one at a time.</li>
<li><strong>Look.</strong> The old key sits under the new one with its end time. If something used it after the swap, it says <strong>Still in use</strong>, with the time.</li>
<li><strong>Stop it, or let it end.</strong> If you find one more service, give it more time instead.</li>
</ol>
<h2>What else is on the page</h2>
<div class="scroll"><table><thead><tr><th scope="col">Setting</th><th scope="col">What it does</th></tr></thead><tbody>
<tr><td>Last used</td><td>When we last accepted the key, up to about 10 minutes behind</td></tr>
<tr><td>End date</td><td>7, 30, 90 or 180 days, a year, or never. If the key is in use, you get an email 7 days and 1 day before</td></tr>
<tr><td>Allowed addresses</td><td>Up to 20 IPv4 or IPv6 addresses or ranges. Requests from anywhere else are refused</td></tr>
</tbody></table></div>
<h2>An API key is not a signing key</h2>
<p>VERNOT uses two kinds of key, and it helps to keep them apart. The signing key makes the tamper-evident signature on each message. It stays on your machine and we never see it. The API key only tells VERNOT Cloud which account is asking for a stamp, and we store just a hash of it.</p>
<p>So replacing an API key is routine. It changes no signature and no receipt. Replacing a signing key is a bigger step, covered in <a href="/keys.html">keys and the registry</a>.</p>
<h2>What it does not do</h2>
<ul>
<li>It does not rotate keys on a schedule. You choose when, and you deploy the new one.</li>
<li>Last used is a time, not a list of requests.</li>
<li>A stopped key can take about a minute to be refused in every region.</li>
</ul>
<p>The full guide is <a href="${SITE.cloud}/api-keys.html">API keys in VERNOT Cloud</a>.</p>
<p class="small">By John Nowlan, Cipher &amp; Row. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
] : [];

export const API_KEYS_NEWS = API_KEYS_POSTS.length ? `<h2>VERNOT Cloud: safer API keys (30 December 2026)</h2>
<p>Each API key shows when it was last used, can have an end date, and can be limited to your own addresses. Rotate a key and the old one keeps working for up to 7 days. On every plan. <a href="/blog/${API_KEYS_POSTS[0].slug}.html">Read the post</a>, or <a href="${SITE.cloud}/api-keys.html">open the guide</a>.</p>
` : "";
