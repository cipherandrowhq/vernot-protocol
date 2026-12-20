// Phase 2 feature posts (Jack, 6 Dec 2026). Built only with LAUNCH_FEATURES=1, like posts-features.mjs.
// Each describes only what its PR builds; posts on unmerged PRs carry a draft note that blocks a launch build.
import { SITE, OPEN_AS } from "./site.mjs";

const d = SITE.postDate;
const LIMITS = `<p class="small">VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. It signs with ML-DSA-44.</p>`;

export const PHASE2_POSTS = [
{
  slug: "wrap-any-mcp-server-signed-trail",
  title: "Wrap any MCP server in one command and get a signed trail",
  seoTitle: "MCP audit log in one command: wrap any MCP server with a signed trail",
  description: "Put one command in front of any stdio MCP server and every tool call and result goes into a signed, hash-chained trail on your machine. No code changes. Observe first, enforce signatures when you are ready.",
  summary: "No code changes and no key setup: a signed record of every tool call, a local viewer, shareable traces and an opt-in enforce mode.",
  date: d,
  tldr: `<p>Put <code>npx @vernotprotocol/mcp run --</code> in front of the command that starts any stdio MCP server. Your agent works as before, and every <code>tools/call</code> and result goes into a hash-chained trail on your machine, signed with ML-DSA-44. A local viewer shows the trail and checks every link. You can share a trace with the values removed. When you are ready, <code>--enforce</code> refuses any tool call that is not signed by a key you listed.</p>`,
  faq: [
    ["Do I have to change my MCP server or client code?", "No. You change the command in your client's MCP config. The wrapper sits between the client and the server over stdio. In the default observe mode it passes traffic through byte for byte."],
    ["Whose signature is on the trail?", "In observe mode, the wrapper's own key, made on first run in ~/.vernot/identity.json. That proves what passed through the wrapper and that the trail was not edited later. It does not prove which agent sent each call. For that, the agent signs its calls and you turn on --enforce."],
    ["Can I share a trail without sharing my data?", "Yes. The trail signs a salted SHA-256 digest of each argument and output, and keeps the values beside it. Export removes the values by default, and the signatures still check. The salt stops someone confirming a guessed value against a digest."],
    ["What does it not cover yet?", "Only stdio servers; HTTP (Streamable) servers go through the gateway. tools/call and its result are recorded and checked, and a signed tools/list gets a signed list back; other methods pass through unsigned. A Python (uvx) build of run and stamping trail records into the receipt log are not built yet."],
  ],
  body: `
<h2>One command</h2>
<p>For Claude Code, adding a filesystem server with a trail looks like this:</p>
<pre><code>claude mcp add files -- npx -y @vernotprotocol/mcp run -- npx -y @modelcontextprotocol/server-filesystem ~/Documents</code></pre>
<p>Other clients take the same command in their MCP config. A signing key is made on first use, and trails go to <code>~/.vernot/trails/</code> with owner-only file permissions. Trails hold tool arguments and outputs, so treat them like logs with data in them.</p>

<h2>What you get</h2>
<ul>
<li><b>A signed trail.</b> Every call and result, each record signed and chained to the one before, so an edited or deleted record shows.</li>
<li><b>A viewer.</b> <code>npx @vernotprotocol/mcp trail</code> opens a page on 127.0.0.1 with calls, results, errors and timings, which calls were unsigned, and a full chain check.</li>
<li><b>Shareable traces.</b> <code>export</code> writes a trace with values removed; <code>verify --key-id</code> checks it and pins whose key signed it.</li>
<li><b>A demo.</b> <code>npx @vernotprotocol/mcp demo</code> runs in under a minute: a changed argument, a flipped bit, a replay, a forged reply, a stripped signature and an edited trail are all caught.</li>
</ul>

<h2>From observing to enforcing</h2>
<p>Observe mode blocks nothing. The trail marks which calls arrived unsigned, which is what enforce mode would have refused. When those are gone, add <code>--enforce --peers peers.json</code>: a tool call then needs a valid VERNOT signature from a listed key, or it gets a JSON-RPC error and never reaches the server. The record is written before the call goes through. If you keep keys in AWS KMS, <code>--kms aws:&lt;key&gt;</code> signs there instead.</p>

<h2>Related</h2>
<p>Signing the tool list itself is covered in <a href="/blog/mcp-tool-poisoning-signed-tool-lists.html">MCP tool poisoning and rug pulls</a>. For HTTP servers and A2A, see <a href="/blog/sign-mcp-and-a2a-traffic.html">Sign MCP and A2A traffic</a>.</p>
${LIMITS}`,
},
{
  slug: "ai-agents-sign-up-people-confirm",
  title: "Your agent can sign you up. You still confirm.",
  seoTitle: "Agent sign-up for VERNOT Cloud: the agent prepares, a person confirms",
  description: "An AI agent can request a VERNOT Cloud sandbox for a person or prepare a plan change, through an open API. It never accepts terms or pays: a person confirms by email or in the dashboard.",
  summary: "What an agent can do on its own, the two steps that always take a person, and how a signed request shows which agent asked.",
  date: d,
  tldr: `<p>Agents are now asked to set up the tools they use. VERNOT Cloud lets an agent do the groundwork: read plans, get an Enterprise quote, request a sandbox for a person and prepare a plan change for an account. Two steps always take a person: accepting a contract and paying. A sandbox request only reaches our team after the person confirms by email, and a prepared plan waits in the dashboard until an owner confirms or discards it. An agent can sign its request, and with a delegation grant the dashboard shows who it acted for.</p>`,
  faq: [
    ["Can an AI agent buy VERNOT Cloud on its own?", "No. An agent can prepare a plan change, but an account owner confirms it in the dashboard, and payment goes through the normal checkout. An agent never accepts terms or pays."],
    ["How does an agent request a sandbox?", "It sends the person's email to the sandbox request endpoint. The person gets a confirmation email. Only after they confirm does the request reach our team, marked as asked by an agent and confirmed by email."],
    ["How do I know which agent prepared a change?", "If the agent sends its draft as a signed VERNOT message from one of the account's registered agent keys, the dashboard and the email name that agent. With a delegation grant, they also show whose grant it acted under. That proves which keys signed, not that a person approved."],
  ],
  body: `
<h2>What an agent can do</h2>
<ul>
<li>Read plans and planned prices, and get the same Enterprise quote the dashboard shows. No key needed.</li>
<li>Request a sandbox for a person, with their email. They confirm by email before anything happens.</li>
<li>With an account API key, prepare one plan change for that account. Owners get an email, and every dashboard page shows "Your agent prepared ...".</li>
</ul>

<h2>What always takes a person</h2>
<ul>
<li><b>Accepting a contract.</b> The DPA and SLA are accepted by an owner in the dashboard.</li>
<li><b>Paying.</b> The owner presses confirm and pays through the normal checkout. Invoices and larger orders wait for our team.</li>
</ul>
<p>A prepared change can be discarded by an owner and expires after 7 days. Requests are rate limited per IP, per email and per account.</p>

<h2>Signed requests</h2>
<p>Instead of plain JSON, an agent can send its draft as a signed VERNOT message from one of the account's registered keys. It is checked live and guarded against replay. If it carries a <a href="/blog/delegation-grants-signed-limits-for-agents.html">delegation grant</a>, the grant's limits apply to the content, so a grant can cap, say, the number of seats an agent may ask for.</p>
<p>The routes are listed in the <a href="/openapi.json">OpenAPI description</a> and in <a href="/llms.txt">llms.txt</a> under "For agents". ${SITE.cloudOpen ? `VERNOT Cloud is ${OPEN_AS}, paid plans included.` : `VERNOT Cloud opens ${SITE.cloudOpens}; paid plans stay closed until then.`}</p>
${LIMITS}`,
},
{
  slug: "live-view-see-a-signed-message-refused",
  title: "Live view: watch a forged message get refused in your own industry",
  seoTitle: "See signed AI agent messages checked live: forged, edited and replayed messages refused",
  description: "Live view in the VERNOT Cloud dashboard plays a signed message out in a scene for your industry: robotics, freight, finance, insurance or crypto. Forge it, change it or replay it, and watch the real checks refuse it.",
  summary: "A robot arm, a gate, a transfer, a claim and a wallet, each moving only on a message that passes real ML-DSA checks.",
  date: d,
  tldr: `<p>Live view is a page in the VERNOT Cloud dashboard. Pick your industry and a signed message plays out in a scene: a robot arm moves a tote, a load is released to the carrier, a treasury transfer goes through, a claim is stamped paid, tokens leave a cold vault. Then try to break it: forge the signature, change the message in transit or replay the last one. Every message is really signed with ML-DSA-44 and really checked in your browser, and the scene only shows what the checks decided.</p>`,
  faq: [
    ["Is Live view a simulation?", "The scenes are illustrations; the cryptography is real. Each message is signed with ML-DSA-44 and checked in the browser by the same checker as the public site. The inspector lists the actual check results."],
    ["Can I check my own agent's messages there?", "Yes. Paste a message your agent signed into the check box and it runs through the same checks."],
    ["Which industries have scenes?", "Robotics, freight, finance, insurance and crypto, plus a plain accepted or refused tray for any other agents."],
  ],
  body: `
<h2>Four buttons in each scene</h2>
<ul>
<li><b>Send a signed message.</b> The checks pass and the scene acts.</li>
<li><b>Forge the signature.</b> Refused: the signature does not match.</li>
<li><b>Change it in transit.</b> Refused: one changed byte breaks the signature.</li>
<li><b>Replay the last one.</b> Refused: the receiver has seen that message id.</li>
</ul>

<h2>Why show it this way</h2>
<p>"Post-quantum signed messages" is abstract. A truck that does not leave because its handoff was edited is not. The scenes are built so a security lead and an operations lead can watch the same thing and agree on what happened.</p>

<h2>Where to find it</h2>
<p>Live view is in the <a href="${SITE.cloud}/">VERNOT Cloud</a> dashboard${SITE.cloudOpen ? "" : `, which opens ${SITE.cloudOpens}`}. The same checks run on this site in the <a href="/checker.html">checker</a> today. Examples for each industry are on <a href="/industries.html">Examples by industry</a>.</p>
${LIMITS}`,
},
{
  slug: "keep-agent-receipts-longer-than-7-years",
  title: "Keep your AI agent receipts for up to 25 years",
  seoTitle: "Keep AI agent audit receipts longer than 7 years: locked archive retention",
  description: "VERNOT Cloud keeps every receipt at least 7 years. Enterprise accounts can keep theirs up to 25, in a locked archive copy that nobody can delete early. $2 per 1M receipts a month for each extra year.",
  summary: "A separate locked copy of your receipts for 8 to 25 years, priced by the receipts you make and the years you pick.",
  date: d,
  tldr: `<p>Every VERNOT Cloud account keeps its receipts at least 7 years. Enterprise accounts can raise that to any whole number of years from 8 to 25. We copy your receipts to a second archive under a lock for the years you chose. It costs $2 per 1M receipts a month for each year past 7, at least $50 a month, billed with your stamps. The lock cannot be shortened or removed early, not even if you delete your account.</p>`,
  faq: [
    ["What exactly is kept for longer?", "The receipt records for your stamps: hashes, key ids, results and times. Never message text, names or email addresses. They are copied to a locked archive outside our main storage."],
    ["Can I shorten it later, or delete the records?", "No. The lock is a compliance mode lock: neither we nor our cloud account owner can remove the records before the date. Lowering the setting changes later stamps only, and deleting your account does not delete locked receipts. This is the point of the service."],
    ["How is it billed?", "Once a month, with your receipts, as its own line: receipts made that month, times the years past 7, times $2 per 1M, with a $50 monthly minimum. Only Enterprise accounts can buy it."],
    ["Does it cover stamps I made before I turned it on?", "No. It covers stamps made from the day you set it. Everything is still kept 7 years."],
  ],
  body: `
<h2>Why more than 7 years</h2>
<p>Some records outlive the seven year default: long contracts, financial and insurance disputes, regulated industries. A receipt is only useful if it is still there when the dispute arrives.</p>

<h2>How it works</h2>
<ul>
<li>An owner of an Enterprise account picks 8 to 25 years in the dashboard under "Keep receipts longer".</li>
<li>Each hour, new receipts for your account are copied to a separate archive folder with a lock for those years.</li>
<li>Each month, your bill gets one retention line: receipts made, times extra years, times $2 per 1M, at least $50.</li>
</ul>

<h2>What cannot be undone</h2>
<p>A lock set for 15 years stays 15 years. If you lower the setting, later stamps use the new number, and the ones already locked stay locked. If you delete your account, we delete what we can, but locked receipts stay until their date. They hold hashes, never message text.</p>
<p>Plain English, not yet reviewed by a lawyer.</p>
${LIMITS}`,
},
];
