// Delegation guide (/delegation.html): spec 12.8 grants as they ship in src/vernot/delegation.ts and
// kit/vernot-py/vernot/delegation.py. Names, limits and reason codes below are the code's. The "Not built yet"
// list must stay in step with the code: per-grant revocation across companies, once and budget caveats and signed
// acceptance are in development (positioning approved by John, 19 Dec 2026).
import { SITE } from "./site.mjs";

const c = s => `<code>${s}</code>`;

export const delegationGuide = {
  path: "delegation.html", side: true,
  title: "Delegation for AI agents: signed grants across companies",
  description: "Let a person or company give an AI agent limited authority that another company can check: signed grants with amount, recipient and time limits, chains that only narrow, and clear refusal codes. Spec 12.8.",
  schema: ["org", "techarticle"], crumbs: [["Delegation"]],
  body: `
<h1>Delegation</h1>
<p class="lede">A signature says which agent sent a message. A grant says who allowed it, and within what limits. The grant rides inside the signed message, so a receiver at another company checks it on its own machine, with no shared login. It asks VERNOT Cloud one thing: whether the grant was cancelled.</p>

<h2>The idea in one example</h2>
<figure class="gwf gwc" aria-label="Jane Park allows up to $50,000. procurement-agent passes on up to $10,000. invoice-bot asks for $12,400 and Globex refuses it.">
<div class="gwf-row"><span class="gwf-box">Jane Park<b>up to $50,000</b></span> <span class="gwf-box">procurement-agent<b>up to $10,000</b></span> <span class="gwf-box">invoice-bot<b>asks for $12,400</b></span> <span class="gwf-box on">Globex<b>refuses it</b></span></div>
</figure>
<ol>
<li>Jane Park at Acme signs a grant to ${c("procurement-agent")}: the action ${c("mcp:tool:pay_invoice")}, at most $50,000, only to Globex's billing agent, for one hour.</li>
<li>${c("procurement-agent")} signs a narrower grant to ${c("invoice-bot")}: at most $10,000. It cannot widen anything Jane allowed.</li>
<li>${c("invoice-bot")} signs its message with the chain attached. Its signature covers the chain.</li>
<li>Globex checks every grant's signature, that the chain starts at a key it trusts for Acme, that each link is in force, and that the request fits every limit. $12,400 is refused with ${c("delegation_caveat")}.</li>
</ol>

<h2>Issue a grant</h2>
<pre><code>import { issueGrant, vernot } from "@vernotprotocol/sdk";

// Jane's key (a person or a service) grants the agent's key a scope and limits.
const grant = await issueGrant(jane, {
  subject: agent.keyId,
  scope: ["mcp:tool:pay_invoice"],
  caveats: [
    { type: "max", field: "/amount", value: 50000 },
    { type: "to", key_ids: [globexBilling.keyId] },
  ],
  ttlMs: 60 * 60 * 1000,                 // one hour; at most 7 days
  principal: "did:web:acme.example:users:jane",
});

// The agent signs as usual. The chain goes into every message it signs.
const v = vernot({ identity: agent, peers, delegation: [grant] });</code></pre>
<p>To hand on part of it, the agent issues its own grant with ${c("parent: grant")}. The SDK refuses a child that was not issued by the parent's subject. In Python the same call is ${c("issue_grant(issuer, subject, scope, caveats, ttl_ms, ...)")}.</p>

<h2>Check it before you act</h2>
<pre><code>import { checkMessageDelegation } from "@vernotprotocol/sdk";

const r = await checkMessageDelegation(msg, signerKeyId,
  { action: "mcp:tool:pay_invoice", args: msg.content, recipient: me.keyId },
  { resolver, trustedRoots: [acmeRootKeyId], required: true });
if (!r.ok) refuse(r.reason);             // e.g. delegation_caveat
// r.principal and r.rootKeyId say who allowed it.</code></pre>
<p>${c("trustedRoots")} has no default: you choose which keys may start a chain, for example the keys a partner publishes at its own domain (spec 12.7). The MCP and A2A wrappers take the same policy.</p>

<h2>Limits</h2>
<table><thead><tr><th>Caveat</th><th>Passes when</th></tr></thead><tbody>
<tr><td>${c("max")}, ${c("min")}</td><td>The number at ${c("field")} (a JSON Pointer into the signed arguments) is at most, or at least, ${c("value")}.</td></tr>
<tr><td>${c("eq")}</td><td>The value at ${c("field")} equals ${c("value")}.</td></tr>
<tr><td>${c("in")}</td><td>The value at ${c("field")} is one of ${c("values")}.</td></tr>
<tr><td>${c("to")}</td><td>The message is addressed to one of ${c("key_ids")}.</td></tr>
<tr><td>Anything else</td><td>Never. An unknown caveat fails closed with ${c("delegation_caveat_unknown")}.</td></tr>
</tbody></table>
<p>A chain has at most 8 grants. Each grant lasts at most 7 days (an hour by default) and must sit inside its parent's scope and time.</p>

<h2>Why a check fails</h2>
<table><thead><tr><th>Reason</th><th>Meaning</th></tr></thead><tbody>
<tr><td>${c("delegation_required")}</td><td>The policy needs a chain and the message has none.</td></tr>
<tr><td>${c("delegation_invalid")}</td><td>The chain is malformed, too long or its links do not connect.</td></tr>
<tr><td>${c("delegation_untrusted")}</td><td>It does not start at a trusted root, or an issuer key is not active (for example, revoked).</td></tr>
<tr><td>${c("delegation_signature")}</td><td>A grant's signature does not check.</td></tr>
<tr><td>${c("delegation_expired")}</td><td>A grant is not yet in force or has ended.</td></tr>
<tr><td>${c("delegation_scope")}</td><td>The action is outside a grant's scope.</td></tr>
<tr><td>${c("delegation_caveat")}</td><td>The request breaks a limit.</td></tr>
<tr><td>${c("delegation_caveat_unknown")}</td><td>A limit the receiver does not understand.</td></tr>
<tr><td>${c("unavailable")}</td><td>A key could not be looked up. Refuse, and try again later.</td></tr>
</tbody></table>

<h2>Revoke a grant</h2>
<p>Three ways, from the strongest. Revoke the key that issued a grant (spec 12.4), and receivers that see the revocation refuse every chain under it with ${c("delegation_untrusted")}. Or revoke one grant: the issuer signs a revocation (<code>revokeGrant</code> in TypeScript, <code>revoke_grant</code> in Python, spec 12.8.1) and a receiver that checks grant status refuses that grant with ${c("delegation_revoked")}, with no key rotated. A grant with the <code>live_status</code> caveat makes the receiver check a fresh status every time. Another key of the same owner may sign the revocation, so a teammate can stop an agent when the person who allowed it is away. Keep grants short either way, so the worst case is bounded by their end time. A self-hosted gateway under your root key also stops on one signed revocation (<a href="${SITE.cloud}/agent-controls/kill-switch.html">kill switch</a>).</p>
<h3 id="cancelled">How a receiver finds out</h3>
<p>The MCP and A2A wrappers, ${c("checkMessageDelegation")} and a gateway that requires grants (${c("requireDelegation")}) ask VERNOT Cloud on their own, with no account or key. They send the issuer's key id and the grant's id, never the message. An answer is used for about 30 seconds. If VERNOT Cloud can't be reached, the last answer holds until it is 5 minutes old, then those calls are refused. A receiver that has never reached it since it started lets the call pass and logs a warning.</p>
<p>To change this, set ${c("grantStatus")} (${c("grant_status")} in Python; under ${c("control")} in the gateway's ${c("gateway.json")}). ${c('"every"')} also refuses if VERNOT Cloud was never reached. ${c('"risky"')} asks only for A2A messages and for calls that look like they move money or can't be undone. ${c('"warn"')} doesn't ask, and logs that once. ${c('"off"')} doesn't ask. An older gateway never asks, and stops at start if it finds this setting: download the newest one from the dashboard first.</p>
<p>You can also pass a source of your own, such as ${c("staticGrantStatus")} with your own list. Then VERNOT Cloud is not contacted. Packages up to 0.7.12 never ask without a source, so update them.</p>
<p>A source of your own that can't be reached means the call is refused. Every state a grant can be in: <a href="/security.html#state-grants">grant diagram</a>.</p>

<h2>Limits on use</h2>
<p>Two more caveats (spec 12.8.2): <code>once</code>, and <code>budget</code> for a spending limit. A receiver counts them against a ledger it keeps, reserved last and atomically, so a refused call spends nothing, and a sub-agent spends from its parent grant's budget. A used-up grant is refused with ${c("delegation_exhausted")}. The count is only as shared as the receiver's ledger: use the gateway's shared ledger if more than one process receives.</p>

<h2>Signed acceptance</h2>
<p>The receiving company can sign an ordinary message that binds the SHA-256 of the exact wire it accepted or rejected (spec 12.12): <code>acceptanceMessage</code> and <code>checkAcceptance</code>, or <code>acceptance_message</code> and <code>check_acceptance</code> in Python. A mismatch is refused with ${c("acceptance_mismatch")} or ${c("acceptance_invalid")}.</p>

<h2>Not built yet</h2>
<ul>
<li>A shared, cross-company ledger for budgets: each receiver keeps its own.</li>
<li>Cancelling a grant for a receiver that turned the check off.</li>
</ul>
<p>The full rules are in <a href="/spec.html">the spec</a>, section 12.8. Human approvals for one action are section 12.10.</p>
<p class="next"><a href="/security.html">Next: Security →</a></p>
`,
};
