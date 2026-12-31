// vernot.dev/compliance/: how to use the open protocol toward each framework. The paid side of each guide
// (what VERNOT Cloud adds) is on cipherandrow.com/compliance/. Data and wording rules: compliance-data.mjs.
import { SITE } from "./site.mjs";
import { FRAMEWORKS, GROUPS, BLOCKS, CLOUD, CHECKED, stepsFor, LEVELS, STAMP_MODES, TIMINGS, PROFILES, PROFILE_OF, settingsTable, profilesTable } from "./compliance-data.mjs";
import { POSTS } from "./posts.mjs";

// Only link posts this build publishes (some sit behind feature switches).
export const postsFor = f => f.posts.map(s => POSTS.find(p => p.slug === s)).filter(Boolean);

const C = range => `<pre><code>__CODE:compliance:${range}__</code></pre>`;
const cloudPage = f => `${SITE.cloud}/compliance/${f.slug}.html`;
const LIMIT = `VERNOT gives you evidence: who signed what, in what order, approved by whom, and (with stamps) when a third party first saw it. It does not make any system compliant, and no certification is claimed. A signature proves who said something, not that it was right.`;

const withThe = name => /( Act| Rule| RMF)$/.test(name) ? `the ${name}` : name.replace(/^Legal/, "legal");
const ADDS = { retention: "receipts locked for 7 years", registry: "a key registry with revocation", pack: "an audit pack", access: "roles and two factor sign in" };
const listOf = a => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`;

const page = f => ({
  path: `compliance/${f.slug}.html`, side: true, schema: ["org", "techarticle", "faq"],
  title: `VERNOT for ${f.name}: signed agent records for ${f.full.split(":")[0].replace(/ \(.*$/, "")}`.slice(0, 120),
  seoTitle: `${f.name} for AI agents: how to use VERNOT`,
  description: `How to use the open VERNOT protocol for ${withThe(f.name)} when AI agents act: each requirement, what signed agent records give you, runnable code, and what you still own.`,
  crumbs: [["Compliance guides", "compliance/index.html"], [f.name]],
  faq: f.faq.map(([q, a], i) => ({ id: `q${i + 1}`, q, a })),
  body: `
__CRUMBS__
<h1>VERNOT for ${f.name}</h1>
<p class="lede">${f.lede}</p>
<p class="small"><b>${f.full}.</b> ${f.region}. Applies to: ${f.who}</p>

<h2>What ${withThe(f.name)} ${f.name.includes(" and ") ? "ask" : "asks"}, and what VERNOT gives you</h2>
<div class="scroll req"><table>
<thead><tr><th scope="col">Requirement</th><th scope="col">What it asks</th><th scope="col">What the open protocol gives you</th></tr></thead>
<tbody>${f.rows.map(([cite, asks, proto]) => `<tr><td><b>${cite}</b></td><td data-l="What it asks">${asks}</td><td data-l="What the open protocol gives you">Supports evidence: ${proto}</td></tr>`).join("")}</tbody>
</table></div>
${f.notes ? `<p class="small">${f.notes}</p>` : ""}

<h2>Settings we recommend</h2>
<p><b>${PROFILES[PROFILE_OF[f.slug]].name}.</b> ${PROFILES[PROFILE_OF[f.slug]].why} What each one means: <a href="/choose-your-settings.html">Choose your settings</a>.</p>
${settingsTable(f)}

<h2>Set it up</h2>
<p>Every block below is cut from <a href="${SITE.repo ? SITE.repo + "/blob/main/site/content/code/compliance.mts" : "/compliance/index.html"}">one script</a> that runs against the SDK source; <code>@vernotprotocol/sdk</code> exports the same names. The Python kit has the same pieces: <code>Trail(redactable=True)</code>, <code>redact_trail</code> and <code>value_digest</code>.</p>
${stepsFor(f).map((k, i) => `<h3>Step ${i + 1}: ${BLOCKS[k].name}</h3><p>${BLOCKS[k].what}</p>${C(BLOCKS[k].code)}`).join("\n")}

<h2>What you still own</h2>
<ul>${f.owns.map(o => `<li>${o}</li>`).join("")}</ul>
<p class="small">${LIMIT}</p>

<h2>Add VERNOT Cloud</h2>
<p>The protocol is free and runs on your machines. VERNOT Cloud adds ${listOf(f.cloud.filter(k => !CLOUD[k].gate).slice(0, 3).map(k => ADDS[k] ?? CLOUD[k].name.toLowerCase()))}. See <a href="${cloudPage(f)}">VERNOT Cloud for ${f.name}</a>.</p>

<h2>Questions</h2>
__FAQ__

<h2>Sources</h2>
<ul>${f.sources.map(([h, t]) => `<li><a href="${h}" rel="noopener">${t}</a></li>`).join("")}</ul>
<p class="small">Rules change. We last checked each row and date against these sources on ${f.checked || CHECKED}. This guide is not legal advice; ask your counsel.</p>
${postsFor(f).length ? `<h2>Read next</h2><ul>${postsFor(f).map(p => `<li><a href="/blog/${p.slug}.html">${p.title}</a></li>`).join("")}</ul>` : ""}`,
});

export const COMPLIANCE_PAGES = FRAMEWORKS.map(page);

export const complianceIndex = {
  path: "compliance/index.html", side: true, schema: ["org", "webpage"],
  title: "Compliance guides: how to use VERNOT for HIPAA, GDPR, SOX, the EU AI Act and more",
  description: "How to use the open VERNOT protocol when AI agents act under HIPAA, GDPR, CCPA, SEC 17a-4, SOX, PCI DSS, DORA, the EU AI Act, SOC 2, ISO 27001, CMMC and more. The protocol does not change; these guides show how to use it.",
  crumbs: [["Compliance guides"]],
  body: `
__CRUMBS__
<h1>Compliance guides</h1>
<p class="lede">The protocol stays the same for everyone. These guides show how to use it to produce the evidence each framework asks for when AI agents act: which requirement, which piece of VERNOT, runnable code, and what stays with you.</p>
<p>The pieces are the same across frameworks: one key per agent, <a href="/blog/model-provenance-which-model-signed-ai-agent-messages.html">model provenance</a>, <a href="/blog/python-agent-frameworks-signed-trails.html">redactable trails</a>, <a href="/blog/human-approval-receipts-ai-agent-actions.html">signed human approvals</a>, encryption, and optional stamps from VERNOT Cloud. What changes is which requirement each one answers.</p>
${GROUPS.map(g => `<h2>${g}</h2><ul>${FRAMEWORKS.filter(f => f.group === g).map(f => `<li><a href="/compliance/${f.slug}.html">${f.name}</a>: ${f.full.replace(f.name + ": ", "")}</li>`).join("")}</ul>`).join("\n")}
<h2>Settings</h2>
<p>Each guide names one of three sets of settings: ${Object.values(PROFILES).map(p => p.name.toLowerCase()).join(", ")}. <a href="/choose-your-settings.html">Choose your settings</a> explains them.</p>
<h2>What these guides are not</h2>
<p>${LIMIT} Rules change; each guide says when we last checked it (${CHECKED}).</p>
<p>Using VERNOT Cloud too? Each guide has a <a href="${SITE.cloud}/compliance/index.html">VERNOT Cloud version</a> with the dashboard setup.</p>`,
};

const yn = b => b ? "Yes" : "No";

export const settingsGuide = {
  path: "choose-your-settings.html", side: true, schema: ["org", "techarticle"],
  title: "Choose your VERNOT settings: signing key, encryption, privacy and stamps",
  description: "Pick a VERNOT signing key (ML-DSA-44, hybrid, ML-DSA-65 or ML-DSA-87), when to encrypt, how trails hold data and how stamps work, with three ready sets of settings.",
  crumbs: [["Choose your settings"]],
  body: `
__CRUMBS__
<h1>Choose your settings</h1>
<p class="lede">The defaults are right for most teams. Change them when a rule, a buyer or your own policy asks for more.</p>

<h2>Three ready sets</h2>
${profilesTable}
<ul>${Object.values(PROFILES).map(p => `<li><b>${p.name}.</b> ${p.why}</li>`).join("")}</ul>
<p>Each <a href="/compliance/index.html">compliance guide</a> names the one that fits its framework.</p>

<h2>Signing key</h2>
<p>Each agent's key is made on your machine. Its level is fixed, so pick it when you make the key.</p>
<div class="scroll req"><table>
<thead><tr><th scope="col">Key</th><th scope="col">Make it with</th><th scope="col">Strength</th><th scope="col">Can encrypt</th><th scope="col">Blind stamps</th></tr></thead>
<tbody>${LEVELS.map(l => `<tr><td><b>${l.name}</b></td><td data-l="Make it with"><code>${l.call}</code></td><td data-l="Strength">${l.strength}</td><td data-l="Can encrypt">${yn(l.seal)}</td><td data-l="Blind stamps">${yn(l.blind)}</td></tr>`).join("")}</tbody>
</table></div>
<ul>${LEVELS.map(l => `<li><b>${l.name}.</b> ${l.note}</li>`).join("")}</ul>

<h2>Encryption</h2>
<p>A signature proves who sent a message and that it is unchanged. It does not hide it. To hide it from everyone but one recipient, encrypt it. There is one method, so there is nothing to tune: ${BLOCKS.encrypt.what}</p>
${C(BLOCKS.encrypt.code)}

<h2>Trails</h2>
<p>${BLOCKS.trail.what}</p>
${C(BLOCKS.trail.code)}

<h2>Stamps</h2>
<p>Stamps are optional and come from VERNOT Cloud: a time from someone other than the sender. The mode decides what we receive.</p>
<div class="scroll req"><table>
<thead><tr><th scope="col">Mode</th><th scope="col">What we receive</th><th scope="col">Good for</th></tr></thead>
<tbody>${STAMP_MODES.map(m => `<tr><td><b>${m.name}</b></td><td data-l="What we receive">${m.what}</td><td data-l="Good for">${m.fits}</td></tr>`).join("")}</tbody>
</table></div>
<p>The trail's <code>stamp</code> option decides when:</p>
<ul>${TIMINGS.map(([k, t]) => `<li><code>${k}</code>: ${t}</li>`).join("")}</ul>
${C(BLOCKS.stamp.code)}

<h2>What settings do not do</h2>
<p>They decide what is signed, hidden and stamped. Who may read the values you keep, how long you keep them and whether an agent should act stay with you. Key ids, tool names and message types are signed in the clear, so keep personal data out of them.</p>
<p>Setting up VERNOT Cloud too? See <a href="${SITE.cloud}/choose-your-settings.html">the dashboard side</a>.</p>`,
};
