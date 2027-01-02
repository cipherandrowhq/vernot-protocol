// Launch feature posts. Built only with LAUNCH_FEATURES=1: they describe features that may be new
// inventions, so they stay off every public preview until they are switched on for launch.
import { SITE, OPEN_AS } from "./site.mjs";

const d = SITE.postDate;

export const FEATURE_POSTS = [
{
  slug: "blind-stamping-only-a-fingerprint-leaves",
  title: "Blind stamping: a stamp time without sending your message",
  seoTitle: "Blind stamping for AI agent messages: only a fingerprint leaves your network",
  description: "With blind stamping, only a key id, a 64-byte ML-DSA digest and the signature leave your network. What the stamp still proves, and what it cannot check.",
  summary: "Regulated teams want an outside record without handing message content to anyone. Blind stamping sends a fingerprint, not the message.",
  date: d,
  tldr: `<p>A stamp from VERNOT Cloud gives a signed message the time VERNOT Cloud first saw it and a place in a tamper evident receipt log. In blind mode, your side sends only the agent's key id, a 64-byte ML-DSA digest of the signed message and the signature. We verify the signature, check the key was valid, and countersign with our time. We never see the content, so we cannot run content rules or scoring on it. From SDK 0.2.0, blind is the default for every stamp and every account.</p>`,
  faq: [
    ["What leaves my network with blind stamping?", "The agent's key id, a 64-byte ML-DSA digest of the signed message and the signature. No message content."],
    ["What does a blind stamp still prove?", `Which key signed the message, that the key was valid at that moment, and when VERNOT Cloud first saw it${SITE.anchoring ? ", backed hourly by outside timestamp services" : ""}. It does not prove when the work ran: the time inside the message is the signer's own claim, and a message signed Monday can be stamped Friday. Anyone can later check the stamp against the full message you kept.`],
    ["What can a blind stamp not do?", "We never see the content, so we cannot check it against any rules. A stamp checks the signature and the key, not the content, so a full stamp does not either."],
    ["Does blind stamping cost more?", "No. Blind and full stamps count the same toward your receipt quota, on every plan. Blind is also the default from SDK 0.2.0: a new account accepts blind stamps only until its owner turns full stamps on."],
  ],
  body: `
<h2>Why blind</h2>
<p>Banks, insurers and healthcare teams want a record no single party controls. Many of them cannot send message content to an outside service, even one that keeps only a fingerprint afterwards. Blind stamping means the content never leaves in the first place.</p>

<h2>What is sent</h2>
<p>An ML-DSA signature is computed over a 64-byte digest of the message. Blind mode sends that digest, the signature and the agent's key id. That is enough for us to verify the signature against the key in the registry, without the message itself.</p>
<ul>
<li>We check the signature and that the key was valid, not revoked, at that moment.</li>
<li>We countersign with our ML-DSA key and our time, and add the stamp to the receipt log.</li>
<li>The receipt records that the stamp was blind.</li>
</ul>

<h2>What it cannot do</h2>
<p>We never see the content, so content rules ("this agent may not approve over $10,000") and message scoring cannot run. We do not run content rules on full stamps either: rules like that run in your own gateway before you sign. A full stamp lets us see the message while we check it, and we do not keep it. Many teams will mix: blind by default, full where they want us to see the message.</p>

<h2>Choosing per stamp, and per account</h2>
<ul>
<li>The SDKs and the gateway stamp blind by default. A blind stamp needs the agent's public key, which binds the digest to it. Pass <code>blind: false</code> to send the full message.</li>
<li>Each account sets a policy: blind only (the default for a new account), allow both, or full only. Any plan can choose.</li>
<li>Both modes count the same toward your quota.</li>
</ul>
<p>${SITE.cloudOpen ? `VERNOT Cloud is ${OPEN_AS}.` : `VERNOT Cloud opens soon.`}${SITE.patentPending ? " VERNOT, including blind stamping, is patent pending." : ""} <a href="${SITE.cloud}/pricing.html">Pricing</a> · <a href="/handoff-chains.html">Signed handoff chains</a></p>`,
},
{
  slug: "sign-mcp-and-a2a-traffic",
  title: "Signing MCP and A2A traffic, with or without changing your code",
  seoTitle: "Sign MCP tool calls and A2A messages: SDK wrappers or a self-hosted gateway",
  description: "Two ways to sign MCP tool calls and A2A messages with ML-DSA: one-line SDK wrappers when you own the code, a self-hosted gateway when you do not.",
  summary: "One line in your code, or a gateway in front of it. Either way every tool call and agent message is signed and checked.",
  date: d,
  tldr: `<p>MCP does not sign messages, and A2A signs Agent Cards but not messages. VERNOT adds ML-DSA signatures to both. If you own the client and server code, wrap them with <code>withVernot</code> (MCP) or <code>vernotFetch</code> and <code>withVernotA2A</code> (A2A). If you cannot change the tools, run the free self-hosted gateway in front of them: they keep speaking plain MCP or A2A, and the traffic between two gateways is signed.</p>`,
  faq: [
    ["Does MCP sign tool calls?", "No. MCP secures access with OAuth, but its messages are not signed. VERNOT signs tools/call requests and results."],
    ["Does A2A sign messages?", "A2A defines signed Agent Cards. Messages, tasks and artifacts are not signed. VERNOT signs message/send and message/stream."],
    ["What if I cannot change the MCP server?", "Run the self-hosted gateway on each side. Your tools keep speaking plain MCP; the gateways sign and verify between them."],
  ],
  body: `
<h2>Option 1: wrap your code</h2>
<p>When you own both ends, one line does it. In TypeScript, <code>withVernot</code> wraps an MCP client or server; <code>vernotFetch</code> and <code>withVernotA2A</code> do the same for A2A, signing streams event by event. Python has <code>with_vernot</code>, <code>VernotA2ATransport</code> and <code>VernotA2AMiddleware</code>. A changed argument is refused; a repeated call is refused as a replay. See <a href="/sdks.html">SDKs</a>.</p>

<h2>Option 2: a gateway in front</h2>
<p>When you cannot change the tool, put the <a href="/gateway.html">self-hosted gateway</a> next to it. Your MCP client points at the gateway; the partner's gateway verifies each signed <code>tools/call</code>, forwards plain JSON-RPC to their server and signs the result. A2A <code>message/send</code> and <code>message/stream</code> work the same way. Keys can stay in AWS KMS.</p>

<h2>What you get either way</h2>
<ul>
<li>Each call and result signed with ML-DSA-44, for one recipient.</li>
<li>Replay and wrong-recipient checks before anything runs.</li>
<li>Optional stamps from VERNOT Cloud, full or blind, into a tamper evident receipt log.</li>
</ul>
<p class="small">Gateway limits today: MCP request and response only (no server-to-client requests over SSE), and no encrypted routes yet.</p>`,
},
{
  slug: "delegation-grants-signed-limits-for-agents",
  title: "Delegation grants: signed limits on what an agent may do",
  seoTitle: "Delegation grants for AI agents: a signed record of what an agent was allowed to do",
  description: "A delegation grant is a statement signed by an issuer key: this agent may do these things, within these limits, until this time. The agent's messages carry the grants and verifiers check every link.",
  summary: "A signature proves which agent acted. A delegation grant proves which key allowed it, and within what limits.",
  date: d,
  tldr: `<p>When an agent calls a tool or approves a task, the next question is who let it. A delegation grant is a statement signed by an issuer key: this agent may do these things, within these limits (caveats), until this time. The agent's messages carry the grants in <code>vernot.delegation_chain</code>, and the receiving side checks each one against keys it already trusts. It proves the issuer key signed the grant, not that a person approved the action.</p>`,
  faq: [
    ["What is a delegation grant?", "A statement signed by an issuer key that lets another key act, with a scope (for example <code>mcp:tool:search</code> or <code>a2a:task_request</code>), caveats and an expiry."],
    ["What does a verifier check?", "That each grant is signed by the key above it, leads back to a root key you chose to trust, has not expired, and that the message stays inside its scope and every caveat."],
    ["Does it prove a person approved the action?", "No. It proves that the issuer key signed the grant. Whether that key belongs to a person, and whether they meant it, is something you establish outside VERNOT."],
  ],
  body: `
<h2>The gap a signature leaves</h2>
<p>A signed message proves which agent sent it. It says nothing about whether anyone allowed the agent to send it. Today that permission usually lives in a config file or an admin screen, kept by the same party that would be blamed if it went wrong.</p>

<h2>How a grant works</h2>
<ul>
<li>An issuer key signs a grant naming the subject key, a <code>scope</code> of actions such as <code>mcp:tool:&lt;name&gt;</code>, <code>mcp:tool:*</code> or <code>a2a:task_request</code>, a list of <code>caveats</code> and a lifetime of up to 7 days.</li>
<li>Caveats limit values in the message: <code>max</code>, <code>min</code>, <code>eq</code> and <code>in</code> check a field of the signed arguments, and <code>to</code> limits which keys the agent may address. An unknown caveat type fails the check, so a verifier never ignores a limit it does not understand.</li>
<li>A grant can point to a parent grant, so an agent can pass part of what it holds to another agent.</li>
<li>The message carries the grants as <code>vernot.delegation_chain</code>. The receiver checks them against root keys it trusts.</li>
</ul>

<h2>In code</h2>
<pre><code>import { issueGrant, withVernot } from "@vernotprotocol/sdk";

// The owner's key lets the agent call one tool, up to 5,000, for a day.
const grant = await issueGrant(owner, {
  subject: agent.keyId,
  scope: ["mcp:tool:pay_invoice"],
  caveats: [{ type: "max", field: "/amount", value: 5000 }],
  ttlMs: 24 * 60 * 60 * 1000,
});

// Agent (MCP client): every signed tool call carries the grant.
await client.connect(withVernot(transport, {
  identity: agent, peers: [server], to: server.key_id, delegation: [grant] }));

// MCP server: refuse tool calls without a valid grant from a trusted root.
await mcpServer.connect(withVernot(transport, {
  identity: serverKey, peers: [agentRecord, ownerRecord],
  checkDelegation: { trustedRoots: [owner.keyId] } }));</code></pre>
<p>Python has the same calls: <code>issue_grant</code>, <code>Vernot(..., delegation=[grant])</code>, <code>verify_delegation</code> and <code>check_message_delegation</code>.</p>

<h2>What it proves, and what it does not</h2>
<p>It proves that the issuer key signed the grant and that the message stayed inside it. It does not prove that a person approved the action, that the person meant it, or that their key was not stolen. To hold a call for a person, cap spend or stop an agent, use the VERNOT Cloud agent controls in your gateway. Tying a key to a person, and protecting that key, happens outside VERNOT.</p>
<p><a href="/handoff-chains.html">Signed handoff chains</a></p>`,
},
{
  slug: "cancelled-agent-permissions-checked-by-default",
  title: "Cancelled agent permissions are now checked by default",
  seoTitle: "VERNOT checks for cancelled AI agent permissions by default, in Node, Python and the gateway",
  description: "When a company cancels a permission it gave an agent, other companies' receivers now find out within about 30 seconds, with no setup. What is sent, what happens in an outage and how to turn it off.",
  summary: "A company cancels a grant. Every receiver on the new version refuses the agent's next call, usually within 30 seconds.",
  date: "2 January 2027",
  tldr: `<p>A delegation grant is a signed permission one company gives an agent. It could already be cancelled early, but a receiver only found out if its developer had set up the check. Now the MCP and A2A wrappers, the Node and Python packages and the gateway ask VERNOT Cloud on their own. It needs no account or key, and one setting turns it off.</p>`,
  faq: [
    ["Do I need a VERNOT Cloud account?", "No. The answer is open to anyone and signed, and the packages check the signature."],
    ["What does VERNOT Cloud see?", "The key id of whoever signed the grant, the grant's id and the address the question came from. It never gets the message."],
    ["Does checking signatures still work offline?", "Yes. Signatures, receipts and approvals are checked on your own machine as before. Only the question of whether a grant was cancelled needs a connection."],
    ["How do I turn it off?", "Set grantStatus to \"off\", or grant_status in Python. Then a cancelled grant works until it expires."],
  ],
  body: `
<h2>What changes</h2>
<p>Jane at Acme lets an agent pay invoices at Globex for a day. At noon she cancels that permission. Before, Globex had to have set up a status check to notice. Now Globex's receiver asks on its own, and refuses the agent's next call with <code>delegation_revoked</code>. An answer is used for about 30 seconds, so that is how long a cancelled grant can still pass.</p>

<h2>If VERNOT Cloud can't be reached</h2>
<ul>
<li>The last answer is used until it is 5 minutes old. After that, calls under that grant are refused until there is an answer.</li>
<li>A grant the receiver never had an answer for is refused at once.</li>
<li>A receiver that has never reached VERNOT Cloud since it started, such as one on a closed network, works as before and logs one warning.</li>
</ul>

<h2>Choose how strict it is</h2>
<pre><code>checkDelegation: { trustedRoots: [jane.keyId], grantStatus: "every" }</code></pre>
<p><code>"every"</code> also refuses when VERNOT Cloud was never reached. <code>"risky"</code> asks only for A2A messages and for calls that look like they move money or can't be undone, which is a guess from names and limits. <code>"off"</code> never asks. You can also pass a function that reads your own list.</p>

<h2>What it does not do</h2>
<p>It can't undo a call that already ran, and it doesn't reach a receiver that turned it off. For a grant that moves money, add the <code>live_status</code> limit: the receiver then needs an answer no more than 5 seconds old.</p>
<p><a href="/delegation.html#cancelled">How the check works</a></p>`,
},
{
  slug: "revoke-a-delegation-grant-before-it-expires",
  title: "Revoke an agent's delegation grant before it expires",
  seoTitle: "Revoke an AI agent's delegation grant mid-task, across companies, without rotating keys",
  description: "How the issuer of a delegation grant ends it early: one signed revocation, a registry status other companies check before acting, and what a receiver does when the registry is down.",
  summary: "Short grants end themselves. For the rest, the issuer signs a revocation and every receiver that checks the registry refuses the agent's next request.",
  date: d,
  tldr: `<p>A delegation grant ends at its expiry, at most 7 days after it starts. To end one sooner, its issuer signs a revocation and posts it to the VERNOT registry. Receivers in any company ask the registry for the grant's status before they act, so the agent's own key and its other grants keep working. It is a draft part of the spec (section 12.8.1). It stops requests that go through a receiver that checks; it does not undo what the agent already did. To stop your own agent at your gateway, VERNOT Cloud's agent controls have a kill switch.</p>`,
  faq: [
    ["Do I have to rotate the agent's key to revoke a grant?", "No. A revocation names one grant, by its issuer and id. The agent's key and every other grant stay as they are. To end everything a key issued at once, revoke the key."],
    ["What if the registry cannot be reached?", "A receiver configured with a status source fails closed: it refuses the action. With no source set, the packages and the gateway ask VERNOT Cloud, and use its last answer for up to 5 minutes if it can't be reached."],
    ["Does revoking cost anything?", "No. Posting a revocation needs no API key and is never charged. Each issuer key can record up to 1,000 new revocations in 24 hours."],
  ],
  body: `
<h2>Why a short grant is not always short enough</h2>
<p>A <a href="/blog/delegation-grants-signed-limits-for-agents.html">delegation grant</a> lasts at most 7 days, and an hour or less is the intended use. If an agent starts doing something wrong in minute ten, you want to stop it now, in every company that deals with it, without breaking the agent's other work.</p>

<h2>How revocation works</h2>
<ol>
<li>The issuer signs a revocation: its key id, the grant id, a time and an optional hash of a note. The grant's issuer signs it, or another registered key of the same owner, so a teammate can stop an agent when the person who allowed it is away.</li>
<li>It posts the revocation to the registry. No API key is needed and it is never charged. The issuer key must be registered, and the first accepted revocation of a grant is final. The recorded time is the registry's own.</li>
<li>Before acting on a message, a receiver asks the registry for the status of each grant in the chain. The answer is signed by the registry key the receiver has pinned. A revoked answer is permanent. An active answer is only good for 5 minutes at most.</li>
<li>A grant with the <code>live_status</code> caveat makes the check mandatory, and needs an answer issued no more than 5 seconds earlier. Use it for grants that move money or cannot be undone.</li>
</ol>

<h2>In code</h2>
<pre><code>import { revokeGrant, checkMessageDelegation } from "@vernotprotocol/sdk";

// Issuer: end one grant now.
const revocation = await revokeGrant(owner, grant, { reason: "agent loop" });
await fetch("https://api.vernot.dev/api/vernot/grant-revocations", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(revocation) });

// Receiver: VERNOT Cloud is asked before the call is accepted. Nothing to set up.
const result = await checkMessageDelegation(msg, agent.keyId, { action: "mcp:tool:pay_invoice", args },
  { resolver, trustedRoots: [owner.keyId] });
// result.reason is "delegation_revoked" once the registry has the revocation.</code></pre>

<h2>What it does not do</h2>
<ul>
<li>It cannot recall a message already sent, or undo an action a receiver already took.</li>
<li>It doesn't reach a receiver that turned the check off. That one accepts the grant until it expires.</li>
<li>A registry that is down makes a checking receiver refuse, not accept.</li>
<li>It is a draft, so the details may change before 1.0.</li>
</ul>`,
},
{
  slug: "free-integration-check-in-the-vernot-cloud-dashboard",
  title: "A free integration check in the VERNOT Cloud dashboard",
  seoTitle: "Free VERNOT integration check: a setup bar and an error list for your agents, keys and gateways",
  description: "Run one button in the VERNOT Cloud dashboard to see how complete your integration is: registered keys, expiry, last stamp, API key scopes, custody mode and gateway reports. What it checks and what still needs a person.",
  summary: "A Setup complete bar and an error list in the Cloud dashboard, from what your account data shows. It never claims a passed review.",
  date: d,
  tldr: `<p>Owners and admins can press <b>Run integration check</b> on Overview or the Integration check page. It reads your registered agent keys, latest stamp, API keys and gateway reports, and shows a Setup complete bar with what to fix. It is free on every plan. Checks that need your code or test messages are listed as needing a person, and a full bar does not mean your integration passed review.</p>`,
  faq: [
    ["Does it cost anything?", "No. It runs on every plan, for owners and admins, up to 10 times an hour."],
    ["Does a full bar mean my integration is correct?", "No. It means no problem was found in what your account data can show. Whether your code signs every message, verifies before acting and stops replays needs your code or test messages, and those checks are listed as needing a person."],
    ["Does it read my messages?", "No. It reads key records, the time of your latest stamp, API key labels, scopes and ages, your stamp policy and what your gateways report. No message content is read."],
  ],
  body: `
<h2>What it looks at</h2>
<ul>
<li>Agent keys: one active key per agent, rotation done at least once, keys expired or expiring within 30 days, old message formats still accepted.</li>
<li>API keys: live keys that can register or manage keys, and keys over a year old with no expiry.</li>
<li>Stamps: whether the account has stamped in the last 30 days.</li>
<li>Custody mode: whether your stamp policy lets message content reach Cloud.</li>
<li>Gateways, when agent controls are on: gateways that stopped reporting, reports in clear instead of blind mode, shadow decisions, kill requests that were never applied.</li>
</ul>
<h2>What it leaves to a person</h2>
<p>It lists the checks that need your code, live traffic or test messages, such as signing every message, verifying before acting, replay protection and key storage. They are shown apart and do not count toward the bar. The same list is the <a href="${SITE.cloud}/integration-review.html">integration review</a> checklist.</p>
<h2>What it is not</h2>
<ul>
<li>It is not a security audit, a penetration test or a certification.</li>
<li>It does not look at your code or your messages.</li>
<li>A run is a snapshot. Integration check alerts watch for changes between runs.</li>
</ul>`,
},
{
  slug: "fix-prompts-for-the-vernot-integration-check",
  title: "Fix prompts: hand an integration check finding to your coding agent",
  seoTitle: "Copy a fix prompt from the VERNOT integration check into Claude Code, Cursor or Codex",
  description: "Each finding in the free VERNOT Cloud integration check now has a prompt you copy in one click and paste into a coding agent. What the prompt holds, what it leaves out and what still needs a person.",
  summary: "Each finding in the integration check now comes with a prompt for your coding agent, with the steps for the agent and the steps only a person can do.",
  date: "2026-12-21",
  tldr: `<p>The free <a href="/blog/free-integration-check-in-the-vernot-cloud-dashboard.html">integration check</a> in the VERNOT Cloud dashboard now has a prompt beside each finding. Click it, paste it into Claude Code, Cursor, Codex or another coding agent, and the agent looks for the cause in your code. One more button copies a single prompt for every open finding. The prompt never contains an API key or a secret signing key.</p>`,
  faq: [
    ["Does VERNOT Cloud run the agent?", "No. The dashboard only copies text. Your own agent runs it, in your project, with the access you give it."],
    ["Is there a key in the prompt?", "No. The check never holds the full value of an API key or a secret signing key, and the prompt removes anything in a label that looks like a VERNOT API key. It does hold names from your account, such as agent ids, key labels and gateway ids, so treat it like any other internal note."],
    ["Can the agent fix everything?", "No. Registering or retiring a key, changing the stamp policy, turning on enforce mode and lifting a suspension need a person. Each prompt lists those steps apart."],
    ["What does it cost?", "Nothing. The check and its prompts are on every plan. Owners and admins run the check."],
  ],
  body: `
<h2>What is in a prompt</h2>
<ul>
<li><b>What the check saw:</b> the finding, with the names and dates it has, such as which agent's key expires and when.</li>
<li><b>Steps for the agent:</b> where to look in the project, what to prepare and what to test.</li>
<li><b>Steps for a person:</b> what has to happen in the dashboard, and who may do it.</li>
<li><b>When it is fixed:</b> what the next check, or the dashboard, should show.</li>
</ul>
<h2>An example</h2>
<p>A key for an agent expires in nine days. The prompt asks the agent to find where that key is loaded, make a new key in a new file, print its registration, and prepare the change that switches over. It tells you to register the new key on the Agents page and to retire the old one once the new key is live. Messages the old key signed before then still verify.</p>
<h2>How it stays safe to paste</h2>
<p>Agent ids and labels are typed by people, so a name could be written to look like an instruction. The prompt puts what the check saw on one quoted line and tells the agent to treat it as data. That lowers the risk. It does not remove it, so read the prompt before you paste it: the arrow beside the button opens the full text.</p>
<p>Each prompt also tells the agent to show you a plan and wait for your yes before it changes existing code, deploys, restarts or deletes anything.</p>
<h2>What it does not do</h2>
<ul>
<li>The check reads account data, not your code. The agent has to confirm the cause in the project first.</li>
<li>An agent can be wrong. Review its change like any other.</li>
<li>Run the integration check again afterwards. A cleared finding is not a passed review or a security audit.</li>
</ul>`,
},
{
  slug: "vernot-integration-check-reads-refused-stamps-and-sends-a-test-message",
  title: "The integration check now looks at what happened, not only what is set up",
  seoTitle: "VERNOT integration check: refused stamps, gateway self checks and a one click test message",
  description: "The free VERNOT Cloud integration check now reads refused stamps, dead API keys, the monthly limit and each gateway's own self check, and can send a real test message. What it finds, what it cannot see and what a test costs.",
  summary: "The free integration check now reads refused stamps, dead API keys, limits and gateway self checks, and one button sends a real test message.",
  date: "2026-12-22",
  tldr: `<p>The free <a href="/blog/free-integration-check-in-the-vernot-cloud-dashboard.html">integration check</a> used to look mostly at how an account was set up. It now also reads what happened on it: stamps that were refused and why, API keys that no longer work but are still called, the monthly limit, silence that is unusual for your account, and what each gateway's own self check found. A new button sends one real test message. Routine states, such as a rotation in progress, moved to a <b>good to know</b> list that does not lower the score.</p>`,
  faq: [
    ["Does the test message touch my agents or my messages?", "No. The dashboard makes a throwaway key in your browser, signs one message with it, stamps it, then retires the key. Your agents and their keys are not used."],
    ["Does a test message cost anything?", "It uses one of the month's receipts, and the page says so before you press the button. Running the check on its own uses none."],
    ["Can it see a wrong API key?", "Yes, when the message is signed by an agent key registered on your account. The key it was sent with belongs to nobody, but the signature shows whose agent it is, so the check can name the agent. The refused call also says what is wrong with the key: not set, cut short, unknown or revoked."],
    ["Does it read message content?", "No. It reads the result of each stamp request, key records, receipt times and gateway reports. The words in your messages are not used."],
  ],
  body: `
<h2>What it reads now</h2>
<ul>
<li><b>Refused stamps:</b> which API key, how recently, and the reason in plain words: an unregistered or retired signing key, a signature that does not match, an account that takes hashes only.</li>
<li><b>API keys:</b> an agent that sends no key, half a key or one we never made, no working key left, a revoked or expired key that something still calls, a key in use that is about to expire, a registration that was refused.</li>
<li><b>The account:</b> the monthly receipt limit used up or close, a payment overdue, stamps paused, a sandbox that has ended.</li>
<li><b>Silence:</b> how long is too long depends on how often your account usually stamps. A weekly job is not flagged after six days. An hourly one is flagged after three. One agent that goes quiet while the others carry on is named.</li>
<li><b>Clocks:</b> an agent that sends full stamps and whose clock is off. Partners refuse a message signed over five minutes ago, even when the signature is good.</li>
<li><b>Gateways:</b> failures from the gateway's own self check, and a gateway clock that is off by two minutes or more. Past five minutes a gateway refuses a kill sent from the dashboard.</li>
</ul>
<h2>Send a test message</h2>
<p>Press <b>Send a test message</b> and the dashboard signs one message with a throwaway key, registers that key, stamps the message for real and retires the key. Then the check runs again. If the stamp was refused, the check says why, and the cause is in the account and not in your code. It works up to five times an hour.</p>
<h2>What no longer lowers the score</h2>
<p>A rotation that is under way, a key that lapsed after it was replaced, or full stamps chosen on purpose are not faults. They are listed under good to know. An old key that you retire after a rotation is no longer reported as compromised.</p>
<h2>What it still cannot see</h2>
<ul>
<li>A slow clock on an agent that sends hashes only. A blind stamp carries no signed time.</li>
<li>Your code. Signing every message, verifying before acting and stopping replays still need a person, and they are listed apart.</li>
</ul>
<p>A full bar means no problem was found in what your account shows. It is not a passed review or a security audit.</p>`,
},
];
