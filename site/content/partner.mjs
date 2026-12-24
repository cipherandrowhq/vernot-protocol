// For a caller refused with signature_required: how to get keys, sign and call again.
import { SITE } from "./site.mjs";

const KEYS = `${SITE.portal}/#from=partner`;

export const partnerPage = {
  path: "partner.html", side: true,
  title: "Your partner asked for a signed call",
  seoTitle: "signature_required: sign your agent's call with VERNOT",
  description: "Got signature_required from a partner's service? It only takes signed calls. Make free keys, sign the call and send it again.",
  schema: ["org", "techarticle"], crumbs: [["Your partner asked for a signed call"]],
  body: `
<h1>Your partner asked for a signed call</h1>
<p class="lede">Your agent called a service that only accepts signed messages, and the call had no signature. Nothing ran. Make your own keys, sign the call and send it again.</p>
<pre><code>{ "error": "signature_required" }</code></pre>

<h2 id="keys">1. Make your keys</h2>
<p>Run this in a terminal. It makes a <code>my-agent</code> folder with a key pair in <code>.vernot/identity.json</code>, opens your browser so you can make a free account, and registers the public key once you approve it.</p>
<pre><code>npx create-vernot-app my-agent</code></pre>
<p>Prefer to start in the browser? <a href="${KEYS}">Make a free account</a>, then follow the steps there. The private key stays with you either way.</p>

<h2 id="sign">2. Sign the call</h2>
<p>Have your agent load that <code>identity.json</code>, so it signs with the key you registered.</p>
<div class="scroll"><table><thead><tr><th>How your agent calls them</th><th>What to add</th></tr></thead><tbody>
<tr><td>MCP tools</td><td>The signed MCP transport, around the one you already use. <a href="/sdks.html">SDKs and MCP</a></td></tr>
<tr><td>A2A messages</td><td>The signed A2A wrapper. <a href="/how-to-use.html">How to use VERNOT</a></td></tr>
<tr><td>Plain HTTP and JSON</td><td>A signed envelope beside the body. <a href="/bring-your-own-stack.html">Bring your own stack</a></td></tr>
<tr><td>Code you can't change</td><td>A gateway in front of it that signs for you. <a href="/gateway.html">Self-hosted gateway</a></td></tr>
</tbody></table></div>
<p>Using a coding agent? <a href="/agent-setup.html">Give it the setup prompt</a> and it can make these changes for you.</p>

<h2 id="tell">3. Tell your partner your key ID</h2>
<p>Some services accept any registered key. Others keep a list of the partners they accept. Send yours the <code>key_id</code> value from <code>.vernot/identity.json</code>, never the file itself, because it also holds your private key. Ask for theirs too, so you can check their replies.</p>

<h2 id="why">Why they ask</h2>
<p>A signature shows which key sent a call and that nothing changed on the way. If the two of you ever disagree about what was asked, you can both check the same tamper-evident record. A signature does not show that the request was right, or who was at the keyboard.</p>
<p>Received a signed message and want to see what it says? <a href="/verify.html">Check it in your browser</a>. It needs no account and nothing is uploaded.</p>
`,
};
