// Shared bits for the 17 Dec 2026 framework integration posts (one file per post in this folder).
import { SITE, PRICE, esc } from "../site.mjs";

export const d = SITE.postDate;
export const pre = s => `<pre><code>${esc(s)}</code></pre>`;
export const post = (slug, label) => `<a href="/blog/${slug}.html">${label}</a>`;
const n = x => x.toLocaleString("en-US");

export const PILOT = `<h2>Work with us</h2>
<p>Building agents in payments, freight or healthcare? We are taking a few design partners for ${SITE.cloudOpens}. The pilot integration review is free for our first ${PRICE.pilots} design partners (usually $${n(PRICE.review)}), in return for feedback and a short quote. <a href="${SITE.cloud}/integration-review.html#pilots">Apply for a pilot</a>.</p>`;

export const NEXT_RELEASE = `<p class="note">These helpers are in the TypeScript and Python SDK source and ship in the next SDK release. They are not on npm or PyPI yet; ${SITE.sdkPublished} is the published version.</p>`;

export const rows = list => `<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
${list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`;
