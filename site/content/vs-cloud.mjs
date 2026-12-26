// "VERNOT vs VERNOT Cloud": the post, and the link to it that both sites show in 25 languages.
// Facts follow cipherandrow.com's pricing, privacy and FAQ pages and docs/vernot/VERIFY-WITHOUT-CLOUD.md.
import { SITE, OPEN_AS } from "./site.mjs";

const C = SITE.cloud;
export const VS_CLOUD_SLUG = "vernot-vs-vernot-cloud";

export const VS_CLOUD_POSTS = [{
  slug: VS_CLOUD_SLUG,
  title: "VERNOT vs VERNOT Cloud: what's the difference?",
  seoTitle: "VERNOT vs VERNOT Cloud: what's free, what's hosted, which you need",
  description: "VERNOT is the free, open way for AI agents to sign messages. VERNOT Cloud adds limits, approvals, a kill switch and receipts kept 7 years. What each does, what it costs, and what you keep if you leave.",
  summary: "VERNOT signs, on your machine, for free. VERNOT Cloud lets you control and stop your agents, and keeps the outside record.",
  date: "2026-12-22",
  tldr: `<p><strong>VERNOT</strong> is the free, open part. Your agent signs its messages on your own machine, and anyone with its public key can check them, with no account. <strong>VERNOT Cloud</strong> is our paid service with a free plan. It lets you set limits on your agents, hold risky calls for a person and stop them, and it keeps a receipt of each stamped message for 7 years, outside both companies. You can use VERNOT without VERNOT Cloud. VERNOT Cloud always works on messages signed with VERNOT.</p>`,
  faq: [
    ["Is VERNOT free?", "Yes. The TypeScript and Python SDKs, the spec, the checker and the test vectors are open source under Apache 2.0, with no account and no usage limit."],
    ["Do I need VERNOT Cloud to use VERNOT?", "No. Signing and checking run on your own machine and never call us. You need VERNOT Cloud, or another third party, when someone else has to trust the time and the record."],
    ["Can VERNOT Cloud read my messages?", `Not by default. We get a key id, a 64 byte digest and the signature, never the message. An account owner can choose to send whole messages instead. <a href="${C}/custody.html">See the exact request in each mode</a>.`],
    ["Do the companies I deal with need VERNOT Cloud?", "No. They can check your messages and receipts for free, in a browser or offline, with no account."],
    ["Can I run my own version of VERNOT Cloud?", "You can run your own key registry and receipt log from the open spec. The other side then has to trust your clock and your records, which is the problem an outside service solves."],
  ],
  body: `
<h2>Side by side</h2>
<div class="scroll fit"><table><thead><tr><th scope="col"><span class="sr">Question</span></th><th scope="col">VERNOT</th><th scope="col">VERNOT Cloud</th></tr></thead><tbody>
<tr><th scope="row">What it is</th><td>An open protocol, with SDKs for TypeScript and Python</td><td>A service built on VERNOT: controls for your gateway, and a record we host</td></tr>
<tr><th scope="row">What it does</th><td>Signs messages and checks them</td><td>Sets limits, holds calls for a person, stops agents, stamps the time and keeps the receipt</td></tr>
<tr><th scope="row">Where it runs</th><td>On your machines</td><td>Controls in your own network, the record on ours</td></tr>
<tr><th scope="row">Account</th><td>None</td><td>Yes, for the company that wants the receipts</td></tr>
<tr><th scope="row">Signing key</th><td>Yours, and it stays with you</td><td>Still yours. We only get the public half</td></tr>
<tr><th scope="row">Price</th><td>Free, no limit</td><td>10,000 receipts a month free, then $1.00 per 1,000, less at volume. Protected agents: 3 free, 25 on pay as you go, then $6 each a month</td></tr>
<tr><th scope="row">Where to find it</th><td><a href="/">vernot.dev</a></td><td><a href="${C}/">cipherandrow.com</a></td></tr>
</tbody></table></div>
<p>We are Cipher &amp; Row. We wrote VERNOT and look after it, and we run VERNOT Cloud.</p>

<h2>One message, with and without VERNOT Cloud</h2>
<p>Say your agent agrees to buy 40 pallets from a supplier for $48,200.</p>
<p><strong>With VERNOT</strong>, your agent signs that message. The supplier checks it on their own machine and knows two things: your agent's key signed it, and nobody changed the amount on the way. That works without us.</p>
<p>Three months later you disagree about <em>when</em> the order was made. The message has a time in it, but your agent wrote that time. The supplier has no reason to believe it.</p>
<p><strong>With VERNOT Cloud</strong>, we saw the signature when you stamped it. You hold a receipt with our time on it, from a log neither of you can edit. You hand the supplier the message and the receipt, and they check both without asking you or us.</p>

<h2>When VERNOT alone is enough</h2>
<ul>
<li>You are building or testing.</li>
<li>Both agents belong to you, and only your team will read the record.</li>
<li>The receiver only needs to know, right now, who sent a message and that it did not change.</li>
<li>You want an outside date on a few files. The free <a href="/file-timestamps.html">file timestamps</a> do that with public timestamp services and no account.</li>
</ul>

<h2>When to add VERNOT Cloud</h2>
<ul>
<li>An agent can spend, delete or send, and you want limits and a way to stop it.</li>
<li>Money, goods or a promise moves between two companies.</li>
<li>An auditor, a customer or a court may ask later what your agent said, and when.</li>
<li>Partners need a place to look up your agents' keys and see when one has been revoked.</li>
<li>Your team wants one screen for keys, receipts, usage and alerts.</li>
</ul>
<p>The first step costs nothing: the free plan needs no card. <a href="${C}/pricing.html">See what each plan includes</a>.</p>

<h2>Where the gateway fits</h2>
<p>There is a third piece, and it can blur the line. The <a href="/gateway.html">VERNOT gateway</a> runs in your own network and signs traffic for tools you can't change. It is free and open source, like the SDKs.</p>
<p><a href="${C}/agent-controls/index.html">Agent controls</a> are the rules that can stop or hold a call, such as a payment over your limit. They also run in your own gateway, but they are not open source and they come with a VERNOT Cloud plan. The free plan covers 3 agents a month.</p>

<h2>What you keep if you leave VERNOT Cloud</h2>
<div class="scroll fit"><table><thead><tr><th scope="col">Still works</th><th scope="col">Stops</th></tr></thead><tbody>
<tr><td>Signing and checking messages</td><td>New receipts</td></tr>
<tr><td>Checking every receipt you saved, offline</td><td>Your dashboard and alerts</td></tr>
<tr><td>Your agents' keys, which were always on your side</td><td>Adding keys to our registry</td></tr>
</tbody></table></div>
<p>Before you close an account, save four things: your signed messages, their receipts, our public keys and your agents' key records. We never had the messages unless you chose to send them, so your copy may be the only one. <a href="${C}/learn/leave-vernot-cloud-receipts-still-verify.html">The full list is here</a>.</p>

<h2>What neither one does</h2>
<p>A signature shows which key signed a message. A receipt shows when we first saw it. Neither shows that what the message says is true.</p>
<p>You also trust our clock and our keys for the time on a receipt. We have the log dated by outside timestamp services every hour. Seven outside witnesses cosign the log every hour, on a network that is still in staging. VERNOT is not at 1.0, and no outside firm has audited it. VERNOT Cloud is ${OPEN_AS}.</p>

<h2>Where to start</h2>
<p>Sign your first message with the <a href="/quickstart.html">quickstart</a>. No account needed. When someone else needs to trust the record, <a href="${C}/">add VERNOT Cloud</a>; your keys and your code stay as they are, plus one call to stamp.</p>`,
}];

// The link's words. The names stay in Latin letters, as on the rest of both sites.
const LINK = {
  en: "VERNOT vs VERNOT Cloud: what's the difference?",
  de: "VERNOT und VERNOT Cloud: Was ist der Unterschied?",
  fr: "VERNOT et VERNOT Cloud : quelle est la différence ?",
  es: "VERNOT y VERNOT Cloud: ¿cuál es la diferencia?",
  pt: "VERNOT e VERNOT Cloud: qual é a diferença?",
  it: "VERNOT e VERNOT Cloud: qual è la differenza?",
  nl: "VERNOT en VERNOT Cloud: wat is het verschil?",
  sv: "VERNOT och VERNOT Cloud: vad är skillnaden?",
  pl: "VERNOT i VERNOT Cloud: jaka jest różnica?",
  cs: "VERNOT a VERNOT Cloud: jaký je rozdíl?",
  ro: "VERNOT și VERNOT Cloud: care este diferența?",
  ru: "VERNOT и VERNOT Cloud: в чём разница?",
  uk: "VERNOT і VERNOT Cloud: у чому різниця?",
  tr: "VERNOT ve VERNOT Cloud: farkı nedir?",
  id: "VERNOT dan VERNOT Cloud: apa bedanya?",
  ms: "VERNOT dan VERNOT Cloud: apa bezanya?",
  vi: "VERNOT và VERNOT Cloud: khác nhau thế nào?",
  th: "VERNOT กับ VERNOT Cloud ต่างกันอย่างไร",
  ja: "VERNOTとVERNOT Cloudの違い",
  ko: "VERNOT와 VERNOT Cloud의 차이점",
  "zh-Hans": "VERNOT 与 VERNOT Cloud 有什么区别？",
  "zh-Hant": "VERNOT 與 VERNOT Cloud 有什麼差別？",
  ar: "VERNOT وVERNOT Cloud: ما الفرق؟",
  he: "VERNOT ו-VERNOT Cloud: מה ההבדל?",
  hi: "VERNOT और VERNOT Cloud: क्या अंतर है?",
};
export const VS_CLOUD_LINK = LINK;
const anchor = (lang, base) => `<a href="${base}/blog/${VS_CLOUD_SLUG}.html">${LINK[lang || "en"]}</a>`;

// Added after the translation fingerprints are taken, so the 24 translations of both pages stay valid.
export function withHomeLink(body, lang) {
  const sec = body.indexOf('<section class="bk-grow" id="open">');
  const at = body.indexOf("<details", sec);
  if (sec < 0 || at < 0 || body.indexOf("</section>", sec) < at) throw new Error("vs-cloud link: the open or Cloud table is not on the home page");
  return `${body.slice(0, at)}<p class="small vs-cloud">${anchor(lang, "")}</p>\n${body.slice(at)}`;
}
export function withFaqLink(body, lang, base = SITE.url) {
  const re = /(<details id="vernot-vs-cloud">[\s\S]*?)<\/p><\/div><\/details>/;
  if (!re.test(body)) throw new Error("vs-cloud link: the question is not on the FAQ page");
  return body.replace(re, (_, s) => `${s} ${anchor(lang, base)}</p></div></details>`);
}
