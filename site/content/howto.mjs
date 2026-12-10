import { SITE } from "./site.mjs";
// "How to use VERNOT" page and its blog post. Every code block is cut from content/code/how-to-use.mts,
// which runs against the release candidate (PR 76) and prints the results quoted here.

const C = range => `<pre><code>__CODE:how-to-use:${range}__</code></pre>`;

const mistakes = `<ul>
<li><strong>Feeding the envelope to the model.</strong> A signed envelope is about 3.5 KB of base64 the model cannot use. Verify first, then give the model <code>r.msg</code>, or just the fields it needs.</li>
<li><strong>Not checking who signed a reply.</strong> A valid signature only says some registered key signed. Check <code>r.keyId</code> (or <code>r.agentId</code>) is the agent you asked, and that <code>in_reply_to</code> is your message id. The MCP result and x402 response helpers check both when you pass the signer you expect; the A2A helper does the second check.</li>
<li><strong>Trusting a key that came with the message.</strong> Keys in an Agent Card, an MCP resource or the envelope are hints. Look the key id up in a registry or pinned list you already trust.</li>
<li><strong>Acting on an archive check.</strong> Archive mode proves who signed, years later. Only a live check that names the sender you expect (<code>verify(env, { from })</code>, then <code>r.actionable === true</code>) clears a message to act on now.</li>
<li><strong>One replay store per server.</strong> Give every instance the same store, or a message refused on one box is accepted on the next.</li>
<li><strong>Sending plain N to another party.</strong> Unsigned N has a checksum, not a signature. Between parties, always sign.</li>
<li><strong>Attachments in N.</strong> The binary formats do not carry them. Send them by reference, bound by hash.</li>
</ul>`;

export const howToUse = {
  path: "how-to-use.html", side: true,
  title: "How to use VERNOT: JSON and binary, signing, MCP, A2A and x402",
  description: "How to use VERNOT in an agent stack: J and N are two views of one message, the default JSON first setup, step by step signing and verifying, MCP, A2A and x402 examples, and common mistakes.",
  schema: ["org", "techarticle"], crumbs: [["How to use VERNOT"]],
  body: `
<h1>How to use VERNOT</h1>
<p class="lede">One message, two views. VERNOT-J is the message as JSON, for models, logs and people. VERNOT-N is the same message as compact bytes, for the wire and storage. The library converts between them with nothing lost.</p>

<h2>Which form do I use where?</h2>
<div class="scroll"><table>
<thead><tr><th>Where</th><th>Use</th><th>Why</th></tr></thead>
<tbody>
<tr><td>Prompts, tool output a model reads, logs, debugging</td><td>J</td><td>Models and people read text</td></tr>
<tr><td>MCP, A2A, x402, any JSON API</td><td>Signed, in a JSON envelope</td><td>Fits the protocol's own JSON field</td></tr>
<tr><td>Queues, sockets, HTTP bodies you control</td><td>Signed, as raw bytes</td><td>No base64, about 25% smaller</td></tr>
<tr><td>Your own storage and internal hops</td><td>N</td><td>Fewer bytes on disk at volume</td></tr>
<tr><td>Anything crossing to another party</td><td>Signed (NQ2), never plain N</td><td>Plain N has a checksum, not a signature</td></tr>
</tbody></table></div>
<p>Signed messages are always N inside: the N body plus the recipient, key id and an ML-DSA-44 signature. The envelope is just that wire as base64url in a small JSON object.</p>

<h2>What is the default setup?</h2>
<p><b>Signed, read as J. Use this unless you have a reason not to.</b> Your code and your model work in J. Sign every message to another party and carry it in the JSON envelope your protocol already has room for (MCP <code>_meta</code>, A2A <code>metadata</code>, an x402 extension, or a JSON body). Turn on raw bytes or plain N later, where volume makes the bytes matter. Nothing else changes: same message, same signature checks.</p>

<p class="small">${SITE.launch ? `The code below runs against the reference implementation; the SDK wraps the same calls, sometimes with shorter names.` : `The SDK opens at launch. The code below runs today against the reference implementation (the release candidate); function names may be shorter in the SDK.`} Every block is from one script, and the outputs quoted are from running it.</p>

<h2>Step 1: Set up keys and a verifier</h2>
<p>One ML-DSA-44 key pair per agent, made locally. Receivers resolve key ids from a registry they trust and keep a shared replay store.</p>
${C("14-26")}

<h2>Step 2: Convert between J and N</h2>
${C("28-36")}
<p>This message is 234 bytes as minified JSON and 106 as N, and comes back the same. See every byte in the <a href="/format-comparison.html">format comparison</a>.</p>

<h2>Step 3: Sign once, send either way</h2>
${C("38-41")}
<p>The signed wire is 2,558 bytes; the JSON envelope around it is 3,524. Send the bytes where you control both ends, the envelope everywhere else.</p>

<h2>Step 4: Verify, then hand the model the message</h2>
${C("43-45")}
<p>Prints <code>true true buyer-bot Approved. Book the load at $2.41/mile.</code> The check covers the key's status, the signature, that the message is addressed to you, freshness (5 minutes by default) and replay.</p>

<h2>Step 5: Check who signed a reply</h2>
${C("47-53")}

<h2>How do I sign MCP tool calls?</h2>
<p>The client signs the tool name and arguments into <code>params._meta["vernot/envelope"]</code>. The server verifies, then binds: it runs only the arguments that were signed. The result comes back signed and tied to the call's id.</p>
${C("55-66")}

<h2>How do I sign A2A messages?</h2>
<p>The envelope goes in <code>metadata["vernot/envelope"]</code> and the message lists the <code>urn:vernot:ext:sign:v1</code> extension. The A2A messageId is the VERNOT id, and role, context and task ids are signed, so a signed message cannot be moved into another conversation.</p>
<p><b>With the SDK, use the wrappers:</b> <code>vernotFetch</code> on the client and <code>withVernotA2A</code> around the server's fetch handler do all of this (see <a href="/quickstart.html">Quickstart</a>). The lower level calls below are the reference implementation's and are not exported by the SDK.</p>
${C("68-75")}

<h2>How do I sign x402 paid requests?</h2>
<p>With the draft <code>request-receipt</code> extension (a private draft, not submitted to the x402 Foundation). The buyer signs the method, URL and body hash, bound to one payment. The server signs a hash of what it delivered, bound to the settlement.</p>
<p><b>Not in the SDK yet.</b> These helpers are in the reference implementation only. Until they ship, sign the request yourself with <code>vernot().sign</code>, putting the method, URL, SHA-256 of the body and the payment id in the message, and verify it with <code>verify</code> before you settle.</p>
${C("77-93")}

<h2>What are the common mistakes?</h2>
${mistakes}

<p>Next: <a href="/how-it-works.html">how it works</a>, the <a href="/spec.html">spec</a>, or the <a href="/blog/getting-started-vernot.html">getting started guide</a> with receipts.</p>`,
};

export const howToUsePost = {
  slug: "how-to-use-vernot-json-and-binary",
  tldr: `<p>VERNOT-J and VERNOT-N are two views of one message: J for models, logs and people, N for the wire and storage, converted with nothing lost. Start JSON first: sign every message to another party, carry it in your protocol's JSON field, verify on arrival and give the model only the verified message.</p>`,
  title: "How to use VERNOT: one message, a JSON view and a binary view",
  description: "A builder's guide to VERNOT-J and VERNOT-N: which to use where, the JSON first default, signing and verifying, MCP, A2A and x402, and the mistakes to avoid.",
  summary: "J for models and logs, N for the wire and storage, signed in between. Tested code for MCP, A2A and x402.",
  date: SITE.postDate,
  howto: true,
  body: `
<p>Builders ask the same first question: JSON or binary? With VERNOT you don't pick one. Every message has two views, and the library moves between them with nothing lost.</p>

<h2>What are J and N?</h2>
<p>VERNOT-J is the message as JSON: id, type, content, confidence, metadata, timestamp. It is what your model reads and what you log. VERNOT-N is the same message as compact bytes: the type is one byte, the time is eight, common fields come from a codebook. An approval that is 234 bytes as minified JSON is 106 as N, and decodes back field for field.</p>

<h2>Where does each one go?</h2>
<ul>
<li><strong>J:</strong> prompts, anything a model or a person reads, logs.</li>
<li><strong>Signed, in a JSON envelope:</strong> MCP, A2A, x402 and JSON APIs.</li>
<li><strong>Signed, as raw bytes:</strong> queues and HTTP bodies you control.</li>
<li><strong>Plain N:</strong> your own storage and internal hops, never across a trust boundary.</li>
</ul>
<p>A signed message is N inside: the N body plus recipient, key id and an ML-DSA-44 signature. The envelope is that wire as base64url.</p>

<h2>Step 1: Start JSON first</h2>
<p>Keep your code and your model in J. Sign every message to another party and carry it in the JSON field your protocol already has. Add raw bytes or plain N later, where volume makes bytes matter.</p>

<h2>Step 2: Sign once</h2>
<pre><code>__CODE:how-to-use:38-41__</code></pre>
<p>The signed wire is 2,558 bytes; the JSON envelope is 3,524.</p>

<h2>Step 3: Verify, then give the model the message</h2>
<pre><code>__CODE:how-to-use:43-45__</code></pre>
<p>Verification checks the key, the signature, the recipient, freshness and replay. Then the model gets <code>r.msg</code>, never the envelope: the signature is thousands of characters it cannot use, and VERNOT does not save tokens.</p>

<h2>Step 4: Check who signed the reply</h2>
<pre><code>__CODE:how-to-use:47-53__</code></pre>
<p>A valid signature means some registered key signed. Make sure it is the agent you asked, answering the message you sent.</p>

<h2>What about MCP, A2A and x402?</h2>
<p>Each has a helper that puts the envelope where the protocol expects it: MCP in <code>_meta</code>, A2A in <code>metadata</code>, and x402 through the draft request-receipt extension. A bind step then checks that the signed message matches the plain one. Full, tested code for all three is on <a href="/how-to-use.html">How to use VERNOT</a>.</p>

<h2>What mistakes should I avoid?</h2>
${mistakes}

<p>Every snippet here comes from one script run against the VERNOT release candidate. ${SITE.launch ? `The SDK wraps the same calls and may use shorter names.` : `The SDK opens at launch and may use shorter names.`} VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
};
