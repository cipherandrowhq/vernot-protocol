// Agent controls post: closed, paid Phase 2 code, so this file stays out of the open export (manifest excludePatterns).
// Builds unless AGENT_CONTROLS=0, like the cipherandrow agent-controls pages.
// Facts follow site/cipherandrow/content/controls.mjs; no prices, no audit claims, never say the firewall stops prompt injection.
import { SITE } from "./site.mjs";
import { POSTS_ON } from "../lib/refusal-receipts.mjs";

const on = SITE.agentControls;
const C = `${SITE.cloud}/agent-controls`;

const POST = {
  slug: "agent-controls-guardrails-kill-switch-undo-firewall",
  title: "Agent controls: guardrails, a kill switch, undo and a firewall for AI agent tool calls",
  seoTitle: "Agent controls for AI agents: guardrails, approvals, kill switch, soft undo and intent firewall",
  description: "Rules your own gateway applies to an agent's tool calls before it signs and sends them: effect classes and caps, held calls for a signed approval, a kill switch on your own root key, a short undo window and an intent firewall. Deterministic, no model in the loop.",
  summary: "Deterministic rules in your own gateway that decide whether an agent's tool call may go, before it is signed and sent.",
  date: SITE.postDate,
  tldr: `<p>Agent controls are extensions to the open VERNOT gateway. They run in your network and check each outbound tool call before it is signed: guardrails cap calls, writes and spend per session and hold irreversible calls for a signed approval; a kill switch lets your own root key revoke the gateway; soft undo holds a call for 10 to 60 seconds and can rewind supported writes; an intent firewall checks written rules on every call. Every control starts off, and each has a shadow mode that records what it would do without blocking.</p>`,
  faq: [
    ["Does it stop prompt injection?", "No. A hijacked agent that stays inside your rules gets through. The controls limit what any agent can do, hijacked or not."],
    ["Can it undo a payment or a sent email?", "No. Nothing that has already left can be called back. Mark those tools irreversible so they wait for a signed approval."],
    ["Does VERNOT Cloud see our tool calls?", "Not the calls themselves. The controls run in your own gateway, and no payload, amount or recipient leaves it. A gateway linked to VERNOT Cloud reports counts per agent and, for held, approved and blocked calls, the time, route, tool name and reason. With blind mode on, those names are sent as hashes."],
    ["Is there a model deciding?", "No. Rules are written by people and checked at start up. The same call gets the same decision."],
  ],
  body: `
<h2>Where it sits</h2>
<p>An agent sends a JSON, MCP <code>tools/call</code> or A2A call to your gateway. The controls run in a fixed order: control plane, guardrails, soft undo, intent firewall, then the flight recorder. A call refused by any of them is never signed or sent. A call that passes is signed with the gateway's ML-DSA-44 key, and the decision travels with it as signed metadata.</p>

<h2>Guardrails and approvals</h2>
<p>You give each tool a class: read only, reversible write or irreversible commit. A tool you have not listed counts as irreversible. Caps limit calls, writes and spend per session. Irreversible calls wait for a signed approval from a key you named. A circuit breaker freezes a runaway session, and only the operator can unfreeze it. <a href="${C}/guardrails.html">Guardrails</a></p>

<h2>Kill switch</h2>
<p>Your root key stays in your own KMS or HSM and grants the gateway a short delegation. One signed revocation stops the gateway from signing, sending or accepting anything, except an operator rewind of what the agent did. There is no un-revoke: the way back is a new key and a new delegation. The stop is saved beside the config by default, so a restart does not undo it. <a href="${C}/kill-switch.html">Kill switch</a></p>

<h2>Soft undo</h2>
<p>A hold queue gives an operator 10 to 60 seconds to cancel a call before it leaves. Rollback rewinds a session's supported writes, newest first, and stops rather than overwrite a later change. It covers calls the gateway routes to an adapter (GitHub, Slack, Linear, HubSpot in the config file; Postgres in code), off unless you set it. Rewinding finished writes is an Enterprise extra, $250 a month per system. There is no one click undo. <a href="${C}/undo.html">Soft undo</a></p>

<h2>Intent firewall</h2>
<p>Rules a person wrote, checked on every tool call, deny by default when enforcing. An allowed call can carry a one use capability bound to its exact payload, and every decision can go into a signed, hash chained log. <a href="${C}/firewall.html">Intent firewall</a></p>

<h2>Two tokens</h2>
<p>The agent and the operator hold different tokens, and each is refused where the other belongs, so an agent cannot lift its own controls.</p>

<h2>Limits</h2>
<ul>
<li>No prompt injection detection.</li>
<li>No recall of anything already sent.</li>
<li>You decide what each tool does; the gateway cannot tell.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>The core controls come with every <a href="${SITE.cloud}/">VERNOT Cloud</a> plan. <a href="${C}/index.html">All agent controls</a>.</p>`,
};

const LICENCE_POST = {
  slug: "agent-controls-plans-licence-protected-agent-limits",
  title: "Agent controls plans: the Free limit of 3 protected agents and the signed licence your gateway checks",
  seoTitle: "Agent controls plans and limits: 3 free protected agents, a signed licence checked by your gateway",
  description: "How agent controls are limited by plan: Free guards 3 protected agents a month, and your gateway checks a signed VERNOT Cloud licence for its agent cap, rollback adapters and bring your own keys.",
  summary: "Free guards 3 protected agents a month. A signed licence from VERNOT Cloud tells your own gateway its plan, and the gateway enforces it offline.",
  date: SITE.postDate,
  tldr: `<p>Agent controls run in your own gateway, so Cloud cannot block a call itself. Instead, each accepted report returns a signed licence that lasts 14 days. It names the plan, the protected agents a month the gateway may guard, and the add-ons you have. The gateway checks the signature against a public key you pin, and enforces the limits itself. Free guards 3 protected agents a month; pay as you go has no cap; Enterprise includes 50 and offers rollback adapters and bring your own keys as extras.</p>`,
  faq: [
    ["What happens to a fourth agent on Free?", "Its calls are refused with 402 licence_agent_cap, and Cloud records only 3. Upgrade to pay as you go to protect more."],
    ["What if the gateway cannot reach Cloud?", "With no valid licence it runs as Free and never blocks calls only because Cloud is unreachable. A gateway that is not linked to a plan has no cap."],
  ],
  body: `
<h2>How it works</h2>
<p>Set <code>cloud.licenceKey</code> in the sidecar config to the licence public key shown on the Agent controls page of your dashboard. Each report your gateway sends to VERNOT Cloud comes back with a signed licence. The sidecar verifies it offline against that key.</p>
<h2>What it limits</h2>
<ul>
<li><b>Protected agents:</b> an agent that makes at least one guarded call in a month counts. A new agent past the cap is refused with <code>402 licence_agent_cap</code>. An agent only watched in shadow mode is free.</li>
<li><b>Rollback adapters:</b> only as many as the licence grants. Rewinding records you already have always works, even after a downgrade.</li>
<li><b>Bring your own keys:</b> delegation from your own root key needs it in the plan. The kill switch on your roots stays free.</li>
</ul>
<h2>Limits</h2>
<ul>
<li>A gateway without the pinned key is not capped: it is not linked to a plan.</li>
<li>Firewall alerts are not built yet.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>See <a href="${C}/get-the-sidecar.html">Get the sidecar</a> and the <a href="${C}/sidecar-config.html">config reference</a>.</p>`,
};


const SETUP_POST = {
  slug: "agent-controls-approve-from-mcp-clients-revoke-command-firewall-config",
  title: "Agent controls for MCP clients: approval ids in the call, a revoke command, a clearer reason for unlisted tools",
  seoTitle: "Agent controls update: retry approved calls from MCP clients, vernot-gateway revoke, firewall in the sidecar config",
  description: "What changed in the VERNOT agent controls sidecar: the approval id and session can ride in an MCP call's params._meta, a vernot-gateway revoke command signs the kill switch, unlisted tools get their own reason, and the firewall is a config member.",
  summary: "MCP clients with static headers can now retry a held call, the kill switch has a command, and the sidecar config gained the firewall.",
  date: SITE.postDate,
  tldr: `<p>Five gaps from testing agent controls as a new customer are closed. An MCP client that keeps static headers can send the session and the approval id in the call's <code>params._meta</code>. <code>vernot-gateway revoke</code> signs and posts a kill from your root key file. A tool your policy never names is held with <code>unlisted_tool_needs_approval</code>, so a typo reads differently from a tool you classed as irreversible. The sidecar config has a <code>firewall</code> member for checks on outbound calls, and the sidecar can be downloaded from the dashboard.</p><p><b>Update, 17 Dec 2026:</b> the sidecar can now rewind too, when you set it up. <code>undo.rollback</code> in the config file routes calls on a <code>local</code> out route through a GitHub, Slack, Linear or HubSpot adapter, so their supported writes can be rewound. Off unless configured.</p>`,
  faq: [
    ["Does the sidecar rewind writes?", "Since 17 Dec 2026, yes, for supported writes on calls it routes to an adapter (GitHub, Slack, Linear, HubSpot) set in undo.rollback. Without that it holds and cancels only, and POST /v1/undo/rewind answers 501 rollback_not_configured. Postgres rollback is set up in code."],
    ["Where does an MCP client put the approval id?", "In the call's params._meta as vernot/approval, with vernot/session for the session. The header vernot-approval still works and wins when both are set."],
    ["Does the firewall stop prompt injection?", "No. It applies the rules a person wrote to each outbound call and records the decision. A hijacked agent that stays inside the rules gets through."],
  ],
  body: `
<h2>Retry an approved call from an MCP client</h2>
<p>A held call answers with an <code>approval_id</code> in its body. Libraries such as the official MCP SDKs keep their headers fixed, so the retry used to need a wrapper. The retry can now carry <code>{ "vernot/approval": "&lt;id&gt;", "vernot/session": "&lt;session&gt;" }</code> in <code>params._meta</code>. The id still works once, for the same session, tool and payload. A person still gives the answer, in Slack, the gateway console or the command line.</p>
<h2>Revoke from the command line</h2>
<p><code>vernot-gateway revoke --root root.json --key-id &lt;key&gt; --post https://your-gateway:8787</code> reads the gateway's key, signs the revocation with your root key and posts it. Every request is refused from the next one on. The stop is saved beside the config by default, so a restart does not undo it. <a href="${C}/kill-switch.html">Kill switch</a></p>
<h2>A reason for tools you have not named</h2>
<p><code>unlisted_tool_needs_approval</code> means the policy never names the tool or its route. <code>irreversible_needs_approval</code> means it does. A route-wide entry names every tool on that route.</p>
<h2>Download from the dashboard</h2>
<p>Owners and admins of an account with agent controls can download the sidecar from <b>Agent controls</b>, <b>Get the sidecar</b>, with its version and SHA-256. It is served from a private bucket to signed in team members only, and each download is logged. <a href="${C}/get-the-sidecar.html">Get the sidecar</a></p>
<h2>Firewall in the config file</h2>
<p>The <code>firewall</code> member takes a policy and optional capability settings and signs with the gateway's own key. <a href="${C}/sidecar-config.html">Config reference</a></p>
<h2>Limits</h2>
<ul>
<li>Rewind covers only supported writes on calls routed to an adapter, and only when <code>undo.rollback</code> is set. No one click undo.</li>
<li>Capability checks on inbound routes are still set up in code.</li>
<li>Controls apply only to calls routed through the gateway.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>`,
};

const REFUSAL_POST = {
  slug: "signed-refusal-receipts-prove-what-an-ai-agent-was-stopped-from-doing",
  title: "Signed refusal receipts: proof of what your AI agent was stopped from doing",
  seoTitle: "Signed refusal receipts for AI agents: a stamped record when a tool call is refused or held",
  description: "When the agent controls gateway refuses or holds a tool call, it can sign and stamp a receipt of the refusal, with hashes and ids only, and hand it back in the refusal answer.",
  summary: "A signed record, stamped when stamping is on, that your gateway refused or held a call, so you can show a stop as well as a go.",
  date: "2026-12-24",
  tldr: `<p>Receipts for allowed calls prove what an agent did. Refusal receipts prove what your gateway stopped. Turn on <code>refusalReceipts</code> and each call that the guardrails or the intent firewall refuse or hold gets a signed message from the gateway's key, stamped too when stamping is on. The message names the call by its payload hash, tool, route, session and the reason or rule, never its content. The answer to the agent carries the signed envelope. It is off by default and changes no wire format.</p>`,
  faq: [
    ["What is in a refusal receipt?", "A signed VERNOT message of the existing error type, with content vernot-refusal and metadata: refused or held, which control decided (guard or firewall), the reason code, the SHA-256 of the call's payload, the route, and where they apply the tool, session, firewall rule, effect class and approval id. No arguments and no call content."],
    ["How do I get it?", "Set refusalReceipts to true on the gateway. A refused JSON call answers with refusal_receipt in its body. A refused MCP or A2A call carries it in error.data.refusal_receipt. With stamping on, the answer also carries the vernot-stamp header, and in required stamp mode a vernot-receipt pointer."],
    ["Does a stamp failure let the call through?", "No. The call is refused either way. If the receipt cannot be signed or stamped, the refusal answer is sent without a stamp, and the audit log notes it."],
    ["What does it prove?", "That this gateway key signed a refusal of a call with this payload hash, and, once stamped, that the record existed by the witnessed time. It does not prove the agent never got the action done another way, or that your rules were the right ones."],
  ],
  body: `
<h2>Why a record of a refusal</h2>
<p>Most logs show what happened. A reviewer, an insurer or a regulator also asks what could have happened and did not: the payment that was held, the delete that the firewall refused. The flight recorder already writes each decision into a signed local chain. A refusal receipt is the same fact as a standalone signed message you can hand to someone. With stamping on, its time does not depend on your clock.</p>
<h2>What the agent gets back</h2>
<pre><code>HTTP 403
{ "error": "guard_denied", "reason": "cap_calls",
  "refusal_receipt": { "format": "NQ2", "key_id": "...", "wire": "..." } }</code></pre>
<p>A held call answers 202 with the same member beside the approval id. Verify the envelope with the gateway's public key like any VERNOT message.</p>
<h2>What is in it</h2>
<ul>
<li>Whether the call was refused or held, and which control decided.</li>
<li>The reason code, and the firewall rule or guard effect class where there is one.</li>
<li>The SHA-256 of the call's payload, so a payload you keep can be matched to it later.</li>
<li>Route, tool, session and, for a hold, the approval id.</li>
</ul>
<h2>Limits</h2>
<ul>
<li>Only refusals by the guardrails and the intent firewall. The kill switch, soft undo, size limits, plan limits and a failed recorder are not covered.</li>
<li>Only outgoing calls routed through the gateway. A call that a receiving gateway refuses gets no receipt.</li>
<li>Off by default. With stamping on, each refusal uses one stamp request, so a runaway agent that keeps being refused uses up stamps.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>See also <a href="/blog/compliance-export-pack-eu-ai-act-article-12-agent-logs.html">the compliance export pack</a>, which lists these decisions by the article they bear on.</p>`,
};

const EXPORT_POST = {
  slug: "compliance-export-pack-eu-ai-act-article-12-agent-logs",
  title: "Compliance export pack: map your agent logs to EU AI Act Article 12",
  seoTitle: "EU AI Act Article 12 export for AI agent logs: a signed, offline-checkable pack from your gateway",
  description: "One request on your agent controls gateway returns a zip that maps its signed decision log to the points of Article 12, says what each shows and what it does not, and checks offline.",
  summary: "A zip from your own gateway that lines up its signed decision records with what Article 12 asks for, and says where they stop short.",
  date: "2026-12-24",
  tldr: `<p>Ask your gateway for <code>GET /v1/exports/eu-ai-act-art12</code> with the operator token and it returns a zip: <code>bundle.json</code> (the events, the signed records and a row by row map), <code>events.csv</code>, a script that checks it offline, and a README. Each row names a part of Article 12, which fields of the records bear on it, how many events fall under it, and what the records do not show. Your gateway builds it from its own flight log, inside your network. It is part of Enterprise. It maps fields to what the Regulation asks for. It does not say a system complies, and it is not legal advice.</p>`,
  faq: [
    ["Does this mean we meet the EU AI Act?", "No. Whether a system is a high-risk system, what it has to log and whether the logs are enough are for you, your counsel and your auditor. The pack shows which fields of VERNOT records bear on each point, and says plainly where they do not."],
    ["What does it cover and not cover?", "Decisions of the gateway's guardrails and firewall: allowed, held, refused, and what shadow mode would have done. It does not hold inputs, outputs, reference data or the names of people. Article 12(3) applies only to remote biometric identification systems, and the pack marks reference database and input data as not covered."],
    ["Can we check it without VERNOT?", "Yes. Each signed record is in the bundle. The zip carries verify.mjs, a short script that uses the open SDK to check every signature, every hash, the chain, and that the events match the signed records. A window of the log cannot show records cut from its ends, so keep a known head if you need that."],
    ["How is this different from the audit pack?", "The audit pack comes from the VERNOT Cloud dashboard and holds the receipts for your stamped messages. This export comes from your own gateway and holds its decisions: what it let through, held or refused, and why. Both are part of Enterprise, and a reviewer may want both."],
  ],
  body: `
<h2>What you ask for</h2>
<pre><code>curl -H "Authorization: Bearer $VERNOT_GATEWAY_OPERATOR_TOKEN" \
  "https://your-gateway:8787/v1/exports/eu-ai-act-art12?from=2026-12-01&amp;to=2026-12-15" -o pack.zip</code></pre>
<p>Dates are UTC days, up to 366 days, default the last 30. Add <code>format=json</code> for the bundle alone. The gateway reads its own flight log, so the pack is made inside your network.</p>
<h2>What the rows say</h2>
<div class="scroll"><table><thead><tr><th scope="col">Article 12</th><th scope="col">What the records show</th><th scope="col">Coverage</th></tr></thead><tbody>
<tr><td>12(1) automatic recording</td><td>Each guardrail or firewall decision on an outgoing call, with its time, in a signed, hash-chained log</td><td>Partly</td></tr>
<tr><td>12(2)(a) risk situations</td><td>Refused and held calls, with reason, rule, tool, session and agent</td><td>Partly</td></tr>
<tr><td>12(2)(b) post-market monitoring</td><td>A time-ordered record per agent, session and tool</td><td>Partly</td></tr>
<tr><td>12(2)(c) deployer monitoring</td><td>Held calls and releases after approval</td><td>Partly</td></tr>
<tr><td>12(3)(a) period of use</td><td>The time of each decision, by session</td><td>Partly</td></tr>
<tr><td>12(3)(b) reference database</td><td>Nothing</td><td>Not covered</td></tr>
<tr><td>12(3)(c) input data</td><td>Only a SHA-256 of each payload</td><td>Not covered</td></tr>
<tr><td>12(3)(d) people who verify results</td><td>That a call was held and released, not who</td><td>Partly</td></tr>
</tbody></table></div>
<p>Every row also carries a "does not show" line. Article 12(3) applies only to systems listed in Annex III, point 1(a); check the wording against the official text with your counsel.</p>
<h2>Check it offline</h2>
<p>The bundle holds the signed records themselves. Run <code>npm install @vernotprotocol/sdk</code>, then <code>node verify.mjs bundle.json KEY_ID</code> with the gateway's key id from your own files. The pack says in its README whether the window verified.</p>
<h2>Limits</h2>
<ul>
<li>It maps fields to what the Regulation asks. It does not certify anything.</li>
<li>Only what the guardrails and the firewall decided on outgoing calls. Refusals by the kill switch or size limits, and holds by soft undo, are not in it. Nor are model inputs, outputs or reference data.</li>
<li>One export reads the newest 20,000 flight records. A range that starts before them is refused, not cut short. If the log itself starts later than your range, the README says so.</li>
<li>EU AI Act Article 12 only.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>See also <a href="/blog/signed-refusal-receipts-prove-what-an-ai-agent-was-stopped-from-doing.html">signed refusal receipts</a> and <a href="${SITE.cloud}/compliance.html">what each part of VERNOT is evidence for</a>.</p>`,
};

const PATH_POST = {
  slug: "agent-controls-never-in-your-network-path",
  title: "Never in your network path: where your AI agent's calls go with VERNOT",
  seoTitle: "VERNOT deployment model: in process SDK or your own gateway, never in your network path",
  description: "Where traffic goes in each VERNOT mode. Cipher & Row is never in your network path. In blind mode only fingerprints leave your network; in full stamp mode the signed message reaches VERNOT Cloud.",
  summary: "Two ways to run VERNOT, and exactly what leaves your network in each, for security reviews.",
  date: SITE.postDate,
  tldr: `<p>Cipher &amp; Row is never in your network path. Your agent's tool calls do not pass through our servers in either mode. The SDK runs inside your application. The gateway sidecar runs inside your own network and talks to your tools directly. VERNOT Cloud gets what you choose to stamp and, if you link the dashboard, an agent report with counts and decisions. In blind mode that is fingerprints only. In full stamp mode the signed message itself is sent to Cloud, so do not use full mode for content that must not leave.</p>`,
  faq: [
    ["Does any tool traffic go through Cipher & Row?", "No. In both modes your agent calls your tools or your partner's gateway directly. Cloud is called only to stamp, to fetch receipts and, with the sidecar linked, to receive its reports."],
    ["Does message content reach VERNOT Cloud?", "In blind mode, no: only the signer key id, a digest and the signature leave. In full stamp mode the signed message is sent to Cloud. Choose the mode by what the message may contain."],
    ["Does a sidecar make my company quantum safe?", "No. It signs and checks the calls that go through it. Calls that bypass it are not covered."],
  ],
  body: `
<h2>SDK mode: in your application</h2>
<p>The wrappers (MCP, A2A, LangChain, OpenAI Agents, CrewAI, PydanticAI and the others) run in your process. They sign each message with your key and ask VERNOT Cloud to stamp it. They add a <code>before_call</code> hook where your own code can refuse a call. They do not hold calls, ask for approvals, kill an agent or roll back a write.</p>
<h2>Gateway sidecar mode: in your network</h2>
<p>The sidecar is a process you run next to your services, in your VPC. The agent sends its tool calls to the sidecar, and the sidecar forwards them to your tools or your partner's gateway. Holds, approvals, the kill switch and rollback live here, and only here. Tool traffic never crosses Cipher &amp; Row infrastructure.</p>
<p>To see the open part on one machine, <code>kit/vernot-gateway/examples/compose.yaml</code> starts two gateways and an echo service with one command, no Cloud needed. <a href="/gateway.html#try">Try it</a></p>
<h2>What reaches VERNOT Cloud</h2>
<ul>
<li><b>Blind mode:</b> the signer key id, a 64 byte digest of the message and the signature. Message content stays in your network.</li>
<li><b>Full stamp mode:</b> the signed message itself. Use it only for content you are happy to send to Cloud.</li>
<li><b>Linked sidecar:</b> an agent report (counts and decisions) so the dashboard can show protected agents and pull a kill. Add <code>cloud</code> to the config to turn it on.</li>
</ul>
<h2>Limits</h2>
<ul>
<li>Controls apply only to calls routed through the gateway.</li>
<li>A linked sidecar reports counts and, for held and blocked calls, the route, tool and reason (hashed in blind mode). Never a payload, amount or recipient.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>See <a href="${C}/blind-mode.html">Blind mode</a> and <a href="${C}/get-the-sidecar.html">Get the sidecar</a>.</p>`,
};

const HOOK_POST = {
  slug: "from-before-call-hook-to-the-gateway-sidecar",
  title: "From the SDK before_call hook to the gateway sidecar: when to move",
  seoTitle: "VERNOT before_call hook vs gateway sidecar: when your agent needs holds, approvals, kill and rollback",
  description: "Start with the free SDK and its before_call hook. Move to the gateway sidecar when you need holds, approvals, a kill switch or rollback. What stays the same and what you change.",
  summary: "A short path from signing in your app to enforcing in a gateway.",
  date: SITE.postDate,
  tldr: `<p>Start in the SDK: sign and stamp every tool call, and use <code>before_call(name, args)</code> to refuse a call with your own code. When you need holds, signed approvals, a kill switch or rollback, move the enforcement to the gateway sidecar. These controls live only in the gateway, not in the SDK. The move changes where the agent sends its calls; your keys and your stamps carry over.</p>`,
  faq: [
    ["Can before_call hold a call for approval?", "No. It runs your own code and can refuse a call by raising or returning a denial. Holds, approvals, kill and rollback are gateway features."],
    ["Is there a ready made adapter from before_call to the sidecar?", "No. Today you point the agent or its tool at the sidecar's /out route. Do not expect before_call to call the sidecar for you."],
  ],
  body: `
<h2>1. Start with the SDK</h2>
<p>Install the wrapper for your framework and sign every call. Use <code>before_call</code> for rules you can write in a few lines, such as refusing a tool by name.</p>
<h2>2. Run the sidecar in watch mode</h2>
<p>Download it from <b>Agent controls</b>, <b>Get the sidecar</b>, start it with the <code>watch</code> preset and route one agent through it. Watch decides and records but blocks nothing, so you see what the controls would do.</p>
<h2>3. Point the agent at the gateway</h2>
<p>The agent connects to <code>/out/&lt;route&gt;</code> on the sidecar with its token and a <code>vernot-session</code> header. An MCP client that keeps static headers can send the session and approval id in <code>params._meta</code> instead.</p>
<h2>4. Switch to enforce</h2>
<p>Change the preset, list your tools by effect class, name the approvers, and test a kill with <code>vernot-gateway revoke</code>. Core controls are included on every plan. Rollback adapters and bring your own keys are priced Enterprise extras.</p>
<h2>Limits</h2>
<ul>
<li>Rewind is off unless you set <code>undo.rollback</code>, and covers only supported GitHub, Slack, Linear and HubSpot writes routed through the sidecar (Postgres in code). The hold is 10 to 60 seconds. No one click undo.</li>
<li>Calls that skip the gateway are not controlled.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p><a href="${C}/get-the-sidecar.html">Get the sidecar</a></p>`,
};

const REPEATS_POST = {
  slug: "stop-ai-agent-paying-same-invoice-twice",
  title: "How to stop an AI agent paying the same invoice twice",
  seoTitle: "Stop an AI agent paying twice: duplicate payment protection in the VERNOT gateway",
  description: "A timeout does not tell an agent whether its payment went through, so it tries again. How the VERNOT gateway sends an action once, what it does when the result is unknown, and what it cannot catch.",
  summary: "A payment call times out and the agent tries again. The gateway now remembers the first call and stops the second.",
  date: "2026-12-23",
  tldr: `<p>Tell the VERNOT gateway which fields identify an action, such as the vendor and the invoice number. It records the action in saved state before it sends the call, then settles the record from the other side's signed answer. A repeat is refused with HTTP 409, whether it comes from a retry, a second agent, another gateway on the same database or a gateway that has just restarted. If nobody can tell how the first call ended, the repeat stays stopped until a person checks.</p>`,
  faq: [
    ["How do I stop an AI agent paying the same invoice twice?", "Route its payment calls through a gateway that remembers which invoices were already sent. In the VERNOT gateway you name the fields that identify the payment, and a second call with the same values is refused."],
    ["Will it block two real payments of the same amount?", "No, as long as you name fields that differ between them, such as the invoice number. Do not use the amount alone."],
    ["What happens after a timeout?", "The gateway cannot know whether the payment went through, so it refuses the repeat. An operator checks with the bank or the supplier and marks the first one done or not done."],
    ["Do I still need idempotency keys?", "Yes, if your payment provider accepts them. They also cover calls that do not go through the gateway."],
  ],
  body: `
<h2>Why agents pay twice</h2>
<p>An agent asks a tool to pay invoice INV-1042. The bank takes the payment, but the answer is lost on the way back. The agent sees a timeout, which looks like a failure, so it does what it was built to do and tries again. The same thing happens when two agents pick up one task, or when a process restarts halfway through.</p>
<p>An idempotency key fixes this when the provider supports one and the agent sends the same key both times. A model that writes a fresh call often makes a fresh key, and many internal tools have no such key at all. If you want to build the check into your own code, here is <a href="/blog/ai-agent-idempotency-stop-paying-twice.html">how to do it in Python</a>. The rest of this post is about doing it in the gateway, with no change to the agent.</p>
<h2>Name the action, not the call</h2>
<p>The gateway looks at what the call is about. You list the fields that identify the action:</p>
<pre><code>"guard": {
  "mode": "enforce",
  "once": { "payments": { "key": ["/vendor", "/invoice"] } }
},
"state": { "sqlite": "/var/lib/vernot/state.db" }</code></pre>
<p>Or write the rule in plain English: <code>Send calls to payments only once for each /vendor and /invoice</code>.</p>
<p>Capitals, spaces and dash styles do not matter, so <code>INV-1042</code> and <code>inv – 1042</code> are one invoice. A new invoice for the same amount goes through.</p>
<h2>Record first, then send</h2>
<p>The order matters. The gateway saves the record before the call leaves. If it saved it afterwards, a crash between the two would forget a payment that had already gone out. Two calls racing for one invoice both try to save the same record, and the database lets only one of them win.</p>
<h2>When it does not know, it stops</h2>
<p>The other side of a VERNOT route signs its answers, so the gateway settles the record from a signed answer and nothing else:</p>
<ul>
<li><b>A signed success:</b> the action is done, and a repeat is refused.</li>
<li><b>A signed refusal, or a call that never left:</b> nothing happened, so a retry goes through.</li>
<li><b>Anything else</b>, such as a timeout, a crash or a server error: the result is unknown, and a repeat is refused until a person has checked.</li>
</ul>
<p>That last case has a cost. Now and then someone has to look up a payment that never went out. We chose that over paying it twice. The operator console lists these calls, and one command settles each: <code>node gateway.mjs settle &lt;id&gt; done</code> or <code>not-done</code>.</p>
<p>If you sometimes do need to repeat an action, set <code>onRepeat</code> to <code>approve</code>. The repeat then waits for a signed approval, and the approver sees when the first one was sent.</p>
<h2>How we tested it</h2>
<p>We killed the gateway process while a payment was on its way, started it again and sent the payment a second time: it was refused. We ran two gateway processes on one database file and sent 20 copies of one payment at the same moment: one went out. These were our own tests with a test payment service, not a real bank.</p>
<h2>Limits</h2>
<ul>
<li>Only calls through the gateway are covered. An agent with another way to pay is not stopped.</li>
<li>An agent that changes the invoice number, or splits one payment over several numbers, gets through.</li>
<li>Several gateways are covered together only when they share one database.</li>
<li>The gateway reads whether the other side signed a success or a refusal, not what the answer says.</li>
<li>It works on JSON and MCP routes, not on A2A routes.</li>
<li>A finished action is remembered for 365 days unless you set another number.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>Setup and every option: <a href="${C}/stop-repeats.html">Stop repeats</a>. It comes with the core agent controls on every <a href="${SITE.cloud}/">VERNOT Cloud</a> plan.</p>`,
};

const SHADOW_POST = {
  slug: "shadow-mode-test-ai-agent-guardrails-without-blocking",
  title: "Shadow mode: see what your AI agent guardrails would stop, before they stop anything",
  seoTitle: "Test AI agent guardrails in shadow mode before you enforce them",
  description: "Run AI agent guardrails on real traffic without blocking a call. The VERNOT gateway's shadow mode records what it would hold or refuse and why, agents it only watches are free, and a kill now lasts through a restart.",
  summary: "Every call goes through, and your dashboard lists the ones your rules would have stopped, with the reason. Agents you only watch are free.",
  date: "2026-12-22",
  tldr: `<p>The new release of the VERNOT gateway with agent controls has a full shadow mode. Every tool call goes through, and the gateway records each one it would have held or refused, with the reason. VERNOT Cloud shows those calls on the Agent controls page. An agent you only watch is free. The same release keeps a kill in force after the gateway restarts. It went live on 22 December 2026.</p>`,
  faq: [
    ["Does shadow mode block anything?", "The controls in shadow mode do not: they record a decision and the call goes through. The kill switch still works. If you revoke the gateway's key, it stops, whatever mode the other controls are in."],
    ["Is shadow mode free?", "Yes. An agent counts as a protected agent only once a control in enforce mode decides one of its calls. From then on it counts for the rest of that month."],
    ["Can I switch from shadow to enforce in the dashboard?", "Only if your gateway's own config file allows it (<code>\"changes\": \"stricter\"</code>). Then an admin can turn blocking on from the Gateway rules page. Otherwise the dashboard shows the lines to set, and you save the file and restart the gateway. Going back to shadow mode is always done at the gateway."],
    ["Will enforce mode stop exactly the calls shadow mode listed?", "Close, but not always. A blocked agent may retry, stop or try something else, and two refused calls freeze its session by default. Shadow mode shows you what the rules make of the calls your agent makes when nothing stops it."],
  ],
  body: `
<h2>Why watch first</h2>
<p>Guardrails that are too loose miss the bad call. Guardrails that are too strict stop the work, and someone turns them off by lunch. You cannot tell which you have written until real calls run through them. Shadow mode lets you find out while your agent keeps working.</p>

<h2>The same nine calls, twice</h2>
<p>We sent nine tool calls through the gateway in shadow mode, then the same nine in enforce mode. The rules were identical. Only the mode changed. The session could make two writes, and sending email after reading a web page needed a person.</p>
<div class="scroll"><table class="stack"><thead><tr><th scope="col">Call</th><th scope="col">Shadow</th><th scope="col">Enforce</th></tr></thead><tbody>
<tr><td data-l="Call">Read a contact</td><td data-l="Shadow">Sent</td><td data-l="Enforce">Sent</td></tr>
<tr><td data-l="Call">Update a contact</td><td data-l="Shadow">Sent</td><td data-l="Enforce">Sent</td></tr>
<tr><td data-l="Call">Send an invoice (not in the rules)</td><td data-l="Shadow">Sent. Would hold</td><td data-l="Enforce">Held</td></tr>
<tr><td data-l="Call">Drop a table (not in the rules)</td><td data-l="Shadow">Sent. Would hold</td><td data-l="Enforce">Held</td></tr>
<tr><td data-l="Call">Read a contact, with no session</td><td data-l="Shadow">Sent. Would refuse</td><td data-l="Enforce">Refused</td></tr>
<tr><td data-l="Call">Update a contact, second time</td><td data-l="Shadow">Sent</td><td data-l="Enforce">Sent</td></tr>
<tr><td data-l="Call">Update a contact, third time (over the limit)</td><td data-l="Shadow">Sent. Would refuse</td><td data-l="Enforce">Refused</td></tr>
<tr><td data-l="Call">Read a web page</td><td data-l="Shadow">Sent</td><td data-l="Enforce">Sent</td></tr>
<tr><td data-l="Call">Send an email after reading it</td><td data-l="Shadow">Sent. Would hold</td><td data-l="Enforce">Held</td></tr>
</tbody></table></div>
<p>In shadow mode all nine reached the tool, and the record named five that should not have. In enforce mode those five were stopped and four got through.</p>
<p>The dropped table is the one to look at. Nobody had written a rule about it. A tool you have not listed counts as one that cannot be undone, so it waits for a person.</p>

<h2>Turn it on</h2>
<p>An owner or admin downloads the gateway from the dashboard, under Agent controls (<a href="${C}/get-the-sidecar.html">how to get it</a>). It is one file and needs Node 22.13 or newer. Then:</p>
<pre><code>node gateway.mjs init --preset watch --out gateway.json</code></pre>
<p>Fill in your routes and start it. The <a href="${C}/quick-start.html">quick start</a> takes about ten minutes. Link it to VERNOT Cloud and the Agent controls page gets a <b>Shadow mode</b> panel, with how many calls would have been blocked, how many would have waited for approval, and the latest ones with the agent, the tool and the reason.</p>

<h2>Go from watching to enforcing</h2>
<ol>
<li><b>Read the list.</b> If a call on it should go through, change its rule.</li>
<li><b>Name an approver.</b> Without one, nobody can release a held call.</li>
<li><b>Give every agent a session your gateway issued.</b> Calls without one are refused in enforce mode.</li>
<li><b>Set <code>guard.mode</code> to <code>"enforce"</code> and restart the gateway.</b> Each control has its own mode, so you can enforce the guardrails and keep watching the firewall.</li>
</ol>

<h2>A kill now lasts through a restart</h2>
<p>A gateway keeps a revocation in its saved state. Before this release the starter config did not set that up, so a killed gateway could come back after a restart. Now <code>init</code> sets it, and the gateway, its console and the dashboard all tell you when state is not being saved.</p>
<p>We tested it the hard way: revoke the key, end the process without warning, start it again. It still refused every call.</p>
<p><b>Already running a gateway?</b> Download the new version, then add this to your config yourself, because an update does not edit your file:</p>
<pre><code>"state": { "sqlite": "./state.db" }</code></pre>

<h2>Also in this release</h2>
<ul>
<li>Before the first call on an MCP route, the gateway checks that a VERNOT gateway is on the other end. If not, it says so and sends nothing.</li>
<li>When an answer is refused after the call was sent, the error says the tool may have run, so your agent knows not to simply try again.</li>
<li><code>revoke --to</code> prints a revocation you can paste straight into the dashboard.</li>
</ul>

<h2>Limits</h2>
<ul>
<li>Shadow mode does not protect you. A bad call goes through while you watch.</li>
<li>The controls see only calls routed through your gateway.</li>
<li>They apply rules people wrote. They do not detect prompt injection.</li>
<li>The check on the other end covers MCP routes, not plain JSON or A2A routes.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>Agent controls come with every <a href="${SITE.cloud}/">VERNOT Cloud</a> plan. <a href="${C}/guardrails.html">Read how guardrails work</a>.</p>`,
};

const RULES_POST = {
  slug: "change-ai-agent-rules-from-dashboard",
  title: "Change your agents' rules from a dashboard that can only make them stricter",
  seoTitle: "Change AI agent guardrails without a restart: setups, a preview on real calls, and a one-way switch",
  description: "Pick a setup, see what it would have done to yesterday's calls, and switch a running gateway. Why the VERNOT gateway takes stricter rules from the dashboard and refuses looser ones.",
  summary: "Pick a setup, test it on the last day's calls, and switch a running gateway. It checks that the new rules are stricter, and refuses them if not.",
  date: "2026-12-27",
  tldr: `<p>VERNOT Cloud now has a page for your gateway's rules. You pick a setup, such as Approve changes or Read only, and see what it would have done to each call of the last day. If the gateway's own file allows it, one press switches the running gateway, with no restart. The gateway compares the two sets of rules itself and takes the new ones only if they are at least as strict. Looser rules have to be set at the gateway.</p>`,
  faq: [
    ["Can VERNOT Cloud change the rules on my gateway?", "Only if your gateway's own config says so, and only to stricter rules. The gateway checks each change itself and refuses anything looser."],
    ["What does the preview send to VERNOT Cloud?", "For the last day's calls: the tool's name, the time and a number for the session. Never what was in a call, an amount, a recipient or an agent's name. It is off until you turn it on."],
    ["What if I switched to rules that are too strict?", "Go back at the gateway: put the rules you want in its rules file, run node gateway.mjs rules and answer yes. The rules from before the change are kept beside it. The dashboard cannot loosen them."],
    ["Does the gateway restart?", "No. It switches between two calls, and open sessions keep their counts."],
  ],
  body: `
<h2>Changing rules without guessing</h2>
<p>Changing an agent's rules used to mean editing a file at the gateway and finding out afterwards what the new rules stopped. You can now see the effect first, and switch from the dashboard while the gateway runs.</p>
<h2>Pick a setup, then look at it</h2>
<p>The page starts from four setups built for the tools your gateway has: Watch only, Approve changes, Free within limits and Read only. You can change any tool or limit and save your own mix for the team.</p>
<p>Before you use one, the page runs it over the last day's calls. Each call is one square, and it lands under Runs, Waits for a person or Refused. If a setup would have made someone approve 122 calls yesterday, you see that before it happens.</p>
<h2>A switch that only goes one way</h2>
<p>A dashboard that can rewrite your rules is also a way in. Whoever takes over an account could turn the rules off first. So the gateway takes changes from the dashboard only if its own file allows it, and only in one direction:</p>
<pre><code>"rules": "./rules.txt",
"state": { "sqlite": "./state.db" },
"cloud": { "url": "https://api.vernot.dev", "gatewayId": "edge-1", "changes": "stricter" }</code></pre>
<p>When a change arrives, the gateway compares it with the rules it runs, tool by tool and limit by limit. If the new rules could let through a call the old ones stop, it refuses the change and says which part was looser. If it cannot tell, it also refuses. Who may approve held calls can never be changed this way.</p>
<p>This check runs in your gateway, not on our side. We changed a rule on its way there in a test, as someone inside our systems could, and the gateway turned it down.</p>
<h2>Going back is done by a person at the gateway</h2>
<p>A change is written to the gateway's rules file before it is used, with who made it and when, so a restart does not bring the old rules back. The rules from before it stay beside it in <code>rules.before.txt</code>. To go back, someone with access to the gateway puts the rules they want in the file, runs <code>node gateway.mjs rules</code> and answers yes. That works without a restart too.</p>
<h2>How we tested it</h2>
<p>We ran the same agent calls against a real gateway with three of the setups, and compared the result with the page's preview, call by call: they matched. For the one-way check, we made hundreds of random pairs of rules, ran calls through the stricter one of each pair, and gave every call it let through to the other. The other let them all through too. We also killed the gateway right after a change and started it again: the stricter rules were still in force. These are our own tests.</p>
<h2>Limits</h2>
<ul>
<li>Someone who takes over an admin account could still make the rules strict enough to stop your agents. That is why it is off until you turn it on.</li>
<li>The preview takes every held call as approved, and does not cover money limits, limits per agent or repeats.</li>
<li>It covers guardrail rules, not intent firewall rules.</li>
<li>Switching needs a gateway with a rules file and its state in SQLite. It does not work with Postgres.</li>
<li>It does not work in blind mode, where VERNOT Cloud never sees tool names.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p>Setup: <a href="${C}/change-rules.html">Change rules from the dashboard</a>. The page comes with the core agent controls on every <a href="${SITE.cloud}/">VERNOT Cloud</a> plan. Agents that are only watched are free; once rules block, each agent counts as protected.</p>`,
};

export const AGENT_CONTROLS_POSTS = on ? [RULES_POST, ...(POSTS_ON ? [REFUSAL_POST, EXPORT_POST] : []), REPEATS_POST, SHADOW_POST, POST, LICENCE_POST, SETUP_POST, PATH_POST, HOOK_POST] : [];
