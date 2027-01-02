// Builds the VERNOT site into dist/ (full pages) and dist-artifact/ (the same, with
// index.html as a fragment for a single-file preview).
// Preview is the default: every page is noindex and robots.txt blocks all crawlers.
// LAUNCH=1 SITE_URL=https://... node build.mjs makes the crawlable launch build.
import { CHAT_SETUP_LINE } from "./content/chat-setup.mjs";
import { assertNoPaidCode } from "./no-paid-code.mjs";
import { versionScripts } from "./late-scripts.mjs";
import { steadyFonts, earlyFonts } from "./steady-fonts.mjs";
import { PAGE_DATE, SITE_DATE, knownDates, writeDates } from "./page-dates.mjs";
import { withLive } from "./content/live.mjs";
import { withClear } from "./content/clear.mjs";
import { release040 } from "./content/release-040.mjs";
import { release050 } from "./content/release-050.mjs";
import { release070 } from "./content/release-070.mjs";
import { checkKitAgentLine } from "./content/check-kit.mjs";
import { RELEASE_ASK } from "./content/ask-first.mjs";
import { phoneFolds } from "./content/fold.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, cpSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE, PRICE, NAV, CTA, esc, TERMS, OPEN_AS } from "./content/site.mjs";
import { PAGES, SIDE, faqBlock } from "./content/pages.mjs";
import { COMMERCE_SCHEMAS, commerceHeaders, readSchema } from "./content/commerce-evidence.mjs";
import { llmsTxt } from "./content/llms.mjs";
import { errorsJson } from "./content/errors.mjs";
import { blogIndexBody } from "./content/blog-index.mjs";
import { cover, coverOf } from "./content/covers.mjs";
import { withUseCases, useCaseLinks } from "./content/industries-page.mjs";
import { POSTS } from "./content/posts.mjs";
import { PAGE_QA, PAGE_TYPE } from "./content/aeo.mjs";
import { partnerNote } from "./content/partner-posts.mjs";
import { securityHeaders } from "./security-headers.mjs";
import { robotsTxt } from "./lib/crawlers.mjs";
import { renderTips, stripTips } from "./lib/tips.mjs";
import { hideScoring, hideScoringText } from "./lib/scoring.mjs";
import { RECEIPTS_ON, PROTOCOL_REDIRECTS } from "./lib/refusal-receipts.mjs";
import { readable } from "./lib/readable.mjs";
import { openapi, apiCatalog, AGENT_RULE } from "./content/openapi.mjs";
import { cloudPrompt } from "./content/agent-setup.mjs";
import { OPEN_ITEMS } from "./content/whats-new.mjs";
import { agentSkills, homeLinks, webManifest } from "./content/agent-discovery.mjs";
import { LANGS } from "./i18n/langs.mjs";
import { UI_EN } from "./i18n/ui.mjs";
import { fingerprint, loadLang, sourceOf } from "./i18n/source.mjs";
import { AGREEMENTS, AGREEMENTS_CLOUD_LLMS, AGREEMENTS_FEATURE, withAgreementPointer } from "./content/agreements.mjs";
import { withHomeLink } from "./content/vs-cloud.mjs";
import { pageKey, pageFingerprint, pageSource, loadPages, applyPage } from "./i18n/pages.mjs";
import { hereText } from "./i18n/hosts.mjs";
// The engine that serves the open endpoints (lookups, third-party verify, anchors).
const INDEXNOW_ID = "aebeea0858996175394bcffa69189821";
const API_URL = (process.env.VERNOT_API_URL || "https://api." + new URL(SITE.url).hostname).replace(/\/$/, "");

const ROOT = dirname(fileURLToPath(import.meta.url));
// The other booking pages, such as /startup-call (content/call.mjs, which the open repo does not have).
if (existsSync(join(ROOT, "content/call.mjs"))) PAGES.push(...(await import("./content/call.mjs")).morePages);
// Production public keys (pins.json, from api/vernot/trust-keys): the registry, the receipt log and the attester
// that signs receipts. The checker, the receipt viewer and the receipt link page pin them in meta tags on the
// launch build only, so previews never claim a live registry or log. Without the log tags they cannot check a stamp.
const PINS = JSON.parse(readFileSync(join(ROOT, "pins.json"), "utf8"));
const REGISTRY_PK = (process.env.VERNOT_REGISTRY_PK || PINS.registry_pk).trim();
const LOG_PK = (process.env.VERNOT_LOG_PK || PINS.log_pk).trim();
const RECEIPT_ORIGIN = (process.env.VERNOT_RECEIPT_ORIGIN || PINS.receipt_origin).trim();
const ATTESTER_PK = (process.env.VERNOT_ATTESTER_PK || PINS.attester_pk).trim();
// Logs 1 to 9, in order. Another log key (staging) has none unless it names its own.
const SHARD_PKS = (process.env.VERNOT_SHARD_PKS ?? (LOG_PK === PINS.log_pk ? PINS.shard_pks.join(" ") : "")).trim();
const LAUNCH = process.env.LAUNCH === "1";
// DASHBOARD=1 with LAUNCH=1 builds dash.vernot.dev: the launch wording plus /account/ and /admin/, kept out of search.
const DASHBOARD = process.env.DASHBOARD === "1";
const INDEX = LAUNCH && !DASHBOARD;
if (LAUNCH && !/^\d{4}-\d{2}-\d{2}$/.test(process.env.LAUNCH_DATE || "")) throw new Error("LAUNCH=1 needs LAUNCH_DATE=YYYY-MM-DD, the day the site goes live");
// STATS=1 turns on cookieless site stats (assets/stats.js -> functions/api/e.js -> PostHog). Off by default.
const STATS = process.env.STATS === "1";
// Cloudflare Pages 308-redirects /x.html to /x, so canonical, hreflang and sitemap URLs use the clean form.
const abs = p => SITE.url + "/" + p.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
const dropTags = (h, to) => { let t = h, p; do { p = t; t = t.replace(/<[^>]*>/g, to); } while (t !== p); return t; };
// Code keeps its exact spacing: only tags go and entities are decoded.
const codeText = h => h.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
const stripTags = h => dropTags(h, " ").replace(/\s+([.,;:!?)])/g, "$1").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

// ---------- code inlining ----------
const code = {};
const inlineCode = html => html.replace(/__CODE:([\w-]+):(all|\d+-\d+)__/g, (_, name, range) => {
  const file = ["mjs", "mts", "py", "go"].map(x => join(ROOT, "content/code", `${name}.${x}`)).find(f => existsSync(f));
  code[name] ??= readFileSync(file, "utf8").split("\n");
  let lines = code[name];
  if (range !== "all") { const [a, b] = range.split("-").map(Number); lines = lines.slice(a - 1, b); }
  return esc(lines.join("\n").replace(/\n+$/, ""));
});

// ---------- schema.org ----------
const OG = SITE.url + "/assets/og.png";
// The VERNOT mark (Block V, rounded). Coloured by .vmark .k / .g in style.css; same shape as assets/vernot-favicon.svg.
const VMARK = '<svg class="vmark" viewBox="0 0 80 80" aria-hidden="true" focusable="false"><rect x="0" y="0" width="14" height="14" rx="3.5" class="k"/><rect x="66" y="0" width="14" height="14" rx="3.5" class="k"/><rect x="0" y="16.5" width="14" height="14" rx="3.5" class="k"/><rect x="66" y="16.5" width="14" height="14" rx="3.5" class="k"/><rect x="16.5" y="33" width="14" height="14" rx="3.5" class="g"/><rect x="49.5" y="33" width="14" height="14" rx="3.5" class="g"/><rect x="16.5" y="49.5" width="14" height="14" rx="3.5" class="g"/><rect x="49.5" y="49.5" width="14" height="14" rx="3.5" class="g"/><rect x="33" y="66" width="14" height="14" rx="3.5" class="g"/></svg>';

// Trademark: VERNOT™ on the first visible mention in a page's body (not in code or tags).
const markTM = (html) => {
  let skip = 0, done = false;
  return html.replace(/(<[^>]+>)|([^<]+)/g, (m, tag, text) => {
    if (tag) { if (/^<(pre|code|script|style|svg)\b/i.test(tag)) skip++; else if (/^<\/(pre|code|script|style|svg)>/i.test(tag)) skip = Math.max(0, skip - 1); return m; }
    if (done || skip || /VERNOT™/.test(text)) { if (/VERNOT™/.test(text)) done = true; return m; }
    return text.replace(/\bVERNOT\b(?!™)/, () => { done = true; return "VERNOT™"; });
  });
};
const tmTitle = (t) => t.replace(/\bVERNOT\b(?!™)/, "VERNOT™");

// One company, one identity on both sites: the @id and url are Cipher & Row's own site (same node as site/cipherandrow).
const ORG_ID = SITE.cloud + "/#org";
// GitHub's mark. The link beside it says "Star" in every language, like the button it leads to.
const GH_MARK = '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';
const ORG = { "@type": "Organization", "@id": ORG_ID, name: "Cipher & Row", url: SITE.cloud + "/", logo: OG, brand: { "@type": "Brand", name: "VERNOT", slogan: SITE.tagline }, sameAs: ["https://github.com/cipherandrowhq/vernot-protocol", "https://www.npmjs.com/org/vernotprotocol", "https://pypi.org/project/vernot/"], knowsAbout: ["Post-quantum cryptography", "ML-DSA-44", "ML-KEM-768", "X-Wing", "AI agent message authentication", "Model Context Protocol", "Agent2Agent protocol", "Post-quantum signatures for AI agents", "AI agent audit trail", "Agent receipts", "Non-repudiation for AI agents", "Tamper-evident logs", "MCP security", "A2A message signing", "Human-in-the-loop approvals"], contactPoint: [{ "@type": "ContactPoint", contactType: "sales", email: SITE.contact }, { "@type": "ContactPoint", contactType: "security", email: SITE.security }] };
const AVAIL = SITE.cloudOpen ? "https://schema.org/InStock" : "https://schema.org/PreOrder";
const AUTHOR = { "@type": "Person", name: SITE.author.name, jobTitle: SITE.author.jobTitle, worksFor: { "@id": ORG_ID } };
const faqLd = items => ({ "@type": "FAQPage", mainEntity: items.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: stripTags(a) } })) });
const crumbsLd = crumbs => ({ "@type": "BreadcrumbList", itemListElement: [["Home", ""], ...crumbs].map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, ...(p !== undefined ? { item: abs(p) } : {}) })) });
// Published SDK version, from the package the release bumps.
const SDK_VERSION = JSON.parse(readFileSync(new URL("../npm/package.json", import.meta.url), "utf8")).version;
const SOFTWARE = {
  "@type": "SoftwareApplication", "@id": SITE.url + "/#software", name: "VERNOT", alternateName: "Verified Notation",
  // The protocol's own pages elsewhere, so a reader can match them to this one.
  sameAs: [...(SITE.repo ? [SITE.repo] : []), "https://www.npmjs.com/package/@vernotprotocol/sdk", "https://pypi.org/project/vernot/", SITE.ietf, "https://glama.ai/mcp/servers/cipherandrowhq/vernot-protocol"],
  applicationCategory: "DeveloperApplication", operatingSystem: "Any", url: SITE.url + "/",
  description: SITE.description, publisher: { "@id": ORG_ID },
  // No offers here: the protocol is free, and VERNOT Cloud prices live only on cipherandrow.com.
  isAccessibleForFree: true,
  keywords: "AI agent audit trail, agent receipts, non-repudiation for AI agents, post-quantum signatures for AI agents, tamper-evident logs, MCP security, A2A message signing, human-in-the-loop approvals",
  license: "https://www.apache.org/licenses/LICENSE-2.0",
  ...(SITE.repo ? { codeRepository: SITE.repo } : {}),
  // The version npm and PyPI serve (SITE.sdkPublished, bumped with each release); 0.4.0 features join the list once it ships.
  ...(SITE.v020 ? { softwareVersion: SITE.sdkPublished, featureList: [...(AGREEMENTS ? [AGREEMENTS_FEATURE] : []), ...RELEASE_ASK.map(([h]) => h), ...release070().map(([h]) => h), ...release050(SITE).map(([h]) => h), ...release040(SITE).map(([h]) => h), ...OPEN_ITEMS.map(([h]) => h)] } : {}),
};
function schemaFor(page) {
  const g = [];
  for (const k of page.schema || []) {
    if (k === "org") g.push(ORG);
    if (k === "site") g.push({ "@type": "WebSite", "@id": SITE.url + "/#site", name: "VERNOT", alternateName: "Verified Notation", url: SITE.url + "/", publisher: { "@id": ORG_ID }, potentialAction: { "@type": "SearchAction", target: { "@type": "EntryPoint", urlTemplate: abs("help.html") + "?q={search_term_string}" }, "query-input": "required name=search_term_string" } });
    if (k === "software") g.push(SOFTWARE);
    if ((k === "faq" || (k === "software" && page.path === "hosted.html")) && page.faq) g.push(faqLd(page.faq.map(f => [f.q, f.a])));
    if (k === "techarticle") g.push({ "@type": "TechArticle", headline: page.title, description: page.description, url: abs(page.path), image: OG, dateModified: PAGE_DATE, author: AUTHOR, publisher: { "@id": ORG_ID } });
    if (k === "webpage") g.push({ "@type": PAGE_TYPE[page.path] || "WebPage", name: page.title, description: page.description, url: abs(page.path), dateModified: PAGE_DATE, publisher: { "@id": ORG_ID } });
  }
  if (PAGE_QA[page.path]) g.push(faqLd(PAGE_QA[page.path]));
  if (page.path === "integration-review.html") g.push({ "@type": "Service", name: "VERNOT integration review", serviceType: "Protocol integration review", provider: { "@id": ORG_ID }, url: abs(page.path), description: page.description });
  if (page.blogIndex) g.push({ "@type": "Blog", "@id": SITE.url + "/blog/#blog", name: "VERNOT blog", url: SITE.url + "/blog/", publisher: { "@id": ORG_ID }, blogPost: POSTS.map(p => ({ "@type": p.howto ? "TechArticle" : "BlogPosting", headline: p.title, url: abs(`blog/${p.slug}.html`), datePublished: p.date })) });
  if (page.crumbs) g.push(crumbsLd(page.crumbs));
  if (page.post) {
    const p = page.post;
    g.push({ "@type": p.howto ? "TechArticle" : "BlogPosting", headline: p.title, description: p.description, url: abs(page.path), image: abs(`assets/covers/${coverOf(p.slug)}.webp`), datePublished: p.date, dateModified: PAGE_DATE, inLanguage: page.lang || "en", author: AUTHOR, publisher: { "@id": ORG_ID }, mainEntityOfPage: abs(page.path), isPartOf: { "@type": "Blog", name: "VERNOT blog", url: SITE.url + "/blog/" } });
    if (p.faq?.length) g.push(faqLd(p.faq));
    const steps = [...p.body.matchAll(/<h2>Step \d+: ([^<]+)<\/h2>/g)].map(m => m[1]);
    if (p.howto && steps.length) g.push({ "@type": "HowTo", name: p.title, description: p.description, url: abs(page.path), step: steps.map((name, i) => ({ "@type": "HowToStep", position: i + 1, name, text: name })) });
  }
  return JSON.stringify({ "@context": "https://schema.org", "@graph": g }).replace(/</g, "\\u003c");
}

// Pages from content/aeo.mjs get a "Questions" section, placed before the "Next" link when there is one.
const withQa = (page, body) => {
  const qa = PAGE_QA[page.path];
  if (!qa) return body;
  const block = `<h2 id="questions">Questions</h2>${qa.map(([q, a]) => `<section class="qa"><h3>${q}</h3><div class="a"><p>${esc(a)}</p></div></section>`).join("")}`;
  const i = body.lastIndexOf('<p class="next">');
  return i < 0 ? body + "\n" + block : body.slice(0, i) + block + "\n" + body.slice(i);
};

// ---------- links to VERNOT Cloud ----------
// The paid pages moved to the Cipher & Row site; old links in posts and docs point there.
const CLOUD_PAGES = [[/\/hosted\.html#pricing/g, "/pricing.html"], [/\/hosted\.html/g, "/vernot-cloud.html"], [/\/integration-review\.html/g, "/integration-review.html"], [/\/early-access\.html/g, "/early-access.html"], [/\/cipher-and-row\.html/g, "/company.html"]];
const toCloud = s => CLOUD_PAGES.reduce((t, [re, to]) => t.replace(new RegExp(`(href=")${re.source}`, "g"), `$1${SITE.cloud}${to}`), s);

// ---------- docs page tools: heading ids, "On this page", copy page ----------
const slug = t => stripTags(t).toLowerCase().replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "section";
// Gives every h2 an id (keeping existing ones) and returns the list for the "On this page" menu.
function withHeadingIds(body) {
  const seen = new Set(), toc = [];
  const out = body.replace(/<h2([^>]*)>([\s\S]*?)<\/h2>/g, (m, attrs, inner) => {
    let id = /\sid="([^"]+)"/.exec(attrs)?.[1];
    if (!id) { id = slug(inner); while (seen.has(id) || body.includes(` id="${id}"`)) id += "-2"; attrs += ` id="${id}"`; }
    seen.add(id); toc.push([id, stripTags(inner.replace(/<span class="tag[^"]*">[\s\S]*?<\/span>/g, "")).trim(), /\bnonum\b/.test(attrs)]);
    return `<h2${attrs}>${inner}</h2>`;
  });
  return { out, toc };
}
const mdPath = p => p.replace(/\.html$/, ".md");
const pageTools = page => `<div class="page-tools"><div class="pt-split"><button type="button" class="pt-copy"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg><span>Copy page</span></button><button type="button" class="pt-more" aria-haspopup="menu" aria-expanded="false" aria-label="More ways to use this page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="pt-menu" role="menu" hidden><a role="menuitem" href="/${mdPath(page.path)}"><b>View as Markdown</b><small>Plain text of this page</small></a><a role="menuitem" data-ask="claude" href="https://claude.ai/new" target="_blank" rel="noopener"><b>Open in Claude</b><small>Ask questions about this page</small></a><a role="menuitem" data-ask="chatgpt" href="https://chatgpt.com/" target="_blank" rel="noopener"><b>Open in ChatGPT</b><small>Ask questions about this page</small></a></div></div><span class="pt-status" role="status" aria-live="polite"></span></div>`;
// Paper numbering: sections are numbered 1, 2, 3 in the headings and in the contents list, unless the
// page numbers its own headings already (the quickstart's "1. Install", how-to-use's "Step 1"), so no
// heading reads "2 1. Install". UNNUMBERED pages opt out: the spec (other pages cite the Internet-Draft's
// own section numbers), help (its topic headings hide while you search) and agent setup (one heading per
// tab, only one shown at a time).
const UNNUMBERED = /(^|\/)(spec|help|agent-setup)\.html$/;
const SELF_NUMBERED = /^\s*(\d|\S+\s+\d+\s*[.:：)、]|Step\s)/;
const numbered = toc => toc.filter(t => !t[2]).length >= 2 && !toc.some(t => SELF_NUMBERED.test(t[1]));
// A translation follows its English page: if the English headings number themselves ("Step 1"), the
// translation is unnumbered too, whatever "Step" became in that language.
const enHeads = page => {
  const en = !page.lang ? null : page.post ? POSTS.find(q => q.slug === page.post.slug)?.body : PAGES.find(q => q.path === page.path.slice(page.lang.length + 1))?.body;
  return en ? [...en.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map(m => stripTags(m[1])) : [];
};
const tocItems = toc => { const num = numbered(toc); let n = 0; return toc.map(([id, t, nonum]) => `<li><a href="#${id}"><span>${num && !nonum ? ++n : ""}</span>${esc(t)}</a></li>`).join(""); };
const tocBlock = (toc, T = UI_EN) => toc.length < 2 ? "" : `<aside class="toc-side" aria-label="${T.onThisPage}"><p>${T.onThisPage}</p><ul${numbered(toc) ? ' class="num"' : ""}>${tocItems(toc)}</ul></aside>`;
// Posts read like the home page: the numbered contents list sits on the left of the article.
const postToc = (toc, T = UI_EN) => toc.length < 2 ? "" : `<nav class="pp-toc" aria-label="${T.onThisPage}"><details open><summary>${T.onThisPage}</summary><ol>${tocItems(toc)}</ol></details></nav>`;

// ---------- paper layout (home) ----------
// The home page reads like a short paper: a sticky numbered contents list on the left, one reading
// column, and a light footer band where the Block V builds itself in 3D (assets/paper.js).
// Everything here is derived from the page body at build time, so English and every translated home
// get the same layout from their own words, and no translation goes stale because of the layout.
const PAPER_IDS = ["why", "handoffs", "how", "industries", "build", "see-it", "formats", "fit", "open"];
const plain = h => dropTags(h, "").replace(/\s+/g, " ").trim();
function paperize(body, T) {
  const used = new Set([...body.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const toc = [];
  let n = 0, k = 0;
  const demoLabel = plain((body.match(/<a[^>]*href="#demo"[^>]*>([\s\S]*?)<\/a>/) || [])[1] || "");
  body = body.replace(/<section\b([^>]*)>([\s\S]*?)(?=<section\b|$)/g, (all, attrs, rest) => {
    if (/hm-hero/.test(attrs)) return all;
    let id = (attrs.match(/\sid="([^"]+)"/) || [])[1];
    const h2 = rest.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/);
    if (!id) {
      while (k < PAPER_IDS.length && used.has(PAPER_IDS[k])) k++;
      id = k < PAPER_IDS.length ? PAPER_IDS[k++] : `part-${toc.length + 1}`;
      used.add(id);
      attrs += ` id="${id}"`;
    }
    if (h2) toc.push([id, plain(h2[1]).replace(/[.。．]$/, ""), ++n]);
    else if (id === "demo" && demoLabel) toc.push([id, demoLabel, 0]);
    return `<section${attrs}>${rest}`;
  });
  const items = toc.map(([id, t, num]) => `<li><a href="#${id}"><span>${num || ""}</span>${t}</a></li>`).join("");
  return `<div class="pp"><nav class="pp-toc" aria-label="${T.onThisPage}"><details open><summary>${T.onThisPage}</summary><ol>${items}</ol></details></nav><main id="main" class="pp-main">${body}</main></div>`;
}
// The footer band: the home page's headline, tagline and two of its links, beside the 3D V. Every page
// ends on it; pages other than home borrow it from the home page in their own language (homeIn), and
// fall back to the translated Quickstart and Specification labels when that home is not published.
function paperFoot(body, T = UI_EN) {
  const pick = re => (body.match(re) || [])[0] || "";
  const h1 = plain(pick(/<h1\b[^>]*>[\s\S]*?<\/h1>/));
  const tag = plain(pick(/<p class="hm-tag">[\s\S]*?<\/p>/));
  const start = pick(/<a\b[^>]*href="\/quickstart\.html"[^>]*>[\s\S]*?<\/a>/).replace(/class="[^"]*"/, 'class="btn"') || `<a class="btn" href="/quickstart.html">${T.quickstart}</a>`;
  const spec = pick(/<a\b[^>]*class="btn ghost"[^>]*href="\/spec\.html"[^>]*>[\s\S]*?<\/a>/).replace(/class="[^"]*"/, 'class="btn ghost"') || `<a class="btn ghost" href="/spec.html">${T.spec}</a>`;
  return `<section class="vfoot" aria-label="VERNOT"><canvas class="vf-stage" aria-hidden="true"></canvas><div class="vf-still" aria-hidden="true">${VMARK}</div><div class="vf-shade" aria-hidden="true"></div>
<div class="vf-in"><p class="vf-kick">VERNOT · Spec v0.1 · SDK v${SITE.sdkPublished}</p>${h1 ? `<p class="vf-big">${h1}</p>` : ""}${tag ? `<p class="vf-sub">${tag}</p>` : ""}<div class="actions">${start}${spec}</div></div></section>\n`;
}

// The home body a page's footer band borrows: the English home, or the home in the page's language.
// A receipt link shows one loading line, and nothing else, until its receipt is ready (style.css, .opening; link-ui.js and
// report-ui.js take it off). If one of the page's scripts
// does not load, or none has started after 45 seconds, the page comes up and says so.
// The same for an agreement link: job-ui.js draws it, and until then the page for saved files stays out of sight.
const JOB_OPENING = `\n<script>(()=>{const c=document.documentElement.classList,h=location.hash;if(h.length>1&&!/^#(main|sample(=\\w+)?)$/.test(h)&&!/\\.v[\\w-]+(%20|[^\\w-])*$/.test(h)){c.add("arv-on","arv-wait");addEventListener("error",e=>{if(/\\/job-ui\\.js/.test(e.target.src||""))c.remove("arv-on","arv-wait")},true)}})()</script>`;
// A link's page also starts its connection to the API early. A page opened without a link contacts nothing.
const OPENING = `\n<script>(()=>{const c=document.documentElement.classList,h=location.hash,lost=()=>{c.remove("opening");const p=document.querySelector("#rl-status,#rp>p");if(p){p.textContent=document.querySelector('#rl-t [data-k="netErr"]')?.textContent.replace("{code}","page")||"This page did not load fully. Refresh to try again.";p.setAttribute("role","alert")}};if(h.length>1&&h!=="#main"||/\\/r\\/$/.test(location.pathname)){c.add("opening","linked",/^#receipt=/.test(h)?"linked":"one-sheet");const l=document.createElement("link");l.rel="preconnect";l.href="${API_URL}";l.crossOrigin="";document.head.append(l)}window.linkHash=h;window.notStarted=setTimeout(lost,45000);addEventListener("error",e=>{if(/\\/(receipt-link|link-ui|report|report-ui)\\.js/.test(e.target.src||e.filename))lost()},true)})()</script>`;
const homeIn = lang => { const p = !lang || lang === "en" ? PAGES.find(q => q.path === "index.html") : trSitePages.find(q => q.path === `${lang}/index.html`); return p ? hideScoring(p.body) : ""; };

// ---------- layout ----------
const PAPER_CSS = "/assets/paper.css", PAPER_JS = "/assets/paper.js", BLOCKS_CSS = "/assets/blocks.css";
const NAV_KEY = { "/quickstart.html": "quickstart", "/how-it-works.html": "howItWorks", "/spec.html": "spec", "/verify.html": "checker", "/blog/index.html": "blog", "/extensions.html": "extensions", "/help.html": "help" };
function layout(page, { fragment }) {
  const T = { ...UI_EN, ...(page.ui || {}) };
  const lang = page.lang || "en", L = LANGS.find(l => l.code === lang);
  const depth = page.path.split("/").length - 1;
  const rel = depth ? "../".repeat(depth) : "";
  const nav = NAV.map(([href, label]) => { const h = lang !== "en" && href === "/blog/index.html" ? `/${lang}${href}` : href; return `<a href="${h}"${"/" + page.path === h ? ' aria-current="page"' : ""}>${page.lang ? T[NAV_KEY[href]] || label : label}</a>`; }).join("");
  const crumbs = page.crumbs ? `<nav class="crumbs" aria-label="Breadcrumb"><a href="/index.html">${T.home}</a>${page.crumbs.map(([name, p]) => ` / ${p !== undefined ? `<a href="/${p}">${name}</a>` : `<span aria-current="page">${name}</span>`}`).join("")}</nav>` : "";
  const side = SIDE.map(([g, items]) => `<h4>${g.replace("&", "&amp;")}</h4><ul>${items.map(([href, label]) => `<li><a href="${href}"${"/" + page.path === href ? ' aria-current="page"' : ""}>${label}</a></li>`).join("")}</ul>`).join("");
  let body = withQa(page, page.body).replace("__FAQ__", page.faq ? faqBlock(page.faq) : "").replace("__CRUMBS__", crumbs);
  body = phoneFolds(renderTips(markTM(inlineCode(hideScoring(body))), { lang, site: "proto", other: SITE.cloud }));
  let toc = [];
  if (page.post) body = body.replace('<div class="tldr"><h2>', '<div class="tldr"><h2 class="nonum">');
  if (page.side || page.post) {
    ({ out: body, toc } = withHeadingIds(body));
    if (UNNUMBERED.test(page.path) || enHeads(page).some(t => SELF_NUMBERED.test(t))) toc = toc.map(([id, t]) => [id, t, true]);
    // The section numbers are written into the headings here, the same numbers as the contents list.
    if (numbered(toc)) { const no = new Map(); let n = 0; for (const [id, , nonum] of toc) if (!nonum) no.set(id, ++n);
      body = body.replace(/<h2([^>]*\sid="([^"]+)"[^>]*)>/g, (m, a, id) => no.has(id) ? `${m}<span class="pp-n" aria-hidden="true">${no.get(id)}</span>` : m); }
    // Below 1240px the side "On this page" is hidden; docs pages get the same list as a disclosure under the title
    // (never inside a tab panel or a closed details, where the first heading may sit).
    const tm = page.side && toc.length >= 2 ? `<details class="toc-m"><summary>${T.onThisPage}</summary><ol${numbered(toc) ? ' class="num"' : ""}>${tocItems(toc)}</ol></details>\n` : "";
    if (tm) { const h1 = body.match(/<\/h1>/), i = h1 ? h1.index + h1[0].length : body.search(/<h2[\s>]/); if (i >= 0) body = body.slice(0, i) + "\n" + tm + body.slice(i); }
    if (!page.hero) body = body.replace(/(<h1[^>]*>[\s\S]*?<\/h1>)/, `$1\n${pageTools(page)}`);
  }
  // A wide hero above the docs grid carries the page's h1, so the page tools go under it.
  const hero = page.hero ? renderTips(markTM(page.hero), { lang, site: "proto", other: SITE.cloud }).replace(/(<h1[^>]*>[\s\S]*?<\/h1>)/, `$1\n${pageTools(page)}`) : "";
  const head = `<title>${tmTitle(esc(page.seoTitle || page.title))}</title>
<meta name="description" content="${esc(page.description)}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="claude:viewport-fit-sides" content="cover">
${INDEX && !page.noindex ? '<meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large">\n' : '<meta name="robots" content="noindex,nofollow">\n'}<link rel="canonical" href="${abs(page.path)}">
<link rel="alternate" type="text/markdown" href="/${mdPath(page.path)}">
<meta property="og:type" content="${page.post ? "article" : "website"}">
<meta property="og:locale" content="${L ? L.og : "en_US"}">${(page.alts || []).map(([hl, p]) => `\n<link rel="alternate" hreflang="${hl}" href="${abs(p)}">`).join("")}
<meta property="og:site_name" content="VERNOT">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${abs(page.path)}">
<meta property="og:image" content="${page.og ? SITE.url + page.og.image : OG}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/png">
<meta property="og:image:alt" content="${page.og ? esc(page.og.alt) : "VERNOT: prove what your AI agents said and did. A signed agent message shown byte by byte."}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(page.title)}">
<meta name="twitter:description" content="${esc(page.description)}">
<meta name="twitter:image" content="${page.og ? SITE.url + page.og.image : OG}">
<meta name="twitter:image:alt" content="${page.og ? esc(page.og.alt) : "VERNOT: prove what your AI agents said and did. A signed agent message shown byte by byte."}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/assets/vernot-favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/icon-96.png" sizes="96x96" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="alternate" type="application/rss+xml" title="VERNOT blog" href="/blog/feed.xml">
${earlyFonts(page.bare ? "hanken-grotesk" : "geist", [400, 600, 700], page.lang)}<link rel="stylesheet" href="/assets/fonts/fonts.css">
<script>document.documentElement.classList.add("js")</script>${/(^|\/)(r|report)\/index\.html$/.test(page.path) ? OPENING : page.path === "job/index.html" ? JOB_OPENING : ""}
<link rel="stylesheet" href="/assets/style.css">
<link rel="stylesheet" href="/assets/motion.css">${[...(page.styles || []).filter(h => h !== PAPER_CSS && h !== BLOCKS_CSS), PAPER_CSS, BLOCKS_CSS].map(h => `\n<link rel="stylesheet" href="${h}">`).join("")}
<link rel="stylesheet" href="/assets/touch.css">
<script type="application/ld+json">${schemaFor(page)}</script>${LAUNCH && (page.scripts || []).some(h => /\/(checker|viewer|link|report|job)-ui\.js$/.test(h)) ? `\n<meta name="vernot-registry" content="${API_URL}/api/vernot">\n<meta name="vernot-registry-pk" content="${REGISTRY_PK}">\n<meta name="vernot-log-pk" content="${LOG_PK}">\n<meta name="vernot-receipt-origin" content="${RECEIPT_ORIGIN}">\n<meta name="vernot-attester-pk" content="${ATTESTER_PK}">\n<meta name="vernot-shard-pks" content="${SHARD_PKS}">` : ""}${(page.scripts || []).some(h => ["/assets/link-ui.js", "/assets/report-ui.js", "/assets/job-ui.js", "/assets/page-copy.js"].includes(h)) ? `\n<meta name="vernot-api" content="${API_URL}">\n<meta name="referrer" content="no-referrer">` : ""}${page.path === "r/index.html" ? `\n<meta name="vernot-link-langs" content="${Object.keys(TR).filter(c => TR[c].pages["r/index.html"]).join(" ")}">` : ""}${STATS ? '\n<meta name="vernot-stats" content="/api/e">\n<script src="/assets/stats.js" defer></script>' : ""}`;
  const markup = `${LAUNCH ? "" : `<div class="preview-flag" role="region" aria-label="Preview notice">${T.preview}</div>\n`}<a class="skip" href="#main">${T.skip}</a>
${/* `bare`: a page people are sent to for one thing, so no menu, search or link columns. */page.bare ? `<header class="bare-head"><div class="wrap"><a class="brand" href="/index.html" aria-label="VERNOT, home">${VMARK}<b>VERNOT<sup class="tm">™</sup></b></a><a href="${SITE.cloud}/company.html">by Cipher &amp; Row</a></div></header>` : `<header class="site-head"><div class="wrap">
<a class="brand" href="/index.html" aria-label="VERNOT, home">${VMARK}<b>VERNOT<sup class="tm">™</sup></b></a>
<button type="button" class="search-btn" aria-haspopup="dialog" aria-label="${T.searchDocs}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span>${T.search}</span><kbd>⌘K</kbd></button>
<button type="button" class="menu-btn" aria-expanded="false" aria-controls="site-nav"><svg class="bars" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg><svg class="x" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>${T.menu}</button>
<nav class="nav" id="site-nav" aria-label="Main">${nav}${SITE.portalLinks ? `<a class="signin" href="${SITE.portal}/">${T.signIn}</a>` : ""}<span class="tag">v${SITE.sdkPublished}</span>${SITE.repo ? `<a class="gh-star" href="${SITE.repo}" aria-label="Star VERNOT on GitHub">${GH_MARK}<span>Star</span></a>` : ""}<a class="btn" href="/quickstart.html">${page.lang ? T.quickstart || "Quickstart" : "Quickstart"}</a></nav>
</div></header>`}
${page.side ? `${hero ? `<section class="hero-wide"><div class="wrap">${hero}</div></section>\n` : ""}<div class="docs wrap"><nav class="side" aria-label="Docs">${/* Closed before the page is first drawn on phones (same width as site.js); open without scripts. */""}<details open><summary>Docs pages</summary><script>{const d=document.currentScript.parentNode;d.open=!matchMedia("(max-width:900px)").matches}</script>${side}</details></nav><main id="main" class="doc${numbered(toc) ? " pp-num" : ""}">${body}</main>${tocBlock(toc, T)}</div>` : page.blocks ? `<main id="main" class="bk-main">${body}</main>` : page.paper ? paperize(body, T) : page.post ? `<div class="pp pp-post">${postToc(toc, T) || '<div class="pp-toc" aria-hidden="true"></div>'}<main id="main" class="pp-art${numbered(toc) ? " pp-num" : ""}">${body}</main></div>` : `<main id="main" class="pp-plain">${body}</main>`}
${page.quietEnd ? "" : paperFoot(page.paper || page.blocks ? body : homeIn(page.lang), T)}${page.bare ? `<footer class="bare-foot"><div class="wrap"><span>© 2026 Cipher &amp; Row</span><a href="${SITE.cloud}/legal.html">${T.legal}</a></div></footer>` : `<footer class="foot foot-a"><div class="wrap">
<div class="fa-top">
<div class="foot-brand"><a class="brand" href="/index.html">${VMARK}<b>VERNOT<sup class="tm">™</sup></b></a>
<p>${esc(T.footAbout)}</p>
<a class="foot-cr" href="${SITE.cloud}/company.html"><span>${T.footStewarded}</span><img class="cr-logo" src="/assets/cr-logo.svg" alt="Cipher &amp; Row" width="96" height="38"><sup class="tm">®</sup></a></div>
<div><h4>${T.protocol}</h4><ul><li><a href="/quickstart.html">${T.quickstart}</a></li><li><a href="/how-it-works.html">${T.howItWorks}</a></li><li><a href="/spec.html">${T.spec}</a></li><li><a href="/test-vectors.html">${T.testVectors}</a></li><li><a href="/sdks.html">${T.sdks}</a></li>${SITE.repo ? `<li><a href="${SITE.repo}">GitHub</a></li>` : ""}</ul></div>
<div><h4>${T.learn}</h4><ul><li><a href="/compliance/index.html">${T.compliance}</a></li><li><a href="/industries.html">${T.industries}</a></li><li><a href="${page.lang ? `/${lang}` : ""}/blog/index.html">${T.blog}</a></li><li><a href="/faq.html">${T.faq}</a></li><li><a href="/help.html">${T.help}</a></li></ul></div>
<div><h4>${T.ecosystem}</h4><ul><li><a href="/extensions.html">${T.extensions}</a></li><li><a href="/playground.html">${T.playground}</a></li><li><a href="/verify.html">${T.checker}</a></li><li><a href="/community.html">${T.community}</a></li><li><a href="${SITE.cloud}/">${esc(T.cloud)}</a></li></ul></div>
<div><h4>${T.contact}</h4><ul><li><a href="mailto:${SITE.contact}">${T.email}</a></li><li><a href="mailto:${SITE.security}">${T.vuln}</a></li>${SITE.status ? `<li><a href="${SITE.status}/">${T.status}</a></li>` : ""}<li><a href="${SITE.cloud}/legal.html">${T.legal}</a></li></ul></div>
</div>
<div class="fa-bot">
<span>© 2026 Cipher &amp; Row</span>
${page.quietEnd ? `<a href="${SITE.cloud}/legal.html">${T.legal}</a><a href="mailto:${SITE.security}">${T.vuln}</a>` : `<details class="foot-legal"><summary>${T.legal}</summary>
<p>${esc(T.footRights)}${SITE.patentPending ? ` <a href="/spec.html#ipr">${esc(T.footPatent)}</a>` : ""}</p>
<p><a href="/how-to-use.html">${T.howToUse}</a> · <a href="/format-comparison.html">${T.formats}</a> · <a href="/high-volume.html">${T.highVolume}</a> · <a href="/robots.html">${T.robots}</a> · <a href="/security.html">${T.security}</a> · <a href="/signed-webhooks.html">${T.webhooks}</a> · <a href="/press.html">${T.press}</a> · <a href="/llms.txt">llms.txt</a></p>
</details>`}
<span class="fa-sp"></span>
${page.alts && !page.post ? langPick(page.alts, page.lang) : ""}
</div>
</div></footer>`}
<script src="/assets/site.js" defer></script>
<script src="/assets/motion.js" defer></script>
<script src="/assets/touch.js" defer></script>${[...(page.scripts || []).filter(h => h !== PAPER_JS), PAPER_JS].map(h => `\n<script src="${h}" defer></script>`).join("")}`;
  const out = fragment ? `<meta charset="utf-8">\n${head}\n${markup}` : `<!doctype html>\n<html lang="${lang}"${L?.dir ? ` dir="${L.dir}"` : ""}>\n<head>\n<meta charset="utf-8">\n${head}\n</head>\n<body>\n${markup}\n</body>\n</html>\n`;
  // Root-relative links become relative so the site works from any folder or host.
  return toCloud(page.lang ? localLinks(out, lang) : out).replace(/(href|src)="\/(?!\/)/g, `$1="${rel}`).replace(/hello@cipherandrow\.com/g, SITE.contact);
}

// ---------- blog pages ----------
const fmtDate = (d, lang = "en") => new Date(d + "T12:00:00Z").toLocaleDateString(lang === "en" ? "en-GB" : lang, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
// A post with a draft note must not reach a launch build; previews show the note at the top.
const drafts = POSTS.filter(p => p.draft);
if (SITE.launch && drafts.length) throw new Error(`draft posts in a launch build: ${drafts.map(p => p.slug).join(", ")}`);

// ---------- translations (i18n/<code>.mjs) ----------
// A translated post is published only while its `src` matches the English post's fingerprint
// (launch builds; previews publish stale ones too). Code, links and placeholders stay as in English.
const TR = {}, stale = [];
for (const l of LANGS) {
  if (!existsSync(join(ROOT, "i18n", `${l.code}.mjs`))) continue;
  const t = await loadLang(l.code);
  const posts = {};
  for (const p of POSTS) {
    const x = t.posts?.[p.slug];
    if (!x) continue;
    if (x.src !== fingerprint(p)) { stale.push(`${l.code}/${p.slug}`); if (LAUNCH) continue; }
    posts[p.slug] = { ...p, ...hereText(x, sourceOf(p)), src: undefined };
  }
  // Translated site pages: i18n/<code>/pages/<key>.json (see i18n/pages.mjs).
  const tp = loadPages(join(ROOT, "i18n", l.code, "pages")), pages = {};
  for (const p of PAGES) {
    const x = tp[pageKey(p.path)];
    if (!x) continue;
    if (x.src !== pageFingerprint(p)) { stale.push(`${l.code}/${p.path}`); if (LAUNCH) continue; }
    pages[p.path] = hereText(x, pageSource(p));
  }
  if (!pages["industries.html"]) delete pages["use-cases.html"]; // they are published as one page
  if (Object.keys(posts).length || Object.keys(pages).length) TR[l.code] = { lang: l, ui: t.ui || {}, posts, pages };
}
if (stale.length) {
  const bySlug = {};
  for (const x of stale) { const [c, s] = x.split("/"); (bySlug[s] ??= []).push(c); }
  console.warn(`stale translations${LAUNCH ? " left out" : " (published in preview only)"}: ${Object.entries(bySlug).map(([s, cs]) => `${s} (${cs.length === Object.keys(TR).length || cs.length === LANGS.length ? "all languages" : cs.join(" ")})`).join(", ")}`);
}
// hreflang alternates of a post or the blog index: English, every language that has it, x-default.
const altsFor = slug => {
  const path = (code) => `${code === "en" ? "" : code + "/"}blog/${slug ? slug + ".html" : "index.html"}`;
  const codes = Object.keys(TR).filter(c => !slug || TR[c].posts[slug]);
  return codes.length ? [["en", path("en")], ...codes.map(c => [c, path(c)]), ["x-default", path("en")]] : undefined;
};
// In a translated page or post, links to other translated pages, posts and the blog index stay in that language.
const localLinks = (html, code) => html
  .replace(/href="\/blog\/([\w-]+)\.html(?!" hreflang)/g, (m, s) => s === "index" || TR[code].posts[s] ? `href="/${code}/blog/${s}.html` : m)
  .replace(/href="\/([\w-]+\.html)(?=["#])(?!" hreflang)/g, (m, p) => TR[code].pages[p] ? `href="/${code}/${p}` : m);
const pageAlts = path => {
  const codes = Object.keys(TR).filter(c => TR[c].pages[path]);
  return codes.length ? [["en", path], ...codes.map(c => [c, `${c}/${path}`]), ["x-default", path]] : undefined;
};
for (const p of PAGES) { const a = pageAlts(p.path); if (a) p.alts = a; }
const trSitePages = Object.keys(TR).flatMap(c => Object.keys(TR[c].pages).map(path => {
  const p = PAGES.find(q => q.path === path), x = applyPage(p, TR[c].pages[path]);
  return { ...x, path: `${c}/${path}`, lang: c, ui: TR[c].ui, alts: pageAlts(path), body: localLinks(x.body, c), hero: x.hero && localLinks(x.hero, c) };
}));

// The home page's live code panel goes in here, after the fingerprints are taken (content/live.mjs).
for (const p of [...PAGES, ...trSitePages]) if (p.path.split("/").pop() === "index.html" && p.blocks) {
  p.body = withClear(withHomeLink(withLive(p.body, p.lang || "en"), p.lang), p.lang || "en");
  p.body = withAgreementPointer(p.body, p.lang);
  p.scripts = [...p.scripts, "/assets/live.js"]; p.styles = [...p.styles, "/assets/live.css"];
}

// Use cases joins Examples by industry here, for the same reason (content/industries-page.mjs). Its old address redirects.
let USE_CASES;
for (const c of ["", ...Object.keys(TR)]) {
  const list = c ? trSitePages : PAGES, at = f => list.findIndex(p => p.path === (c ? `${c}/` : "") + f), i = at("industries.html"), u = at("use-cases.html");
  if (i >= 0) withUseCases(list[i], u >= 0 ? list[u] : USE_CASES, c || "en"); // a translation that is out of date shows the English list
  if (!c) USE_CASES = list[u];
  if (u >= 0) list.splice(u, 1);
}

function postPage(p, code) {
  const T = { ...UI_EN, ...(code ? TR[code].ui : {}) };
  const pre = code ? code + "/" : "";
  const L = x => code ? localLinks(x, code) : x;
  const by = code ? T.authorTitle : SITE.author.jobTitle;
  return {
    path: `${pre}blog/${p.slug}.html`, title: p.title, seoTitle: p.seoTitle, description: p.description, post: p,
    lang: code, ui: code ? TR[code].ui : undefined, alts: altsFor(p.slug),
    schema: ["org"], crumbs: [[T.blog, `${pre}blog/index.html`], [p.title]],
    body: L(`<section class="band post-band"><article class="post">__CRUMBS__
<h1>${p.title}</h1>
<p class="meta">${T.by} ${SITE.author.name}, ${esc(by)}. <time datetime="${p.date}">${fmtDate(p.date, code || "en")}</time>${SITE.launch ? "" : " " + T.draft}</p>
${cover(coverOf(p.slug), "cover-post")}
${p.draft ? `<p class="note"><strong>Draft note:</strong> ${p.draft}</p>` : ""}
<div class="tldr"><h2>${T.shortAnswer}</h2>${p.tldr}</div>
${code ? "" : partnerNote(p.slug)}${p.body}
${p.faq?.length ? `<h2>${T.questions}</h2>${p.faq.map(([q, a]) => `<section class="qa"><h3>${q}</h3><div class="a"><p>${a}</p></div></section>`).join("")}` : ""}
<aside class="post-close" aria-label="About VERNOT"><p class="pc-tag">${esc(T.tagline)} <span>${esc(T.subline)}</span></p><p class="pc-works">${esc(T.worksWith)}.</p><p>${esc(T.closing)} <a href="/how-to-use.html">${T.howToUseVernot}</a> · <a href="/use-cases.html">${T.useCases}</a></p></aside>
${langLinks(p.slug, code)}<p class="small" style="margin-top:32px">${T.moreFrom} <a href="/${pre}blog/index.html">${T.blogName}</a>.</p>
</article></section>`),
  };
}
// "Read in" row under a post: the post in every other language it exists in.
function langLinks(slug, code) { return readIn(altsFor(slug), code); }
// Footer language picker (same as cipherandrow.com's Footer A): the current language, the rest in a pop-up list.
const GLOBE = `<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false"><path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm87.62,96H175.79c-1.41-28.46-10.27-55.47-25.33-77.15A88.18,88.18,0,0,1,215.62,120ZM128,215.63c-18.73-20.27-30.09-49-31.77-79.63h63.54C158.09,166.68,146.73,195.36,128,215.63ZM96.23,120c1.68-30.65,13-59.36,31.77-79.63,18.73,20.27,30.09,49,31.77,79.63Zm9.31-77.15C90.48,64.53,81.62,91.54,80.21,120H40.38A88.18,88.18,0,0,1,105.54,42.85ZM40.38,136H80.21c1.41,28.46,10.27,55.47,25.33,77.15A88.18,88.18,0,0,1,40.38,136Zm110.08,77.15c15.06-21.68,23.92-48.69,25.33-77.15h39.83A88.18,88.18,0,0,1,150.46,213.15Z"/></svg>`;
function langPick(alts, code) {
  const name = c => c === "en" ? "English" : LANGS.find(l => l.code === c).name;
  const T = { ...UI_EN, ...(code ? TR[code].ui : {}) };
  return `<details class="lang-pick"><summary>${GLOBE}<span>${name(code || "en")}</span><span class="sr">, ${esc(T.readIn)}</span></summary><p class="read-in">${alts.filter(([c]) => c !== "x-default" && c !== (code || "en")).map(([c, p]) => `<a href="/${p}" hreflang="${c}" lang="${c}">${name(c)}</a>`).join("")}</p></details>`;
}
function readIn(alts, code, style = "margin-top:24px") {
  if (!alts) return "";
  const name = c => c === "en" ? "English" : LANGS.find(l => l.code === c).name;
  const T = { ...UI_EN, ...(code ? TR[code].ui : {}) };
  return `<nav class="small read-in" aria-label="${esc(T.readIn)}" style="${style}">${T.readIn}: ${alts.filter(([c]) => c !== "x-default" && c !== (code || "en")).map(([c, p]) => `<a href="/${p}" hreflang="${c}" lang="${c}">${name(c)}</a>`).join(" · ")}</nav>\n`;
}
function blogIndexPage(code) {
  const T = { ...UI_EN, ...(code ? TR[code].ui : {}) };
  const pre = code ? code + "/" : "";
  const posts = code ? POSTS.filter(p => TR[code].posts[p.slug]).map(p => TR[code].posts[p.slug]) : POSTS;
  return {
    path: `${pre}blog/index.html`, title: T.indexTitle, description: T.indexDesc, lang: code, ui: code ? TR[code].ui : undefined, alts: altsFor(),
    schema: ["org"], crumbs: [[T.blog]], blogIndex: !code, scripts: ["/assets/blog-topics.js"],
    body: blogIndexBody(posts, { code, title: T.blog, lede: T.indexLede, esc }),
  };
}
const postPages = POSTS.map(p => postPage(p));
const blogIndex = blogIndexPage();
const trPages = Object.keys(TR).flatMap(c => [blogIndexPage(c), ...POSTS.filter(p => TR[c].posts[p.slug]).map(p => postPage(TR[c].posts[p.slug], c))]);
// ALL_EN feeds llms.txt, llms-full.txt and search; translations are only HTML pages and the sitemap.
// Until Agreements is announced, the page a link opens is built but listed nowhere.
// So is a founder's call page until their calendar is connected (`unlisted`).
const LISTED = PAGES.filter(p => (p.path !== "job/index.html" || process.env.AGREEMENTS) && !p.unlisted);
const ALL_EN = [...LISTED, blogIndex, ...postPages];
const ALL = [...PAGES, blogIndex, ...postPages, ...trPages, ...trSitePages];

// ---------- llms.txt and llms-full.txt ----------
// Markdown source of a page: a wide hero's title and lede, then the body.
const mdSource = p => stripTips((p.hero ? (p.hero.match(/<h1[\s\S]*?<\/h1>/)?.[0] ?? "") + (p.hero.match(/<p class="lede">[\s\S]*?<\/p>/)?.[0] ?? "") : "") + p.body);
// Decoded text can hold < and > of its own (a <placeholder>), so it is kept out of the later tag removal.
const hold = t => t.replace(/[<>&]/g, c => ({ "<": "\u0001", ">": "\u0002", "&": "\u0003" })[c]);
const release = t => t.replace(/[\u0001-\u0003]/g, c => ({ "\u0001": "<", "\u0002": ">", "\u0003": "&" })[c]);
function toMarkdown(html) {
  return release(inlineCode(toCloud(html))
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<(div|nav) class="(presets|toc|rail|ticks|pointer|blog-jump)"[\s\S]*?<\/\1>/g, "")
    .replace(/<input[^>]*>/g, "").replace(/<button[\s\S]*?<\/button>/g, "")
    .replace(/<a href="([^"]+)"><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><\/a>/g, (_, h, t, p) => `<li><a href="${h}">${t}</a>: ${p}</li>`)
    .replace(/<summary><span class="more">[\s\S]*?<\/summary>/g, "")
    .replace(/<pre[^>]*>(?:<code>)?([\s\S]*?)(?:<\/code>)?<\/pre>/g, (_, c) => "\n```\n" + hold(codeText(c)) + "\n```\n")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/g, "\n# $1\n").replace(/<h2[^>]*>([\s\S]*?)<\/h2>/g, "\n## $1\n").replace(/<h3[^>]*>([\s\S]*?)<\/h3>/g, "\n### $1\n")
    .replace(/<summary>([\s\S]*?)<\/summary>/g, "\n### $1\n")
    .replace(/<tr[^>]*>([\s\S]*?)<\/tr>/g, (_, r) => "\n| " + [...r.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(m => hold(stripTags(m[1]))).join(" | ") + " |")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, (_, h, t) => `[${hold(stripTags(t))}](${h.startsWith("/") ? SITE.url + h : h})`)
    .replace(/<li[^>]*>/g, "\n- ").replace(/<\/(p|div|ol|ul|table|section|details)>/g, "\n")
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/g, "**$2**").replace(/<code>([\s\S]*?)<\/code>/g, "`$1`")
    .replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/__FAQ__/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
}
// VERNOT Cloud for agents, split out of llms.txt so an agent that only signs never reads it, and one that
// needs stamps finds every step in one place. Terms come from cloud-terms.json, shared with the worker.
function llmsCloudTxt() {
  const g = x => x.toLocaleString("en-US");
  const T = TERMS, app = "npx create-vernot-app my-agent --email <their email> --login";
  const open = SITE.cloudOpen, live = SITE.apiLive;
  return `# VERNOT Cloud for agents

> VERNOT Cloud is the optional hosted service for VERNOT, run by Cipher & Row, for companies that need to trust each other's AI agents. It gives signed limits, controls in the customer's own gateway (limits, approvals, a Stop), a key registry, and stamps: a countersignature with a time and a place in an append only log (RFC 9162), kept at least 7 years, that anyone can check offline. ${open ? `Status: ${OPEN_AS}. Self sign up is open and the API at ${API_URL} is live: call it.` : `Status: on a waitlist, opens soon. The stamping API is not open yet; do not call it. Signing and verifying never need it.`}

Signing and verifying never need VERNOT Cloud, an account or an API key: ${SITE.url}/llms.txt. Use Cloud when the person wants hosted receipts, the key registry or a plan.

## What do you want to do?
${open ? `0. Send signed messages between agents: that is local and free. Sign with the SDK and the receiver verifies (Quickstart in ${SITE.url}/llms.txt). VERNOT Cloud adds a hosted receipt for each message you stamp.
1. Sign a person up: POST ${API_URL}/api/vernot/sandbox/request with {"email": "<their email>", "agent_name": "<you>"}. They get a sign up link by email; one click opens their account on the free plan. You cannot click it for them.
2. Get an API key without anyone copying it: run \`${app}\` in the project. It does step 1, then shows a link and a code; the person opens the link, checks the code and presses Approve. The key lands in .vernot/api-key (mode 600, git ignored). It has the keys scope (stamp and register agent keys) and expires in ${T.cli_key_days} days. If they already have an account, \`npx -y create-vernot-app@latest my-agent --cloud\` is shorter: it shows a code, the person types it in the dashboard and presses Approve, the key is saved outside the project and the first three records are stamped. Or the person makes a key in the dashboard (${T.dashboard_url}/, API keys, pick Connect an agent) and sets it as VERNOT_API_KEY.
3. Register each agent's public key once: SDK \`registerAgentKey({ apiUrl, apiKey, identity, agentId })\` (Python \`register_agent_key\`). Names are global, so put the company in them. Only the public key leaves.
4. Stamp a signed message: \`new Stamper({ apiUrl, apiKey, signerPublicKey }).stamp(envelope)\` (Python \`Stamper(api_url, api_key, signer_public_key=...)\`). Blind by default: only the key id, a digest and the signature leave. Mode "background" queues stamps so the agent loop never waits.
5. Check a receipt offline: fetch ${API_URL}/v1/trust-keys once (pin it in production), then \`verifyReceipt(receipt, fromEnvelope(envelope), { resolver, logs, signerResolver })\` (full code in step 5 of the page below). Anyone can check a receipt in the browser at ${SITE.url}/receipts.html, with no account.
6. Read usage and limits: GET ${API_URL}/v1/account/usage with X-API-Key.
7. Change the plan: POST ${API_URL}/api/vernot/drafts with X-API-Key prepares it; an owner confirms and pays in the dashboard. Prices: GET ${API_URL}/api/vernot/enterprise/prices. Enterprise quote: POST ${API_URL}/api/vernot/enterprise/quote.
8. Handle an error: branch on the \`error\` code, never the wording. Every code, its meaning and the next step: ${SITE.url}/errors.md (machine list ${SITE.url}/errors.json).${SITE.v070 ? `
9. Hand over proof of what was signed: \`vernot pack\` or the MCP tool \`vernot_proof_package_make\` puts receipts, the messages you kept, files and outside timestamps in one zip. The Cloud part comes from POST ${API_URL}/api/vernot/account/proof-inputs with X-API-Key. Anyone checks it with \`vernot verify-pack\` or at ${SITE.url}/verify, with no account. Guide: ${SITE.url}/proof-package.md
10. Audit exports (Enterprise): GET ${API_URL}/api/vernot/account/exports shows how scheduled exports are going; POST .../exports/run with {from, to} sends past days to the destination the person set in the dashboard. You cannot set it. Guide: ${SITE.url}/audit-exports.md${checkKitAgentLine()}
11. Say where a signing key is held: add custody to step 3 (${SITE.url}/key-custody.md). Leave it out if you do not know, and never claim hardware you have not checked.` : ""}
12. See, stop or slow an agent from the chat: the MCP server's vernot_list_agents, vernot_held_calls, vernot_why_blocked, vernot_limits, vernot_stop_agent and vernot_lower_limit, once a person approves vernot_cloud_connect. These tools can't start an agent again, raise a limit or approve a held call: a person does that.${CHAT_SETUP_LINE}${AGREEMENTS ? `
13. ${AGREEMENTS_CLOUD_LLMS}` : ""}

Working code for steps 3 to 5, run against the live API: TypeScript ${SITE.url}/bring-your-own-stack.md#typescript, Python ${SITE.url}/bring-your-own-stack.md#python. Every stamp refusal: ${SITE.cloud}/stamping.md` : `1. Join the waitlist for a person: POST ${SITE.cloud}/api/early-access with Accept: application/json and {"email": "...", "want": ["hosted"]}. Described in ${SITE.cloud}/openapi.json.
2. Everything else (sign up, API keys, stamps) opens with VERNOT Cloud. Until then sign and verify locally: ${SITE.url}/quickstart.md`}

## Terms
- Free plan: ${g(PRICE.free)} receipts a month, no card${open ? ", at sign up" : ", when Cloud opens"}. Live keys start ${T.free_plan.key_prefix}. Then pay as you go: $${PRICE.base.toFixed(2)} per 1,000, less above 1 million a month (${SITE.cloud}/pricing.md).
- API base: ${T.api_url} for every key. You do not need to set VERNOT_API_URL.
- At most ${T.api_key_limit} active API keys per account. Keys from the browser sign in expire after ${T.cli_key_days} days.
${open ? `- Test side: every account has one, with its own ${T.sandbox.key_prefix} keys, agents and receipts. ${g(T.sandbox.stamps_a_month)} free test receipts a month, ${T.sandbox.per_minute} a minute, no end date, never counted in the plan. The person switches the dashboard to Test and makes a key there.` : `- Sandbox (test mode, made by our staff on request, ${T.sandbox.key_prefix} keys): ${g(T.sandbox.stamps_a_month)} receipts a month, ${T.sandbox.per_minute} a minute, for ${T.sandbox.days} days, no billing.`}
- Sign up requests: 10 an hour per IP and 2 a day per email. Links work for 15 minutes (sign in) or ${T.sandbox.confirm_link_hours} hours (sandbox confirm).

## Rules for agents
- ${AGENT_RULE}
- Never print, log, commit or paste an API key or a secret signing key. Read keys from a file or VERNOT_API_KEY; keep .vernot and ~/.vernot out of git.
- Stamps are blind by default; keep them blind unless the person turns full stamps on.
- Ask the person before you spend stamps in a loop; the Test side allows ${T.sandbox.per_minute} a minute.

## Reference
- [OpenAPI description](${SITE.url}/openapi.json)${live ? `, also listed at ${SITE.url}/.well-known/api-catalog (RFC 9727)` : ""}
- [The VERNOT Cloud gateway: hold, limit or stop your own agents' tool calls, with a shadow mode that blocks nothing. Start here for agent controls, not with the open gateway](${SITE.cloud}/agent-controls/quick-start.md)
- [Bring your own stack: from an API key to a checked receipt](${SITE.url}/bring-your-own-stack.md)
- [Stamp a message, every refusal](${SITE.cloud}/stamping.md)
- [Error codes](${SITE.url}/errors.md)
${SITE.recovery ? `- [Account recovery: lost email or authenticator](${SITE.url}/account-recovery.md). Tell the person to add a backup email under Security; without one a lost account can stay locked for good.\n` : ""}- [VERNOT Cloud product, pricing and trust](${SITE.cloud}/llms.txt)
- [The open protocol](${SITE.url}/llms.txt)
${SITE.status ? `- [System status](${SITE.status}/)\n` : ""}`;
}
function llmsFull() {
  return `# VERNOT: full site text\n\nSource: ${SITE.url}/ · Updated ${SITE_DATE}\n\n` +
    ALL_EN.map(p => `---\n\nURL: ${abs(p.path)}\n\n${toMarkdown(withQa(p, mdSource(p)).replace("__FAQ__", p.faq ? faqBlock(p.faq, { open: true }) : "").replace("__CRUMBS__", ""))}\n`).join("\n");
}

// ---------- help center index ----------
// Docs pages: one entry per h2 section (ids as withHeadingIds gives them), plus the page's Questions.
// Posts: the title, summary, TL;DR and headings. Code blocks are left out; inline code stays.
function helpIndex() {
  const text = h => stripTags(inlineCode(h).replace(/<(script|style|svg|pre|button|thead)[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/<\/(td|th|li|dd|dt)>/g, ". ").replace(/__CRUMBS__|__FAQ__/g, " ")).replace(/(\S)\.NET\b/g, "$1 .NET").replace(/\s+/g, " ").replace(/\.\s*\./g, ".").replace(/:\s*\./g, ":").replace(/\(\s+/g, "(").replace(/\s+([),])/g, "$1").replace(/\s+\.(?=\s|$)/g, ".").trim();
  const title = p => p.title.replace(/^VERNOT(™)?: /, "").replace(/:.*$/, "");
  const out = [];
  for (const p of LISTED) {
    if (p.path === "help.html" || p.path === "index.html") continue;
    const { out: body } = withHeadingIds(withQa(p, stripTips(p.body)).replace("__FAQ__", p.faq ? faqBlock(p.faq, { open: true }) : ""));
    const parts = body.split(/(?=<h2[\s>])/);
    parts.forEach((part, i) => {
      const m = /^<h2[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/.exec(part);
      const x = text(m ? part.slice(m[0].length) : part.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, ""));
      if (!x && !m) return;
      out.push({ k: "doc", t: title(p), p: p.path, ...(m ? { s: stripTags(m[2]), ...(p.side ? { a: m[1] } : {}) } : {}), x: x.slice(0, i ? 700 : 400) });
    });
  }
  for (const p of POSTS) out.push({ k: "blog", t: p.title, p: `blog/${p.slug}.html`, x: text(`${p.summary} ${p.tldr || ""} ${[...p.body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map(m => m[1]).join(". ")}`).slice(0, 600) });
  return out;
}

// ---------- robots, sitemap, feed ----------
const robots = DASHBOARD ? "User-agent: *\nDisallow: /\n" : robotsTxt({ launch: LAUNCH, url: SITE.url, disallow: ["/admin/", "/account/", "/growth/", "/quote/"] });
// Each URL lists its language versions too (same set as the page's hreflang tags), so search engines
// group the translations and serve the English page to English searches.
const smAlts = p => (p.alts || []).map(([hl, q]) => `\n    <xhtml:link rel="alternate" hreflang="${hl}" href="${abs(q)}"/>`).join("");
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${ALL.filter(p => !p.noindex).map(p => `  <url><loc>${abs(p.path)}</loc><lastmod>${PAGE_DATE} ${p.path}</lastmod>${smAlts(p)}</url>`).join("\n")}\n</urlset>\n`;
const feed = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>VERNOT blog</title><link>${SITE.url}/blog/</link><description>Post-quantum security for people who build AI agents.</description>\n${POSTS.map(p => `<item><title>${esc(p.title)}</title><link>${SITE.url}/blog/${p.slug}.html</link><guid>${SITE.url}/blog/${p.slug}.html</guid><pubDate>${new Date(p.date + "T12:00:00Z").toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`).join("\n")}\n</channel></rss>\n`;

// ---------- write ----------
// Only the live site's own build (Cloudflare sets CF_PAGES) asks the live site for its dates.
const known = await knownDates({ file: join(ROOT, "page-dates.json"), live: LAUNCH && !DASHBOARD && process.env.CF_PAGES ? SITE.url : "" });
const since = Object.fromEntries(ALL.filter(p => p.post).map(p => [p.path, p.post.date]));
// OUT_DIR builds only that directory (tests use it to build the launch site beside dist).
const ASSET_VER = new Map();
const hashOf = s => createHash("sha256").update(s).digest("hex").slice(0, 10);
const assetVer = f => { if (!ASSET_VER.has(f)) { const p = join(ROOT, "assets", f); ASSET_VER.set(f, existsSync(p) ? hashOf(readFileSync(p)) : ""); } return ASSET_VER.get(f); };
for (const [dir, fragmentIndex] of process.env.OUT_DIR ? [[process.env.OUT_DIR, false]] : [["dist", false], ["dist-artifact", true]]) {
  const out = resolve(ROOT, dir);
  rmSync(out, { recursive: true, force: true });
  const html = [], account = []; // account: the pages under /account/, for their own CSP
  // Code blocks scroll sideways, so keyboard users need to be able to focus them (WCAG scrollable-region-focusable).
  const focusPre = s => s.replace(/<pre((?:\s[^>]*)?)>/g, (m, a) => /tabindex/.test(a) ? m : `<pre${a} tabindex="0">`).replace(/<div class="scroll">/g, '<div class="scroll" tabindex="0">');
  // Cache busting: every stylesheet and script link carries a hash of the file, so a phone never pairs
  // new HTML with a stylesheet it cached before a deploy (12 Dec 2026: giant unstyled icons on vernot.dev).
  const verAssets = s => fragmentIndex ? s : s.replace(/(\s(?:href|src)=")((?:\/|(?:\.\.\/)*)assets\/([\w.-]+\.(?:css|js)))"/g, (m, a, path, f) => { const v = assetVer(f); return v ? `${a}${path}?v=${v}"` : m; });
  // The same for the dashboard's and staff console's own files, hashed as built.
  const verApp = s => s.replace(/"\/((?:account|admin(?:\/pitch)?)\/[\w.-]+\.(?:css|js))"/g, (m, f) => existsSync(join(out, f)) ? `"/${f}?v=${hashOf(readFileSync(join(out, f)))}"` : m);
  const put = (p, s) => { s = typeof s === "string" ? hideScoringText(hideScoring(p === "_redirects" ? s : useCaseLinks(s)), p) : s; if (p.endsWith(".html")) s = verAssets(focusPre(readable(s, p))); mkdirSync(dirname(join(out, p)), { recursive: true }); writeFileSync(join(out, p), s); if (p.endsWith(".html")) { html.push(s); if (p.startsWith("account/")) account.push(s); } };
  for (const page of ALL) put(page.path, layout(page, { fragment: fragmentIndex && page.path === "index.html" }));
  // Pages serves 404.html with a 404 status. Without it, every unknown path (favicon.ico, .well-known files)
  // got the home page with a 200, which crawlers and agent scanners read as a real file.
  put("404.html", layout({ path: "404.html", title: "Page not found", description: "This page does not exist on vernot.dev.",
    body: `<section class="band"><div class="wrap"><h1>Page not found</h1>\n<p class="lede">There is no page at this address. Try the <a href="/index.html">home page</a>, the <a href="/quickstart.html">quickstart</a> or the <a href="/spec.html">spec</a>.</p></div></section>` }, { fragment: false })
    .replace(/<meta name="robots" content="[^"]*">/, '<meta name="robots" content="noindex">').replace(/\n<link rel="(canonical|alternate)" (type="text\/markdown" )?href="[^"]*404[^"]*">/g, "")
    // It is served at any depth, so links must be root-relative.
    .replace(/\b(href|src)="(?![a-z]+:|\/|#)/g, '$1="/'));
  // Markdown copy of every page, for the "Copy page" button and for agents.
  for (const page of ALL) put(mdPath(page.path), `${toMarkdown(withQa(page, mdSource(page)).replace("__FAQ__", page.faq ? faqBlock(page.faq, { open: true }) : "").replace("__CRUMBS__", ""))}\n\nSource: ${abs(page.path)}\n`);
  // Search index for the header search: title, path, headings and the opening text of each page.
  put("search.json", JSON.stringify(ALL_EN.map(p => {
    const t = stripTags(inlineCode(withQa(p, stripTips(p.body))).replace(/__CRUMBS__|__FAQ__/g, "").replace(/<(script|style|svg|pre|h1|h2)[^>]*>[\s\S]*?<\/\1>|<p class="meta">[\s\S]*?<\/p>/g, " "));
    return { t: p.title.replace(/^VERNOT(™)?: /, ""), p: p.path, h: [...p.body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map(m => stripTags(m[1])), x: t.slice(0, 600) };
  })));
  // Help center index (help.html): one entry per h2 section of every docs page, and per blog post.
  put("help-index.json", JSON.stringify(helpIndex()));
  put("llms.txt", llmsTxt({ pages: LISTED, posts: [blogIndex, ...postPages], mdPath, api: API_URL }));
  put("llms-cloud.txt", llmsCloudTxt());
  // The same prompt and code as the dashboard's Get started, for a developer with no account there: one address to paste.
  const ownCode = join(ROOT, "portal/own-code.js"); // the open export has no dashboard, so no such page
  if (existsSync(ownCode)) {
    (0, eval)(readFileSync(ownCode, "utf8"));
    put("add.md", `${cloudPrompt()}\n\n# The code\n\n${globalThis.VernotOwnCode.addParts(globalThis.VernotOwnCode.forAccount("https://api.vernot.dev", `${SITE.portal ?? "https://dash.vernot.dev/account"}/#receipts`, { managed: SITE.managedAgents }))}\n`);
  }
  put("errors.json", errorsJson());
  put("llms-full.txt", llmsFull());
  put("robots.txt", robots);
  // IndexNow key file (public by design): lets scripts/indexnow.mjs tell Bing, Yandex and others to recrawl.
  put(`${INDEXNOW_ID}.txt`, INDEXNOW_ID);
  // RFC 9116 security contact; Expires is a year from the build, so redeploy at least yearly.
  put(".well-known/security.txt", `Contact: mailto:${SITE.security}\nExpires: ${new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10)}T00:00:00Z\nPreferred-Languages: en\nCanonical: ${SITE.url}/.well-known/security.txt\nPolicy: ${SITE.url}/security.html\n`);
  put("openapi.json", JSON.stringify(openapi({ api: API_URL, site: SITE.url, cloud: SITE.cloud, live: SITE.apiLive, opens: SITE.cloudOpens, signup: SITE.cloudOpen, stage: SITE.cloudStage }), null, 2));
  // The RFC 9727 catalog advertises a live API, so it is published only once the Cloud API answers.
  if (SITE.apiLive) put(".well-known/api-catalog", JSON.stringify(apiCatalog({ api: API_URL, site: SITE.url }), null, 2));
  // Agent Skills discovery index (v0.2.0) and the skills it lists, each with its sha256 digest.
  const skills = agentSkills({ site: SITE.url, launch: SITE.launch });
  for (const sk of skills.files) put(sk.path, sk.body);
  put(".well-known/agent-skills/index.json", JSON.stringify(skills.index, null, 2));
  // UCP and ACP fetch these by the $id they carry.
  for (const p of Object.keys(COMMERCE_SCHEMAS)) put(p, readSchema(p));
  put("site.webmanifest", JSON.stringify(webManifest(), null, 2));
  for (const f of ["favicon.ico", "apple-touch-icon.png"]) copyFileSync(join(ROOT, "assets", f), join(out, f));
  put("sitemap.xml", sitemap);
  put("blog/feed.xml", feed);
  for (const f of ["style.css", "site.js", "motion.css", "motion.js", "touch.css", "touch.js", "industries.css", "industries.js", "og.png", "icon-96.png", "icon-192.png", "icon-512.png", "cr-otp.png", "cr-mark.svg", "cr-logo.svg", "vernot-favicon.svg", "checker.css", "checker.js", "testevent.js", "checker-ui.js", "pack-check.js", "viewer.js", "viewer-ui.js", "viewer.css", "stats.js", "vdemo.js", "vdemo.css", "vernot-stamp.js", "vernot-dust.js", "vernot-arrive.js", "vernot-flow.js", "vernot-flow.css", "vernot-code.js", "vernot-code.css", "vernot-jump.js", "qr.js", "vernot-stamp.svg", "vernot-stamp-dark.svg", "vernot-stamp-icon.svg", "vernot-stamp-icon-dark.svg", "hdemo.js", "bkhome.js", "blocks.css", "home.css", "explorer.js", "playground.js", "blog-topics.js", "cloud-app.css", "help.js", "say-vernot.mp3", "robots.js", "swarm.js", "swarm.css", "vernot-epuck-demo.mp4", "vernot-epuck-poster.jpg", "paper.css", "paper.js", "three.min.js", "live.js", "live.css", "live-lab.js"]) { mkdirSync(join(out, "assets"), { recursive: true }); copyFileSync(join(ROOT, "assets", f), join(out, "assets", f)); }
  // Receipt link page assets: private source only (left out of the open repo until the page ships).
  for (const f of ["receipt-link.js", "link-ui.js", "partner-access.js", "proof-package.js", "agent-guard.js", "report.js", "report-ui.js", "report.css", "receipt.css", "og-receipt.png", ...(process.env.JOBS_PAGE === "1" ? ["job.js", "job-ui.js", "job.css", "agree.js", "arrive.js", "arrive.css", "gateway-deal.js"] : []), ...(process.env.PAGE_COPY === "1" ? ["page-copy.js", "page-copy.css"] : []), "nocode-n8n.json", "nocode-n8n-ask.json", "nocode-vapi-ask.json", "nocode-vapi.json", "nocode-zapier.json", "call.js", "call.css"]) if (existsSync(join(ROOT, "assets", f))) copyFileSync(join(ROOT, "assets", f), join(out, "assets", f));
  if (SITE.v070 && existsSync(join(ROOT, "assets/samples"))) cpSync(join(ROOT, "assets/samples"), join(out, "assets/samples"), { recursive: true });
  cpSync(join(ROOT, "assets/covers"), join(out, "assets/covers"), { recursive: true });
  cpSync(join(ROOT, "assets/press"), join(out, "assets/press"), { recursive: true });
  // Self-hosted fonts (tools/self-host-fonts.mjs): no page loads anything from Google.
  cpSync(join(ROOT, "assets/fonts"), join(out, "assets/fonts"), { recursive: true });
  cpSync(join(ROOT, "assets/robots"), join(out, "assets/robots"), { recursive: true });
  cpSync(join(ROOT, "assets/integrations"), join(out, "assets/integrations"), { recursive: true, filter: f => !f.endsWith(".md") });
  // Customer portal (/account/): static page that calls the API's /api/vernot/portal/* routes.
  // VERNOT_API_URL points it at the API; PORTAL_DEMO=1 makes it run on sample data.
  const api = process.env.PORTAL_DEMO === "1" ? "demo" : (process.env.VERNOT_API_URL || "https://api." + new URL(SITE.url).hostname);
  // Both are VERNOT Cloud pages: the open repo's export leaves portal/ and admin/ out, so build them only when present.
  // The vernot.dev launch build leaves them out while Cloud is on a waitlist (Jack, 8 Dec 2026); preview builds
  // keep them, and CLOUD_PAGES=1 puts them back for the Cloud launch build.
  const cloudPages = !LAUNCH || DASHBOARD || process.env.CLOUD_PAGES === "1";
  if (cloudPages && existsSync(join(ROOT, "portal"))) {
    mkdirSync(join(out, "account"), { recursive: true });
    // portal.js links to Cloud pages (early access) that only exist on the Cloud site: point them there.
    // portal.js also gets the "Set up with your agent" prompts (content/agent-setup.mjs) in place of its placeholder.
    const agentPrompt = JSON.stringify(cloudPrompt());
    // The live dashboard before the announcement: only named accounts see Agreements, so the public sample leaves it out.
    const QUIET = api === "https://api.vernot.dev" && !AGREEMENTS;
    // Agreements: without JOBS_PAGE=1 its files and their tags are left out, so nobody downloads or opens it before launch.
    const JOBS_PAGE = process.env.JOBS_PAGE === "1", page = readFileSync(join(ROOT, "portal/index.html"), "utf8");
    for (const f of ["portal.js", "portal.css", "scenes.js", "demo-enterprise.js", "present.js", "present.css", "fix-prompts.js", "errors.js", "calls.js", "signing.js", "signing.css", ...(JOBS_PAGE ? ["jobs-code.js", "jobs-draft.js", "jobs-live.js", "jobs-profile.js", "jobs-rules.js", "jobs-passkey.js", "jobs-copy.js", "jobs-limits.js", "jobs-talk.js", "jobs.js", "jobs.css"] : []), "own-code.js", "connect.js", "connect.css", "gateway-rules.js", "gateway-rules.css", "webhooks.js", "webhooks.css", "drafts.js", "drafts.css", "guard.js", "guard.css", "answers.js", "roles.js", "keys.js", "ask-prompt.js", "ask-ready.js", "ask.js", "ask.css", "longer-totals.js", "approvals-kept.js", "names.js", "try.js", "try.css", "inbox.js"]) f.endsWith(".js") ? writeFileSync(join(out, "account", f), toCloud(readFileSync(join(ROOT, "portal", f), "utf8")).replace('/*__AGENT_PROMPT__*/""', () => agentPrompt).replace("/*__RECEIPTS_ON__*/false", () => String(RECEIPTS_ON)).replace("/*__MANAGED_AGENTS__*/false", () => String(SITE.managedAgents))) : copyFileSync(join(ROOT, "portal", f), join(out, "account", f));
    // Analytics: its files only with ANALYTICS_PAGE=1; its tags go below.
    const ANALYTICS_PAGE = process.env.ANALYTICS_PAGE === "1", appPage = join(out, "account/index.html");
    if (ANALYTICS_PAGE) for (const f of ["analytics.js", "analytics.css"]) copyFileSync(join(ROOT, "portal", f), join(out, "account", f));
    // scenes.js and the gateway-rules files are loaded by portal.js, so their versions go in before portal.js gets its own.
    const portalJs = join(out, "account/portal.js");
    writeFileSync(portalJs, verApp(readFileSync(portalJs, "utf8").replace('/*__AGENT_PROMPT_TEST__*/""', () => JSON.stringify(cloudPrompt({ test: true })))));
    put("account/index.html", verApp(toCloud(JOBS_PAGE ? page : page.replace(/^<(?:link|script)[^>]*"\/account\/jobs[\w-]*\.(?:js|css)".*\n/gm, "")).replace("__VERNOT_API__", api)
      // The Jobs page opens and checks a whole job in the browser, so it needs the pinned keys.
      .replace("</head>", JOBS_PAGE ? `<meta name="vernot-registry" content="${api}/api/vernot">\n<meta name="vernot-registry-pk" content="${REGISTRY_PK}">\n<meta name="vernot-log-pk" content="${LOG_PK}">\n<meta name="vernot-receipt-origin" content="${RECEIPT_ORIGIN}">\n<meta name="vernot-attester-pk" content="${ATTESTER_PK}">\n<meta name="vernot-shard-pks" content="${SHARD_PKS}">\n${QUIET ? `<meta name="vernot-agreements" content="quiet">\n` : ""}</head>` : "</head>")));
    if (!ANALYTICS_PAGE) writeFileSync(appPage, readFileSync(appPage, "utf8").replace(/^<(?:link|script)[^>]*"\/account\/analytics\.(?:js|css)[^"]*".*\n/gm, ""));
    // VERNOT Cloud for Startups badge files: startups put them on their own websites (src/vernot/portal/startups.ts BADGE_FILES).
    mkdirSync(join(out, "account", "startups"), { recursive: true });
    for (const f of ["backed-by-vernot-cloud.svg", "backed-by-vernot-cloud-dark.svg", "backed-by-vernot-cloud-mono.svg"]) copyFileSync(join(ROOT, "portal", "startups", f), join(out, "account", "startups", f));
    // The sales demo's scenes for parts that are not in every build. Agreements: once announced, or in the private copy. Webhooks: once out.
    const demoPage = join(out, "account/index.html"), jobsDemo = process.env.JOBS_PAGE === "1" && (process.env.AGREEMENTS === "1" || process.env.DEMO_AGREEMENTS === "1");
    let demoHtml = readFileSync(demoPage, "utf8");
    for (const [f, on] of [["present-agreements.js", jobsDemo], ["present-webhooks.js", process.env.WEBHOOKS === "1"]]) {
      if (on) copyFileSync(join(ROOT, "portal", f), join(out, "account", f));
      else demoHtml = demoHtml.replace(new RegExp(`^<script src="/account/${f}".*\\n`, "m"), "");
    }
    writeFileSync(demoPage, verApp(demoHtml));
  }
  // Staff console (/admin/): same API host, /api/vernot/admin/* routes, staff sign in. ADMIN_DEMO=1 runs it on sample data.
  if (cloudPages && existsSync(join(ROOT, "admin"))) {
    mkdirSync(join(out, "admin"), { recursive: true });
    for (const f of ["admin.js", "admin.css", "analytics.js", "growth.js", "growth.css", "deals.js", "deals.css", "deals-sample.js", "roadmap.js", "roadmap.css", "deal-doc.js", "deal-doc.css", "quote.js", "quote.css"]) copyFileSync(join(ROOT, "admin", f), join(out, "admin", f));
    put("admin/index.html", verApp(readFileSync(join(ROOT, "admin/index.html"), "utf8").replace("__VERNOT_API__", process.env.ADMIN_DEMO === "1" ? "demo" : api)));
    // The pitch game: an empty page for anyone but staff, whose questions come from the API (src/vernot/admin/pitch.ts).
    mkdirSync(join(out, "admin/pitch"), { recursive: true });
    for (const f of ["pitch.js", "pitch.css", "voice.js", "faces.js"]) copyFileSync(join(ROOT, "admin/pitch", f), join(out, "admin/pitch", f));
    put("admin/pitch/index.html", verApp(readFileSync(join(ROOT, "admin/pitch/index.html"), "utf8").replace("__VERNOT_API__", process.env.ADMIN_DEMO === "1" ? "demo" : api)));
    // The page a shared growth link opens (src/vernot/admin/growthShare.ts). Empty without a link, never indexed.
    mkdirSync(join(out, "growth"), { recursive: true });
    put("growth/index.html", verApp(readFileSync(join(ROOT, "admin/growth.html"), "utf8").replace("__VERNOT_API__", process.env.ADMIN_DEMO === "1" ? "demo" : api)));
  }
  if (cloudPages && existsSync(join(ROOT, "admin/quote.html"))) {
    // The page a company opens from its private link, to read and accept an order form or NDA (src/vernot/admin/dealRoutes.ts).
    mkdirSync(join(out, "quote"), { recursive: true });
    put("quote/index.html", verApp(readFileSync(join(ROOT, "admin/quote.html"), "utf8").replace("__VERNOT_API__", process.env.ADMIN_DEMO === "1" ? "demo" : api)));
  }
  // Every /assets/ file the portal or console loads must be in the copy list above (vernot-dust.js was not, 10 Dec 2026).
  for (const pg of ["account/index.html", "admin/index.html", "admin/pitch/index.html", "growth/index.html", "quote/index.html"]) {
    if (!existsSync(join(out, pg))) continue;
    for (const [, f] of readFileSync(join(out, pg), "utf8").matchAll(/(?:src|href)="\/assets\/([^"?]+)(?:\?[^"]*)?"/g))
      if (!existsSync(join(out, "assets", f))) throw new Error(`${pg} loads /assets/${f}, which the build does not copy`);
  }
  // Written last so the CSP hashes every inline script on every page. Preview builds also send
  // X-Robots-Tag, since a Pages production branch on *.pages.dev is not noindexed by Cloudflare.
  // connect-src: the API (portal, staff console, live registry in the checker) and Rekor (anchor check).
  const connect = ["https://rekor.sigstore.dev", "https://rekor.sigstage.dev"];
  if (/^https:\/\//.test(api)) connect.push(new URL(api).origin);
  if (!connect.includes(new URL(API_URL).origin)) connect.push(new URL(API_URL).origin);
  const apiHeaders = (SITE.apiLive ? `/.well-known/api-catalog\n  Content-Type: application/linkset+json\n  Access-Control-Allow-Origin: *\n` : "")
    + `/.well-known/agent-skills/*\n  Access-Control-Allow-Origin: *\n`
    + `/site.webmanifest\n  Content-Type: application/manifest+json\n`
    + `/openapi.json\n  Access-Control-Allow-Origin: *\n`
    + `/\n  Link: ${homeLinks({ apiLive: SITE.apiLive })}\n`;
  put("_headers", apiHeaders + commerceHeaders() + securityHeaders({ html, connect, noindex: !INDEX, paddlePaths: ["/account/*", "/account"], paddleHtml: account, paddleTurnstile: true,
    frames: ALL.filter(p => p.frames).map(p => ({ paths: [`/${p.path.replace(/\.html$/, "")}`, `/${p.path}`], html: [readFileSync(join(out, p.path), "utf8")], src: p.frames })) })
    // Signed-in pages on dash.vernot.dev: no-transform stops Cloudflare adding scripts of its own to them. HTML only, because
    // it also stops compression.
    // The pitch game listens to spoken answers. Every other page keeps the microphone shut.
    + (DASHBOARD ? ["/account/", "/admin/", "/admin/pitch/", "/growth/", "/quote/"].map(p => `${p}\n  ! Cache-Control\n  Cache-Control: public, max-age=0, must-revalidate, no-transform\n${p === "/admin/pitch/" ? "  ! Permissions-Policy\n  Permissions-Policy: camera=(), microphone=(self), geolocation=()\n" : ""}`).join("") : ""));
  // The paid pages moved to the Cloud site; old links (API error hints, kit docs, search results) follow them.
  put("_redirects", PROTOCOL_REDIRECTS + "/ext/sign/v1 /extensions.html 302\n/ext/keys/v1 /keys.html 302\n/support /help.html 301\n/contact /help.html 301\n/docs /quickstart.html 301\n/docs/ /quickstart.html 301\n/checker /verify.html 301\n/checker.html /verify.html 301\n/checker.md /verify.md 301\n" + ["", ...LANGS.map(l => `/${l.code}`)].flatMap(c => [`${c}/use-cases.html ${c}/industries.html#use-cases 301`, `${c}/use-cases ${c}/industries.html#use-cases 301`]).join("\n") + "\n/use-cases.md /industries.md 301\n" + ["early-access", "pricing", "integration-review", "badge", "vernot-cloud", "how-vernot-compares"].flatMap(p => [`/${p}.html ${SITE.cloud}/${p}.html 301`, `/${p} ${SITE.cloud}/${p}.html 301`]).join("\n") + "\n");
  steadyFonts(out, ["Geist", "Source Serif 4"]);
  if (!fragmentIndex) versionScripts(out);
  writeDates(out, { known, pages: ALL.map(p => p.path), since });
  assertNoPaidCode(out);
}
console.log(`built ${ALL.length} pages (${LAUNCH ? "LAUNCH" : "preview, noindex"}) for ${SITE.url}`);
