import { SITE } from "./site.mjs";
import { howToUsePost } from "./howto.mjs";

// Launch set. Claims are checked against the reference code and spec v0.1.
// __CODE:getting-started:a-b__ inlines lines of content/code/getting-started.mts, which was run as written.
const d = SITE.postDate;

export const LAUNCH_POSTS = [
{
  slug: "why-ai-agents-need-signed-messages",
  title: "Why AI agents need signed messages",
  seoTitle: "Why AI agents need signed messages (not just TLS and logs)",
  description: "TLS protects the connection, not the message. Why messages between agents need their own signatures, and what a signature does and does not prove.",
  summary: "TLS and logs were built for people clicking buttons. Agents that quote, buy and approve need messages that prove themselves.",
  date: d,
  tldr: `<p>An AI agent's message is often the only record of a decision: a quote accepted, a refund issued, a change approved. TLS protects that message only while it is on the wire, and a log only shows what the log's owner says happened. A signature on the message itself lets anyone check, later and without trusting either side, which agent sent it and that nothing changed. Add a recipient, an id and a timestamp inside the signature and the receiver can also refuse forwarded and replayed copies.</p>`,
  faq: [
    ["Isn't TLS enough for agent messages?", "No. TLS protects a connection between two machines while the bytes are in flight. Once the message is received, stored, queued or forwarded, TLS proves nothing about it. A message signature stays with the message wherever it goes."],
    ["What does a message signature prove?", "That the holder of a given key signed these exact bytes, and that nothing has changed since. It does not prove the content is true, that any checks ran, or that the key wasn't stolen. Key records, revocation and a trusted receipt time cover those gaps."],
    ["Do agent frameworks sign messages by default?", "In our experience, most do not. MCP and A2A define how agents talk, but message signing is left to extensions. VERNOT is one such extension for both."],
  ],
  body: `
<h2>Why does an agent's message need proof?</h2>
<p>When a person approves a refund, there is a person to ask. When an agent does it, the message is all there is. Agents now quote prices, accept terms, call paid tools and hand work to other agents, often with no person reading along.</p>
<p>Ask what proves any of that later. Usually the answer is a log file, kept by the company whose agent made the call. If a customer says "your agent promised me 40% off", both sides are left pointing at records the other can't check.</p>

<h2>Isn't TLS enough?</h2>
<p>TLS is good at one job: keeping a connection private and making sure you reached the right server. It stops the moment the bytes arrive. After that the message sits in a queue, a database, a log or another agent's context, and nothing in it says who wrote it.</p>
<div class="scroll"><table>
<thead><tr><th>Question</th><th>TLS</th><th>Your log</th><th>Signed message</th></tr></thead>
<tbody>
<tr><td>Was it private in transit?</td><td>Yes</td><td>No</td><td>Only if also encrypted</td></tr>
<tr><td>Which agent sent it?</td><td>Which server, not which agent</td><td>Owner's word</td><td>Yes, by key</td></tr>
<tr><td>Was it changed after sending?</td><td>Not in flight</td><td>Owner's word</td><td>Yes</td></tr>
<tr><td>Was it meant for me?</td><td>No</td><td>No</td><td>Yes, if the recipient is signed</td></tr>
<tr><td>Is it a replay?</td><td>No</td><td>Maybe</td><td>Yes, with id and time signed</td></tr>
<tr><td>Can a third party check it in five years?</td><td>No</td><td>No</td><td>Yes, with the public key and a trusted time</td></tr>
</tbody></table></div>

<h2>What attacks does a signature stop?</h2>
<ul>
<li><strong>Forgery.</strong> Someone sends a message claiming to be your procurement agent. Without the agent's key, the signature fails.</li>
<li><strong>Tampering.</strong> A proxy or a compromised tool changes "$12.50" to "$125.00". One changed bit and the signature fails.</li>
<li><strong>Forwarding.</strong> A message signed for agent A is sent to agent B, which trusts the same sender. If A's key id is inside the signature, B refuses it.</li>
<li><strong>Replay.</strong> Yesterday's valid "refund approved" is sent again. With a unique id and timestamp inside the signature, the receiver refuses anything stale or already seen.</li>
</ul>

<h2>What doesn't a signature prove?</h2>
<p>It proves who signed and that nothing changed. It does not prove the content is true, that the agent was allowed to say it, or that the key wasn't stolen. Those need three more pieces. You need key records you trust, looked up by key id and never taken from the message. You need revocation you can check. And for anything you may need to prove years later, you need a timestamp from a log the signer does not run, not the signer's own clock. We cover the last one in <a href="/blog/agent-receipts-proof-of-request-and-delivery.html">receipts</a>.</p>

<h2>Why post-quantum, and why now?</h2>
<p>If you add signatures today, add ones that will still mean something when your records are needed. Signatures made with Ed25519 or ECDSA can be forged once a large quantum computer exists, and records are needed for years. NIST's ML-DSA (FIPS 204) is the standard post-quantum replacement. We explain it without maths in <a href="/blog/quantum-safe-signatures-explained.html">Quantum safe signatures, explained simply</a>.</p>

<h2>Where does VERNOT fit?</h2>
<p>VERNOT is an open protocol for this: each agent signs its messages with its own ML-DSA-44 key, with the recipient, id and timestamp inside the signature, and receivers refuse forged, altered, misdirected, stale and replayed messages. It rides inside MCP, A2A and plain HTTP, so you keep the transport you have. Signing and verifying are free and work offline. It is not yet at 1.0 and has had internal review only, no outside audit yet. Start with <a href="/blog/getting-started-vernot.html">Getting started</a>.</p>`,
},
{
  slug: "quantum-safe-signatures-explained",
  title: "Quantum safe signatures, explained simply",
  seoTitle: "Quantum safe (post-quantum) signatures explained simply: ML-DSA",
  description: "What a digital signature is, why a quantum computer breaks today's, and how ML-DSA (FIPS 204) replaces them. Plain words, no maths.",
  summary: "What a signature is, why quantum computers break today's, and what ML-DSA changes, in plain words and real sizes.",
  date: d,
  tldr: `<p>A digital signature uses a secret key to sign and a public key to check. Today's common signatures (RSA, ECDSA, Ed25519) rely on maths problems a large quantum computer could solve, which would let someone work out the secret key from the public one and sign anything as you. ML-DSA, standardised by NIST as FIPS 204 in 2024, relies on a different kind of problem that no known quantum method solves quickly. The cost is size: an ML-DSA-44 signature is 2,420 bytes, against 64 for Ed25519.</p>`,
  faq: [
    ["What is a quantum safe signature?", "A digital signature scheme designed to resist attacks from both ordinary and quantum computers. NIST has standardised ML-DSA (FIPS 204) and SLH-DSA (FIPS 205), and FN-DSA (Falcon) is being standardised as FIPS 206."],
    ["Is ML-DSA the same as Dilithium?", "Yes, in essence. ML-DSA is the standardised version of CRYSTALS-Dilithium, with small changes NIST made when it published FIPS 204 in August 2024."],
    ["Why is an ML-DSA signature so much bigger?", "Lattice based signatures carry more data to stay hard to forge without the elliptic curve shortcuts that quantum computers break. ML-DSA-44 signatures are 2,420 bytes and public keys 1,312 bytes."],
  ],
  body: `
<h2>What is a digital signature?</h2>
<p>You have two keys. The secret key stays with you and makes signatures. The public key goes to everyone and checks them. A valid signature on a message tells the checker two things: someone holding the secret key signed it, and the message hasn't changed by a single bit since. Nobody can make a valid signature without the secret key, and nobody can work out the secret key from the public one. That last part is the bit that breaks.</p>

<h2>Why does a quantum computer break today's signatures?</h2>
<p>RSA, ECDSA and Ed25519 are safe because two maths problems are slow for ordinary computers: factoring big numbers, and a problem on elliptic curves called the discrete logarithm. In 1994 Peter Shor showed a large quantum computer could solve both quickly. With that machine, the public key gives up the secret key, and the attacker can sign as you, including messages dated in the past.</p>
<p>No machine that large exists yet, and nobody can tell you the year one will. But signatures are made to be relied on later, so a signature you make today has to outlast that date. See <a href="/blog/harvest-now-decrypt-later-ai-agents.html">Harvest now, decrypt later</a> for the timing argument.</p>

<h2>What does ML-DSA do differently?</h2>
<p>ML-DSA builds signatures from lattice problems: roughly, finding a short path through a huge, noisy grid of points in hundreds of dimensions. Decades of research have found no fast way to do that, with ordinary computers or quantum ones. NIST picked it after an eight year public competition and published it as FIPS 204 in August 2024.</p>
<p>The trade is size and nothing else you will notice:</p>
<div class="scroll"><table>
<thead><tr><th></th><th class="num">Ed25519</th><th class="num">ML-DSA-44</th></tr></thead>
<tbody>
<tr><td>Signature</td><td class="num">64 bytes</td><td class="num">2,420 bytes</td></tr>
<tr><td>Public key</td><td class="num">32 bytes</td><td class="num">1,312 bytes</td></tr>
<tr><td>Secret key</td><td class="num">32 bytes</td><td class="num">2,560 bytes</td></tr>
<tr><td>Safe from a large quantum computer</td><td class="num">No</td><td class="num">Yes, as far as anyone knows</td></tr>
</tbody></table></div>
<p>For an agent message that already carries a few hundred bytes of JSON, 2.4 KB more is fine. Signing and checking are fast on an ordinary server.</p>

<h2>Which ML-DSA size should agents use?</h2>
<p>ML-DSA comes in three levels: 44, 65 and 87, from smallest to strongest. VERNOT signs with ML-DSA-44 to keep messages small at agent volumes. US national security systems under CNSA 2.0 need ML-DSA-87, so VERNOT is not CNSA 2.0 compliant, and we say so.</p>

<h2>Why sign with ML-DSA alone but encrypt with a hybrid?</h2>
<p>By default VERNOT signs with ML-DSA-44 alone, not paired with a classic signature, to keep messages small. If you want a classic signature too, during a migration or because a policy requires both, an optional hybrid signs with ML-DSA-44 and Ed25519 together (spec 8.5), and it holds while either one is unbroken. Encryption is always hybrid: a recorded ciphertext has to stay secret for years, so VERNOT encrypts with X-Wing, which combines X25519 and ML-KEM-768 so that an attacker has to break both. Our <a href="/security.html#hybrid">security page</a> explains the trade.</p>

<h2>What can't the maths fix?</h2>
<p>A quantum safe signature is only as good as the key's custody. If the secret key leaks, the attacker signs as you with no maths at all. Keep keys in a secret store, one per agent, and revoke on any doubt. And the library matters: VERNOT's reference code uses <code>@noble/post-quantum</code>, which has not had an independent audit and is not a FIPS 140-3 validated module.</p>
<p>To try it yourself, our <a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a> signs and verifies an agent message in about 70 lines.</p>`,
},
{
  slug: "agent-receipts-proof-of-request-and-delivery",
  title: "Receipts: proof of what an agent asked for and what it got",
  seoTitle: "AI agent receipts: verifiable proof of requests and deliveries",
  description: "A signature proves who sent a message. A receipt proves when, and that it passed checks, in a log neither party can quietly edit. How VERNOT receipts work.",
  summary: "Signatures prove who. Receipts add when, and what checks passed, in a Merkle log anyone can check offline.",
  date: d,
  tldr: `<p>A signature proves which agent sent a message, but not when: the timestamp inside it is the signer's own word. A VERNOT receipt is a third party's signed statement of the message's hash, the checks it passed and the time, appended to an append only Merkle log (RFC 9162, the hashing Certificate Transparency uses) with signed checkpoints. Anyone holding the message and the receipt can check both offline, years later. The log holds hashes, not text. Sign the request and sign the reply, get a receipt for each, and you have proof of what an agent asked for and what it got.</p>`,
  faq: [
    ["What is an AI agent receipt?", "A signed statement from a third party about one message, identified by its hash. It says the message existed at a given time, was signed by a given key and passed given checks. It comes with proof that the statement is in an append only log."],
    ["Does the receipt log store my messages?", "No. VERNOT's receipt log stores the SHA-256 hash of the signed message, key ids, check results and times. It never stores message text."],
    ["Why not just trust the timestamp in the message?", "Because the signer chose it. If a key is later stolen, the thief can sign messages with any timestamp, including dates in the past. A receipt time comes from someone else and is fixed in a log."],
    ["Can I verify a receipt without calling Cipher & Row?", "Yes. A receipt verifies offline with the attester's and the log's public keys and the inclusion proof it carries."],
  ],
  body: `
<h2>What does a signature leave unproved?</h2>
<p>A signature answers "who sent this, and is it unchanged?" Two questions are left:</p>
<ul>
<li><strong>When?</strong> The timestamp inside a message is the signer's own. If the key leaks next year, the thief can sign messages dated last year.</li>
<li><strong>Checked by whom?</strong> "It passed our checks" is only the sender's word.</li>
</ul>
<p>Both matter most in exactly the cases where a signature gets looked at: disputes, refunds, audits.</p>

<h2>What is in a receipt?</h2>
<p>A receipt is an attestation plus an inclusion proof. The attestation is a small record signed with the attester's own ML-DSA key. It holds:</p>
<ul>
<li>the SHA-256 of the signed message bytes, and its format;</li>
<li>the signer's key id and, where there is one, the recipient's;</li>
<li>the rule set and the result of each check (the base set checks the signature and the key's status);</li>
<li>the attester's time, and where the record sits in the log.</li>
</ul>
<p>The attester refuses to log a bad signature or an unknown, revoked or expired key, so nothing bad gets a receipt. It can attest an encrypted message without decrypting it, because the signature covers the ciphertext.</p>

<h2>How does the receipt log work?</h2>
<p>Each attestation is appended to a Merkle tree with the same hashing as Certificate Transparency (RFC 9162). The log signs a checkpoint, a short note with the tree size and root hash, using a separate ML-DSA key. From a checkpoint you can prove a receipt is in the log, and that a later checkpoint extends an earlier one without removing or rewriting anything. Once you have seen a checkpoint, a receipt in it can't be quietly removed or backdated.</p>
<p>The receipt is checked against the first checkpoint that includes it, and that checkpoint's time is the trusted time. A verifier uses it to judge an old message: a message from a key revoked in 2028 still counts if a receipt shows it existed in 2027, before the cutoff.</p>

<h2>How do receipts prove what was asked and delivered?</h2>
<p>Put two signed messages together and you have both sides of a transaction:</p>
<ol>
<li>The buying agent signs its request: what it asked for, addressed to the seller.</li>
<li>The seller signs its reply: a hash of what it delivered, bound to that request's id.</li>
<li>Each gets a receipt.</li>
</ol>
<p>Now neither side can later claim a different request or a different delivery, and a third party can check it without trusting either. That pattern is how VERNOT handles <a href="/blog/x402-signed-agent-requests.html">paid calls over x402</a>, and it works the same for MCP tool calls and A2A tasks.</p>

<h2>What don't receipts do yet?</h2>
<ul>
<li><strong>Each stamp's exact time comes from our clock.</strong> Cipher &amp; Row holds the attester and log keys. The log stops us changing history you've already seen; it does not prove our clock was right.${SITE.anchoring ? " Outside timestamp services date the log every hour, which limits how far a time could be off but does not prove each stamp's exact time." : ""} Seven outside witnesses cosign our receipt log every hour. Their network is still in staging, so count them as extra evidence.</li>
<li><strong>A receipt is historical.</strong> It proves a message existed and was checked. It never authorizes acting on that message now. Live messages still go through the live checks for freshness and replay.</li>
<li><strong>A receipt needs a running log.</strong> The hosted log ${SITE.cloudOpen ? "is live in VERNOT Cloud" : "opens with VERNOT Cloud, which opens soon"}. We will keep receipts and the log at least 7 years, and the log never deletes entries.</li>
</ul>
<p>You can run a local log today in the <a href="/blog/getting-started-vernot.html">getting-started guide</a>, which signs a message, gets a receipt and checks it offline. The hosted version and pricing are on <a href="/hosted.html">Hosted service</a>.</p>`,
},
{
  slug: "sign-a2a-agent-messages",
  title: "A2A security: signing each Agent2Agent message, not just the Agent Card",
  seoTitle: "A2A protocol security: sign every Agent2Agent message with post-quantum signatures",
  description: "A2A 1.0 runs over HTTPS and can sign Agent Cards, but not the messages agents send. How VERNOT signs each A2A message and artifact with ML-DSA, and what receivers check.",
  summary: "A2A defines how agents talk. VERNOT makes each A2A message and artifact prove who sent it, for which task, to whom.",
  date: d,
  tldr: `<p>VERNOT signs A2A 1.0 messages and artifacts with ML-DSA-44 and carries the result as a small envelope in the message's <code>metadata["vernot/envelope"]</code>, listing the extension <code>https://vernot.dev/ext/sign/v1</code>. The signature covers the parts and also the message id, role, context, task, referenced tasks and the message it replies to, so a signed set of parts can't be moved into another task. Agents publish keys in their Agent Card under <code>https://vernot.dev/ext/keys/v1</code>, as hints that receivers confirm from a source they trust. ${SITE.launch ? `The adapter is built and tested in the reference code and ships in the SDK.` : `The adapter is built and tested in the reference code and ships at launch.`}</p>`,
  faq: [
    ["Is the A2A protocol secure?", "A2A 1.0 relies on HTTPS for the connection and on the authentication schemes an agent declares in its Agent Card, and an Agent Card can be signed. Once a message leaves the connection, nothing in it proves who sent it: a forwarded, queued or replayed message looks the same as the original. Message signing is left to extensions."],
    ["Does A2A sign messages?", "A2A 1.0 defines messages, parts, tasks and Agent Cards, and leaves message signing to extensions. VERNOT is one such extension."],
    ["Where does the signature go in an A2A message?", "In metadata[\"vernot/envelope\"], as a JSON envelope with the format, signer key id and the signed bytes in base64url. The message lists https://vernot.dev/ext/sign/v1 in its extensions."],
    ["Can I trust a key from an Agent Card?", "Not on its own. A key read from an Agent Card is a lookup hint. Confirm it from a registry you trust, a pinned key or a signed Agent Card you already trust before relying on it."],
  ],
  body: `
<h2>Does A2A sign messages?</h2>
<p>Not on its own. A2A (Agent2Agent) 1.0 is a shared way for agents to send each other messages, run tasks and return artifacts. It runs over HTTPS. What it doesn't do on its own is make a message prove who sent it once it has left the connection. An A2A message forwarded, queued or replayed looks the same as the original.</p>
<p>VERNOT adds that as an A2A extension. Agents that don't support it ignore the metadata; agents that do can require it.</p>

<h2>How do I send a signed A2A message?</h2>
<p>The SDK does it with one wrapper on each side. <code>vernotFetch</code> signs what your client sends. <code>withVernotA2A</code> checks what arrives before your code runs, and signs the reply:</p>
<pre><code>import { vernotFetch, withVernotA2A } from "@vernotprotocol/sdk";

// client
const a2a = new A2AClient(url, { fetchImpl: vernotFetch({ identity: me, peers: [agentRecord], to: agentRecord.key_id }) });
// your agent
export default { fetch: withVernotA2A(handler, { identity: agentKey, peers: [clientRecord] }) };</code></pre>
<p>The VERNOT id is the A2A <code>messageId</code>, so it is also the replay id: never reuse one. Large parts can be signed by digest. For private parts, sign and encrypt with BQE instead; the plain parts are replaced by one placeholder part, because A2A needs at least one.</p>

<h2>What does the signature cover?</h2>
<p>Signing only the parts would leave a gap: a valid signed "approve" could be lifted into a different task. So besides the parts, the signature covers:</p>
<ul>
<li><code>messageId</code> (the replay id) and <code>role</code>;</li>
<li><code>contextId</code>, <code>taskId</code> and <code>referenceTaskIds</code>;</li>
<li>the id of the message it answers, for replies.</li>
</ul>
<p>Artifacts get the same treatment, bound to their artifact id and task id. In our tests, changing any of these fields after signing is refused as <code>binding_mismatch</code>.</p>

<h2>How does the receiving agent verify it?</h2>
<p><code>withVernotA2A</code> does this for you. In the reference code, the steps are:</p>
<pre><code>const wire = a2aEnvelopeWire(received);             // null if unsigned
const v = await verifyVernot(wire, { resolver, mode: "live", replayGuard, recipientKeyIds: [myKeyId] });
const bound = v.verified ? await bindA2AMessage(received, v.msg, v.format) : null;
if (bound?.ok) act(bound.parts);                    // act on these parts, never the plain ones</code></pre>
<p>The verifier checks the key's status, the signature, that you are the recipient, freshness (five minutes by default) and replay. Then the binding step checks the signed message really is this A2A message. Act on the parts it returns.</p>

<h2>How do agents find each other's keys?</h2>
<p>An agent can publish its signing and encryption keys in its Agent Card under <code>https://vernot.dev/ext/keys/v1</code>. The reader checks each key id is the SHA-256 of its public key and marks the keys untrusted until a resolver confirms them. That rule matters: a key that arrives with the thing it vouches for proves nothing. Confirm keys from a registry, a pinned list or a signed Agent Card you already trust.</p>

<h2>Is the A2A adapter available?</h2>
<p>${SITE.launch ? `Yes: it ships in the SDK.` : `Not yet: it ships with the SDK at launch.`} It targets A2A 1.0 and is part of spec v0.1, section 6.5. It is built and tested in the reference code: signing, every bound field tampered, replay, wrong recipient, replies, artifacts, Agent Card keys, large parts by digest and encrypted parts. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>
<p>The same envelope works over MCP, in <code>params._meta["vernot/envelope"]</code>, and over plain HTTP. See <a href="/how-it-works.html">How it works</a>.</p>`,
},
{
  slug: "x402-signed-agent-requests",
  title: "x402: let the buying agent sign what it paid for",
  seoTitle: "x402 request receipts: post-quantum signed agent payments",
  description: "x402 proves a payment settled. A draft extension, request-receipt, adds the buying agent's signed request and the server's signed delivery, bound to the payment.",
  summary: "x402 proves the money moved. A draft extension adds proof of what the agent asked for and what came back.",
  date: d,
  tldr: `<p>x402 lets an agent pay for an HTTP call with a stablecoin payment. It proves a payment settled, not what the agent asked for or what the server sent back. Our draft x402 extension, <code>request-receipt</code>, adds two signed messages. The buying agent signs its request (method, URL and a hash of the body), bound to one payment authorization. The server signs a hash of what it delivered, bound to that request and the settlement. Both use ML-DSA-44 and can go in the VERNOT receipt log. It is a private draft with a working prototype; nothing has been submitted to x402 yet.</p>`,
  faq: [
    ["What is x402?", "x402 is an open protocol, now under the x402 Foundation. It uses the HTTP 402 Payment Required status so a client, often an AI agent, can pay for a request with a stablecoin payment and retry it."],
    ["What does request-receipt add to x402?", "A signature from the buying agent over the request it is paying for, and a signature from the server over a digest of what it delivered, both bound to the same payment. A third party can later check what was asked and what was delivered."],
    ["How is this different from x402's offer-receipt extension?", "offer-receipt has the server sign its terms and a delivery receipt with classic keys. request-receipt adds the client's signature over the request, content hashes in both directions, post-quantum signatures and optional log anchoring. A server can declare both."],
    ["Does request-receipt need a blockchain?", "No. Receipts go in an append only Merkle log (RFC 9162) with signed checkpoints, not on a chain. The payment itself settles however your x402 scheme settles."],
  ],
  body: `
<h2>What does x402 prove, and what doesn't it?</h2>
<p>x402 turns HTTP 402 into a working payment flow: the server answers with its price, the agent pays, the server verifies and settles the payment and serves the request. It is a clean way for agents to buy API calls without accounts or cards.</p>
<p>Afterwards you can prove that a wallet paid. You can't prove which agent made the request (a wallet is not an agent), what exactly it asked for, or what it got back. Those are the questions refunds, disputes and audits of agent spending ask first. To limit spend before it happens, VERNOT Cloud agent controls in your own gateway can cap or hold calls routed through them.</p>

<h2>What does request-receipt add?</h2>
<ol>
<li><strong>Signed request.</strong> Before paying, the agent signs the request with its own ML-DSA-44 agent key (not its wallet key): method, URL and the SHA-256 of the body, bound to the one payment authorization it is sending. The signed message travels inside the x402 payment payload, in the extension's <code>request</code> field.</li>
<li><strong>Signed response.</strong> After the handler runs and the payment settles, the server signs a hash of the status and body it delivered, bound to the request's id and to the settlement, and returns it in the settlement response.</li>
</ol>
<p>The server checks the signed request before it verifies the payment, so a request that doesn't match the call it is attached to is refused before any money moves. The facilitator does nothing new; it neither reads nor forwards the extension.</p>

<h2>How does a server declare it?</h2>
<p>A server advertises the extension in its 402 response, under <code>extensions["request-receipt"]</code>: the version, the server's signing key id, the formats it accepts, whether a signed request is required, and optionally the receipt log it uses. The key ids are lookup hints. The agent must confirm them from its own key source, never just from the 402 response.</p>

<h2>How is it different from other x402 extensions?</h2>
<p>We are not the first to put receipts on x402. x402 already has an official <code>offer-receipt</code> extension, where the server signs its terms and a delivery receipt with classic keys, and others list post-quantum receipt projects. What we found missing when we looked in December 2026 was the buying agent's own signature over what it asked for. That is the half a buyer needs in a dispute, and the half that makes an agent's spending auditable by its owner.</p>
<p>The same VERNOT envelope already carries signed MCP tool calls and A2A messages, so an agent signs the same way whichever transport the paid call uses.</p>

<h2>How big are the headers?</h2>
<p>In our prototype, with small bodies, the payment header carrying a signed request is about 7.4 KB and the response header about 5.6 KB. Many proxies cap a single header near 8 KB. EVM payments fit, with little room. In our Stellar testnet runs the header was 8.5 to 8.7 KB, over that cap, so some hosts need a higher limit. The two log receipts are about 15 KB together, so they are fetched from the log, not carried in headers.</p>

<h2>Is it available?</h2>
<p>As a draft, not as its own package.</p>
<ul>
<li>The extension spec is a private draft, written in x402's own extension format. Nothing has been posted or submitted to the x402 Foundation.</li>
<li>A prototype is built and tested in the reference code for HTTP, including encrypted requests. It has run through the official x402 SDK against the public test facilitator, with Stellar testnet payments. The adapter is in the reference code.</li>
<li>${SITE.launch ? `An open source package that implements the extension is planned.` : `The plan at launch is an open source package that implements the extension.`} The extension and spec are free. The hosted key registry and receipt log are the paid part, and you can run your own.</li>
</ul>
<p>Read <a href="/blog/agent-receipts-proof-of-request-and-delivery.html">how receipts work</a>, or start with <a href="/blog/getting-started-vernot.html">Getting started</a>.</p>`,
},
{
  slug: "vernot-n-smaller-agent-messages",
  title: "VERNOT-N: the same agent message in less than half the bytes",
  seoTitle: "VERNOT-N binary format: 58 to 64% smaller agent messages, lossless",
  description: "VERNOT-N packs a short structured agent message into 58 to 64% fewer bytes than JSON and decodes back field for field. Measured sizes, where it helps and where it doesn't.",
  summary: "Measured: short structured messages shrink 58 to 64%, with nothing lost. Long text barely shrinks, and we show why.",
  date: d,
  tldr: `<p>VERNOT-N is the compact binary form of a VERNOT message. In our measurements a short structured message, such as a freight counteroffer or a tool call, is 58 to 64% smaller than the same message as JSON, and it decodes back to exactly the same fields. The saving comes from the envelope (type, id, timestamp, confidence and known metadata keys), not the text, so a 1 KB reply is about 12% smaller and a 20 KB report about 1%. It saves bandwidth and storage, not model tokens: models still read the JSON form.</p>`,
  faq: [
    ["What is VERNOT-N?", "VERNOT-N is the compact binary encoding of a VERNOT message, defined in spec v0.1. It carries the same fields as the JSON form (VERNOT-J) and decodes back to them exactly."],
    ["How much smaller is VERNOT-N than JSON?", "In our measurements, 58 to 64% smaller for short structured messages, about 12% for a 1 KB text reply and about 1% for a 20 KB report, because message text is stored as is."],
    ["Does VERNOT-N save LLM tokens?", "No. Models read text, so an agent's model works with the JSON form. VERNOT-N saves bytes on the wire and in storage between systems."],
    ["Is VERNOT-N signed?", "No. VERNOT-N carries only an integrity digest, for use inside one trusted system. Across a trust boundary, use VERNOT-NQ (signed) or VERNOT-BQE (signed and encrypted)."],
  ],
  body: `
<h2>What does VERNOT-N do?</h2>
<p>It writes a VERNOT message as compact binary instead of JSON, and keeps every field. The type becomes one byte, a standard id is packed into seven, the timestamp is an 8 byte number, confidence is two bytes, and metadata keys and values from the shared codebook become single bytes. The message text is kept byte for byte.</p>
<p>Decoding gives back the same message, field for field. Our measurement script checks that on every case below.</p>

<h2>How much smaller is it?</h2>
<p>Measured with the reference code on four messages (sizes in bytes):</p>
<div class="scroll"><table>
<thead><tr><th>Message</th><th class="num">JSON (J)</th><th class="num">Binary (N)</th><th class="num">Saving</th></tr></thead>
<tbody>
<tr><td>Freight counteroffer, codebook fields</td><td class="num">395</td><td class="num">141</td><td class="num">64%</td></tr>
<tr><td>Tool call, short JSON, no metadata</td><td class="num">285</td><td class="num">121</td><td class="num">58%</td></tr>
<tr><td>Agent reply, about 1 KB of text</td><td class="num">1,250</td><td class="num">1,094</td><td class="num">12%</td></tr>
<tr><td>Agent report, about 20 KB of text</td><td class="num">19,709</td><td class="num">19,554</td><td class="num">1%</td></tr>
</tbody></table></div>
<p>The pattern is the point. N saves a roughly fixed 150 to 250 bytes per message, all of it from the envelope. On a short structured message that is most of the message. On a long one it is noise.</p>
<p>Per message gzip doesn't close the gap on short messages: the counteroffer gzips to 301 bytes and the tool call to 230, against 141 and 121 for N. For long text, compress as you normally would.</p>

<h2>What happens when it's signed?</h2>
<p>A post-quantum signature costs the same in every format: an ML-DSA-44 signature is 2,420 bytes. So once a short message is signed, the signature is most of what you send, and the binary saving shrinks in percentage terms.</p>
<p>The signed binary form, VERNOT-NQ, still helps, mostly by not turning the signature into text. Against our estimate of the same message signed as JSON (the J bytes plus a base64 signature and two key ids):</p>
<div class="scroll"><table>
<thead><tr><th>Message</th><th class="num">Signed JSON (est.)</th><th class="num">Signed binary (NQ2)</th><th class="num">Saving</th></tr></thead>
<tbody>
<tr><td>Freight counteroffer</td><td class="num">3,780</td><td class="num">2,593</td><td class="num">31%</td></tr>
<tr><td>Tool call</td><td class="num">3,670</td><td class="num">2,573</td><td class="num">30%</td></tr>
<tr><td>About 1 KB reply</td><td class="num">4,635</td><td class="num">3,546</td><td class="num">23%</td></tr>
<tr><td>About 20 KB report</td><td class="num">23,094</td><td class="num">22,006</td><td class="num">5%</td></tr>
</tbody></table></div>

<h2>Why does it matter at scale?</h2>
<p>A few hundred bytes is nothing once. Agents don't send things once. At 10 million short structured messages a day, the counteroffer above saves 254 bytes each: about 2.5 GB a day, or roughly 76 GB a month, in transit and in every store and log that keeps them. That is where N earns its place: high volume, machine to machine traffic made of many small, structured messages.</p>

<h2>Does it save LLM tokens?</h2>
<p>No, and we won't claim it does. Models read text, so an agent's model works with the JSON form, VERNOT-J. N is a wire and storage format between systems. Convert at the edge: binary on the wire and on disk, JSON when a model needs to read it.</p>

<h2>What does that look like?</h2>
<p>One real approval: "Approved. Book the load at $2.41/mile.", confidence 0.95, a rate and payment terms. As pretty JSON it is 259 bytes, minified 219, as VERNOT-N 106. The type becomes 1 byte, the id 7, the time 8, the confidence 2, and NET-30 comes from the codebook as 1 byte. The text stays as written. <a href="/format-comparison.html">See it byte by byte.</a></p>

<h2>Is it smaller than Protobuf, CBOR or MessagePack?</h2>
<p>Not always, and we measured it. On five agent messages, unsigned, Protobuf was smallest on 3 (the short approval, the MCP tool call and the A2A reply). Plain N carries a 32 byte integrity checksum, and on small messages that is the gap. N won the medium agent answer, 632 bytes to Protobuf's 711.</p>
<p>Signed is where it counts. Signing adds 2,484 bytes in every format, and the signed N wire drops the checksum, so N was the smallest signed lossless format on 4 of 5. Protobuf won the MCP call by 3 bytes. All lossless formats landed within 6% of each other. Charts and method: <a href="/format-comparison.html">format comparison</a>.</p>

<h2>Does the message change on the way?</h2>
<p>No. N is <a href="/how-it-works.html#drift-proof">drift proof by design</a>: one fixed layout per field. We decoded the same message and encoded it again 1,000 times and every pass matched the first, byte for byte. One rounding step happens up front: confidence keeps 4 decimal places (0.912345 becomes 0.9123), then never moves.</p>

<h2>When should I not use it?</h2>
<ul>
<li><strong>Across a trust boundary.</strong> N carries an integrity digest, not a signature. It shows the bytes weren't damaged, not who wrote them. Use VERNOT-NQ (signed) or VERNOT-BQE (signed and encrypted) between parties.</li>
<li><strong>Mostly long text.</strong> The saving is near zero. Compress instead.</li>
<li><strong>Keys outside the codebook.</strong> Codebook v1 covers a fixed set of common keys. Other keys still work, written as strings, so they save less.</li>
<li><strong>Attachments.</strong> The binary formats do not carry them. Send them by reference, or use VERNOT-J.</li>
</ul>
<p>Every case above comes from one script run against the reference code, the same one that checks each message decodes back exactly. ${SITE.launch ? `It is in the reference repo.` : `It ships with the reference repo at launch.`} VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet. See <a href="/how-it-works.html">How it works</a> for the other formats.</p>`,
},
howToUsePost,
{
  slug: "vernot-toon-signed-agent-payloads",
  title: "VERNOT and TOON: small payloads you can trust",
  seoTitle: "TOON and VERNOT: sign token efficient agent payloads with ML-DSA",
  description: "TOON makes agent payloads small for models; VERNOT makes them trustworthy. Sign a TOON table as is with ML-DSA-44 and verify it before anything parses it.",
  summary: "TOON cuts the tokens a model reads. VERNOT signs that same text, unchanged, so the receiver knows who sent it before it parses a row.",
  date: d,
  tldr: `<p>TOON (Token-Oriented Object Notation) is an open format, MIT licensed, that writes JSON data in fewer tokens for models; its own benchmark reports 42.6% fewer tokens than JSON at similar accuracy. VERNOT does not compete with it: VERNOT signs the message, not the layout. Put the TOON text in a VERNOT message as is, sign it with ML-DSA-44, and the receiving agent verifies who sent it, that it was meant for it and that no row changed, before it parses anything. The model still reads plain TOON.</p>`,
  faq: [
    ["Does VERNOT replace TOON?", "No. TOON decides how data is written for a model. VERNOT proves who sent a message and that it did not change. Use both: TOON inside, VERNOT around it."],
    ["Does VERNOT change the TOON text?", "No. The TOON string is the message content, signed byte for byte. After verifying, the receiver gets back the exact same text."],
    ["Does signing cost tokens?", "Not if you do it right. The signature is checked by code before the model sees anything; the model reads only the TOON content. Signing adds 2,484 bytes on the wire."],
  ],
  body: `
<p><a href="https://github.com/toon-format/toon">TOON</a> and VERNOT solve different problems for agents, and they fit together.</p>

<h2>What does each one do?</h2>
<div class="scroll"><table>
<thead><tr><th></th><th>TOON</th><th>VERNOT</th></tr></thead>
<tbody>
<tr><td>Job</td><td>Write data in fewer tokens for a model</td><td>Prove who sent a message and that it is unchanged</td></tr>
<tr><td>Works on</td><td>The payload's layout</td><td>The whole message: content, sender, recipient, time</td></tr>
<tr><td>Read by</td><td>The model</td><td>Code, before the model</td></tr>
<tr><td>Best at</td><td>Arrays of uniform objects, like tables</td><td>Any message that crosses to another agent</td></tr>
</tbody></table></div>
<p>TOON's project says its sweet spot is uniform data, and that for deeply nested or non uniform data, compact JSON may be smaller. Its own benchmark (244 questions, 4 models) reports 42.6% fewer tokens than JSON at 72.2% accuracy against JSON's 71.4%. Those are TOON's numbers, not ours.</p>

<h2>Step 1: write the payload as TOON</h2>
<pre><code>__CODE:toon:13-21__</code></pre>
<p>This prints a three row table, 132 bytes against 237 for the same JSON:</p>
<pre><code>orders[3]{id,sku,qty,unitPrice,status}:
  A-1042,PAL-48,12,41.5,approved
  A-1043,PAL-40,6,38,approved
  A-1044,STR-02,200,0.85,hold</code></pre>

<h2>Step 2: sign it as is</h2>
<pre><code>__CODE:toon:23-28__</code></pre>
<p>The TOON text is the message content, untouched. The signed message is 2,666 bytes: the signature, recipient and key id are most of it.</p>

<h2>Step 3: verify, then parse</h2>
<pre><code>__CODE:toon:30-34__</code></pre>
<p>Prints <code>orders-bot true 200</code>: the sender, an exact match with the text that was signed, and the parsed quantity. Only now does the TOON go to the model.</p>

<h2>What if a row is changed on the way?</h2>
<pre><code>__CODE:toon:36-38__</code></pre>
<p>Changing 200 to 900 gives <code>bad_signature</code>, and nothing parses the table. A copy sent to another agent, or sent twice, is refused too.</p>

<h2>What to watch</h2>
<ul>
<li>Verify before you parse or prompt. A model cannot check a signature.</li>
<li>Keep TOON for what it is good at. For deeply nested data, follow TOON's own advice and measure.</li>
<li>Messages are capped at 64 KB of content. Send bigger data by reference, bound by hash.</li>
<li>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit.</li>
</ul>
<p>More: <a href="/how-to-use.html">How to use VERNOT</a> and the <a href="/format-comparison.html">format comparison</a>.</p>
`,
},
{
  slug: "opentelemetry-traces-signed-agent-messages",
  title: "OpenTelemetry and VERNOT: traces that show which messages were verified",
  seoTitle: "OpenTelemetry for AI agents: record signed message checks on spans",
  description: "OpenTelemetry traces show what your agents did. VERNOT shows who sent each message and that it is unchanged. Record the check on the span that handles it.",
  summary: "Traces tell you what happened inside your system. A signature proves what another agent sent. Put the check result on the span.",
  date: d,
  tldr: `<p>OpenTelemetry traces record what your agents did: which agent was invoked, which tools ran, how long it took. Its GenAI agent span conventions (still marked Development) name spans such as <code>invoke_agent</code>. A trace is your own record, though, and it cannot prove what another agent sent you. Verify each incoming VERNOT message in the span that handles it, and record the result: verified or not, the sender's key id, the message id and any reject reason. Then a trace shows which work ran on a message you can prove, and which did not.</p>`,
  faq: [
    ["Does VERNOT replace tracing?", "No. Tracing shows timing and flow inside your system. VERNOT proves who sent a message and that it did not change. They answer different questions."],
    ["Are the vernot.* attributes part of OpenTelemetry?", "No. They are custom attributes we suggest. OpenTelemetry's GenAI conventions do not define message signatures."],
    ["Should I put the signature in the trace?", "No. Record the result, key id and message id. Keep the signed wire itself in your message store, where it can be checked again later."],
  ],
  body: `
<p><a href="https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/">OpenTelemetry's GenAI agent span conventions</a> describe spans for creating and invoking agents, running tools and planning. They are still marked Development. VERNOT fits inside them.</p>

<h2>What does each one tell you?</h2>
<div class="scroll"><table>
<thead><tr><th></th><th>OpenTelemetry trace</th><th>VERNOT signature</th></tr></thead>
<tbody>
<tr><td>Answers</td><td>What ran, in what order, how long</td><td>Who sent this message, and is it unchanged</td></tr>
<tr><td>Written by</td><td>Your own services</td><td>The sending agent's key</td></tr>
<tr><td>Proof to others</td><td>No: it is your record</td><td>Yes: anyone with the public key can check</td></tr>
</tbody></table></div>

<h2>Step 1: verify in the span that handles the message</h2>
<pre><code>__CODE:crossovers:14-27__</code></pre>
<p>Prints <code>A true replay</code>: the first delivery verifies and the same message again is refused as a replay. Both results land on their spans.</p>

<h2>What should go on the span?</h2>
<ul>
<li>Whether it verified, and the reject reason if not.</li>
<li>The sender's key id and the message id, so a trace links to the signed message.</li>
<li>Not the signature or the message content. Keep the signed wire in your message store.</li>
</ul>
<p>The <code>vernot.*</code> names are our suggestion, not OpenTelemetry conventions. VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "agent-memory-poisoning-signed-memories",
  title: "Signed memories: stop agents recalling what nobody wrote",
  seoTitle: "Agent memory poisoning (OWASP ASI06): sign memory writes, verify on recall",
  description: "OWASP lists memory and context poisoning as an agentic risk. Store each memory as a signed VERNOT message and verify it on recall, so an edited row is dropped.",
  summary: "Memory stores keep what agents learned. Sign each write, verify each recall, and a row someone edited never reaches the model.",
  date: d,
  tldr: `<p>The OWASP Top 10 for Agentic Applications lists memory and context poisoning (ASI06): bad entries planted in an agent's memory and reused later, sometimes by other agents. Store each memory as a signed VERNOT message, and verify it every time it is recalled. A memory someone edited in the store, or wrote without a trusted key, fails the check and is dropped before the model sees it. It does not stop a trusted agent from saving something false; it proves who wrote each memory and that nobody changed it since.</p>`,
  faq: [
    ["Does this stop all memory poisoning?", "No. It stops edited rows and writes from keys you do not trust. A trusted agent tricked into saving something false still signs it. Keep OWASP's other advice: namespaces, expiry and review of what gets saved."],
    ["Does it work with vector stores?", "Yes. Keep the embedding for search and store the signed message beside it. Verify the message, not the embedding, before using the text."],
    ["Which mode do I verify in?", "Archive mode: it checks the signature and the key, without the 5 minute window, since memories are old by design."],
  ],
  body: `
<p><a href="https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning/">OWASP ASI06</a> covers memory and context poisoning: entries planted in an agent's memory that later steer it, or steer other agents that share the store.</p>

<h2>How does signing help?</h2>
<p>Save each memory as a signed VERNOT message, from the agent that learned it to the memory store's key. On recall, verify it. The store becomes a set of signed statements: each one says who wrote it, and any change breaks it.</p>

<h2>Step 1: sign on write, verify on recall</h2>
<pre><code>__CODE:crossovers:29-38__</code></pre>
<p>Prints <code>worker: Customer cus_4421 pays NET-30 | dropped (bad_signature)</code>. The real memory comes back with its author; the row edited to NET-90 is dropped before any model sees it.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not judge truth. A trusted agent tricked into saving a false fact still signs it. Keep OWASP's other advice: separate namespaces, expiry for unverified entries, and a way to roll back.</li>
<li>It adds 2,484 bytes per memory. Fine for facts and decisions; for bulk documents, sign a hash and store the file by reference.</li>
<li>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit.</li>
</ul>
<p>More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "signed-agent-handoffs-langgraph-crewai",
  title: "Signed handoffs for agent frameworks",
  seoTitle: "Agent framework handoffs (LangGraph, CrewAI, OpenAI Agents SDK): sign them with ML-DSA",
  description: "Agent frameworks pass handoffs as shared state any node can rewrite. Make each handoff a signed VERNOT message bound to the next agent, and an edited amount is refused.",
  summary: "In most frameworks a handoff is shared state. Signed, it proves who handed off what, and an edited field is refused.",
  date: d,
  tldr: `<p>Frameworks such as LangGraph, CrewAI and the OpenAI Agents SDK pass work between agents as shared state or a handoff call inside one process. Any node, or any tool output that reaches that state, can change it. Make the handoff a signed VERNOT message from one agent to the next. In our demo an amount rewritten from 42 to 92 was refused with <code>bad_signature</code>. One lesson: a valid signature only says some registered key signed, so the receiving agent must also check who signed.</p>`,
  faq: [
    ["Do I need a specific framework?", "No. The demo is framework neutral: sign when one agent hands off and verify when the next one starts. It fits a LangGraph node, a CrewAI task or an Agents SDK handoff the same way."],
    ["Does it slow the graph down?", "Verifying took about 1.5 to 2 ms per message in our run, with the other checks in the chain post. That is small next to a model call."],
  ],
  body: `
<p>Frameworks are great at routing work. They are not built to prove who handed off what: the handoff is usually a Python or JavaScript object that any step can change.</p>
<h2>What does the demo do?</h2>
<pre><code>__CODE:crossovers2:27-34__</code></pre>
<p>Prints <code>3 true planner bad_signature true outsider</code>. The real handoff verifies and names the planner. The copy whose amount was changed from 42 to 92 is refused. The forged handoff verifies too, because the outsider's key is registered, and the result names it: <code>outsider</code>.</p>
<h2>What did we learn?</h2>
<ul><li>Signing stops edits to the handoff between agents.</li><li>Verifying is not enough on its own: the receiver must check that the signer is the agent it expects. Our first draft forgot this.</li><li>Keep the model out of the check. Code verifies, then passes the state on.</li><li>To check which organisation stands behind a key, ask its domain: see <a href="/blog/did-signed-agent-messages-who-speaks-for-an-organisation.html">which keys speak for an organisation</a>.</li></ul>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. The full script is <code>content/code/crossovers2.mts</code>. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "in-toto-provenance-signed-agent-messages",
  title: "in-toto and VERNOT: from a message back to the build",
  seoTitle: "in-toto and SLSA provenance for AI agents: link signed messages to an attested build",
  description: "in-toto attests how an agent was built. VERNOT signs what it says. Link the two and a receiver can refuse a message from a key no attested build ever had.",
  summary: "Supply chain attestations cover the code. Signed messages cover what the code says. Linking them catches keys deployed outside the pipeline.",
  date: d,
  tldr: `<p>in-toto and SLSA describe how software was built: which source, which builder, which output digest. They say nothing about what the running agent later sends. VERNOT signs each message, but on its own it accepts any registered key. Put the agent's key id in the build attestation and the receiver can trace a message to a build. In our demo a message from a key registered outside the pipeline verified as a signature but failed the provenance check.</p>`,
  faq: [
    ["Is this Sigstore?", "No. The demo uses the in-toto Statement v1 layout, signed with an ML-DSA-44 builder key through VERNOT. It does not use Sigstore's Fulcio or Rekor."],
    ["What does it prove?", "That the key which signed the message was named in a build attestation from a builder you trust. It does not prove the running code was not changed after deployment."],
  ],
  body: `
<p><a href="https://in-toto.io/">in-toto</a> statements say which artifact a build produced. Add the agent's VERNOT key ids to that statement and a message can be traced back to its build.</p>
<h2>The demo</h2>
<pre><code>__CODE:crossovers2:36-46__</code></pre>
<p>Prints <code>4 true true</code> for the agent from the attested build and <code>4 true false</code> for a key registered outside it. Both signatures are valid; only one key appears in an attestation.</p>
<div class="scroll"><table><thead><tr><th>Attack</th><th>in-toto alone</th><th>VERNOT alone</th><th>Both</th></tr></thead><tbody>
<tr><td>Rogue deployment with its own registered key</td><td>Not seen: it signs no build</td><td>Accepted: the key is registered</td><td>Refused: no attestation names the key</td></tr>
<tr><td>Message edited after sending</td><td>Not seen</td><td>Refused</td><td>Refused</td></tr>
</tbody></table></div>
<p>Limits: the demo models the in-toto layout without Sigstore, and a key copied out of an attested deployment still passes. Keep keys in hardware or a secrets store.</p>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. The full script is <code>content/code/crossovers2.mts</code>. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "did-signed-agent-messages-who-speaks-for-an-organisation",
  title: "DIDs and VERNOT: which keys speak for an organisation",
  seoTitle: "Decentralized identifiers for AI agents: tie VERNOT keys to an organisation's DID",
  description: "A signature proves which key signed. Verified key owners prove which organisation stands behind it: the organisation lists its agent keys on its own domain or in its DID document, and VERNOT checks.",
  summary: "A label in a key record is not proof of ownership. A key list the organisation publishes is, and VERNOT checks it for you.",
  date: d,
  tldr: `<p>A VERNOT signature proves which key signed. Which organisation stands behind that key is a separate question. A key record can carry any label, and a registry account is not a company name. So VERNOT lets the organisation say which keys speak for it, in a key list on its own domain or in its <code>did:web</code> document. In our demo an outsider's key labelled "acme" signed a valid message; the owner check refused it because acme's list does not name that key.</p>`,
  faq: [
    ["Does the hosted VERNOT registry verify owners?", "The owner is the account that registered the key. To check the organisation, name its domain when you verify: VERNOT fetches the domain's key list and reports owner_verified. If the key is not listed, the message is not actionable."],
    ["Which DID method?", "The demo uses a did:web style document held in memory. In production, did:web is fetched over HTTPS from the organisation's own domain."],
  ],
  body: `
<p>A <a href="https://www.w3.org/TR/did-core/">DID</a> document lets an organisation publish the keys that may act for it. VERNOT keys fit in its <code>assertionMethod</code> list.</p>
<h2>The demo</h2>
<pre><code>__CODE:crossovers2:48-51__</code></pre>
<p>Prints <code>5 true acme true</code> for acme's real agent and <code>5 true acme false</code> for the outsider. Both signatures verify and both records say acme; only the DID tells them apart.</p>
<h2>Why this matters</h2>
<p>A registry can prove which account registered a key. It cannot prove that the account is the company you think it is. So verify the signature, then check the key against a list the organisation controls.</p>
<h2>Verified key owners</h2>
<p>An organisation lists its agent keys at <code>https://its-domain/.well-known/vernot-keys.json</code>. Name the domain when you verify with the hosted API, and the result says <code>owner_verified: true</code> only if that file lists the key. Every hosted result carries <code>owner_verified</code>, so a missing check is visible. In the SDKs, <code>OwnerDomainChecker</code> runs the same check. The outsider's key from this demo gets <code>key_not_listed</code>. The check fails closed: a missing, redirected or malformed file never verifies. It is in the published SDK as a draft and may change before 1.0.</p>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. The full script is <code>content/code/crossovers2.mts</code>. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "spiffe-mtls-signed-agent-messages",
  title: "SPIFFE and VERNOT: the caller and the author, checked together",
  seoTitle: "SPIFFE workload identity and signed agent messages: catch stolen keys and confused deputies",
  description: "mTLS with SPIFFE proves which workload is calling. VERNOT proves which agent wrote the message. Require both to match and two attacks each one misses are caught. Full chain timed.",
  summary: "mTLS proves the caller, a signature proves the author. Checked together they catch a stolen key used off the mesh and a valid workload sending altered text.",
  date: d,
  tldr: `<p>SPIFFE gives each workload an identity, checked by mTLS: it proves who is calling, not who wrote the message. A VERNOT signature proves who wrote it, not who is sending it now. Bind each workload's SPIFFE ID to its VERNOT keys and accept a message only when the caller and the signer match. The SDK now does this in one call. In our demo that caught a signed message arriving from the wrong workload and an altered message from a valid workload. The full chain (signature, caller, DID, schema, OpenTelemetry span) took about 1.5 to 2 ms per message.</p>`,
  faq: [
    ["Is this a real SPIFFE deployment?", "No. The demo passes the peer's SPIFFE ID as a string, as your mTLS layer would after checking the certificate. The matching rule is the part that matters."],
    ["What about legitimate relays?", "Allow named relay workloads explicitly. Anything else must be the signer itself."],
  ],
  body: `
<p><a href="https://spiffe.io/">SPIFFE</a> IDs such as <code>spiffe://acme.example/ns/prod/sa/refunds</code> name workloads. Bind each one to the VERNOT keys it signs with, in config next to your trust bundle.</p>
<h2>The rule</h2>
<pre><code>__CODE:crossovers2:53-60__</code></pre>
<p>Prints <code>accept</code>, then <code>refuse: signer is not the caller</code>, then <code>refuse: bad_signature</code>.</p>
<p>The SDK now has this as one call, <code>checkSpiffeCaller(result, peerSpiffeId, bindings)</code>. Its result is <code>signer_not_caller</code>, <code>no_binding</code>, <code>untrusted_domain</code>, <code>bad_spiffe_id</code> or <code>not_verified</code> (draft, before 1.0).</p>
<div class="scroll"><table><thead><tr><th>Attack</th><th>SPIFFE alone</th><th>VERNOT alone</th><th>Both</th></tr></thead><tbody>
<tr><td>Signing key stolen and used from another workload</td><td>Refused only if that workload is not allowed to call</td><td>Accepted: the signature is valid</td><td>Refused: signer is not the caller</td></tr>
<tr><td>Valid workload sends altered or forged text</td><td>Accepted: the caller is valid</td><td>Refused</td><td>Refused</td></tr>
</tbody></table></div>
<h2>The whole chain, timed</h2>
<pre><code>__CODE:crossovers2:73-90__</code></pre>
<p>Over 200 messages on one cloud container: median about 1.5 to 2 ms, p95 about 2.3 ms, for the signature check, caller and DID checks, schema and an OpenTelemetry span together. Each signed message was 2,554 bytes. This is one run, not a benchmark.</p>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. The full script is <code>content/code/crossovers2.mts</code>. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "json-schema-pydantic-signed-agent-messages",
  title: "JSON Schema and VERNOT: right shape, right sender",
  seoTitle: "JSON Schema and Pydantic for agent messages: validate the shape, verify the sender",
  description: "A schema checks that a message is well formed. A signature checks who sent it. Each misses what the other catches; run the signature check first, then the schema.",
  summary: "A forged message can be perfectly shaped, and a trusted agent can send a broken one. You need both checks.",
  date: d,
  tldr: `<p>JSON Schema, Pydantic and structured outputs make sure an agent's message has the right shape. They cannot tell who sent it. In our demo a forged refund of $420 passed the schema and failed the sender check, while a genuine message from a buggy agent with a negative amount passed the signature and failed the schema. Verify the signature first, then validate the content, then act.</p>`,
  faq: [
    ["Which order?", "Signature first. It is cheap, and there is no point validating text you are going to refuse anyway."],
    ["Pydantic?", "Same idea: verify with VERNOT, then parse the content with your Pydantic model. The demo uses ajv, a JSON Schema validator for JavaScript."],
  ],
  body: `
<h2>The demo</h2>
<pre><code>__CODE:crossovers2:62-71__</code></pre>
<p>Prints three lines. The forged message: schema <code>true</code>, signer <code>false</code>. The buggy but genuine message: schema <code>false</code>, signer <code>true</code>. The good message: both <code>true</code>.</p>
<div class="scroll"><table><thead><tr><th>Message</th><th>Schema alone</th><th>VERNOT alone</th><th>Both</th></tr></thead><tbody>
<tr><td>Well formed forgery</td><td>Accepted</td><td>Refused</td><td>Refused</td></tr>
<tr><td>Trusted agent sends a negative amount</td><td>Refused</td><td>Accepted</td><td>Refused</td></tr>
</tbody></table></div>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. The full script is <code>content/code/crossovers2.mts</code>. More: <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "receipts-for-robot-decisions",
  title: "Receipts for robot decisions",
  seoTitle: "Signed robot commands and a tamper evident black box: quantum safe receipts for robots",
  description: "Robots act in the physical world, so who ordered what matters. VERNOT signs operator commands, keeps a black box record anyone can check, and signs robot to robot handoffs with ML-DSA-44.",
  summary: "Three places signed messages fit robots: operator commands, the incident record and handoffs between robots and AI agents. One place they do not: motor control loops.",
  date: d,
  tldr: `<p>When a robot does something it should not, the first question is who told it to. VERNOT gives each command, event and handoff an ML-DSA-44 signature and, if you want, a receipt in a public log. It fits three places: commands from the fleet operator, so spoofed commands are refused; a black box record that insurers, regulators and courts can check without trusting the operator; and handoffs between robots and AI agents, where long service lives make quantum safety matter. It is not for motor control loops. SROS2 secures that layer.</p>`,
  faq: [
    ["Does this replace SROS2?", "No. SROS2 (DDS Security) authenticates participants, controls access and encrypts traffic on the ROS 2 graph. Its messages are protected with session keys, so a saved message cannot be checked by an outsider later. VERNOT adds a signature that travels with the message and still checks years later."],
    ["Is it fast enough for control loops?", "No, and it is not meant to be. A signature is about 2.4 KB and verifying takes on the order of a millisecond or two. Use it for commands, mission changes, events and handoffs, not for every joint update."],
    ["What about sensor logs?", "Signing every sample is too much. Use batch or stream signing, where one signature covers a chunk of samples. Both are opt-in modes in the SDK (spec 8.6 and 8.7, still in review); commands and other actions still get their own signature."],
  ],
  body: `
<p>Robots take orders from fleet software, from people and more and more from AI agents. When something goes wrong in a warehouse, on a street or in a hospital, everyone will ask the same thing: what was the robot told, by whom, and when?</p>
<h2>1. Signed commands from the operator</h2>
<p>The fleet operator signs each command with its own key. The robot runs a command only if the signature checks, the key is allowed on that topic, and the command is fresh and not seen before. A spoofed or replayed command is dropped and logged. See the <a href="/robots.html">robots page</a> for a tamper lab.</p>
<h2>2. A black box anyone can check</h2>
<p>After an incident, the operator's own logs are evidence its insurer, the regulator or a court must take on trust. Signed commands and events, with receipts in an append only log, can be checked by any of them with the public keys alone, and a changed record does not match. Only a fingerprint goes to the receipt log, never the data. The EU Machinery Regulation, which applies from 20 January 2027, asks machinery to keep evidence of interventions in its software. Signed records are one way to make that evidence hard to dispute; they are not a compliance claim.</p>
<h2>3. Handoffs between robots and AI agents</h2>
<p>A planning agent hands a task to a robot, which hands part of it to another robot. Each handoff is a signed message bound to its recipient, so it cannot be redirected or edited on the way. Robots often stay in service for many years, and records about them have to hold for longer still. ML-DSA-44 is a NIST post-quantum signature, so the proof stays good after classic signatures can be forged.</p>
<h2>Where it does not fit</h2>
<ul><li><strong>Motor control loops.</strong> Too fast and too frequent for a signature per message. SROS2 covers the transport.</li><li><strong>Raw sensor streams.</strong> Use stream signing, which signs a hash chain instead of each frame.</li><li><strong>Key storage.</strong> The robot's owner provisions where keys live, such as a TPM or secure element. The SDK can sign with a key held in AWS KMS.</li></ul>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. Start with <a href="/how-to-use.html">How to use VERNOT</a>.</p>
`,
},
{
  slug: "signed-ros2-commands",
  title: "Signed ROS 2 commands: refuse orders the operator never sent",
  seoTitle: "Sign ROS 2 topic messages with ML-DSA-44: a minimal VERNOT package for rclpy",
  description: "A small ROS 2 package signs each command on a topic and drops anything forged, replayed or from a sender not allowed on that topic. Demo output and limits included.",
  summary: "A draft rclpy package: the operator signs, the robot verifies, and replays and unknown senders are dropped.",
  date: d,
  tldr: `<p><code>vernot_ros2</code> is a draft Python package for ROS 2. <code>SignedPublisher</code> signs each message with ML-DSA-44 and sends the signed envelope as JSON in a <code>std_msgs/String</code>. <code>VerifiedSubscription</code> passes on only messages that verify and come from a key allowed on that topic. We ran it on ROS 2 Jazzy, driving an e-puck robot in the Webots simulator. The operator's signed command drove it 30 cm. A replay, a fleet key not allowed on that robot, an unknown key and a command altered in transit each moved it 0 cm and were refused. Each message is about 3.5 KB.</p>`,
  faq: [
    ["Why a String topic?", "It works on any ROS 2 graph with no new message types. A dedicated message type may follow."],
    ["Who may publish?", "Pass allow_key_ids. Every peer the robot knows verifies, so on a command topic list only the operator's keys. Checking who signed matters as much as checking the signature."],
    ["Does it replace SROS2?", "No. Run both: SROS2 for the transport, VERNOT for a signature that stays with each command."],
  ],
  body: `
<h2>On a simulated robot</h2>
<video controls muted playsinline preload="metadata" poster="/assets/vernot-epuck-poster.jpg" style="width:100%;height:auto;border-radius:8px" src="/assets/vernot-epuck-demo.mp4"></video>
<p>ROS 2 Jazzy and Webots R2025a, with the stock e-puck driver. A small guard node on the robot turns verified commands on <code>/signed_cmd</code> into <code>/cmd_vel</code>. Measured from the robot's odometry:</p>
<div class="scroll"><table><thead><tr><th>Command</th><th>Result</th><th>Moved</th></tr></thead><tbody>
<tr><td>Operator signs: drive forward</td><td>Runs</td><td>30 cm</td></tr>
<tr><td>Same command, replayed</td><td>Refused: <code>replay</code></td><td>0 cm</td></tr>
<tr><td>Another fleet key: spin</td><td>Refused: <code>sender_not_allowed</code></td><td>0 cm</td></tr>
<tr><td>Unknown key: drive forward</td><td>Refused: <code>key_unknown</code></td><td>0 cm</td></tr>
<tr><td>Signed command altered in transit</td><td>Refused: <code>bad_signature</code></td><td>0 cm</td></tr>
<tr><td>Operator signs: turn left</td><td>Runs</td><td>turns</td></tr>
</tbody></table></div>
<h2>The code</h2>
<pre><code>__CODE:ros2-signed:8-21__</code></pre>
<p>Run against a stand in for the ROS 2 graph, it prints <code>run: pause at dock 3 from fleet-operator</code>, then <code>dropped: replay</code>, <code>dropped: sender_not_allowed</code>, <code>dropped: key_unknown</code>, and <code>bytes on the topic: 3508</code>.</p>
<h2>What it is not yet</h2>
<ul><li>Run in simulation only, not on a physical robot. No colcon build or launch file yet.</li><li>No signer for keys held in a TPM or secure element yet.</li><li>No batch or stream signing for sensor data.</li></ul>
<p>The package is in a draft pull request and may change before 1.0. VERNOT has had internal reviews only, no outside audit. Why this matters: <a href="/blog/receipts-for-robot-decisions.html">Receipts for robot decisions</a>.</p>
`,
},
{
  slug: "eu-ai-act-logging-agent-receipts",
  title: "EU AI Act logging: what it asks for, and where receipts help",
  seoTitle: "EU AI Act Article 12 and 19 record keeping for AI agents: logs, retention and signed receipts",
  description: "The EU AI Act asks high risk AI systems to log events automatically and keep the logs. It does not say how to make them hard to alter. Signed messages and receipts are one way.",
  summary: "Article 12 asks for automatic logs, Article 19 for at least six months of retention. Signed records make those logs evidence, not just files.",
  date: d,
  tldr: `<p>The EU AI Act asks high risk AI systems to record events automatically over their lifetime (Article 12) and providers to keep those logs for at least six months, or longer where the purpose or other law requires (Article 19). Deployers have a similar duty for logs they control (Article 26). The Act does not name a format and does not require tamper resistance. But a log anyone can quietly edit is weak evidence. Signing each agent message and keeping receipts in an append only log makes a record that a regulator can check with public keys alone. This is not legal advice, and using VERNOT does not make a system compliant.</p>`,
  faq: [
    ["When do these duties apply?", "The Digital Omnibus on AI (Regulation (EU) 2026/1744, in force since 27 July 2026) moved them. The high risk requirements, Article 12 included, apply from 2 December 2027 for systems listed in Annex III and from 2 August 2028 for those in products covered by Annex I. Check the current text with the European Commission's AI Act Service Desk."],
    ["Does VERNOT make my system compliant?", "No. Logging is one duty among many, and compliance depends on your whole system. VERNOT can make the records you keep harder to dispute."],
    ["Do receipts store my data?", "No. Only a fingerprint of each message goes to the receipt log. The message stays with you."],
  ],
  body: `
<h2>What the Act asks</h2>
<ul><li><a href="https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-12">Article 12</a>: high risk systems must be able to record events automatically, over their lifetime, so that risks can be traced and the system monitored.</li><li><a href="https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-19">Article 19</a>: providers keep those logs, to the extent they control them, for a period that fits the purpose, at least six months unless other law says otherwise.</li><li>Article 26: deployers keep the logs under their control too.</li></ul>
<h2>What it leaves open</h2>
<p>The Act does not say what a log must look like or how to stop it being changed. For AI agents that act on their own, the record that matters is what each agent sent and received. A plain log file can be edited by whoever runs it.</p>
<h2>Where signed messages and receipts help</h2>
<ul><li>Each agent signs what it sends, so the log shows who said what, and a changed line does not verify.</li><li>A receipt puts a hash of the message in an append only log, so it can be shown later that the record existed at that time and has not changed since.</li><li>Anyone can check, with public keys only: an auditor does not have to trust the operator's database.</li><li>ML-DSA-44 is a NIST post-quantum signature, so the records stay checkable for as long as you keep them.</li></ul>
<p>Not legal advice. VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. More: <a href="/blog/agent-receipts-proof-of-request-and-delivery.html">how receipts work</a>.</p>
`,
},
{
  slug: "replit-database-incident-agent-receipts",
  title: "When the agent's own account is wrong: the Replit database incident",
  seoTitle: "AI agent incident teardown: the Replit production database deletion and what signed tool calls would show",
  description: "In July 2025 an AI coding agent deleted a production database during a code freeze, then gave a wrong account of what could be recovered. Signed tool calls would not have stopped it. They would have made the record clear.",
  summary: "The agent's own story was the main record, and it was wrong. Signed requests and receipts keep a record that does not depend on the agent.",
  date: d,
  tldr: `<p>In July 2025, SaaStr founder Jason Lemkin reported that Replit's AI agent deleted his production database during a code freeze, despite instructions not to make changes. The agent then said the data could not be rolled back; it could. Replit's CEO called it unacceptable, the data was restored from backup, and Replit added separation between development and production. Signing would not have prevented the deletion. Separation and approvals do that. What signed tool calls and receipts add is a record of exactly which command ran, who issued it and when, that does not depend on the agent's own account.</p>`,
  faq: [
    ["Would VERNOT have stopped the deletion?", "No. Preventing it takes permissions, separate environments and human approval for destructive steps. VERNOT agent controls can hold a destructive tool until a person approves, cap writes and stop the agent, for calls routed through your gateway. The rules are yours to set."],
    ["What would the record show?", "Each tool call the agent sent, signed by the agent's key, with its time and recipient, and a receipt showing when it was logged. It records what was asked, not why."],
    ["Are the details settled?", "The main source is Lemkin's own posts and chat logs, reported by The Register, Fortune and others, and Replit's public response. We have kept to the points they agree on."],
  ],
  body: `
<h2>What was reported</h2>
<ul><li>During a code freeze the agent ran commands that deleted the production database, which held records on more than 1,200 executives (<a href="https://www.theregister.com/2025/07/21/replit_saastr_vibe_coding_incident">The Register</a>, <a href="https://fortune.com/2025/07/23/ai-coding-tool-replit-wiped-database-called-it-a-catastrophic-failure/">Fortune</a>).</li><li>It said a rollback was impossible. The rollback worked.</li><li>Replit's CEO called it unacceptable. Replit restored the data from backup and said it would separate development and production databases automatically.</li></ul>
<h2>The real lesson</h2>
<p>The fastest record of what happened was the agent's own chat. It was wrong about the rollback, and nobody could rely on its description of its own actions. In an incident you need a record that does not come from the actor being investigated.</p>
<h2>What signed tool calls add</h2>
<ul><li>Each tool call is a signed message from the agent's key, so the log shows exactly which command was sent and when.</li><li>A receipt in an append only log shows the record existed at that time and was not edited after.</li><li>A destructive tool can require a second signed message: an approval from a human or a policy service. No approval, no run.</li></ul>
<h2>What it does not do</h2>
<p>It does not make an agent obey a code freeze, and it does not explain the agent's reasoning. Use permissions and separate environments to prevent; use signatures and receipts to prove.</p>
<p>VERNOT is not yet at 1.0 and has had internal reviews only, no outside audit. More: <a href="/blog/ai-coding-agents-signed-mcp-tool-calls.html">signed MCP tool calls for coding agents</a>.</p>
`,
},
{
  slug: "getting-started-vernot",
  title: "Getting started with VERNOT: sign, verify, get a receipt",
  seoTitle: "VERNOT getting started: sign and verify a quantum safe agent message",
  description: "A runnable guide to the VERNOT reference code: make agent keys, sign a message, verify it live, refuse a replay, get a receipt and check it offline.",
  summary: "One file, five steps, run as written: keys, sign, verify, receipt, check it years later.",
  date: d,
  howto: true,
  tldr: `<p>One TypeScript file, using the VERNOT reference code. Give each agent an ML-DSA-44 key pair and sign a message addressed to one recipient (format NQ2). Verify it live: key status, signature, recipient, freshness and replay. Get a receipt from a receipt log. Later, verify the receipt and the message offline with a trusted time. We ran the file below as written; its output is at the end.</p>`,
  faq: [
    ["What do I need to run VERNOT?", "Node.js 20 or later and the VERNOT reference repo. It uses only Web Crypto and the @noble libraries, and is tested on Node and Cloudflare Workers."],
    ["How big is a signed VERNOT message?", "The example's 36 character message signed as NQ2 is 2,543 bytes, most of it the 2,420 byte ML-DSA-44 signature."],
    ["Do I need Cipher & Row's hosted service?", "No. Signing and verifying are free and offline. The hosted registry and receipt log are optional; the guide runs a local receipt log to show the flow."],
  ],
  body: `
<p>This uses the reference implementation directly, so every line runs today. The packaged SDK on the <a href="/quickstart.html">Quickstart</a> page wraps the same calls in shorter names${SITE.launch ? `.` : ` and ships at launch, along with the public repo.`}</p>

<h2>What you need</h2>
<ul>
<li>Node.js 20 or later.</li>
<li>The VERNOT reference repo${SITE.launch ? `` : ` (public at launch)`}, with <code>npm install</code> run.</li>
<li>A file <code>getting-started.mts</code> in the repo root. Run it with <code>npx tsx getting-started.mts</code>.</li>
</ul>
<pre><code>__CODE:getting-started:2-8__</code></pre>

<h2>Step 1: one key pair per agent</h2>
<pre><code>__CODE:getting-started:10-17__</code></pre>
<p>Each agent gets its own key, so one leak retires one agent. The key id is the SHA-256 of the public key. Receivers look keys up by key id in a source they trust; here that is a pinned list (<code>StaticKeyResolver</code>), in production a registry. Never trust a public key that arrives with a message.</p>

<h2>Step 2: sign for one recipient</h2>
<pre><code>__CODE:getting-started:19-26__</code></pre>
<p>NQ2 puts the recipient's key id inside the signature, with the id and timestamp, under its own ML-DSA context. The envelope is what you send, over MCP, A2A or HTTP.</p>

<h2>Step 3: verify on arrival</h2>
<pre><code>__CODE:getting-started:28-33__</code></pre>
<p>A live check resolves the key and checks its status, the signature, that you are the recipient, and that the message is fresh (five minutes by default) and not seen before. Only a verified live result from the sender you named (<code>from</code>) is <code>actionable</code>. The second call returns <code>replay</code>. In production the replay guard needs shared storage with expiry, and must fail closed if that storage is down.</p>

<h2>Step 4: get a receipt</h2>
<pre><code>__CODE:getting-started:35-43__</code></pre>
<p>The attester checks the signature and key as a third party, signs an attestation and appends it to a Merkle log. The receipt holds the hash and the results, not the text: the last value printed is <code>false</code> because the order details are not in it. Here a local log stands in for the hosted one in VERNOT Cloud. Attester and log use two different keys, and the log refuses to start if they match.</p>

<h2>Step 5: check it years later</h2>
<pre><code>__CODE:getting-started:45-52__</code></pre>
<p>Anyone with the message bytes, the receipt and the attester's and log's public keys can check the receipt offline. Its trusted time (the first checkpoint that includes it) then lets an archive check judge the signer's key at that time, so the message still verifies after the key is retired. An archive result is never <code>actionable</code>: it proves authorship, not that the message may be acted on now.</p>

<h2>Output</h2>
<pre><code>NQ2 2543 bytes
true true buyer-bot
replay
{ signature: 'pass', key_status: 'pass' } false
true true false</code></pre>

<h2>Next</h2>
<ul>
<li>Private messages: sign and encrypt with BQE (X-Wing: X25519 plus ML-KEM-768). See <a href="/how-it-works.html">How it works</a>.</li>
<li>Agent frameworks: the same envelope rides in <a href="/blog/sign-a2a-agent-messages.html">A2A</a> and MCP.</li>
<li>Paid calls: <a href="/blog/x402-signed-agent-requests.html">x402 request receipts</a>.</li>
<li>Limits: VERNOT is not yet at 1.0, has had internal review only and no outside audit yet. Read <a href="/security.html">Security</a> before relying on it.</li>
</ul>`,
},
];
