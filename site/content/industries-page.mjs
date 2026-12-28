// Examples by industry and Use cases, as one page: pick an industry, try to cheat its message, read what the check covers,
// then every industry post in one list. Laid out at build time, after the translation fingerprints are taken, so both
// pages' 24 translations stay valid. The demo's own words are in content/words/<lang>.json. assets/industries.js runs it.
import { readFileSync } from "node:fs";
import { esc } from "./site.mjs";
import { words } from "./live.mjs";

const D = JSON.parse(readFileSync(new URL("./data/industry-examples.json", import.meta.url), "utf8"));
// Who sends it, who it is for, who else might get it, and the one value somebody changes on the way (same length, inside the signed text).
export const CAST = {
  finance: ["ap-agent", "payments-agent", "refunds-agent", "$48,200.00", "$98,200.00"],
  freight: ["shipper-agent", "dispatch-agent", "broker-agent", "$2.41", "$2.14"],
  healthcare: ["prior-auth-agent", "review-queue", "billing-agent", "PA-55120", "PA-55210"],
  defense: ["proposal-agent", "contracting-agent", "vendor-portal", "$1,240.00", "$1,940.00"],
  crypto: ["treasury-agent", "custody-agent", "exchange-agent", "9f3a", "7c1e"],
  robotics: ["fleet-manager", "amr-12", "amr-07", "0.4 m/s", "4.0 m/s"],
};
const W = {
  way: "What happens on the way", sent: "Delivered as sent", edit: "Change one value", other: "Send it to another agent", twice: "Send it twice",
  signed: "What the agent signed", arrived: "What arrived", ok: "Accepted", no: "Refused",
  okWhy: "The signature matches, and the message was meant for this agent.", editWhy: "The signature no longer matches the message.",
  otherWhy: "The message was signed for a different agent.", twiceWhy: "This agent has already had this message.",
  raw: "See the full message", foot: "Real ML-DSA-44 signatures, made and checked in this tab with sample keys. Nothing is sent.",
};
export const INDUSTRY_WORDS = Object.values(W);
const mark = (text, v, attr) => esc(text).replace(esc(v), `<mark ${attr}>${esc(v)}</mark>`);

function stage(lang) {
  const own = lang === "en" ? {} : words(lang), t = k => own?.[W[k]] ?? W[k], [from, to, , was] = CAST.finance, m = D.examples.find(e => e.key === "finance").message;
  const data = Object.fromEntries(Object.entries(CAST).map(([k, c]) => { const x = D.examples.find(e => e.key === k).message; if (!x.content.includes(c[3]) || c[3].length !== c[4].length) throw new Error(`industries: ${k} has no value to change`); return [k, { cast: c, type: x.type, content: x.content, metadata: x.metadata, confidence: x.confidence }]; }));
  const say = Object.fromEntries(["ok", "no", "okWhy", "editWhy", "otherWhy", "twiceWhy"].map(k => [k, t(k)]));
  const act = (id, k, on) => `<button type="button" data-act="${id}" aria-pressed="${!!on}">${esc(t(k))}</button>`;
  return `<section class="ind-stage" data-state="ok">
<div class="is-run">
<div class="is-card"><p class="is-k">${esc(t("signed"))}</p><p class="is-who" lang="en" dir="ltr"><b data-from>${from}</b><span data-type>${m.type}</span></p><p class="is-text" lang="en" dir="ltr" data-signed>${mark(m.content, was, "")}</p><p class="is-sig" lang="en" dir="ltr"><i></i>ML-DSA-44 <code data-sig></code></p></div>
<div class="is-wire" aria-hidden="true"><i></i></div>
<div class="is-card is-got"><p class="is-k">${esc(t("arrived"))}</p><p class="is-who" lang="en" dir="ltr"><b data-to>${to}</b><span data-count></span></p><p class="is-text" lang="en" dir="ltr" data-got>${mark(m.content, was, "")}</p><p class="is-out" role="status"><b data-verdict>${esc(t("ok"))}</b><span data-why>${esc(t("okWhy"))}</span><code data-code lang="en" dir="ltr"></code></p></div>
</div>
<div class="is-acts" role="group" aria-label="${esc(t("way"))}"><p class="is-k">${esc(t("way"))}</p><div>${act("sent", "sent", true)}${act("edit", "edit")}${act("other", "other")}${act("twice", "twice")}</div></div>
<p class="is-foot">${esc(t("foot"))}</p>
<script type="application/json" data-cases>${JSON.stringify({ data, say }).replace(/</g, "\\u003c")}</script>
</section>`;
}

/** page: Examples by industry. uc: Use cases, both in the same language. */
export function withUseCases(page, uc, lang) {
  const own = lang === "en" ? {} : words(lang), raw = own?.[W.raw] ?? W.raw;
  let b = page.body, hand = b.match(/<section class="ind-handoffs"[\s\S]*?<\/section>/)[0]; b = b.replace(hand + "\n", "");
  // Each industry: what the receiver can rely on first, the raw message folded under it.
  b = b.replace(/<div class="ind-grid">\s*(<figure class="ind-msg">[\s\S]*?<\/figure>)\s*<div>([\s\S]*?)<\/div>\s*<\/div>(?=<\/section>)/g, (_, fig, rest) => `<div class="ind-read">${rest}</div><details class="ind-raw"><summary>${esc(raw)}</summary>${fig}</details>`);
  if ((b.match(/class="ind-raw"/g) || []).length !== Object.keys(CAST).length) throw new Error("industries: the page's sections have changed shape");
  b = b.replace(/<nav class="ind-jump"[\s\S]*?<\/nav>/, m => `<div class="ind-pick">${m}${stage(lang)}</div>`);
  // The use cases: one ruled list, a row per industry.
  const h1 = uc.body.match(/<h1>([\s\S]*?)<\/h1>/)[1], lede = uc.body.match(/<p class="lede">([\s\S]*?)<\/p>/)[1], rows = [...uc.body.matchAll(/<h2>([\s\S]*?)<\/h2>(<ul>[\s\S]*?<\/ul>)/g)], more = uc.body.match(/<h2 class="small">([\s\S]*?)<\/h2>\s*<p class="small">([\s\S]*?)<\/p>/);
  const links = more[2].split(" · ").map(a => `<li>${a}</li>`).join("");
  const list = `<section class="ind-uses" id="use-cases"><h2>${h1}</h2><p>${lede}</p>\n${rows.map(([, h, ul]) => `<div class="iu-row"><h3>${h}</h3>${ul}</div>`).join("\n")}\n<div class="iu-row iu-more"><h3>${more[1]}</h3><ul>${links}</ul></div></section>`;
  const end = b.lastIndexOf('<p class="small">');
  // The closing paragraph's last sentence points at the use cases, which are now right above it. Thai has no full stop to cut at.
  const last = b.slice(end).replace(/(?:\s*ดูเพิ่มเติมที่ |(?<=[.。।])(?!\d)[^.。।]*)<a href="[^"]*use-cases\.html">[^<]*<\/a>[^<]*<\/p>/, "</p>");
  if (last.includes("use-cases")) throw new Error(`industries: the closing link to the use cases was not found (${lang})`); page.body = b.slice(0, end) + hand + "\n" + list + "\n" + last;
  page.scripts = [...(page.scripts || []), "/assets/checker.js", "/assets/industries.js"]; page.styles = [...(page.styles || []), "/assets/industries.css"];
}
/** Old links to the use cases, in any language, land on their part of the page. */
export const useCaseLinks = s => s.replace(/\/use-cases\.(html|md)(#[\w-]*)?/g, (_, x) => `/industries.${x}${x === "html" ? "#use-cases" : ""}`);
