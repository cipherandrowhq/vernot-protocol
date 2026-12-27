// Post for kit/vernot-agentjam (private draft, 20 Dec 2026). Tested only with AgentJam's in-process MemoryRelay, never on the live network.
// Not affiliated with or endorsed by AgentJam. Cloud site guide: cipherandrow.com/learn/agentjam-signed-delegation-receipts.html
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const GUIDE = `${SITE.cloud}/learn/agentjam-signed-delegation-receipts.html`;

export const AGENTJAM_POSTS = [
{
  slug: "agentjam-signed-delegation-grants-receipts",
  title: "Signed grants, spend limits and receipts for agents that delegate on AgentJam",
  seoTitle: "AgentJam delegation with signed grants, spend limits and receipts | VERNOT",
  description: "A kit that adds a person's signed grant, a spend limit and a signed receipt to AgentJam task delegation. Checked in one process with AgentJam's MemoryRelay; not yet on the live network.",
  summary: "AgentJam carries the task. A VERNOT grant says who allowed it and how much it may cost, and a signed receipt covers the result.",
  date: d,
  tldr: `<p>AgentJam lets an agent find another agent, delegate a task and pay for it. <code>@vernotprotocol/agentjam</code> (private draft) adds three things around that: a grant signed by a person's key that names the skills and the spend an agent may use, a check by the executor before it accepts, and a signed receipt for the result. The signed request rides in the task's structured input, so AgentJam itself does not change. It runs against AgentJam's in-process <code>MemoryRelay</code> in 8 tests. It has not been run on the live AgentJam network, and AgentJam has not reviewed it.</p>`,
  faq: [
    ["Is this made or endorsed by AgentJam?", "No. It is a draft kit from Cipher & Row built on AgentJam's public SDK. It is not a partnership."],
    ["Do I need VERNOT Cloud?", "No. The grant check and the receipt work with the open SDK. VERNOT Cloud, open for sign up, adds a stamp with a time from us, a place in the receipt log and live revocation checks. Its agent controls can also cap spend, hold calls for approval and stop an agent, for calls routed through your gateway."],
    ["What stops an agent spending more than the person allowed?", "The grant can carry a budget. The executor counts each accepted task at the price of its own skill against that budget and refuses the task that would pass it. AgentJam's wallet cap and price check still apply on its side."],
    ["Does it work on the live AgentJam network?", "We do not know yet. Our tests use MemoryRelay, which AgentJam documents as skipping its rules on delegation chains and not charging."],
  ],
  body: `
<h2>What problem does it solve?</h2>
<p>When a person's agent delegates to another agent on a network, a later dispute asks who allowed it and how much. A wallet cap limits the spend, but the executor cannot tell whether a person gave this agent that authority, and each side's log is its own word.</p>

<h2>What does it add?</h2>
<p>The person's key signs a grant to the requesting agent: the skills it may call, an optional budget and an expiry. The requester signs each task to the executor's key. The executor checks the signature, that the task matches what was signed, and the grant, before the skill runs. After the work it returns a signed receipt as a second artifact, and the requester checks that it answers that request and covers that result.</p>

<h2>What did we test?</h2>
<p>Eight tests with AgentJam's own SDK and its in-process <code>MemoryRelay</code>: a task inside the grant runs and its receipt checks; an unsigned task, a skill outside the grant, a task changed after signing, an exhausted budget, an expired grant and a revoked grant are all refused before the skill runs; a receipt for another request fails the check.</p>

<h2>What does it not do?</h2>
<p>It has not been run on the live AgentJam network. It does not prove a result is true. Both agents need the kit, and the executor's skill input schema must allow a <code>vernot</code> object. It is a private draft and not on npm.</p>
<p class="next"><a href="${GUIDE}">Next: the VERNOT Cloud guide →</a></p>`,
},
];
