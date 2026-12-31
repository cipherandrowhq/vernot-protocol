// Signed webhooks and API calls. Code blocks are cut from content/code/signed-webhooks.mts,
// which runs against draft PR 86 and prints the results quoted here.

const C = range => `<pre><code>__CODE:signed-webhooks:${range}__</code></pre>`;

export const webhooks = {
  path: "signed-webhooks.html", side: true,
  title: "Signed webhooks: public key, quantum safe, with receipts",
  description: "VERNOT signed webhooks: ML-DSA-44 signatures in the Standard Webhooks headers, no shared secret, verifiable by anyone with the sender's public key, bound to one endpoint, with optional receipts. Signed API calls with RFC 9421.",
  schema: ["org", "techarticle"], crumbs: [["Signed webhooks"]],
  body: `
<h1>Signed webhooks</h1>
<p class="lede">Webhooks anyone can verify, signed to hold up against quantum computers, with a receipt for the deliveries that matter. The sender signs each delivery with a public key, so there is no shared secret, and anyone with the sender's key can check it, today or years from now.</p>

<h2>What is different from HMAC webhooks?</h2>
<p>Most webhooks today are signed with HMAC and a secret both sides hold. HMAC-SHA256 is not broken by quantum computers. What it cannot do is prove anything to a third party: the receiver holds the same secret, so it could have made the message itself.</p>
<ul>
<li><strong>Public key, no shared secret.</strong> The sender signs with ML-DSA-44 (FIPS 204). Receivers only need the sender's public key, which is safe to publish.</li>
<li><strong>Anyone can verify.</strong> An auditor, a court or a partner can check a delivery with the public key alone.</li>
<li><strong>Quantum safe.</strong> ML-DSA-44 is a NIST post-quantum signature, so the proof stays good after classic signatures can be forged.</li>
<li><strong>Bound to one endpoint.</strong> The signature covers your endpoint id and the message id, so a captured delivery cannot be sent to another endpoint, or replayed once seen.</li>
<li><strong>Nothing breaks.</strong> Same three headers as Standard Webhooks. The ML-DSA token sits next to the usual HMAC and Ed25519 tokens, and receivers ignore tokens they do not know.</li>
<li><strong>Receipts, if you want them.</strong> Only a fingerprint of the delivery goes to the receipt log, never the body. Later, anyone can prove this exact event was sent by this key, unchanged, no later than that time.</li>
</ul>

<h2>How does a signed delivery look?</h2>
<div class="scroll"><table>
<thead><tr><th>Header</th><th>Value</th></tr></thead>
<tbody>
<tr><td><code>webhook-id</code></td><td>The message id, the same on every retry</td></tr>
<tr><td><code>webhook-timestamp</code></td><td>Seconds since 1970</td></tr>
<tr><td><code>webhook-signature</code></td><td>Space separated tokens: <code>vn1,</code> ML-DSA-44 (required by VERNOT receivers), <code>v2a,</code> Ed25519 (optional, for hybrid), <code>v1,</code> HMAC (optional, for old receivers)</td></tr>
</tbody></table></div>
<p>Each signature covers SHA-256 of <code>endpoint_id.msg_id.timestamp.body</code>, the same digest Standard Webhooks signs with Ed25519. The <code>vn1</code> token adds about 3.2 KB to the headers.</p>

<h2>Step 1: sign a delivery</h2>
<p>Make an ML-DSA-44 key, and an Ed25519 key if your receivers want hybrid. Publish the public keys as a key set, for example at <code>/.well-known/vernot-webhook-keys.json</code>.</p>
${C("9-22")}
<p>Prints the three headers and the tokens in the signature: <code>vn1</code>, <code>v2a</code>, <code>v1</code>.</p>

<h2>Step 2: verify it on the receiver</h2>
<p>Use the raw body bytes as received, and your endpoint id from your own config, never from the request. Load the sender's key set once and cache it for up to 5 minutes.</p>
${C("24-34")}
<p>Results: the first delivery passes (<code>true checked</code>), the same delivery again is a <code>replay</code>, and a changed amount or another endpoint id gets <code>no_valid_signature</code>. A retry you already handled should get a 2xx, since senders retry with the same id.</p>

<h2>Step 3: keep old receivers working</h2>
${C("36-37")}
<p>Prints <code>true</code>. One header serves every receiver while they move over. An HMAC or Ed25519 token alone never passes a VERNOT receiver: <code>vn1</code> is required, and the <code>hybrid</code> policy requires <code>v2a</code> as well.</p>

<h2>Can I sign API calls too?</h2>
<p>Yes. For any HTTP request between services or agents, VERNOT uses HTTP Message Signatures (RFC 9421) with <code>alg="ml-dsa-44"</code>, covering the method, the URL and a digest of the body (RFC 9530).</p>
${C("39-44")}
<p>The signed call verifies with the caller's key id; a changed body gets <code>digest_mismatch</code>. Each call carries a creation time, a 5 minute expiry and a random nonce for replay checks.</p>

<h2>Can responses and streams be signed?</h2>
<p>Yes. A server signs its response the same way (<code>signHttpResponse</code>), covering the status code, a digest of the body, and the request's own signature. So a response verifies only against the one request it answers, not another call to the same URL, and a request signature can never pass as a response.</p>
<p>For bodies sent in pieces (chunked HTTP, server-sent events, long exports), <code>WebhookStreamSigner</code> chains every chunk into a hash and signs a checkpoint every few chunks plus a final mark. The receiver releases data only up to the last verified mark, so a changed, dropped, repeated or reordered chunk, a chunk spliced in from another stream, or a stream cut short is refused as it arrives, without one 2.4 KB signature per chunk.</p>

<h2>How do receipts work?</h2>
${C("46-49")}
<p>The sender wraps the delivery's digest in an ordinary signed VERNOT message (2,664 bytes here) and sends it to the stamp service, which adds it to the receipt log. The body and your customer data never leave you. Anyone holding the delivery can rebuild the digest and check the receipt; a changed body does not match (<code>false</code>).</p>

<h2>What should a receiver check?</h2>
<ol>
<li>All three headers are there and well formed.</li>
<li>The timestamp is within 5 minutes of now.</li>
<li>The digest uses your own endpoint id.</li>
<li>At least one <code>vn1</code> verifies under a key that was valid at the delivery's time (and a <code>v2a</code> too, under the hybrid policy).</li>
<li>The (endpoint id, message id) pair has not been seen before, in a store shared by all your servers.</li>
</ol>

<h2>How do keys rotate?</h2>
<p>Each key in the key set has a start date, an end date and a status: active, retiring or revoked. To rotate, publish the new key, sign with both for up to 7 days, then retire the old one. A revoked key stops at once. Key ids are the SHA-256 of the public key, and receivers check that each id matches its key.</p>

<h2>How do others sign webhooks today?</h2>
<div class="scroll"><table>
<thead><tr><th>Who</th><th>Signing</th><th>Third party can verify</th><th>Quantum safe</th><th>Receipts</th></tr></thead>
<tbody>
<tr><td><a href="https://docs.stripe.com/webhooks#verify-events">Stripe</a></td><td>HMAC</td><td>no</td><td>HMAC holds up, but proves nothing to others</td><td>no</td></tr>
<tr><td><a href="https://docs.svix.com/receiving/verifying-payloads/how-manual">Svix</a></td><td>HMAC, Ed25519 optional</td><td>with Ed25519</td><td>no</td><td>no</td></tr>
<tr><td><a href="https://hookdeck.com/docs/authentication">Hookdeck</a></td><td>HMAC</td><td>no</td><td>HMAC holds up, but proves nothing to others</td><td>no</td></tr>
<tr><td><a href="https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md">Standard Webhooks</a></td><td>HMAC or Ed25519</td><td>with Ed25519</td><td>no</td><td>no</td></tr>
<tr><td><a href="https://github.com/KnightsbridgeAIQ/kxco-pq-webhook">kxco-pq-webhook</a></td><td>HMAC plus ML-DSA</td><td>yes</td><td>yes, without endpoint binding</td><td>no</td></tr>
<tr><td>VERNOT</td><td>ML-DSA-44, plus Ed25519 and HMAC</td><td>yes</td><td>yes</td><td>yes</td></tr>
</tbody></table></div>
<p class="small">From each project's public docs, read 4 December 2026.</p>

<h2>What does it cost?</h2>
<p>The library, the receiver kits and key sets are free and open source, like the rest of VERNOT. Receipts come from stamps on the hosted service; see <a href="/hosted.html">Pricing</a>.</p>

<h2>Which languages are covered?</h2>
<p>Senders and receivers in Node, Python and Go, all checked against the same test cases, and every receiver checks every sender. They are in <code>kit/vernot-webhooks</code> with the full rules in its <code>SPEC.md</code>.</p>

<h2>What is not done yet?</h2>
<ul>
<li>Names and headers may still change before 1.0.</li>
<li>No hosted sending, retries or delivery dashboard. The library signs; you deliver.</li>
<li>Hybrid is two tokens today; one combined token is planned.</li>
<li>VERNOT has had internal reviews only, no outside security audit yet.</li>
</ul>
<p>New to VERNOT? Start with <a href="/how-to-use.html">How to use VERNOT</a>, or see <a href="/use-cases.html">use cases</a>.</p>
`,
};
