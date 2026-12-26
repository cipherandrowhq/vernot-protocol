// Agent payments posts (draft, 4 Dec 2026). Claims are checked against the reference
// code (src/vernot/commerce, 24 tests) and the protocol specs read that day: AP2 v0.2, UCP (main,
// 3 Dec 2026), ACP 2026-04-17. Nothing has been submitted to any of these protocols.
// Wiring: in posts.mjs, import COMMERCE_POSTS and add ...COMMERCE_POSTS after ...LAUNCH_POSTS.
import { SITE, PRICE } from "./site.mjs";

const d = SITE.postDate;
const NOT = `<p class="small">These records show what was verified, by whom and when. They do not decide whether a purchase is allowed: to limit spend or hold a call for a person, use VERNOT Cloud agent controls, for calls routed through your gateway. These bindings are a draft in our reference code with tests, have had internal review only and no outside audit yet, and nothing has been proposed to the AP2, UCP or ACP projects. Sample names and numbers are made up.</p>`;
const PAID = `<p>Signing and verifying are free and work offline. On VERNOT Cloud, each record logged is one receipt: ${PRICE.free.toLocaleString("en-US")} receipts a month free, then $${PRICE.base.toFixed(2)} per 1,000. Cloud also has agent controls to limit, approve and stop agent payments in your own gateway. Banks, processors and marketplaces can run their own log instead.</p>`;
const post = (o) => ({ date: d, ...o, body: `${o.body}\n${NOT}` });

const RECORD = `<p>An evidence record is a small JSON statement: which protocol, which artifact, the SHA-256 of the artifact exactly as received, each signature that was checked (algorithm, key thumbprint, result) and the hashes that link it to other artifacts. It holds no items, prices, names, addresses or card data. The verifying party signs it with its VERNOT key (ML-DSA-44), and the receipt log adds it to an append only Merkle log (RFC 9162) with a signed checkpoint, so the record can't be quietly removed or backdated once that checkpoint is published.</p>`;

export const COMMERCE_POSTS = [
post({
  slug: "vernot-for-agent-payments",
  title: "VERNOT for agent payments: one trail across AP2, UCP, ACP and x402",
  seoTitle: "Agent payment evidence across AP2, UCP, ACP and x402 (quantum safe)",
  description: "Agent payments now span several protocols. VERNOT verifies the signatures each one uses and records them as one checkable, quantum safe trail for disputes and audits.",
  summary: "One purchase can touch four protocols. VERNOT turns their signatures into one trail a bank, merchant or auditor can check years later.",
  tldr: `<p>An agent purchase today can start as a UCP checkout, be authorized with AP2 mandates, be paid over card rails through ACP or as a stablecoin payment through x402, all coordinated over A2A. Each protocol signs its own messages, mostly with ES256. None of them keeps a shared record that ties the pieces together or proves when they were seen. In a draft in our reference code, VERNOT verifies each protocol's signature, records the result as a signed evidence record in a public log, and joins the records by shared hashes. The result is one trail per purchase that anyone with the artifacts and their receipts can check, even after keys rotate, because each key is judged at the time the log first saw the record.</p>`,
  faq: [
    ["Does VERNOT replace AP2, UCP, ACP or x402?", "No. It sits beside them. Their messages and signatures stay exactly as they are; VERNOT verifies those signatures and records the result."],
    ["Won't these protocols add quantum safe signatures themselves?", "Probably, and that is fine. VERNOT checks ES256 today and ML-DSA when they adopt it. What it adds does not depend on the algorithm: a timestamp from a party outside the deal, a log where any edit or removal shows to anyone who kept an earlier checkpoint, key status at the time of use, and one trail across protocols."],
    ["What does a bank or card issuer get from this?", "Evidence it can check without trusting the logs of the merchant or the agent platform. It shows what the customer authorized, what the merchant offered, what was paid, and when a third party first saw each one."],
    ["Is any personal data in the log?", "No. Records hold hashes and verification results. Identifiers such as order and session ids are hashed with a namespace, so records join without exposing the ids."],
  ],
  body: `
<h2>Why does agent commerce need a shared record?</h2>
<p>When a person buys something, the bank has a cardholder to ask. When an agent buys something, the bank has messages. If the customer later says "I never approved that", the issuer, the merchant and the agent platform each hold part of the story in their own systems, signed with keys they control, under retention rules they choose.</p>
<p>The new agent payment protocols already do the hard part of proving consent. AP2 has the customer sign a mandate. UCP has the merchant sign the checkout. ACP signs requests and scopes payment tokens. x402 settles payments on a chain. What none of them provides is the shared record a dispute needs, and AP2 says so plainly: retention and retrieval of dispute evidence are out of its scope.</p>

<h2>What does one purchase look like across protocols?</h2>
<div class="scroll"><table>
<thead><tr><th>Step</th><th>Protocol</th><th>Signed by</th><th>Algorithm today</th></tr></thead>
<tbody>
<tr><td>Agents agree the task</td><td>A2A</td><td>Usually nobody</td><td>none</td></tr>
<tr><td>Merchant offers a checkout</td><td>UCP</td><td>Merchant</td><td>ES256</td></tr>
<tr><td>Customer authorizes it</td><td>AP2 mandates</td><td>Customer, then agent</td><td>ES256</td></tr>
<tr><td>Payment</td><td>ACP token or x402</td><td>Agent, PSP, chain</td><td>ES256, Ed25519, secp256k1</td></tr>
<tr><td>Receipts</td><td>AP2 receipts</td><td>Merchant, processor</td><td>ES256</td></tr>
</tbody></table></div>
<p>Every signature in that table can be forged by a large enough quantum computer, and every artifact in it is kept as evidence for years. Card disputes can be raised months after a purchase, and financial records are typically kept for five to seven years.</p>

<h2>What does VERNOT add?</h2>
${RECORD}
<p>Each party that verifies an artifact (the merchant, the credential provider, the processor) can write one record. Records join on hashes the protocols already carry. AP2's payment mandate names the checkout by the same hash as the checkout mandate; a UCP checkout and an x402 payment can carry it too. In our tests a UCP checkout, its two AP2 mandates and an x402 payment come back as one trail, and an unrelated purchase does not.</p>

<h2>What does it catch that the protocols alone cannot?</h2>
<ul>
<li><strong>The same approval spent twice.</strong> AP2 warns that a compromised agent could use one open mandate for two purchases, and asks each verifier to watch for it. Each verifier only sees its own traffic. Records with the open mandate's hash show every live use of it in one place.</li>
<li><strong>A key that was fine then and revoked now.</strong> Merchant keys rotate every 90 days under UCP's guidance. A receipt's checkpoint time lets a checker judge each key at the time it was used.</li>
<li><strong>A record someone edited.</strong> The log is append only with signed checkpoints, so a record cannot be changed or removed without it showing to anyone who kept an earlier checkpoint.</li>
</ul>

<h2>What if the protocols move to quantum safe signatures?</h2>
<p>Good. VERNOT already verifies ML-DSA-44, ML-DSA-65 and ML-DSA-87 in JOSE form, and in our tests the full AP2 flow runs with ML-DSA keys with no other change. The record states which algorithm each signature used, so an archive stays readable across the switch. Until then, the record itself is signed with ML-DSA-44, so the evidence about an ES256 mandate does not share its weakness.</p>

<h2>Where is it?</h2>
<p>The bindings are in our reference code as a draft with tests, including checks against AP2's own published mandate examples. Per protocol detail: <a href="/blog/ap2-mandate-receipts.html">AP2</a>, <a href="/blog/ucp-quantum-safe-checkout.html">UCP</a>, <a href="/blog/acp-agentic-checkout-evidence.html">ACP</a> and <a href="/blog/x402-signed-agent-requests.html">x402</a>.</p>
${PAID}`,
}),

post({
  slug: "ap2-mandate-receipts",
  title: "AP2 mandates: receipts for dispute evidence",
  seoTitle: "AP2 (Agent Payments Protocol) mandate evidence and receipts with VERNOT",
  description: "AP2 mandates prove a customer authorized an agent's purchase. VERNOT verifies them, logs a signed record, and catches one open mandate used twice.",
  summary: "AP2 proves the customer said yes. VERNOT keeps that proof checkable for as long as a dispute can last.",
  tldr: `<p>AP2 (Agent Payments Protocol, now at the FIDO Alliance) secures agent purchases with two signed mandates. A Checkout Mandate covers what is bought and a Payment Mandate covers how it is paid. Each is answered by a signed receipt. AP2 leaves retention and retrieval of that evidence out of scope, and its reference code checks receipts against a store it does not define. VERNOT verifies the mandate chain with whatever algorithm it uses, writes a signed evidence record to an append only log, and can show every use of one open mandate in one place. Our verifier checks AP2's own published examples.</p>`,
  faq: [
    ["What is an AP2 mandate?", "A signed SD-JWT credential. A closed mandate approves one specific checkout or payment. An open mandate sets limits (merchants, amounts, items) inside which the customer's agent may close mandates on its own."],
    ["What is the AP2 double spend risk?", "A compromised agent presenting two closed mandates under one open mandate before either is rejected. AP2 asks verifiers to guard against it. A shared log of mandate records makes it visible."],
    ["Does VERNOT change AP2 messages?", "No. It verifies them as they are. Optionally a receipt can carry a pointer to the log entry, which AP2 already allows as an extra receipt property."],
  ],
  body: `
<h2>What does AP2 prove?</h2>
<p>A lot. A merchant signs the checkout. The customer, through a trusted screen, signs a mandate bound to that checkout by its hash. A payment mandate is bound to the same hash, so the payment cannot be moved to another basket. With an open mandate, the customer sets limits and the agent closes the purchase itself, signing with a key the customer's mandate names. Each verifier returns a signed receipt.</p>

<h2>What is left for someone else?</h2>
<ul>
<li><strong>Keeping the evidence.</strong> AP2 states that "retention, and retrieval requirements are outside the scope of this specification".</li>
<li><strong>A store for receipts.</strong> The AP2 SDK verifies a receipt by asking a callback whether its reference exists in a store. Which store is up to you.</li>
<li><strong>Seeing double use.</strong> Each verifier sees only the mandates sent to it.</li>
<li><strong>Time.</strong> Mandates are signed with ES256. Years later, a checker needs to know the key was still valid when the mandate was used, not just that the signature verifies.</li>
</ul>

<h2>How does VERNOT fill those gaps?</h2>
<p>A merchant or credential provider that verifies a mandate also writes an evidence record:</p>
${RECORD}
<p>For a mandate, the record links the checkout hash, the closed mandate and the open mandate it came from. For a receipt, it links the closed mandate the receipt answers and whether it was a success or a rejection. With those links, the log shows every closed mandate presented under one open mandate, and which ones a rejection receipt released. Two live ones is the double spend AP2 describes.</p>

<h2>Did we test it against real AP2?</h2>
<p>Yes, as far as AP2 publishes. AP2's documentation includes encoded mandate chains. Our verifier checks the agent's ES256 signature on them, the hash binding to the open mandate, the checkout hash, and that the payment mandate names the same checkout. The examples do not publish the root signing key, so that one signature is tested only on chains we built in the same shape. While testing we found AP2 defines a receipt's reference two different ways (the spec text and the SDK compute different hashes); we accept both and keep one.</p>

<h2>What happens when AP2 adds ML-DSA?</h2>
<p>The same code verifies it. In our tests the whole flow, customer, agent and merchant, runs with ML-DSA-44 JOSE keys and nothing else changes. The record notes which algorithm each signature used.</p>
${PAID}
<p>Read the <a href="/blog/vernot-for-agent-payments.html">overview across protocols</a>.</p>`,
}),

post({
  slug: "ucp-quantum-safe-checkout",
  title: "UCP: a quantum safe cosignature for every checkout",
  seoTitle: "UCP (Universal Commerce Protocol) quantum safe checkout signatures with VERNOT",
  description: "A UCP vendor capability that adds an ML-DSA cosignature beside the merchant's ES256 signature, locks the session so it cannot be stripped, and links the checkout to its AP2 mandates.",
  summary: "UCP merchants sign checkouts with ES256. One vendor capability adds an ML-DSA cosignature without breaking anyone.",
  tldr: `<p>In UCP with AP2 mandates, the merchant signs each checkout with ES256 so the agent cannot change the price or items. That signature is the foundation of the customer's mandate, and it is the kind a quantum computer can forge. VERNOT adds a vendor capability, <code>dev.vernot.commerce.evidence</code>, under UCP's own rules for vendor namespaces. The merchant adds an ML-DSA cosignature (or ML-DSA plus Ed25519) beside the ES256 one, the ES256 signature covers it, and once negotiated a checkout without it is refused. Platforms that do not use the capability see no change.</p>`,
  faq: [
    ["Do we need permission from UCP to use this?", "No. UCP lets vendors publish capabilities under their own reverse domain name without approval. Only names under dev.ucp need the UCP body."],
    ["Does it break platforms that only know ES256?", "No. They verify the merchant's ES256 signature exactly as before. In our tests a verifier following UCP's own steps accepts the cosigned checkout."],
    ["Why lock the session?", "UCP accepts a request when any one of its signatures verifies. Without a lock, stripping the quantum safe signature would leave ES256 alone. Once this capability is negotiated, a missing or bad cosignature is a refusal."],
  ],
  body: `
<h2>What does the merchant signature in UCP do?</h2>
<p>When UCP's AP2 Mandates extension is active, the merchant signs every checkout response: the items, the totals, everything except the <code>ap2</code> field, in canonical JSON. The platform checks it before showing the checkout to the customer, and the customer's mandate is built over it. If that signature can be forged, so can the basket the customer approved.</p>

<h2>What does the capability add?</h2>
<ol>
<li>The merchant cosigns the checkout (without <code>ap2</code> and <code>vernot</code>) with its VERNOT key, as readable signed JSON.</li>
<li>The cosignature goes in a new <code>vernot</code> field.</li>
<li>The merchant then signs the ES256 <code>merchant_authorization</code> exactly as UCP says. Because only <code>ap2</code> is excluded, that signature also covers the cosignature.</li>
</ol>
<p>So the ES256 signature protects the cosignature from being swapped, and the cosignature protects the checkout from a future ES256 forgery. In our tests, changing the price breaks both, and moving a cosignature from another checkout breaks both.</p>

<h2>How does it link to AP2 and payments?</h2>
<p>AP2 hashes the merchant's checkout to bind the mandates to it. Our evidence record for the UCP checkout carries the same hash, so the checkout, both mandates and the payment join in one trail. UCP does not spell out how its detached merchant signature becomes AP2's checkout token. We read it as the same signature with the payload put back, which verifies with the same key. The draft says so.</p>

<h2>What is the honest status?</h2>
<p>The capability is written up in UCP's format and implemented in our reference code with tests. UCP publishes no real signed checkout, so tests use our own keys following UCP's steps. Nothing is published on UCP or on our domain yet. Read the <a href="/blog/vernot-for-agent-payments.html">overview across protocols</a>.</p>`,
}),

post({
  slug: "acp-agentic-checkout-evidence",
  title: "ACP: evidence for agentic checkout and delegated payments",
  seoTitle: "ACP (Agentic Commerce Protocol) signed request evidence with VERNOT",
  description: "ACP signs requests and scopes payment tokens, but keeps no durable record. VERNOT verifies the Signature header and links the delegated token to the checkout it paid.",
  summary: "ACP checks each request as it arrives. VERNOT keeps a checkable record of what was asked and which token paid for it.",
  tldr: `<p>ACP, built by OpenAI and Stripe, is an open protocol for agentic checkout. Agents sign requests with a detached <code>Signature</code> header and a <code>Timestamp</code>. Delegated payment tokens are scoped by an allowance tied to one checkout session. Once a request is processed, nothing durable remains that a third party can check. VERNOT verifies the header with the algorithm the merchant allows (Ed25519 or ES256 today), writes an evidence record, and links the delegated payment, the token and the completed checkout into one trail without storing the ids themselves. ACP does not name its canonical JSON form, so we use JCS (RFC 8785) and say so.</p>`,
  faq: [
    ["What does ACP sign today?", "Requests, with a detached signature over canonical JSON plus a timestamp, using an algorithm the server advertises out of band. Webhooks use HMAC."],
    ["What is a delegated payment token in ACP?", "A token the payment provider issues for one checkout session, with a maximum amount, currency and expiry. The allowance names the checkout session it is for."],
    ["How would this become part of ACP?", "Through ACP's extension framework and its SEP process, which needs a contributor licence agreement. We have a draft SEP; nothing is filed."],
  ],
  body: `
<h2>What does ACP prove at the moment of purchase?</h2>
<p>That the request came from a key the merchant trusts, recently, and that the payment token can only be used for this checkout up to this amount. That is the right check at the right time. It is not a record.</p>

<h2>What does VERNOT add?</h2>
${RECORD}
<p>For ACP there are three records worth keeping: the delegated payment request (its allowance names the checkout session), the token the provider returned, and the completed checkout (which carries the token). Session and token ids are hashed with the merchant's name before they go in the record, so the three join in the log without the log holding the ids. In our tests they come back as one trail, and another customer's checkout stays separate.</p>

<h2>What did we have to assume?</h2>
<p>ACP says the signature covers "canonical JSON" but does not name a scheme. Two implementations could sign different bytes for the same body. We verify over JCS, the IETF canonical form, let callers plug in another, and our draft SEP asks ACP to name one. We tested Ed25519 and ES256 signatures, a changed amount, a stale timestamp and an algorithm outside the merchant's policy.</p>

<h2>Is it available?</h2>
<p>As a draft in our reference code with tests, and a draft SEP in ACP's template. Nothing is filed with ACP. Read the <a href="/blog/vernot-for-agent-payments.html">overview across protocols</a>.</p>`,
}),
];
