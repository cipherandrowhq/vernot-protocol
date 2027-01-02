// Bring your own stack: VERNOT in custom internal systems, without A2A or MCP.
// Code blocks are cut from content/code/byos-*.{mjs,py}. Both first-receipt files were run against
// @vernotprotocol/sdk 0.2.0, PyPI vernot 0.2.0 and the VERNOT Cloud worker (stamp, register, trust-keys);
// the gateway commands and byos-gateway.go were run with the kit/vernot-gateway bundle the Docker image wraps.
import { PRICE, SITE, TERMS } from "./site.mjs";

const n = x => x.toLocaleString("en-US");

const C = (name, range) => `<pre><code>__CODE:${name}:${range}__</code></pre>`;
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
// The gateway page is built only with launch features on (the default).
const GW = SITE.features ? "/gateway.html" : "/sdks.html";
const SANDBOX = `${SITE.cloud}/early-access.html?want=sandbox`;

const GW_KEY = `git clone ${SITE.repo || "https://github.com/cipherandrowhq/vernot-protocol"}
cd vernot-protocol
docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
mkdir -p keys
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys" \\
  vernot-gateway keygen /keys/gateway.key`;

const GW_REG = `# Your account id (company_id)
curl -s "$VERNOT_API_URL/v1/account/usage" -H "X-API-Key: $VERNOT_API_KEY"

# Print the registration, then send it
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/keys:/keys:ro" \\
  vernot-gateway register /keys/gateway.key <company_id> gateway:YOUR-COMPANY-billing > reg.json
curl -s "$VERNOT_API_URL/v1/keys" -H "X-API-Key: $VERNOT_API_KEY" \\
  -H "Content-Type: application/json" --data @reg.json`;

const GW_RUN = `mkdir -p state
docker run -p 127.0.0.1:8787:8787 --user "$(id -u):$(id -g)" \\
  -v "$PWD/keys:/keys:ro" -v "$PWD/gateway.json:/etc/vernot/gateway.json:ro" \\
  -v "$PWD/state:/state" -e VERNOT_GATEWAY_AHEAD_FILE=/state/ahead \\
  -e VERNOT_GATEWAY_CONFIG=/etc/vernot/gateway.json \\
  -e VERNOT_GATEWAY_KEY_FILE=/keys/gateway.key \\
  -e VERNOT_GATEWAY_TOKEN="$LOCAL_TOKEN" \\
  -e VERNOT_GATEWAY_SIGN_TOKEN="$SIGN_TOKEN" \\
  -e VERNOT_GATEWAY_STAMP_URL="$VERNOT_API_URL/v1/stamp" \\
  -e VERNOT_GATEWAY_STAMP_KEY="$VERNOT_API_KEY" \\
  -e VERNOT_GATEWAY_STAMP_MODE=required \\
  vernot-gateway`;

const GW_SIGN = `curl -s -i http://127.0.0.1:8787/v1/sign \\
  -H "Authorization: Bearer $SIGN_TOKEN" -H "Content-Type: application/json" \\
  -d '{"message": {"content": "Pay invoice INV-2209"}, "to": "<partner key_id>"}'

# HTTP/1.1 200 OK
# vernot-stamp: stamped
# vernot-receipt: "<sha256 of the wire>";log="...";index=5;blind
# {"envelope": {"vernot": 1, "format": "NQ2", "key_id": "...", "wire": "..."}}`;

const GW_RECEIPT = `curl -s http://127.0.0.1:8787/v1/receipts/<sha256 of the wire> \\
  -H "Authorization: Bearer $LOCAL_TOKEN"
# {"status": "stamped", "blind": true, "receipt": {"attestation": {...}, "signature": "..."}}`;

const GATEWAY = `<h2 id="any-language">Any language: the gateway over local HTTP</h2>
<p>For Java, Go, .NET or any other language, run the free, self-hosted gateway next to your service. It holds the agent's key and does the signing, checking and stamping. Your code makes plain HTTP calls to it. The gateway is a 0.x preview: build it from the <a href="${SITE.repo || "/sdks.html"}">open repo</a> and pin your build by commit.</p>
<h3>1. Build it and make a key</h3>
${pre(GW_KEY)}
<p><code>keygen</code> prints the gateway's <code>key_id</code>, its public key and a <code>peer</code> entry to give your partner.</p>
<h3>2. Register the key with your account</h3>
${pre(GW_REG)}
<h3>3. Run it with stamping on</h3>
<p>Put your partner's <code>peer</code> entry under <code>peers</code> in <code>gateway.json</code>. Set <code>LOCAL_TOKEN</code> and <code>SIGN_TOKEN</code> to two different random values, for example from <code>openssl rand -hex 32</code>.</p>
${pre(GW_RUN)}
<p class="small">Keep <code>state</code> writable and on a volume that outlives the container: the gateway notes senders with a fast clock there. If it cannot write the file it warns and keeps running, and a message from such a sender could pass again after a restart. A power cut can lose the last note.</p>
<p>With <code>required</code>, the gateway waits for the receipt and refuses to hand back a message it could not stamp (<code>502 stamp_failed</code>). The default, <code>best_effort</code>, stamps in the background.</p>
<h3>4. Sign from your code</h3>
${pre(GW_SIGN)}
<p>The gateway sets the message id and time. <code>/v1/sign</code> takes its own operator token and signs plain messages only. To send requests and get signed answers, use a route instead: <code>POST /out/&lt;name&gt;</code> with any JSON body (see the <a href="${GW}">gateway guide</a>).</p>
<p>The same call from Go, with nothing but the standard library:</p>
${C("byos-gateway", "4-33")}
<h3>5. Get the receipt</h3>
${pre(GW_RECEIPT)}
<p>The other side checks the envelope with its own gateway (<code>POST /v1/verify</code> with <code>{"envelope": ...}</code>) or with an SDK. Stamps from the gateway are blind: only the key id, a 64 byte hash and the signature leave your network.</p>

`;

export const byos = {
  path: "bring-your-own-stack.html", side: true,
  title: "Bring your own stack: VERNOT in custom systems, no A2A or MCP needed",
  seoTitle: "Add VERNOT to custom internal systems: any language, plain HTTP | VERNOT",
  description: `Step by step from a ${SITE.cloudOpen ? "free API" : "sandbox"} key to your first checked receipt, in your own code: the TypeScript or Python SDK, or the gateway over local HTTP for Java, Go, .NET and any other language.`,
  schema: ["org", "techarticle"], crumbs: [["Bring your own stack"]],
  body: `
<h1>Bring your own stack</h1>
<p class="lede">VERNOT works in the systems you already run. You do not need A2A, MCP or an agent framework. Your code signs a message, the other side checks it, and a stamp adds an outside receipt. This page goes from ${SITE.cloudOpen ? "a free API" : "a sandbox"} key to your first checked receipt.</p>

<h2 id="paths">Pick your path</h2>
${SITE.features ? `<p>Using Java, Go, .NET or another language? <a href="#any-language">Go to the gateway steps</a>.</p>` : ""}
<div class="scroll"><table>
<thead><tr><th>Your system</th><th>Use</th></tr></thead>
<tbody>
<tr><td data-l="Your system">Node or TypeScript</td><td data-l="Use">The SDK, <code>npm install @vernotprotocol/sdk</code>. <a href="#typescript">Steps</a></td></tr>
<tr><td data-l="Your system">Python</td><td data-l="Use">The SDK, <code>pip install vernot</code>. <a href="#python">Steps</a></td></tr>
${SITE.features ? `<tr><td data-l="Your system">Java, Go, .NET, Ruby, PHP or anything that speaks HTTP</td><td data-l="Use">The gateway, run beside your service. Your code calls it over local HTTP. <a href="#any-language">Steps</a></td></tr>
<tr><td data-l="Your system">A tool you cannot change</td><td data-l="Use">The gateway in front of it, so traffic is signed on the way out and checked on the way in. <a href="${GW}">Gateway guide</a></td></tr>
` : ""}<tr><td data-l="Your system">You only check what others send you</td><td data-l="Use">The SDK's <code>verify</code>, or any ML-DSA-44 (NIST FIPS 204) library with the sender's public key. Try one in the <a href="/verify.html">checker</a>.</td></tr>
</tbody></table></div>

<h2 id="sandbox">Do I need ${SITE.cloudOpen ? "an account" : "the sandbox"}?</h2>
<p>Not to start. Signing and checking run in your code and need no account and no API key. ${SITE.cloudOpen ? "An account" : "The sandbox"} is for stamps only: VERNOT Cloud countersigns a message, gives it a time and a place in the receipt log, and you keep the receipt.</p>
<ol>
${SITE.cloudOpen
  ? `<li><a href="${TERMS.dashboard_url}/">Sign up for VERNOT Cloud</a>${SITE.cloudStage ? ` (${SITE.cloudStage})` : ""} and get API keys at once: ${n(PRICE.free)} free receipts a month, no card. An agent can do this for you: <code>npx create-vernot-app my-agent --email you@example.com --login</code> emails you the sign up link, then shows a code you approve in the dashboard.</li>`
  : `<li><a href="${SANDBOX}">Ask for a free sandbox key</a> while VERNOT Cloud is on a waitlist: ${n(TERMS.sandbox.stamps_a_month)} receipts a month for ${TERMS.sandbox.days} days. A person approves each request.</li>`}
<li>In the dashboard, under API keys, create a key and pick <b>Connect an agent</b>.</li>
<li>Set it as <code>VERNOT_API_KEY</code>. Every key, ${TERMS.free_plan.key_prefix} and ${TERMS.sandbox.key_prefix} alike, uses <code>${TERMS.api_url}</code>, the default, so you do not need to set <code>VERNOT_API_URL</code>.</li>
</ol>

<h2 id="typescript">TypeScript, step by step</h2>
<p>Node 20.19 or later. One file, five steps: make a key, sign and check, register the key, stamp, check the receipt.</p>
${pre("npm install @vernotprotocol/sdk")}
${C("byos-first-receipt", "3-46")}
<p>It prints:</p>
${pre(`1. verified: true
2. key: registered
3. stamped, log index 7
4. receipt: ok, 2026-12-10T21:58:46.177Z`)}
<p>On later runs step 2 says <code>already_registered</code>, which is fine. Keep the receipt beside the message. Anyone with the message, the receipt and VERNOT Cloud's public keys can check it, offline and years later.</p>

<h2 id="python">Python, step by step</h2>
<p>Python 3.10 or later. The same five steps.</p>
${pre("pip install vernot")}
${C("byos-first-receipt-py", "3-41")}
<p>Python registers ML-DSA-44 keys, the default. Register hybrid and higher level keys with the TypeScript SDK or in the dashboard.</p>

<h2 id="own-http">Send it over your own HTTP</h2>
<p>The signed envelope is plain JSON, so it travels over whatever you use now: an HTTP call, a queue, a webhook or a database row. The receiver checks it on arrival and names the sender it expects.</p>
${C("byos-own-http", "9-24")}
<p>Sent twice, the first call gets <code>200 ok</code> and the second <code>403 replay</code>. Act only when <code>actionable</code> is true. If you run more than one receiver, give them one shared replay store. In Python the check is <code>Vernot(partner, peers).verify(envelope, from_=me.key_id)</code>.</p>

${SITE.features ? GATEWAY : ""}<h2 id="test">Test it</h2>
<ul>
<li><a href="/playground.html">Playground</a>: sign and check a message in the browser, no install.</li>
<li><a href="/verify.html">Verify</a>: paste an envelope your system made and see each check.</li>
<li><a href="/receipts.html">Receipt viewer</a>: open a saved trail or approval and read it in plain words.</li>
<li><a href="/test-vectors.html">Test vectors</a>: if you write your own implementation, match these first.</li>
</ul>

<h2 id="errors">When something fails</h2>
<div class="scroll"><table>
<thead><tr><th>You get</th><th>Why</th><th>Fix</th></tr></thead>
<tbody>
<tr><td data-l="You get"><code>key_unknown</code></td><td data-l="Why">The signing key is not registered to your account.</td><td data-l="Fix">Register the same key you sign with.</td></tr>
<tr><td data-l="You get"><code>scope_required</code></td><td data-l="Why">The API key cannot register keys.</td><td data-l="Fix">Make a key with <b>Connect an agent</b> picked.</td></tr>
<tr><td data-l="You get"><code>blind_required</code></td><td data-l="Why">A full message was sent to an account that takes hashes only.</td><td data-l="Fix">Keep the default stamp settings and pass the signer's public key.</td></tr>
<tr><td data-l="You get"><code>replay</code></td><td data-l="Why">The receiver has seen this message before.</td><td data-l="Fix">Sign a new message for each send.</td></tr>
<tr><td data-l="You get"><code>stale</code></td><td data-l="Why">The message is older than the 5 minute window, or older than the receiver's replay store.</td><td data-l="Fix">Check clocks, and check messages when they arrive.</td></tr>
<tr><td data-l="You get"><code>sender_mismatch</code></td><td data-l="Why">A key other than the one you named in <code>from</code> signed it.</td><td data-l="Fix">Look up the sender's key id in your pinned list or registry.</td></tr>
</tbody></table></div>
<p class="after-table">Every API error code: <a href="/errors.html">error codes</a>. Stamping in depth: <a href="${SITE.cloud}/stamping.html">Stamp a message</a>.</p>

<h2 id="notes">Good to know</h2>
<ul>
<li>A signature proves which key signed and that the message is unchanged. A receipt adds that it passed VERNOT Cloud's checks at a time. Neither proves the content is true.</li>
<li>The examples fetch VERNOT Cloud's public keys from <code>/v1/trust-keys</code>. In production, pin them in your config instead.</li>
<li>Private keys stay with you. Only public keys are registered.</li>
<li>Signing and checking are always free. ${SITE.cloudOpen ? `The free plan gives ${n(PRICE.free)} receipts a month with no card; pay as you go starts when you choose it in the dashboard. To test first, switch your dashboard to Test and make a test key (${TERMS.sandbox.key_prefix}): ${n(TERMS.sandbox.stamps_a_month)} free test receipts a month, never counted in your plan.` : `The sandbox gives ${n(TERMS.sandbox.stamps_a_month)} receipts a month, ${TERMS.sandbox.per_minute} a minute, for ${TERMS.sandbox.days} days. The free plan (${n(PRICE.free)} receipts a month) and paid plans start when VERNOT Cloud opens.`}</li>
</ul>
<p class="next"><a href="/verify.html">Next: verify a message →</a></p>`,
};
