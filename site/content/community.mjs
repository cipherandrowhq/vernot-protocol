// Community: how the protocol is run, what is planned, how to take part. Neutral; Cipher & Row appears only as steward.
import { SITE } from "./site.mjs";
const TAG = SITE.launch ? `<span class="tag live">Available</span>` : `<span class="tag soon">At launch</span>`;

export const community = {
  path: "community.html", side: true,
  title: "VERNOT community: roadmap, extensions and how to take part",
  description: "How the VERNOT protocol is stewarded, what is on the roadmap, how to propose an extension or report a flaw, and the royalty free pledge for implementers.",
  schema: ["org", "webpage"], crumbs: [["Community"]],
  body: `
<p class="eyebrow">Ecosystem</p>
<h1>Community</h1>
<p class="lede">VERNOT is an open protocol. Anyone can implement it, run a registry or a receipt log, propose an extension or find a flaw in it.</p>

<h2 id="stewardship">How it is run</h2>
<ul>
<li><b>Spec.</b> Version 0.1, also published as an individual IETF Internet-Draft, <a href="${SITE.ietf}">draft-cipherandrow-vernot</a>. Changes are made in the open and every version keeps its test vectors.</li>
<li><b>Steward.</b> Cipher &amp; Row writes and maintains the spec today. Running VERNOT Cloud gives us no say over who may implement it or how.</li>
<li><b>Conformance.</b> Self declared. Pass the <a href="/test-vectors.html">test vectors</a> and say "implements VERNOT 0.1". There is no fee and no certification mark.</li>
<li><b>Pledge.</b> Royalty free for implementers. <a href="/spec.html#ipr">The terms</a>.</li>
</ul>

<h2 id="roadmap">Roadmap</h2>
<div class="scroll"><table>
<thead><tr><th>Item</th><th>Status</th></tr></thead>
<tbody>
<tr><td>Spec v0.1, test vectors, browser checker</td><td><span class="tag live">Available</span></td></tr>
<tr><td>TypeScript and Python SDKs, MCP server, MCP and A2A wrappers</td><td>${TAG}</td></tr>
<tr><td>Public source repository and issue tracker</td><td>${TAG}</td></tr>
<tr><td>x402, AP2, UCP and ACP bindings (<a href="/extensions.html">status</a>)</td><td><span class="tag">Draft</span></td></tr>
<tr><td>Composite ML-DSA-65 + Ed25519 signatures</td><td><span class="tag">Planned</span></td></tr>
<tr><td>Checkpoint monitor and witness checks in the SDKs (0.3.0)</td><td><span class="tag live">Available</span></td></tr>
<tr><td>Outside witnesses cosigning log checkpoints (their network is still in staging)</td><td><span class="tag live">Available</span></td></tr>
<tr><td>Agent names proven by DNS</td><td><span class="tag">Planned</span></td></tr>
</tbody></table></div>

<h2 id="take-part">Take part</h2>
<div class="cols two">
<div class="card"><h3>Propose an extension</h3><p>Say what the binding signs, where the envelope goes, and how a verifier rejects a moved or replayed message. <a href="/extensions.html#propose">How to propose</a>.</p></div>
<div class="card"><h3>Report a flaw</h3><p>Security issues go to <a href="mailto:${SITE.security}">${SITE.security}</a>. See <a href="/security.html">Security</a> for scope and what we test.</p></div>
<div class="card"><h3>Build an implementation</h3><p>Any language with a FIPS 204 library can verify signed messages. Tell us and we will list it once it passes the vectors.</p></div>
<div class="card"><h3>Ask a question</h3><p>Write to <a href="mailto:${SITE.contact}">${SITE.contact}</a>. ${SITE.launch ? `Public discussion happens in the repository issues.` : `Public discussion opens with the repository at launch.`}</p></div>
</div>
<p class="next"><a href="/extensions.html">Next: Extensions →</a></p>`,
};
