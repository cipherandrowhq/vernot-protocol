// One layout for every integration page: what the partner does, install, a sample that runs, checking the record,
// receipts, limits, a use case, how it was tested, questions. The words come from partner-voice.mjs and partner-frameworks.mjs.
import { readFileSync } from "node:fs";
import { SITE, CTA } from "./site.mjs";

export const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
/** A sample the tests run, from content/code/partners. */
export const code = f => readFileSync(new URL("./code/partners/" + f, import.meta.url), "utf8").trim();
const table = list => `<div class="scroll"><table>
<thead><tr><th scope="col">When</th><th scope="col">What is signed</th></tr></thead>
<tbody>
${list.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`;
const list = items => `<ul>\n${items.map(x => `<li>${x}</li>`).join("\n")}\n</ul>`;

// "the Gemini API" and "the OpenAI Agents SDK", but plain "Mastra".
const withThe = name => /( API| SDK)$/.test(name) ? `the ${name}` : name;

export function partnerPage(p) {
  const faq = [...p.faq,
    ["Do I need a VERNOT Cloud account?", "No. Signing and checking are free, open source and work offline with your own key. VERNOT Cloud adds receipts with an outside time, and a gateway that sets limits, holds calls for approval and can stop an agent."],
    [`Is this an official ${p.name} integration?`, `No. It is made by Cipher &amp; Row and works with ${withThe(p.name)}. ${p.owner || p.name} has not reviewed or endorsed it.`],
  ];
  return {
    path: `${p.slug}.html`, side: true, samples: p.samples,
    title: p.title, seoTitle: p.seoTitle, description: p.description,
    schema: ["org", "techarticle", "faq"], crumbs: [["Integrations", "integrations.html"], [p.name]],
    faq: faq.map(([q, a], i) => ({ id: "q" + (i + 1), q, a: `<p>${a}</p>` })),
    body: `
<h1>${p.title}</h1>
<p class="lede">${p.lede}</p>
<p>${p.build} Add <a href="${SITE.cloud}/">VERNOT Cloud</a> and you can also limit what the agent does, hold a risky call until a person says yes, and stop the agent.</p>
<p class="small">New to ${withThe(p.name)}? Start with <a href="${p.quickstart}">its quickstart</a>, then come back here.</p>

<h2 id="install">Install</h2>
${pre(p.install)}
${p.installNote ? `<p>${p.installNote}</p>\n` : ""}
<h2 id="sample">${p.sampleTitle}</h2>
${p.sampleIntro ? `<p>${p.sampleIntro}</p>\n` : ""}${pre(p.samples.main)}
${p.sampleAfter}

<h2 id="check">Check the record</h2>
<p>${p.checkIntro}</p>
${pre(p.samples.check)}
<p>${p.checkAfter}</p>

<h2 id="signed">What gets signed</h2>
${table(p.signed)}

<h2 id="receipts">Add receipts from VERNOT Cloud</h2>
<p>Your own signature shows the record was not edited. A receipt adds a time and a log entry that you do not control, kept for 7 years. Put your API key in <code>VERNOT_API_KEY</code>, register the agent's key once, and pass a stamper. The key alone does nothing.</p>
${pre(p.samples.cloud)}
<p>${p.cloudAfter || "Only a key id, a hash and a signature leave your machine, never the arguments or the results."} <a href="${CTA.href}">${CTA.label}</a>.</p>

<h2 id="control">Set limits and stop calls</h2>
${p.control}

<h2 id="use">Example: ${p.use[0]}</h2>
${p.use[1]}

<h2 id="tested">How we tested it</h2>
<p>${p.tested}</p>

<h2 id="limits">Good to know</h2>
${list(p.limits)}

<h2 id="questions">Questions</h2>
__FAQ__
<p class="next">${p.post ? `<a href="/blog/${p.post[0]}.html">${p.post[1]}</a> · ` : ""}<a href="/integrations.html">All integrations</a> · <a href="${SITE.cloud}/">VERNOT Cloud</a></p>`,
  };
}
