// Six posts that answer questions developers type into search, picked from search suggestions on 22 Dec 2026.
// Every sample lives in content/code/ and was run against mcp 2.4.0, cryptography 51.0.1, vernot 0.6.1 and rfc8785;
// the outputs shown are what they printed. MCP facts are from the 2026-07-28 specification.
import { SITE } from "./site.mjs";

const d = "2026-12-22";
const SPEC = "https://modelcontextprotocol.io/specification/2026-07-28";
const CONTROLS = `${SITE.cloud}/agent-controls`;
const out = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
const code = name => `<pre><code>__CODE:${name}:all__</code></pre>`;

export const QUESTION_POSTS = [
{
  slug: "mcp-server-logging-audit-best-practices",
  title: "MCP server logging: what to log, what never to log, and where it goes",
  seoTitle: "MCP server logging best practices: what to log, with Python code",
  description: "What an MCP server should log for each tool call, what must stay out, why stdout breaks a stdio server, and what changed now that the MCP logging feature is deprecated. With Python you can copy.",
  summary: "Log the caller, the tool, the arguments with secrets removed, the outcome and a hash of the result. Send it to stderr. The protocol's own logging feature is on its way out.",
  date: d,
  tldr: `<p>For every tool call, log the time, a call id, who asked, the tool name, the arguments with secrets removed, the outcome, how long it took and a hash of the result. On a stdio server write to stderr, because stdout carries the protocol. Do not build on MCP's own logging feature: the 2026-07-28 specification deprecates it and points to stderr or OpenTelemetry. Never log passwords, tokens or personal data. If someone outside your team will rely on the log, sign it too, because plain log lines can be edited.</p>`,
  faq: [
    ["Where should an MCP server write its logs?", "On a stdio server, to stderr. Stdout carries the protocol messages, so one stray print there can break the connection. On an HTTP server, use your normal logging or OpenTelemetry."],
    ["Is MCP logging deprecated?", "Yes. The 2026-07-28 specification deprecates the logging feature. It stays in the specification for at least twelve months, and new servers are told not to adopt it."],
    ["What should never be in an MCP log?", "Passwords, API keys, tokens, personal data, and internal details that would help an attacker. The specification says log messages must not contain them."],
    ["What is the difference between logging and audit logging?", "Logging helps you fix a bug. Audit logging answers who did what, and when, for someone who may not take your word for it. That second reader is why audit logs need protection against edits."],
  ],
  body: `
<h2>What to log for each tool call</h2>
<div class="scroll"><table><thead><tr><th scope="col">Field</th><th scope="col">Why you will want it</th></tr></thead><tbody>
<tr><td>Time, in UTC</td><td>To line the call up with your other systems</td></tr>
<tr><td>Call id</td><td>To join the request, the result and any error</td></tr>
<tr><td>Who asked: user, agent and session</td><td>"The server did it" is not an answer</td></tr>
<tr><td>Tool name</td><td>To count and filter</td></tr>
<tr><td>Arguments, with secrets removed</td><td>The order number and the amount are what people ask about later</td></tr>
<tr><td>Outcome and duration</td><td>Failed and slow calls are the ones you will look for</td></tr>
<tr><td>Hash of the result</td><td>To show later which result was returned, without storing it</td></tr>
</tbody></table></div>
<p>The list is close to the fields in <a href="https://owasp.org/www-project-mcp-top-10/2025/MCP08-2025%E2%80%93Lack-of-Audit-and-Telemetry">OWASP's MCP08 entry</a>, which treats missing audit logs as one of the ten main risks for MCP.</p>

<h2>A logged tool in Python</h2>
<p>One decorator covers every tool. It logs the call before the tool runs, so a crash still leaves a line.</p>
${code("mcp-logged-server")}
<p>Three things to change before you rely on it:</p>
<ul>
<li>Add the user and session from your own sign-in. This sample has none, so it cannot say who asked.</li>
<li>It removes secrets by field name, at the top level only. A list of fields you <em>allow</em> is safer, because a new secret field is then left out by default.</li>
<li>A hash of a short, guessable result can be guessed back. Leave it out for things like a yes, a no or a PIN.</li>
</ul>

<h2>Do not build on the protocol's logging feature</h2>
<p>MCP has had its own way for a server to send log messages to the client. The <a href="${SPEC}/server/utilities/logging">2026-07-28 specification</a> deprecates it, keeps it for at least twelve months, and says new implementations should not adopt it. It points stdio servers to stderr, and everyone else to OpenTelemetry. The <code>logging/setLevel</code> request is already gone.</p>
<p>It was also the wrong place for an audit trail. Those messages went to the client, which could drop them.</p>

<h2>What must stay out</h2>
<p>The specification is firm here: log messages must not contain credentials or secrets, personal identifying information, or internal details that could aid an attack. Tool arguments are where these slip in. So are error messages, which is why the sample logs the type of the error and not its text.</p>

<h2>When a log line is not enough</h2>
<p>Anyone who can write to the log can change it. That is fine for debugging. It is weak when a customer, an auditor or another company asks what your agent did.</p>
<p>For that case you can wrap a stdio server so each call and result is also signed and chained, with no change to the server:</p>
${out("npx -y @vernotprotocol/mcp run -- python server.py")}
<p>We ran it around the server above and it recorded the call and its result as two signed records that passed the check. An edited, dropped or reordered record shows up. A deleted file does not, and neither do the newest records if someone cuts them off, so keep a copy somewhere else. The steps are in <a href="/blog/wrap-any-mcp-server-signed-trail.html">wrap any MCP server with a signed trail</a>.</p>
<p>Next: <a href="/blog/mcp-tool-approval-exact-arguments.html">ask a person before an MCP tool runs</a>.</p>`,
},
{
  slug: "mcp-tool-approval-exact-arguments",
  title: "MCP tool approval: how to ask a person before a tool runs",
  seoTitle: "MCP tool approval: require a human yes before a tool call, with code",
  description: "Where to put a human approval for an MCP tool call, why the yes must cover the exact arguments, and Python that refuses the call if the amount changes after the person agreed.",
  summary: "Ask outside the model, show the exact arguments, and make the yes cover only those arguments, once, for a few minutes.",
  date: d,
  tldr: `<p>Put the approval in code that sits between the model and the tool, not in the prompt. Show the person the exact arguments. Tie their yes to a hash of those arguments, give it a short life, and accept it once. If the agent changes the amount after the yes, the hash no longer matches and the call is refused. The MCP specification says there should always be a person who can deny a tool call, but it leaves the how to you. Ask only for actions you cannot undo, or people stop reading.</p>`,
  faq: [
    ["Does MCP require human approval for tools?", "It recommends it. The specification says there should always be a human in the loop who can deny a tool call, and that clients should show the inputs and ask for confirmation on sensitive operations. It is not a must."],
    ["Can I trust destructiveHint to decide what needs approval?", "Only from a server you trust. The specification calls tool annotations hints and says clients must treat them as untrusted unless the server is trusted. Keep your own list."],
    ["Which tools should need approval?", "The ones you cannot take back: payments, deletes, messages to customers, permission changes. Let reads run without asking."],
    ["What does a signed approval prove?", "That the approver's key said yes to those exact arguments. It does not prove the person read them with care."],
  ],
  body: `
<h2>Three places to ask</h2>
<div class="scroll"><table><thead><tr><th scope="col">Where</th><th scope="col">Good for</th><th scope="col">The gap</th></tr></thead><tbody>
<tr><td>In the MCP client</td><td>One person at their own screen</td><td>"Always allow" is one click away, and an unattended agent has nobody at the screen</td></tr>
<tr><td>In the MCP server</td><td>Tools you wrote yourself. The server can ask through <a href="${SPEC}/client/elicitation">elicitation</a></td><td>The question goes through the client, so you trust the client to pass on a real answer</td></tr>
<tr><td>In a gateway in between</td><td>Many agents and servers under one rule</td><td>Calls that do not go through it are not checked</td></tr>
</tbody></table></div>
<p>An instruction in the prompt, such as "always ask before paying", is not on the list. The model can forget it, or be talked out of it.</p>

<h2>The yes must cover the exact call</h2>
<p>A common mistake is to approve the tool, or to store <code>approved = true</code>. The agent can then change the arguments between the yes and the call. Tie the yes to the arguments instead:</p>
${code("approve-exact-call")}
<p>It prints:</p>
${out(`True
{'ok': False, 'reason': 'approval_mismatch', 'detail': 'target'}`)}
<p>Dana approved 1,200. The agent then asked for 9,200, and the same yes was refused. The sample uses our open Python SDK, and the approval is signed with Dana's key, so you can show it to someone else later.</p>

<h2>Five rules that make it hold up</h2>
<ol>
<li><strong>Show what will run.</strong> Build the screen from the arguments themselves, never from the agent's summary of them.</li>
<li><strong>Name the approvers in your own settings.</strong> The third argument above is your list. Never read it from the approval.</li>
<li><strong>Make it short.</strong> Five minutes is plenty for a payment. In the SDK an approval can last at most seven days.</li>
<li><strong>Use it once.</strong> The check above does not count uses. Store the approval's id and refuse it the second time. The table in <a href="/blog/ai-agent-idempotency-stop-paying-twice.html">stop an agent paying twice</a> does this.</li>
<li><strong>No answer means no.</strong> If the time runs out, the call does not run.</li>
</ol>

<h2>Ask less often</h2>
<p>If everything asks, people click yes without reading. Sort your tools into three groups: reads run freely, changes you can undo run and are logged, and changes you cannot undo wait for a person. A tool that is not on your list waits too.</p>

${SITE.agentControls ? `<h2>If you would rather not build it</h2>
<p>The gateway in <a href="${CONTROLS}/held-calls.html">VERNOT Cloud agent controls</a> works this way. It holds tools you mark as irreversible, and any tool you have not listed, until an approver signs a yes for those exact arguments. The yes works once. It refuses calls over a limit; it does not hold them by amount. It checks only the calls you route through it, it is closed source, and it has not had an outside audit.</p>
` : ""}<p>Next: <a href="/blog/human-approval-receipts-ai-agent-actions.html">what a signed human approval looks like inside</a>.</p>`,
},
{
  slug: "ml-dsa-python-sign-verify",
  title: "ML-DSA in Python: sign and verify with the cryptography library",
  seoTitle: "ML-DSA in Python: sign and verify with pyca/cryptography (FIPS 204)",
  description: "Post-quantum signatures in Python with a normal pip install. A short script to generate an ML-DSA-44 key, sign, verify and refuse a change, the real sizes for 44, 65 and 87, and the mistakes to avoid.",
  summary: "Since version 48, pip install cryptography is enough. Here is a script that runs, the sizes it printed, and four mistakes to avoid.",
  date: d,
  tldr: `<p>Install <code>cryptography</code> version 48 or newer and use <code>mldsa.MLDSA44PrivateKey</code>. Call <code>generate()</code>, <code>sign(message, context)</code> and <code>verify(signature, message, context)</code>. You no longer need a special OpenSSL build. The private key is a 32 byte seed, the public key is 1,312 bytes and a signature is 2,420 bytes. A failed check raises <code>InvalidSignature</code> and does not return False. A signature alone does not stop someone sending the same message twice, so you still need message ids.</p>`,
  faq: [
    ["Which Python library supports ML-DSA?", "The cryptography package from pyca. ML-DSA works in its normal wheels from version 48.0.0, released in May 2026. Version 47 needed a build against AWS-LC or BoringSSL."],
    ["Is ML-DSA the same as Dilithium?", "Nearly. ML-DSA is the version NIST standardised as FIPS 204, based on CRYSTALS-Dilithium. The two do not accept each other's signatures, so do not mix an older Dilithium library with an ML-DSA one."],
    ["Why are two signatures of the same message different?", "By default ML-DSA mixes in fresh random bytes each time. Both signatures are valid. Do not compare signatures to see if two messages match."],
    ["Can JavaScript check a signature made in Python?", "Yes, if both use the same parameter set and the same context. We signed with cryptography in Python and the @noble/post-quantum package in Node accepted it."],
  ],
  body: `
<h2>Sign, verify, refuse a change</h2>
${code("ml-dsa-python")}
<p>With version 51.0.1 it prints:</p>
${out(`32 1312 2420
ok
refused
refused`)}
<p>The second check fails because the amount changed. The third fails because the context changed, even though the message did not.</p>

<h2>Sizes for the three levels</h2>
<div class="scroll"><table><thead><tr><th scope="col">Parameter set</th><th scope="col">Private seed</th><th scope="col">Public key</th><th scope="col">Signature</th></tr></thead><tbody>
<tr><td>ML-DSA-44</td><td>32 bytes</td><td>1,312 bytes</td><td>2,420 bytes</td></tr>
<tr><td>ML-DSA-65</td><td>32 bytes</td><td>1,952 bytes</td><td>3,309 bytes</td></tr>
<tr><td>ML-DSA-87</td><td>32 bytes</td><td>2,592 bytes</td><td>4,627 bytes</td></tr>
</tbody></table></div>
<p>An Ed25519 signature is 64 bytes. Check your header and column limits before you switch. For which level to pick, see <a href="/blog/ml-dsa-44-vs-65-vs-87.html">ML-DSA-44, 65 or 87</a>.</p>

<h2>Four mistakes to avoid</h2>
<ol>
<li><strong>Testing the return value.</strong> <code>verify()</code> returns nothing when it passes and raises when it fails. Writing <code>if key.verify(...)</code> treats every good signature as bad. Catch <code>InvalidSignature</code>.</li>
<li><strong>Leaving out the context.</strong> It is optional, up to 255 bytes, and both sides must use the same one. Give each use its own, such as <code>refunds-v1</code>, so a signature made for one job is refused in another.</li>
<li><strong>Moving the private key between libraries without checking its form.</strong> This library saves the 32 byte seed. Some others save the expanded key, which is 2,560 bytes for ML-DSA-44. You can go from seed to expanded key, not back.</li>
<li><strong>Signing a dict.</strong> You sign bytes. If the other side writes the same JSON with different spacing, the check fails. See <a href="/blog/json-canonicalization-signature-fails.html">why the same JSON fails its signature</a>.</li>
</ol>

<h2>What a signature leaves to you</h2>
<p>It shows that a key signed these bytes. It does not say whose key it is, who the message was for, or whether you have seen it before. For messages between agents you need all three. Our open <code>vernot</code> package adds them on top of ML-DSA-44:</p>
${code("ml-dsa-vernot")}
<p>It prints <code>True False replay</code>. The message passes once, and the same bytes are refused the second time.</p>
<p>The library reference is at <a href="https://cryptography.io/en/latest/hazmat/primitives/asymmetric/mldsa/">cryptography.io</a>. For Node, see <a href="/blog/sign-ai-agent-messages-ml-dsa.html">sign AI agent messages with ML-DSA</a>.</p>`,
},
{
  slug: "json-canonicalization-signature-fails",
  title: "Why the same JSON fails its signature, and how RFC 8785 fixes it",
  seoTitle: "JSON canonicalization (RFC 8785) in Python and JavaScript",
  description: "Two programs can write the same JSON as different bytes, so the hash and the signature stop matching. See it happen in Python and JavaScript, fix it with RFC 8785, and learn the cases it does not fix.",
  summary: "Signatures cover bytes, not meaning. The same order written by Python and by JavaScript gives two hashes. Here is the fix, and three traps it leaves.",
  date: d,
  tldr: `<p>A signature covers bytes. Python and JavaScript write the same object with different spacing, different number forms and different escapes, so the hash changes and the signature fails. If you can, sign the exact bytes you send and check them before you parse. If the JSON gets parsed and written again on the way, put it in canonical form first with RFC 8785, also called JCS: sorted keys, no spaces, one way to write each number. Send money and long ids as strings, and reject JSON with a repeated key.</p>`,
  faq: [
    ["What is JSON canonicalization?", "Writing JSON so that the same data always gives the same bytes. RFC 8785, the JSON Canonicalization Scheme, does it by sorting keys, removing spaces and fixing how numbers and strings are written."],
    ["Is json.dumps with sort_keys enough?", "Only if every reader and writer is Python and uses the same settings. Python still writes 40.0 where JavaScript writes 40, and escapes é by default where JavaScript does not."],
    ["Which libraries implement RFC 8785?", "The samples here use rfc8785 for Python and canonicalize for JavaScript. Both gave the same bytes and the same hash for our test order."],
    ["Do I need canonical JSON to sign a webhook?", "Usually not. Sign the raw body and check it before you parse it. You need canonical form when the JSON is stored or passed on in parts and checked later."],
  ],
  body: `
<h2>See it break</h2>
<p>Here is one order in both languages, hashed as written and then in canonical form. Python:</p>
${code("canonical-json-py")}
<p>JavaScript:</p>
${code("canonical-json-js")}
<p>Their output:</p>
<div class="scroll"><table><thead><tr><th scope="col">Written by</th><th scope="col">Bytes</th><th scope="col">SHA-256 starts</th></tr></thead><tbody>
<tr><td>Python <code>json.dumps</code></td><td><code>{"to": "Zo\\u00eb", "amount": 40.0, "lane": 1e+21, "currency": "USD"}</code></td><td><code>77722e366bac</code></td></tr>
<tr><td>JavaScript <code>JSON.stringify</code></td><td><code>{"to":"Zoë","amount":40,"lane":1e+21,"currency":"USD"}</code></td><td><code>1c165ed1a88c</code></td></tr>
<tr><td>RFC 8785, in both</td><td><code>{"amount":40,"currency":"USD","lane":1e+21,"to":"Zoë"}</code></td><td><code>816a473de81e</code></td></tr>
</tbody></table></div>
<p>Nobody tampered with anything. Two honest programs wrote the same order in two ways.</p>

<h2>Two ways to fix it</h2>
<ol>
<li><strong>Sign the bytes you send.</strong> Keep the exact text, check the signature over that text, and parse it only after it passes. This is the simplest choice, and it is how most webhooks work.</li>
<li><strong>Agree on one form.</strong> When a database, a proxy or a log rewrites the JSON on the way, both sides turn it into <a href="https://www.rfc-editor.org/rfc/rfc8785">RFC 8785</a> form before they sign and before they check.</li>
</ol>

<h2>Three traps canonical form does not fix</h2>
<h3>Big numbers change before you get there</h3>
<p>JavaScript reads <code>12345678901234567890</code> as <code>12345678901234567000</code>. Python keeps it. The damage happens while parsing, so no canonical form can bring it back. The Python <code>rfc8785</code> package refuses whole numbers too big to be safe. Send ids and money as strings.</p>
<h3>A repeated key</h3>
<p>Given <code>{"amount":10,"amount":9000}</code>, both languages quietly keep 9000. Another parser may keep 10. If the program that checks and the program that pays disagree, the signature passes and the wrong amount goes out. Use a parser that rejects repeated keys.</p>
<h3>Two spellings of one letter</h3>
<p>The letter ë can be one character, or an e followed by a mark. They look the same and are different bytes. RFC 8785 leaves strings as they are, so pick one Unicode form when the text comes in.</p>

<h2>What we do</h2>
<p>VERNOT signs a fixed byte layout for the message itself. Where JSON goes inside, such as the arguments of an MCP tool call, it uses RFC 8785 and rejects repeated keys. Reading the message back gives the same bytes, so a store and forward step does not break the check. The layout is in <a href="/spec.html">the spec</a>.</p>
<p>Next: <a href="/blog/ml-dsa-python-sign-verify.html">sign and verify in Python with ML-DSA</a>.</p>`,
},
{
  slug: "ai-agent-idempotency-stop-paying-twice",
  title: "AI agent idempotency: how to stop an agent paying twice",
  seoTitle: "AI agent idempotency: stop duplicate payments and tool calls, with code",
  description: "Agents retry, time out and ask again in new words, so the same payment can go out twice. Name the action, not the request, and keep one row per action. Twenty lines of Python, with output.",
  summary: "An agent that did not get an answer will ask again. Give the real-world action one name, store it once, and stop when the outcome is unknown.",
  date: d,
  tldr: `<p>Give each real action a name that comes from your own data, such as <code>pay:INV-204</code>, and never let the model write it. Before acting, insert that name into a table where it must be unique. If the row is already there and finished, return the saved result. If it is there and not finished, stop and ask the payment provider what happened. Pass the same name to the provider as its idempotency key. Replay protection does not cover this, because an agent that asks again sends a new message.</p>`,
  faq: [
    ["Why do AI agents repeat actions?", "A tool times out and the agent tries again, a crashed run starts over, or two agents pick up the same task. The model can also just decide to call the tool a second time."],
    ["Is a random idempotency key enough?", "Not if a new one is made for each call. The second attempt then looks like a new payment. Build the key from the thing being paid, such as the invoice number."],
    ["Does Stripe's Idempotency-Key solve it?", "It helps, for a while. Stripe can remove a key after at least 24 hours, and after that the same key counts as a new request. Keep your own record for as long as a repeat would hurt."],
    ["Does MCP's idempotentHint stop duplicates?", "No. It tells the client that repeating a call should be harmless. It does nothing to make it so."],
  ],
  body: `
<h2>Name the action, not the request</h2>
<p>A request id says "this message". You need a name that says "this payment". Ask what must happen at most once in the real world, and build the key from that:</p>
<div class="scroll"><table><thead><tr><th scope="col">Action</th><th scope="col">Good key</th><th scope="col">Bad key</th></tr></thead><tbody>
<tr><td>Pay an invoice</td><td><code>pay:INV-204</code></td><td>A random id made on each try</td></tr>
<tr><td>Refund an order line</td><td><code>refund:7731:line-2</code></td><td>A hash of the agent's words</td></tr>
<tr><td>Send a reminder</td><td><code>remind:INV-204:2026-12-22</code></td><td>The time of the call</td></tr>
</tbody></table></div>
<p>Your code builds the key from checked data. If the model writes it, a small change in wording becomes a second payment.</p>

<h2>One row per action</h2>
${code("run_once")}
<p>We tried it five ways: a first payment, the same one again, the same invoice with a new amount, a payment where the bank never answered, and a retry of that one.</p>
${out(`{'payment': 1} | payments made: 1
{'payment': 1} | payments made: 1
ValueError: same action, different details: ask a person | payments made: 1
TimeoutError: no answer from the bank | payments made: 2
RuntimeError: outcome unknown: ask the provider before trying again | payments made: 2`)}

<h2>The case people miss: no answer</h2>
<p>In the fourth try the money left, and then the connection dropped. The agent sees an error. Trying again would pay twice, and marking it failed would be wrong too. The row stays on "started", so the next try stops.</p>
<p>To clear it, look the payment up at the provider by its key, then mark the row done or remove it. Do that in code or with a person. Do not let the agent decide.</p>

<h2>Pass the key on</h2>
<p>If the provider takes an idempotency key, send yours. <a href="https://docs.stripe.com/api/idempotent_requests">Stripe's version 1 API</a> saves the first answer for a key and gives the same answer again, including a 500 error. It can drop keys after at least 24 hours, so your own table is the long memory. Do not put personal data in a key.</p>

<h2>Why replay protection is not the same thing</h2>
<p>Signed messages often carry a one time id, and VERNOT refuses a message it has already seen. That stops a copied message. It does not stop your own agent from writing a second, new message that asks for the same payment. You need both.</p>
<p>The same table also makes a <a href="/blog/mcp-tool-approval-exact-arguments.html">human approval</a> work once: use the approval's id as the key.</p>

<h2>Limits</h2>
<p>All your agents must share one database, and calls that skip this function are not covered. SQLite is fine on one machine. Across several, use the same unique row in Postgres.${SITE.agentControls ? ` If the calls go through the VERNOT gateway, it can keep this record for you; see <a href="/blog/stop-ai-agent-paying-same-invoice-twice.html">how the gateway stops a second payment</a>.` : ""}${SITE.agentControls ? ` Some actions can be undone afterwards instead; see <a href="${SITE.cloud}/learn/undo-ai-agent-actions-rollback.html">which agent actions can be undone</a>.` : ""}</p>`,
},
{
  slug: "hash-chained-audit-log-python",
  title: "A hash chained audit log in 20 lines of Python, and what it misses",
  seoTitle: "Hash chained audit log in Python: code, and the attacks it misses",
  description: "Build a tamper evident log by linking each row to the one before with SHA-256. Then attack it: edit a row, rebuild the chain, cut off the end. See which attacks it catches and what to add for the rest.",
  summary: "Linking each row to the last one catches a careless edit. It does not catch someone who rebuilds the chain. We show both, and the smallest fix.",
  date: d,
  tldr: `<p>A hash chain stores, in each log row, the hash of the row before it. Change an old row and every later link breaks, so the edit shows. But anyone who can write to the log can also recompute every hash, and a rebuilt chain passes its own check. So does a log with the last rows cut off. The smallest fix is to keep a copy of the latest hash somewhere the log's owner cannot change. Signing each row adds who wrote it.</p>`,
  faq: [
    ["What is a hash chained log?", "A log where each entry includes the hash of the entry before it, so changing an old entry breaks the links after it."],
    ["Does a hash chain make a log tamper proof?", "No. It makes some tampering visible. Someone with write access can change a row and recompute the chain. It can be tamper evident only when a hash is also kept outside their reach."],
    ["Do I need a blockchain for this?", "No. You need one more place that keeps the latest hash and that the log's owner cannot rewrite. A partner, a timestamp service or a separate account can do it."],
    ["What is the difference between a hash chain and a Merkle tree?", "To check a chain you read all of it. A Merkle tree can show that one entry is in a large log with a short proof, which is why public logs use one."],
  ],
  body: `
<h2>The log, and three attacks</h2>
${code("hash-chain")}
<p>It prints:</p>
${out(`edited row found at: 1
rebuilt log, bad row: None
rebuilt log matches the copy: False
last row cut off, bad row: None`)}

<h2>What each line means</h2>
<div class="scroll"><table><thead><tr><th scope="col">Attack</th><th scope="col">Chain alone</th><th scope="col">Chain and an outside copy of the last hash</th></tr></thead><tbody>
<tr><td>Edit one row</td><td>Caught</td><td>Caught</td></tr>
<tr><td>Edit a row and rebuild every hash</td><td>Missed</td><td>Caught</td></tr>
<tr><td>Cut off the newest rows</td><td>Missed</td><td>Caught, back to the last copy</td></tr>
<tr><td>Never write the row at all</td><td>Missed</td><td>Missed</td></tr>
</tbody></table></div>
<p>The second row matters most. The person with a reason to change your log is often someone who can write to it.</p>

<h2>Keep the last hash somewhere else</h2>
<p>Every hour, or every hundred rows, send the latest hash to a place the log's owner cannot change. It is 32 bytes and gives away nothing about the rows. Some choices:</p>
<ul>
<li>A storage bucket in another account, with deletes locked.</li>
<li>An RFC 3161 timestamp service, which adds a time you did not set.</li>
<li>The other company in the deal. They have every reason to keep it.</li>
</ul>
<p>Anything written after the last copy is still open to change, so choose the gap with that in mind.</p>

<h2>Sign the rows as well</h2>
<p>A hash says nothing about who wrote the row. If each agent signs its own rows, whoever runs the log cannot make up a row for that agent without its key. They can still drop one, which is why you want both the signature and the chain.</p>
<p>The open VERNOT SDK's <code>Trail</code> does both. There is a short example in <a href="/blog/how-to-prove-what-an-ai-agent-did.html">how to prove what an AI agent did</a>. <a href="${SITE.cloud}/">VERNOT Cloud</a> keeps the outside copy: it stamps each signed record, puts the receipt in an append only log, and anchors that log to outside timestamp services every hour. We hold the log's keys, and seven outside witnesses cosign it every hour, on a network that is still in staging.</p>

<h2>Before you use the sample</h2>
<p>It is for learning. Two programs writing at once would fork the chain, so put a lock or a single writer in front of it. And <code>json.dumps</code> is only stable inside Python; if another language will check the log, read <a href="/blog/json-canonicalization-signature-fails.html">why the same JSON fails its signature</a>.</p>`,
},
];
