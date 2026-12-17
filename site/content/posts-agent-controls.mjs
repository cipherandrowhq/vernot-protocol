// Agent controls post: closed, paid Phase 2 code, so this file stays out of the open export (manifest excludePatterns).
// Builds unless AGENT_CONTROLS=0, like the cipherandrow agent-controls pages.
// Facts follow site/cipherandrow/content/controls.mjs; no prices, no audit claims, never say the firewall stops prompt injection.
import { SITE } from "./site.mjs";

const on = SITE.agentControls;
const C = `${SITE.cloud}/agent-controls`;

const POST = {
  slug: "agent-controls-guardrails-kill-switch-undo-firewall",
  title: "Agent controls: guardrails, a kill switch, undo and a firewall for AI agent tool calls",
  seoTitle: "Agent controls for AI agents: guardrails, approvals, kill switch, soft undo and intent firewall",
  description: "Rules your own gateway applies to an agent's tool calls before it signs and sends them: effect classes and caps, held calls for a signed approval, a kill switch on your own root key, a short undo window and an intent firewall. Deterministic, no model in the loop.",
  summary: "Deterministic rules in your own gateway that decide whether an agent's tool call may go, before it is signed and sent.",
  date: SITE.postDate,
  tldr: `<p>Agent controls are paid extensions to the open VERNOT gateway. They run in your network and check each outbound tool call before it is signed: guardrails cap calls, writes and spend per session and hold irreversible calls for a signed approval; a kill switch lets your own root key revoke the gateway; soft undo holds a call for 10 to 60 seconds and can rewind supported writes; an intent firewall checks written rules on every call. Every control starts off, and each has a shadow mode that records what it would do without blocking.</p>`,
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
<p>Your root key stays in your own KMS or HSM and grants the gateway a short delegation. One signed revocation stops the gateway from signing, sending or accepting anything, except an operator rewind of what the agent did. There is no un-revoke: the way back is a new key and a new delegation. <a href="${C}/kill-switch.html">Kill switch</a></p>

<h2>Soft undo</h2>
<p>A hold queue gives an operator 10 to 60 seconds to cancel a call before it leaves. Rollback rewinds a session's supported writes, newest first, and stops rather than overwrite a later change. It covers calls the gateway routes to an adapter (GitHub, Slack, Linear, HubSpot in the config file; Postgres in code), off unless you set it. There is no one click undo. <a href="${C}/undo.html">Soft undo</a></p>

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
<p>Agent controls come with paid <a href="${SITE.cloud}/">VERNOT Cloud</a> plans. <a href="${C}/index.html">All agent controls</a>.</p>`,
};

const LICENCE_POST = {
  slug: "agent-controls-plans-licence-protected-agent-limits",
  title: "Agent controls plans: the Free limit of 3 protected agents and the signed licence your gateway checks",
  seoTitle: "Agent controls plans and limits: 3 free protected agents, a signed licence checked by your gateway",
  description: "How agent controls are limited by plan: Free guards 3 protected agents a month, and your gateway checks a signed VERNOT Cloud licence for its agent cap, rollback adapters and bring your own keys.",
  summary: "Free guards 3 protected agents a month. A signed licence from VERNOT Cloud tells your own gateway its plan, and the gateway enforces it offline.",
  date: SITE.postDate,
  tldr: `<p>Agent controls run in your own gateway, so Cloud cannot block a call itself. Instead, each accepted report returns a signed licence that lasts 14 days. It names the plan, the protected agents a month the gateway may guard, and the add-ons you have. The gateway checks the signature against a public key you pin, and enforces the limits itself. Free guards 3 protected agents a month; pay as you go has no cap; Enterprise includes 50 and adds rollback adapters and bring your own keys with the Control pack.</p>`,
  faq: [
    ["What happens to a fourth agent on Free?", "Its calls are refused with 402 licence_agent_cap, and Cloud records only 3. Upgrade to pay as you go to protect more."],
    ["What if the gateway cannot reach Cloud?", "With no valid licence it runs as Free and never blocks calls only because Cloud is unreachable. A gateway started without the pinned licence key is the open gateway and has no cap."],
  ],
  body: `
<h2>How it works</h2>
<p>Set <code>cloud.licenceKey</code> in the sidecar config to the licence public key shown on the Agent controls page of your dashboard. Each report your gateway sends to VERNOT Cloud comes back with a signed licence. The sidecar verifies it offline against that key.</p>
<h2>What it limits</h2>
<ul>
<li><b>Protected agents:</b> an agent that makes at least one guarded call in a month counts. A new agent past the cap is refused with <code>402 licence_agent_cap</code>.</li>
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
  seoTitle: "Agent controls update: approve from MCP clients, vernot-gateway revoke, firewall in the sidecar config",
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
<h2>Approve from an MCP client</h2>
<p>A held call answers with an <code>approval_id</code> in its body. Libraries such as the official MCP SDKs keep their headers fixed, so the retry used to need a wrapper. The retry can now carry <code>{ "vernot/approval": "&lt;id&gt;", "vernot/session": "&lt;session&gt;" }</code> in <code>params._meta</code>. The id still works once, for the same session, tool and payload.</p>
<h2>Revoke from the command line</h2>
<p><code>vernot-gateway revoke --root root.json --key-id &lt;key&gt; --post https://your-gateway:8787</code> reads the gateway's key, signs the revocation with your root key and posts it. Every request is refused from the next one on. <a href="${C}/kill-switch.html">Kill switch</a></p>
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

const PATH_POST = {
  slug: "agent-controls-never-in-your-network-path",
  title: "Never in your network path: where your AI agent's calls go with VERNOT",
  seoTitle: "VERNOT deployment model: in process SDK or your own gateway, never in your network path",
  description: "Where traffic goes in each VERNOT mode. Cipher & Row is never in your network path. In blind mode only fingerprints leave your network; in full stamp mode the signed message reaches VERNOT Cloud.",
  summary: "Two ways to run VERNOT, and exactly what leaves your network in each, for security reviews.",
  date: SITE.postDate,
  tldr: `<p>Cipher &amp; Row is never in your network path. Your agent's tool calls do not pass through our servers in either mode. The SDK runs inside your application. The gateway sidecar runs inside your own network and talks to your tools directly. What reaches VERNOT Cloud is only what you choose to stamp. In blind mode that is fingerprints only. In full stamp mode the signed message itself is sent to Cloud, so do not use full mode for content that must not leave.</p>`,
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
<p>Change the preset, list your tools by effect class, name the approvers, and test a kill with <code>vernot-gateway revoke</code>. Core controls are included on every plan. Rollback adapters, bring your own keys and API signing are the paid parts.</p>
<h2>Limits</h2>
<ul>
<li>Rewind is off unless you set <code>undo.rollback</code>, and covers only supported GitHub, Slack, Linear and HubSpot writes routed through the sidecar (Postgres in code). The hold is 10 to 60 seconds. No one click undo.</li>
<li>Calls that skip the gateway are not controlled.</li>
<li>Internal reviews only, no outside audit yet.</li>
</ul>
<p><a href="${C}/get-the-sidecar.html">Get the sidecar</a></p>`,
};

export const AGENT_CONTROLS_POSTS = on ? [POST, LICENCE_POST, SETUP_POST, PATH_POST, HOOK_POST] : [];
