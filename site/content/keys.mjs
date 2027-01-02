// How a receiver finds and trusts a sender's public key. Every claim here must match the spec
// (sections 12.1 to 12.7) and the reference code (src/vernot/ownerDomain.ts, verifier.ts). Planned items say so.
import { SITE, OPEN_AS } from "./site.mjs";

export const keysPage = {
  path: "keys.html", side: true,
  title: "How VERNOT keys are found and trusted",
  description: "How a receiver finds a sender's public key: pinned keys, the owner domain file at /.well-known/vernot-keys.json, key registries, rotation and revocation. What exists today and what is planned.",
  schema: ["org", "techarticle"], crumbs: [["How keys are found"]],
  body: `
<h1>How keys are found</h1>
<p class="lede">A VERNOT message names the key that signed it by <code>key_id</code>, the SHA-256 of the public key. It never carries trust with it. The receiver looks the <code>key_id</code> up in a source it already trusts, and a key it cannot confirm is <code>key_unknown</code>.</p>

<h2 id="ways">The ways a receiver can trust a key</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Way</th><th>You use it when</th><th>Status</th></tr></thead>
<tbody>
<tr><td data-l="Way"><b>Pinned keys</b></td><td data-l="You use it when">You know your counterparties and can exchange keys over a channel you trust.</td><td data-l="Status">In the SDK today (<code>StaticKeyResolver</code>).</td></tr>
<tr><td data-l="Way"><b>Owner domain file</b></td><td data-l="You use it when">You want to check that a key speaks for <code>example.com</code>, without a registry.</td><td data-l="Status">In the spec (section 12.7) and in the TypeScript and Python SDKs today.</td></tr>
<tr><td data-l="Way"><b>Key registry</b></td><td data-l="You use it when">You want one place that answers "is this key active or revoked?" for many senders.</td><td data-l="Status">Defined in the spec (sections 12.2 to 12.4). ${SITE.cloudOpen ? "The hosted registry is live in VERNOT Cloud." : `The hosted registry opens with VERNOT Cloud soon; the waitlist is open.`}</td></tr>
<tr><td data-l="Way"><b>MCP and A2A discovery</b></td><td data-l="You use it when">You want an agent to say which keys it claims.</td><td data-l="Status">A hint only. It never makes a key trusted.</td></tr>
</tbody></table></div>

<h2 id="pinned">Pinned keys</h2>
<p>The simplest source is a list you keep yourself. You get each counterparty's public key from them over a channel you trust, such as a signed contract, a secure portal or a face to face handover, and you load it into a resolver. A message signed by any other key is refused.</p>
<pre><code>import { StaticKeyResolver } from "@vernotprotocol/sdk";

// one record per key you trust: key_id, public_key, algorithm, agent_id, owner, expires_at, revoked_at
const resolver = new StaticKeyResolver([plannerRecord, buyerRecord]);</code></pre>
<p>Your list is also where you revoke. To stop trusting a key, set <code>revoked_at</code> in its record or remove it, and the next verification refuses it. A key that arrives with a message is never added to the list.</p>

<h2 id="owner-domain">Owner domain file</h2>
<p>A registry <code>owner</code> is an account identifier. It is not a checked company name, so it does not tell you that a key belongs to <code>example.com</code>. To check that, ask the domain. A company lists the keys it stands behind in a file on its own website:</p>
<pre><code>https://example.com/.well-known/vernot-keys.json

{ "domain": "example.com",
  "keys": [ { "key_id": "&lt;64 lowercase hex&gt;", "agent_id": "planner" } ] }</code></pre>
<p>The receiver fetches that file and a key counts as the domain's only when all of these hold:</p>
<ul>
<li>the file comes over HTTPS with status 200 and no redirect, and is at most 64 KB;</li>
<li>its <code>domain</code> equals the domain asked for;</li>
<li>it lists the key's <code>key_id</code>, and when the entry names an <code>agent_id</code>, the message's <code>agent_id</code> matches.</li>
</ul>
<p>Anything else, including a failed fetch, means not verified. A good file may be cached for up to 5 minutes and a failure is not cached. Removing a key from the file stops new checks from passing, but it does not revoke the key; revocation is a registry or pinned list action (see below).</p>
<pre><code>import { OwnerDomainChecker } from "@vernotprotocol/sdk";

const owners = new OwnerDomainChecker();
const o = await owners.check("example.com", { keyId, agentId });
if (o.owner_verified) { /* this key is listed by example.com */ }</code></pre>
<p>Python has the same check: <code>OwnerDomainChecker().check("example.com", key_id, agent_id)</code>. The file shows that the domain's operator listed the key, so you are trusting whoever controls that website and its HTTPS certificate. It does not prove who the company is.</p>

<h2 id="registry">Key registries</h2>
<p>A registry maps a <code>key_id</code> to a record: the public key, algorithm, <code>agent_id</code>, <code>owner</code>, <code>registered_at</code>, <code>expires_at</code> and <code>revoked_at</code>. The spec requires that:</p>
<ul>
<li>the owner is authenticated, and proves control of the key, before a key is added, rotated or revoked;</li>
<li>an answer is a record signed with ML-DSA-44 by the registry, which the verifier refuses if the signature is wrong, the key id does not match, or the record is over 5 minutes old;</li>
<li>every revocation is published in an append only feed (an RFC 9162 Merkle log with signed checkpoints), so offline and archive verifiers can catch up and check that nothing was dropped.</li>
</ul>
<p>How a verifier finds and authenticates a registry is its own choice: the verifier pins the registry's public key, the same way it pins any other key. The spec does not name one central registry, and none is needed to use VERNOT. The hosted registry from Cipher &amp; Row is part of VERNOT Cloud${SITE.cloudOpen ? `, which is ${OPEN_AS} for sign up` : `, which is on a waitlist and opens soon`}. Anyone can run a registry that follows the spec.</p>

<h2 id="discovery">MCP and A2A discovery</h2>
<p>An agent can publish a key document: as the MCP resource <code>vernot://keys/public</code>, or in its A2A Agent Card under the extension <code>https://vernot.dev/ext/keys/v1</code>. A receiver checks that each <code>key_id</code> equals the SHA-256 of its public key. It still treats the key as unknown until a source above confirms it, because a key that travels on the same channel as the message can be the attacker's. An Agent Card signed with an ML-DSA-44 key the receiver already trusts for that agent is one such source.</p>

<h2 id="rotation">Rotation and revocation</h2>
<ul>
<li><b>Lifetime.</b> A key should live at most 180 days. A registry sets <code>expires_at</code> and verifiers enforce it.</li>
<li><b>Rotating.</b> Register the new key, start signing with it, then revoke or let the old one expire. Both may be active for up to 7 days.</li>
<li><b>Revoking.</b> A live message signed with a revoked or expired key is refused (<code>key_revoked</code>, <code>key_expired</code>). A revocation records <code>compromised_since</code>, the time from which the owner no longer vouches for what the key signed.</li>
<li><b>Pulled, not pushed.</b> A verifier asks its resolver on every verification, caching at most 5 minutes, and fails closed when it cannot reach it (<code>unavailable</code>, which is retryable, not <code>key_unknown</code>, which is final).</li>
</ul>
<p>Every state a key can be in: <a href="/security.html#state-keys">key rotation diagram</a>.</p>

<h2 id="not-yet">What does not exist yet</h2>
<ul>
<li>Agent names like <code>planner@example.com</code>, proven by a DNS TXT record, are planned for the registry and are not part of this version.</li>
<li>There is no automatic discovery by DNS, and no global directory of keys. Across organizations, today you pin keys or use the owner domain file, or a registry both sides trust.</li>
<li>Key discovery between many unrelated organizations has not been proven at scale.</li>
</ul>
<p>The full rules are in <a href="/spec.html">section 12 of the specification</a>. ${SITE.cloudOpen ? `To use the hosted registry, <a href="${SITE.cloud}/">sign up for VERNOT Cloud</a> and get keys at once.` : `To get an early sandbox key for the hosted registry, <a href="${SITE.cloud}/early-access.html">join the VERNOT Cloud waitlist</a>.`}</p>
<p class="next"><a href="/spec.html">Next: Specification →</a></p>`,
};
