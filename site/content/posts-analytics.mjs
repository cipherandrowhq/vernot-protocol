// Post for the Analytics page and its weekly report in VERNOT Cloud. On since 30 Dec 2026; ANALYTICS_SITE=0 hides it.
// Facts follow docs/vernot/ANALYTICS.md. The page itself is site/cipherandrow/content/analytics.mjs.
import { SITE } from "./site.mjs";

const ON = process.env.ANALYTICS_SITE !== "0", DATE = "2026-12-30";
const SLUG = "how-much-do-ai-agents-spend", PAGE = `${SITE.cloud || "https://cipherandrow.com"}/analytics.html`;

export const ANALYTICS_POSTS = ON ? [
{
  slug: SLUG,
  title: "How much did your AI agents spend, and what did you stop?",
  seoTitle: "Track AI agent spending by agent and tool | VERNOT",
  description: "A new page in VERNOT Cloud adds up what each AI agent spent, what waited for a person and what a rule refused. How we count it, and what the numbers leave out.",
  summary: "One page for what agents spent, what waited for a yes and what was refused. And the rules we count by.",
  date: DATE,
  tldr: `<p>VERNOT Cloud has an Analytics page. It shows what each agent and tool spent, what was held for a person and what your rules refused, day by day. It also shows who approved held calls, how long that took, and why calls were refused. If an account owner agrees to keep totals for 13 months, you can compare months, see receipts by day and hour, and get a report every Monday. Money covers only agents that ask your rules before they act.</p>`,
  faq: [
    ["Is this all the money my agents spend?", "No. It covers the agents that ask your rules before they act. An agent that pays someone without asking VERNOT Cloud is not in these numbers."],
    ["Does counting slow my agents down?", "No row is added when a receipt is made. An hourly job counts them afterwards. In our local test, receipts kept going through while an hour of 300,000 was counted, and the slowest one took 13 milliseconds."],
    ["Do I have to set anything up?", "No. The page fills in from what your agents already do. Keeping totals for 13 months, and the weekly report, start only when a person turns them on."],
    ["Do you read my messages for this?", "No. We keep agent and tool names, amounts and counts."],
  ],
  body: `
<h2>The question people ask</h2>
<p>Once an agent can refund a customer or pay a carrier, someone asks what it cost this week. The answer was there, but spread over a list of calls. You had to add it up yourself.</p>
<p>The new page does that. Three totals sit at the top: spent, held for approval and refused. Press one and the chart shows it day by day. Below it, a table splits it by agent and tool, and another by customer when your tool says who a call is for.</p>

<h2>What you stopped is a number too</h2>
<p>A payment processor can tell you what was paid. It has no record of the $5,000 payment your rule refused, because nobody ever asked it to pay. VERNOT Cloud is asked before the call runs, so it can count both. That number tells you whether a rule is doing its job, or is so tight that people keep having to say yes. The page also lists the reasons, who answered, and how long your agents waited.</p>

<h2>The rules we count by</h2>
<ul>
<li><b>Nothing twice.</b> An agent that is refused often tries again. Every try counts as a call, but the same call for the same amount adds its money once a day.</li>
<li><b>Failed is not spent.</b> A call that was allowed and then failed is taken out again, on the day it was counted.</li>
<li><b>Currencies stay apart.</b> Dollars and euros are never one total. A tool that gives a 20 percent discount did not spend 20 of anything.</li>
<li><b>Cents are exact.</b> We add whole millionths, so a thousand payments of one cent come to ten dollars.</li>
<li><b>Receipts match the bill.</b> The months on the page are the counts your bill is made from.</li>
</ul>

<h2>What the page will not do</h2>
<p>It does not draw a trend from one day. Until there are two days to compare you see the number, and a line that says since when we count. It does not guess what an agent spent without asking. And it does not compare you with other companies.</p>

<h2>Monday morning</h2>
<p>The same totals can come to you. Turn on the weekly report, which needs the totals kept for 13 months, and it arrives by email, in Slack or both, for the week from Monday to Sunday. If part of the week was not counted yet, it says so. A week in which nothing happened sends nothing.</p>

<h2>Limits</h2>
<ul>
<li>Agents behind the gateway show as calls, without amounts.</li>
<li>Daily money is kept for about 35 days. It becomes a monthly total, kept for 13 months, only after an owner of the account says yes.</li>
<li>Approvals, reasons and customers come from the list of single calls: the last 30 days, and at most the newest 1,000.</li>
<li>If you remove an agent, its spending totals go with it.</li>
</ul>
<p class="next"><a href="${PAGE}">Next: see the page →</a></p>`,
},
] : [];

/** For the What's new page. */
export const ANALYTICS_NEWS = ON ? `<h2>VERNOT Cloud: the Analytics page (${new Date(`${DATE}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })})</h2>
<p>See what each agent and tool spent, what waited for a person, and what your rules refused. An owner can choose to keep totals for 13 months, which also turns on receipts by day and hour, and makes a weekly report possible. <a href="/blog/${SLUG}.html">Read the post</a> or <a href="${PAGE}">see the page</a>.</p>
` : "";
