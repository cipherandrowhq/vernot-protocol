// Press page, laid out like the Neigh press kit (neigh-website build/press.tmpl.html): facts, about,
// how it works, founders with photos and bios, brand assets, access for reviewers, contact.
// Founder bios match cipherandrow.com's team page (FOUNDERS in site/cipherandrow/content/company.mjs): change both. Photos: assets/press/founders/.
// Keep it in line with the R9 press reply on the reply desk. "Patent pending" only through SITE.patentPending (set once the provisional is filed),
// no launch date, no customer names and no token savings claims.
import { SITE, PRICE, SAY_BTN } from "./site.mjs";
import { PAGE_DATE } from "../page-dates.mjs";

const n = x => x.toLocaleString("en-US");
const PRESS = SITE.press;

export const BOILERPLATE = `VERNOT (Verified Notation) is an open protocol for quantum safe messaging between AI agents. Every message an agent sends is signed with ML-DSA, the post-quantum signature NIST standardized in 2024, so the agent on the other end can check who sent it, that nobody changed it, and that it is not an old message being replayed. VERNOT works with MCP, A2A and x402. Signing and verifying are free and open source. Cipher &amp; Row, the two person company founded by John Nowlan and Louis Gendron that writes and stewards the protocol, runs an optional hosted service that adds a stamp (the time it first saw a message), a key registry and a receipt log. Cipher &amp; Row runs that service, VERNOT Cloud, at cipherandrow.com.`;

const FACTS = [
  ["Name", "VERNOT (Verified Notation)"],
  ["Say it", `ver·NOH. The T is silent. ${SAY_BTN}`],
  ["What it is", "An open protocol that proves which AI agent sent a message, who allowed it, and that nothing changed"],
  ["Made by", "Cipher &amp; Row, a two person company"],
  ["Founders", "John Nowlan, Co-Founder and CEO · Louis Gendron, Co-Founder and COO"],
  ["Status", SITE.launch ? "Launched 8 December 2026. Spec at version 0.1." : "Private preview. Not launched yet."],
  ["Signature", "ML-DSA-44 (NIST FIPS 204), post-quantum"],
  ["Hybrid option", "ML-DSA-44 plus Ed25519 in one signature, for teams that want a classical signature beside the post-quantum one"],
  ["Signing time", "About 6 ms per message, including encoding"],
  ["Signature size", "About 2.4 KB per message (ML-DSA-44)"],
  ["Wire format", "VERNOT-N, a compact signed binary format, by default. VERNOT-J is the readable JSON view of the same message."],
  ["Works with", "MCP (Model Context Protocol), A2A (Agent2Agent) and x402 (a draft request-receipt extension)"],
  ["Encryption", "Optional: X-Wing (X25519 plus ML-KEM-768) and AES-256-GCM, to one recipient"],
  ["Replay protection", "Signed message id and time; old or repeated messages are refused"],
  ["Receipts", "Optional hosted stamps go in a Merkle log kept at least 7 years. Receipts verify offline."],
  ["Spec", `Version 0.1, also published as an individual IETF Internet-Draft, <a href="${SITE.ietf}">draft-cipherandrow-vernot</a> (10 December 2026). Not an IETF standard or RFC.`],
  ["Spec editor", SITE.author.name],
  ["Price", `Spec, SDK, test kit and checker free. Signing and verifying free, no cap. Hosted receipts: ${n(PRICE.free)} a month free, then $${PRICE.base.toFixed(2)} per 1,000.`],
  ["Audits", "Internal reviews and standard test vectors. Not yet audited by an outside firm."],
  ...(SITE.patentPending ? [["Patent", "Patent pending (US application filed). Implementing the spec is royalty free under an irrevocable pledge not to assert our patents."]] : []),
];

const ASSETS = [
  ["vernot-logo.svg", "Logo, dark ink", "For light backgrounds"],
  ["vernot-logo-white.svg", "Logo, white", "For dark backgrounds", true],
  ["vernot-lockup.svg", "Logo with “by Cipher &amp; Row”", "For light backgrounds"],
  ["vernot-lockup-white.svg", "Logo with “by Cipher &amp; Row”, white", "For dark backgrounds", true],
  ["vernot-logo.png", "Logo, PNG, 2400 px wide", "For tools that can't take SVG"],
  ["vernot-mark.svg", "The mark (Block V)", "Icons and avatars only"],
];

const FOUNDERS = [
  { name: "John Nowlan", role: "Co-Founder and CEO, Cipher &amp; Row · VERNOT spec editor", photo: "john-nowlan.jpg",
    bio: ["John runs Cipher &amp; Row and edits the VERNOT spec. He built an early version of VERNOT in 2025, and freight brought him back to it. When cargo is stolen, how do you prove who said what? AI agents have the same problem, and VERNOT is his answer.", "He has also built a compliance chatbot, a social world for AI agents and Neigh, an app that translates horses. Before software, he worked on yachts."] },
  { name: "Louis Gendron", role: "Co-Founder and COO, Cipher &amp; Row", photo: "louis-gendron.jpg",
    bio: ["Louis runs operations at Cipher &amp; Row and looks after customers. If you work with us, you will get to know him. He joined John on the freight software and has helped build everything since: VERNOT, VERNOT Cloud and Neigh.", "Louis grew up in Canada and has spent years taking products to market. Before that, he worked on yachts too, as a deckhand and a chase boat captain."] },
];

const HOW = [
  ["Sign", "The sending agent signs each message on its own machine with ML-DSA-44. The secret key never leaves it."],
  ["Send", "The signed message travels inside MCP, A2A or x402 as it normally would, in VERNOT-N or as readable JSON."],
  ["Verify", "The receiving agent checks the signature, the sender's key and the message time, and refuses anything changed, unknown or replayed."],
];

export const press = {
  path: "press.html", side: true,
  title: "VERNOT press kit: facts, logos and contact · Cipher & Row",
  description: "Press kit for VERNOT (Verified Notation), the open protocol for quantum safe messaging between AI agents: boilerplate, fact sheet, logos, founders and press contact.",
  schema: ["org", "webpage"], crumbs: [["Press"]],
  body: `
<p class="eyebrow">Press kit</p>
<h1>VERNOT for press</h1>
<p class="lede">Facts, logos, founder photos and contacts for writing about VERNOT.</p>
<p>Everything you need to write about VERNOT: what it is, the facts, logos you can use, and who to ask. For an interview or anything you'd quote, email <a href="mailto:${PRESS}?subject=Press%3A%20VERNOT">${PRESS}</a> and tell us your deadline.</p>

<h2 id="boilerplate">About VERNOT</h2>
<div class="card press-copy">
<p id="boilerplate-text">${BOILERPLATE}</p>
<button class="btn ghost" type="button" data-copy="#boilerplate-text">Copy text</button>
</div>

<h2 id="short">In one line</h2>
<p>VERNOT is an open protocol that lets AI agents sign the messages they send each other with post-quantum signatures, so the receiving agent can tell who sent a message and that nobody changed it.</p>

<h2 id="why">Why now</h2>
<p>Agents are starting to send each other instructions and payments, and today most of those messages carry no proof of who sent them. Signatures made now also need to hold up after large quantum computers arrive, which is why VERNOT signs with ML-DSA rather than RSA or elliptic curve keys alone.</p>

<h2 id="how">How it works</h2>
<ol class="numbered">
${HOW.map(([t, d]) => `<li><strong>${t}.</strong> ${d}</li>`).join("\n")}
</ol>

<h2 id="facts">Fact sheet</h2>
<div class="scroll"><table class="facts">
<tbody>
${FACTS.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join("\n")}
</tbody></table></div>
<p class="small">Figures are from our own tests. The protocol is free to use; Cipher &amp; Row only charges for the optional hosted service and the <a href="/integration-review.html">integration review</a>.</p>

<h2 id="logos">Logos and brand</h2>
<div class="press-assets">
${ASSETS.map(([f, name, use, dark]) => `<a class="card link press-asset" href="/assets/press/${f}" download><span class="swatch${dark ? " dark" : ""}"><img src="/assets/press/${f.replace(/\.png$/, ".svg")}" alt="" loading="lazy"></span><b>${name}</b><span class="small soft">${use} · ${f.split(".").pop().toUpperCase()}</span></a>`).join("\n")}
</div>
<ul>
<li>Write the name in capitals: <b>VERNOT</b>. The long form is <b>Verified Notation</b>. Say it ver·NOH; the T is silent.</li>
<li>The company is <b>Cipher &amp; Row</b>, with an ampersand.</li>
<li>Format names keep their hyphen: VERNOT-N, VERNOT-J.</li>
<li>Emerald is <code>#087f5b</code> (<code>#34d399</code> on dark), the Cipher &amp; Row green, used only for the dot. Text is black <code>#0c0c0d</code> or white. The type is Geist.</li>
<li>Please don't recolor, stretch or add effects to the logo, or put it on a busy photo.</li>
</ul>

<h2 id="founders">Founders</h2>
<div class="founders">
${FOUNDERS.map(f => `<div class="card"><img class="headshot" src="/assets/press/founders/${f.photo}" alt="${f.name}" width="112" height="112" loading="lazy"><h3>${f.name}</h3><p class="role">${f.role}</p>${f.bio.map(t => `<p>${t}</p>`).join("")}<p class="small"><a href="/assets/press/founders/${f.photo}" download>Photo: JPG 600×600</a></p></div>`).join("\n")}
</div>

<h2 id="company">About Cipher &amp; Row</h2>
<p>Cipher &amp; Row writes and stewards the VERNOT protocol and runs VERNOT Cloud, the optional hosted registry, stamp and receipt log, at <a href="${SITE.cloud}/">${SITE.cloud.replace(/^https?:\/\//, "")}</a>. More on <a href="${SITE.cloud}/company.html">About us</a>.</p>

<h2 id="reviewing">Writing about VERNOT?</h2>
<p>The SDK and VERNOT Cloud are open to everyone. For a walkthrough or an answer for a story, write to us with your name and outlet.</p>

<h2 id="contact">Press contact</h2>
<div class="card">
<p><b>Email:</b> <a href="mailto:${PRESS}?subject=Press%3A%20VERNOT">${PRESS}</a></p>
<p>We reply within one business day. Interviews, quotes and anything on the record go through John Nowlan, Co-Founder and CEO. Security researchers: <a href="mailto:${SITE.security}">${SITE.security}</a>.</p>
</div>
<p class="small">Last updated ${PAGE_DATE}.</p>`,
};
