// Registry website proof and the embeddable badge. Facts follow the Cloud registry listing code.
import { SITE } from "./site.mjs";

export const REGISTRY_BADGE_POSTS = [
{
  slug: "verified-registry-badge-website-proof-embed",
  title: "The VERNOT registry badge is now free: prove your website and it is yours",
  seoTitle: "Free VERNOT registry badge: prove your website, embed it",
  description: "The registry badge is free for any company. Publish one line on your website, list an active agent key, and put a live Website verified badge on your own site.",
  summary: "The registry badge is free for any company that proves its website and lists an active agent key. We check both again every week.",
  date: SITE.postDate,
  tldr: `<p>The registry badge no longer costs anything. A company gets it by doing two things: it publishes a one line file on the website it lists, and it lists at least one active agent key. We check both again every week, and a person looks at any name or website that resembles another company's. The dashboard then gives you a live image for your own site, and the image names the website it belongs to.</p>`,
  faq: [
    ["What does the badge mean?", "The company controls the website on its listing, and every agent key it lists is active. We check both every week. It is not a certification and not a security audit."],
    ["Do I need a paid plan?", "No. The badge is free on every plan, including the free one."],
    ["How do I prove my website?", "Save your listing with a website. The dashboard shows a line, vernot-registry-verify= followed by a token. Publish it as plain text at /.well-known/vernot-registry.txt on that website, then press Check my website. Changing the website means proving it again."],
    ["Can someone copy my badge onto another site?", "They can copy the image, but it names your website and links to your listing, so a visitor can see that it belongs to someone else. It turns grey if your check fails."],
    ["What if my name looks like another company's?", "A person on our team looks first, and we email the account owner. Your listing is public in the meantime, without the badge."],
  ],
  body: `
<h2>What changed</h2>
<p>The badge used to need a paid plan or an integration review. Now it rests on two facts we can check: the website is yours, and your agent keys are active.</p>
<h2>Prove your website</h2>
<ol>
<li>In the dashboard, open <b>Registry listing</b> and save a website.</li>
<li>Publish the line shown there, <code>vernot-registry-verify=&lt;token&gt;</code>, as plain text at <code>https://your-site/.well-known/vernot-registry.txt</code>.</li>
<li>Press <b>Check my website</b>. We fetch that address over https, without following redirects, and look for the line.</li>
</ol>
<p>The website must be a public domain name on the standard https port. The public API shows <code>website_verified</code> for every listing, and the badge shows only for a proved website.</p>
<h2>Put the badge on your site</h2>
<p>When the badge is on, the listing page shows a snippet in HTML and Markdown:</p>
<pre><code>&lt;a href="https://cipherandrow.com/agent-registry.html#your-slug"&gt;&lt;img src="https://api.vernot.dev/api/vernot/registry/your-slug/badge.svg" alt="VERNOT registry: website verified" height="28"&gt;&lt;/a&gt;</code></pre>
<p>The image is drawn live. While the badge is on it says <b>Website verified</b> and your website's address. In any other state it says <b>Not verified</b>. A browser caches it for up to five minutes.</p>
<h2>Limits</h2>
<ul>
<li>The weekly check looks for the line again. If it is gone, the badge turns grey until a later check finds it. A website that does not answer gets one more day.</li>
<li>The badge is a Cipher &amp; Row product, not a VERNOT protocol mark.</li>
<li>Nobody outside Cipher &amp; Row has audited this.</li>
</ul>
<p>See <a href="${SITE.cloud}/badge.html">the badge page</a> and <a href="${SITE.cloud}/agent-registry.html">the registry</a>.</p>`,
},
];
