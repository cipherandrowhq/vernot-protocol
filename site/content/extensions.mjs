// Extensions and bindings: how VERNOT rides inside other agent protocols. Status lines must match the
// reference code (src/vernot) and the spec. Nothing here has been submitted upstream.
import { SITE } from "./site.mjs";

const ROWS = [
  ["MCP", "Tool calls and results signed in <code>params._meta[\"vernot/envelope\"]</code>. Keys published as the resource <code>vernot://keys/public</code>. The server runs only the arguments that were signed.", "In the spec (v0.1)", "/sdks.html"],
  ["A2A 1.0 and 0.3", "Envelope in message <code>metadata[\"vernot/envelope\"]</code>. The VERNOT id is the A2A <code>messageId</code>; role, contextId, taskId and referenceTaskIds are signed. Extension <code>https://vernot.dev/ext/keys/v1</code> for keys. Covers both method sets: <code>SendMessage</code> / <code>GetTask</code> (1.0) and <code>message/send</code> / <code>tasks/get</code> (0.3). The server wrapper checks sends; a task read is answered with a signed reply but the request itself is not gated, so protect task ids as you would any other read.", "In the spec (v0.1)", "/blog/sign-a2a-agent-messages.html"],
  ["x402", "Extension <code>request-receipt</code>: the buyer signs the request it pays for (method, URL, body hash) bound to one payment; the server signs a hash of what it delivered bound to the settlement.", "Draft extension, tested prototype", "/blog/x402-signed-agent-requests.html"],
  ["AP2", "Evidence records for intent, cart and payment mandates. The mandate signatures are verified as they are (ES256, SD-JWT), and each result is logged, joined by the hashes AP2 already uses.", "Draft binding in the reference code", "/blog/ap2-mandate-receipts.html"],
  ["UCP", "A capability that records checkout sessions and order confirmations as evidence records, so a merchant and a platform hold the same signed trail. <a href=\"/ucp/commerce-evidence.html\">Read the spec</a>.", "Draft binding, tested against the official sample shop", "/blog/ucp-quantum-safe-checkout.html"],
  ["ACP", "Evidence records for agentic checkout and delegated payment tokens, kept beside the existing request signatures. <a href=\"/acp/commerce-evidence.html\">Read the spec</a>.", "Draft binding, tested against the official schemas", "/blog/acp-agentic-checkout-evidence.html"],
  ["Standard Webhooks", "ML-DSA-44 token <code>vn1</code> in the <code>webhook-signature</code> header, beside optional Ed25519 (<code>v2a</code>) and HMAC (<code>v1</code>). Public key, no shared secret.", "In the reference code and receiver kits", "/signed-webhooks.html"],
  ["HTTP Message Signatures", "RFC 9421 with <code>alg</code> <code>ml-dsa-44</code> for signed API calls.", "In the reference code and receiver kits", "/signed-webhooks.html"],
];

export const extensions = {
  path: "extensions.html", side: true,
  title: "VERNOT extensions: MCP, A2A, x402, AP2, UCP, ACP and webhooks",
  seoTitle: "VERNOT extensions: signed MCP tool calls, A2A message signing, x402, AP2",
  description: "How VERNOT rides inside other agent protocols: signed MCP tool calls and results, A2A message signing, x402 paid requests, AP2, UCP and ACP evidence records, and signed webhooks. Status of each binding.",
  schema: ["org", "techarticle"], crumbs: [["Extensions"]],
  body: `
<p class="eyebrow">Ecosystem</p>
<h1>Extensions and bindings</h1>
<p class="lede">VERNOT does not replace the protocols agents already speak. It rides inside them: their messages stay as they are, and VERNOT adds a quantum safe signature, a reply check and, if you want one, a receipt.</p>
<div class="scroll"><table>
<thead><tr><th>Protocol</th><th>What VERNOT adds</th><th>Status</th></tr></thead>
<tbody>
${ROWS.map(([p, what, status, href]) => `<tr><td><a href="${href}"><strong>${p}</strong></a></td><td>${what}</td><td>${status}</td></tr>`).join("\n")}
</tbody></table></div>
<p class="small">None of these bindings has been proposed to, adopted by or endorsed by the projects they extend. "Draft binding" means it is written and tested in the VERNOT reference code, with internal review only.</p>
<h2 id="agent-payments">Agent payments: one trail across protocols</h2>
<p>One agent purchase can start as a UCP checkout, be authorized with AP2 mandates, be paid through ACP or x402, and be coordinated over A2A. Each protocol signs its own messages. VERNOT verifies whatever signature each one uses, records the result as a signed evidence record, and joins the records by the hashes the protocols already share. Records hold hashes and results, never items, prices, names or card data. <a href="/blog/vernot-for-agent-payments.html">Read the overview</a>.</p>
<h2 id="neutral">Who runs the record</h2>
<p>Anyone. Evidence records and receipts follow the spec, and any party can run a key registry or a receipt log: a bank, a processor, a marketplace or a consortium. Cipher &amp; Row runs one hosted option, <a href="${SITE.cloud}/">VERNOT Cloud</a>. Choosing it is never required to implement or verify VERNOT.</p>
<h2 id="propose">Propose an extension</h2>
<p>Extension proposals are free. Write up what the binding signs, where the envelope goes and how a verifier rejects a moved or replayed message, and send it to <a href="mailto:${SITE.contact}?subject=VERNOT%20extension%20proposal">${SITE.contact}</a>. Good proposals come with test vectors.</p>
<p class="next"><a href="/sdks.html">Next: SDKs and MCP →</a></p>`,
};
