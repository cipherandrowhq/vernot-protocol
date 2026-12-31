// "Unlimited protected agents on every plan": the 30 December 2026 price change, for customers.
import { existsSync } from "node:fs";
import { SITE } from "./site.mjs";

const C = SITE.cloud, SLUG = "unlimited-protected-agents-every-plan";
export const AGENTS_DATE = "2026-12-30";

export const UNLIMITED_AGENTS_POSTS = SITE.agentControls && existsSync(new URL("../../../src/vernot/portal/agentControls.ts", import.meta.url)) ? [{
  slug: SLUG,
  title: "Unlimited protected agents on every plan",
  seoTitle: "Unlimited protected AI agents on every VERNOT Cloud plan",
  description: "VERNOT Cloud no longer limits or charges for protected agents. Every plan, Free included, can put rules, approvals and a kill switch on every agent. You pay only for use.",
  summary: "Rules, approvals and a kill switch for every agent you run, on every plan. No limit and no price per agent.",
  date: AGENTS_DATE,
  tldr: `<p>Every VERNOT Cloud plan, Free included, now covers <strong>unlimited protected agents</strong>. There is no limit and no price per agent. Receipt prices are the same as before.</p>`,
  faq: [
    ["Do I need to do anything?", "No. A gateway that is already running picks this up at its next report to VERNOT Cloud, about once a minute. You don't need a new download."],
    ["Did receipt prices change?", "No. The first 10,000 receipts each month are free, then $1.00 per 1,000, less at volume."],
    ["Were agents that only get receipts ever limited?", "No plan ever limited them or charged for them. The old limit was only for agents protected by the gateway."],
    ["Is there any limit left?", "Only one against abuse, on how many agent names and keys one account can register. It starts at 1,000 names, and we raise it if you ask."],
    ["What does Enterprise add now?", "SSO, KMS managed keys, the compliance pack, instant signing and a service level agreement, with 1,000,000 receipts a month included."],
  ],
  body: `
<h2>What changed</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Plan</th><th>Protected agents before</th><th>Now</th></tr></thead>
<tbody>
<tr><td data-l="Plan">Free</td><td data-l="Before">3</td><td data-l="Now"><strong>Unlimited</strong></td></tr>
<tr><td data-l="Plan">Pay as you go</td><td data-l="Before">25, then $6 a month each</td><td data-l="Now"><strong>Unlimited</strong></td></tr>
<tr><td data-l="Plan">Enterprise</td><td data-l="Before">50, then $6 a month each</td><td data-l="Now"><strong>Unlimited</strong></td></tr>
</tbody></table></div>
<p>A protected agent is one whose calls go through your <a href="/gateway.html">VERNOT gateway</a>. The gateway checks each call against your rules before it goes out. It can refuse the call, hold it for a person, or stop the agent.</p>

<h2>Why</h2>
<p>A price per agent gives you a reason to leave some agents without rules. The agent you skip is the one that can cause trouble. Safety should not depend on a head count, so now it doesn't.</p>

<h2>What you pay for</h2>
<p>Use. Each receipt is a signed record that anyone can check, kept for 7 years. The first 10,000 a month are free. <a href="${C}/pricing.html">See prices</a>.</p>

<h2>Put rules on the rest of your agents</h2>
<ol>
<li>Send each agent's calls through your gateway.</li>
<li>Start by watching. The gateway notes what your rules would have stopped, and blocks nothing.</li>
<li>Turn blocking on when the list looks right.</li>
</ol>
<p><a href="${C}/agent-controls/quick-start.html">Quick start for agent controls</a>.</p>`,
}] : [];

/** On top of What's new. */
export const AGENTS_NEWS = UNLIMITED_AGENTS_POSTS.length ? `<h2>VERNOT Cloud: unlimited protected agents (30 December 2026)</h2>
<p>Every plan, Free included, now covers unlimited protected agents, at no extra charge. Receipt prices did not change. <a href="/blog/${SLUG}.html">Read the post</a>.</p>
` : "";
