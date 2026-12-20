// Shared bits for the 17 Dec 2026 framework integration posts (one file per post in this folder).
import { SITE, PRICE, esc } from "../site.mjs";

export const d = SITE.postDate;
export const pre = s => `<pre><code>${esc(s)}</code></pre>`;
export const post = (slug, label) => `<a href="/blog/${slug}.html">${label}</a>`;
const n = x => x.toLocaleString("en-US");

export const PILOT = `<h2>Work with us</h2>
<p>Building agents in payments, freight or healthcare? We are taking a few design partners for ${SITE.cloudOpens}. The pilot integration review is free for our first ${PRICE.pilots} design partners (usually $${n(PRICE.review)}), in return for feedback and a short quote. <a href="${SITE.cloud}/integration-review.html#pilots">Apply for a pilot</a>.</p>`;

// Where the helpers ship, by SDK.
export const IN_040 = `<p class="note">These helpers are in the TypeScript and Python SDKs on npm and PyPI since 0.4.0.</p>`;
export const IN_040_PY = `<p class="note">This is in the Python package on PyPI since 0.4.0. The TypeScript SDK does not have it.</p>`;
export const IN_040_TS = `<p class="note">This is in the TypeScript SDK on npm since 0.4.0.</p>`;

export const rows = list => `<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
${list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`;
