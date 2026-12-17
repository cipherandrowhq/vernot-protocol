// Registry website proof and the embeddable badge. Facts follow the Cloud registry listing code.
import { SITE } from "./site.mjs";

export const REGISTRY_BADGE_POSTS = [
{
  slug: "verified-registry-badge-website-proof-embed",
  title: "The VERNOT registry badge now needs a proved website, and you can put it on your own site",
  seoTitle: "VERNOT registry badge: prove your website, then embed a live Verified badge",
  description: "How the Cipher & Row registry badge works: publish one line on your website to prove you control it, then copy a live badge image into your site. It turns grey if the weekly check fails.",
  summary: "A listing in the Cipher & Row registry shows the Verified badge only after its owner proves control of the listed website. Then a live badge image can go on that site.",
  date: SITE.postDate,
  tldr: `<p>Anyone can list an organization in the Cipher &amp; Row registry, so a name alone proves nothing. The Verified badge now needs two more things than a plan: you publish a one line file at <code>/.well-known/vernot-registry.txt</code> on the website you list, and the weekly check, which looks for that file again, keeps passing. Once the badge shows, the dashboard gives you a snippet for a live badge image that links to your listing. If the weekly check fails, the image turns grey on your site too.</p>`,
  faq: [
    ["What does the Verified badge mean?", "The organization holds the badge plan or passed an integration review, it proved it controls the website on its listing, and Cipher & Row's weekly check of its keys and recent stamps passes. It is not a certification and not a security audit."],
    ["How do I prove my website?", "Save your listing with a website. The dashboard shows a line, vernot-registry-verify= followed by a token. Publish it as plain text at /.well-known/vernot-registry.txt on that website, then press Check my website. Changing the website means proving it again."],
    ["Can someone copy my badge onto another site?", "They can copy the image, but it links to your listing, which names the proved website, and it turns grey whenever your check fails. A visitor can compare the site they are on with the host on the listing."],
    ["Does the badge image show my organization name?", "No. The image is fixed text, Verified or Not verified, so nothing from a listing can be injected into it."],
  ],
  body: `
<h2>Why a proof</h2>
<p>A listing is the organization's own description. Before this change the badge only tested that the account paid, its keys were active and it had stamped lately. It never tested who owns the name or the website. Now it does.</p>
<h2>Prove your website</h2>
<ol>
<li>In the dashboard, open <b>Registry listing</b> and save a website.</li>
<li>Publish the line shown there, <code>vernot-registry-verify=&lt;token&gt;</code>, as plain text at <code>https://your-site/.well-known/vernot-registry.txt</code>.</li>
<li>Press <b>Check my website</b>. We fetch that address over https, without following redirects, and look for the line.</li>
</ol>
<p>The website must be a public domain name on the standard https port. The public API shows <code>website_verified</code> for every listing, and the badge shows only for a proved website.</p>
<h2>Put the badge on your site</h2>
<p>When the badge is on, the listing page shows a snippet in HTML and Markdown:</p>
<pre><code>&lt;a href="https://cipherandrow.com/agent-registry.html#your-slug"&gt;&lt;img src="https://api.vernot.dev/api/vernot/registry/your-slug/badge.svg" alt="VERNOT registry: Verified" width="214" height="28"&gt;&lt;/a&gt;</code></pre>
<p>The image is drawn live from the listing's state. It says <b>Verified</b> while the badge is on and <b>Not verified</b> in any other state, for example when the weekly check fails. A browser caches it for up to five minutes.</p>
<h2>Limits</h2>
<ul>
<li>The weekly check fetches the proof file again. If the line is gone, the check fails and the badge turns grey until a later check finds it. A website that does not answer that week keeps its last result.</li>
<li>The badge is a Cipher &amp; Row product, not a VERNOT protocol mark.</li>
<li>Nobody outside Cipher &amp; Row has audited this.</li>
</ul>
<p>See <a href="${SITE.cloud}/badge.html">the badge page</a> and <a href="${SITE.cloud}/agent-registry.html">the registry</a>.</p>`,
},
];
