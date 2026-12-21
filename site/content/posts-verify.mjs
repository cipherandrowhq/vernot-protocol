// Post for the free Verify page and open verify API. Facts: api.vernot.dev/api/vernot/verify (open, no key, 60/min per IP,
// answers 200 with verified:false and a reason; does not check freshness or repeats) and the offline vernot verify command.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const VERIFY_POSTS = [
{
  slug: "verify-signed-agent-message-free-no-account",
  title: "Verify any signed agent message for free: browser, command line or one API call",
  seoTitle: "Verify a signed AI agent message free, no account: browser, CLI and API | VERNOT",
  description: "Check who signed an AI agent message, whether it changed and whether the key is revoked. In your browser, offline with the vernot command, or with one open API call. No account or key.",
  summary: "Anyone who receives a signed agent message can check it, free, without an account. Three ways, from least to most trust in us.",
  date: d,
  tldr: `<p>A message from another company's agent is only useful if you can check it. VERNOT's Verify page runs in your browser and never uploads the message. The <code>vernot verify</code> command and the SDKs check offline with keys you saved. The open API at <code>api.vernot.dev/api/vernot/verify</code> answers one request with no key, up to 60 a minute per IP. Each tells you who signed, whether it changed and whether the key is active or revoked. None of them checks that the message was a good idea.</p>`,
  faq: [
    ["Do I need an account or an API key to verify?", "No. The Verify page, the offline command and the open API need neither. A VERNOT Cloud account is for stamping and the receipt log, not for checking."],
    ["Does the API tell me the message is safe to act on?", "No. It says whether the signature matches a registered, active key. It does not check freshness or repeats, so a true answer never authorizes an action. The receiving agent checks those locally."],
    ["Is my message uploaded when I use the Verify page?", "No. The page checks in your browser. Only the signer's key ID is looked up. The API takes the message, so use the page or the offline command for anything private."],
    ["What is the rate limit?", "60 requests a minute per IP on the open API. Over that you get a 429. The offline command has no limit."],
    ["Which formats does it read?", "Signed NQ2 and NQ3, and BQE (signature only, as it is encrypted). The API takes up to 256 KB."],
  ],
  body: `
<h2>Three ways to check, by how much you trust us</h2>
<div class="scroll"><table><thead><tr><th scope="col">Way</th><th scope="col">Where it runs</th><th scope="col">Needs us online</th></tr></thead><tbody>
<tr><td><a href="/verify.html">The Verify page</a></td><td>Your browser. The message is not uploaded.</td><td>Only to look up the signer's key ID</td></tr>
<tr><td><code>vernot verify</code> and the SDKs</td><td>Your machine, with keys you saved</td><td>No</td></tr>
<tr><td>The open API</td><td>Our server</td><td>Yes</td></tr>
</tbody></table></div>

<h2>What you see</h2>
<p>Who signed (key ID, agent and owner, and whether the key is active, expired or revoked), whether a single byte changed, whether the message is fresh, whether it has been seen before, and, if a receipt is attached, when it was logged. Samples on the page show each outcome: valid, tampered, revoked key, too old, unknown signer and not signed.</p>

<h2>One API call</h2>
<pre><code>curl -s https://api.vernot.dev/api/vernot/verify \\
  -H "content-type: application/json" \\
  -d '{"wire":"&lt;the signed wire, base64&gt;"}'</code></pre>
<p>A message that does not check out still gets a 200 with <code>"verified": false</code> and a <code>reason</code> such as <code>bad_signature</code>, <code>key_unknown</code>, <code>key_revoked</code> or <code>unreadable</code>. The answer always says <code>freshness_checked: false</code> and <code>replay_checked: false</code>: the API is a stateless third party check, and a receiver that acts on a message verifies locally with its own replay store.</p>

<h2>What a pass does not mean</h2>
<p>A good signature shows which key signed these exact bytes. It does not show the agent was right, that the instruction was wise or that the person behind the key had authority. Delegation grants and approvals carry that; see <a href="/delegation.html">Delegation</a>.</p>
<p>Next: <a href="/verify.html#api">Check from code</a> on the Verify page, and <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">verifying receipts without VERNOT Cloud</a>.</p>`,
},
];
