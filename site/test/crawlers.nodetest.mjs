// AI crawler readiness: robots rules, Markdown copies, llms.txt links, sitemap and JSON-LD.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { robotsTxt, AI_BOTS } from "../lib/crawlers.mjs";
import { SITE } from "../content/site.mjs";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "../dist");
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
import { LANGS } from "../i18n/langs.mjs";
const pages = walk(DIST).filter(f => f.endsWith(".html")).map(f => relative(DIST, f)).filter(p => !p.startsWith("admin/") && !p.startsWith("account/") && !p.startsWith("growth/") && !p.startsWith("quote/") && !p.startsWith("assets/") && p !== "404.html"); // 404.html is the not-found response, not a page

test("launch robots.txt welcomes every AI crawler and keeps private paths out of every group", () => {
  const r = robotsTxt({ launch: true, url: SITE.url, disallow: ["/admin/", "/account/", "/growth/"] });
  const groups = r.split(/\n\n+/).filter(g => g.startsWith("User-agent:"));
  assert.equal(groups.length, AI_BOTS.length + 1);
  for (const b of [...AI_BOTS, "*"]) assert.match(r, new RegExp(`User-agent: ${b.replaceAll("*", "\\*")}\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: /\nDisallow: /admin/\nDisallow: /account/\nDisallow: /growth/\n`));
  assert.match(r, /Sitemap: https:\/\/\S+\/sitemap.xml/);
  for (const b of ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]) assert.ok(AI_BOTS.includes(b), b);
});

test("preview robots.txt still blocks everything", () => {
  assert.equal(robotsTxt({ launch: false, url: SITE.url }), "# Private preview. Nothing here is public yet.\nUser-agent: *\nDisallow: /\n");
});

// The built dist says which kind of build it is (preview builds send X-Robots-Tag), so check robots.txt
// against that rather than this process's LAUNCH env, which may differ from the build's.
test("built robots.txt matches the kind of build in dist", () => {
  const preview = /X-Robots-Tag: noindex/.test(readFileSync(join(DIST, "_headers"), "utf8"));
  const robots = readFileSync(join(DIST, "robots.txt"), "utf8");
  if (preview) assert.equal(robots, robotsTxt({ launch: false, url: SITE.url }));
  else { assert.doesNotMatch(robots, /^Disallow: \/$/m); assert.match(robots, /User-agent: \*\nContent-Signal: search=yes/); }
});

test("every page has a Markdown copy, linked from its head", () => {
  assert.ok(pages.length > 10);
  for (const p of pages) {
    const md = p.replace(/\.html$/, ".md");
    assert.ok(existsSync(join(DIST, md)), `missing ${md}`);
    assert.ok(readFileSync(join(DIST, md), "utf8").trim().length > 200, `${md} is nearly empty`);
    const html = readFileSync(join(DIST, p), "utf8");
    const m = html.match(/<link rel="alternate" type="text\/markdown" href="([^"]+)">/);
    assert.ok(m, `${p} has no Markdown alternate`);
    assert.ok(existsSync(join(DIST, dirname(p), m[1])), `${p} links ${m[1]}, which does not exist`);
  }
});

test("llms.txt links resolve to Markdown copies, and llms-full.txt carries every page", () => {
  const llms = readFileSync(join(DIST, "llms.txt"), "utf8");
  const own = [...llms.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map(m => m[1]).filter(u => u.startsWith(SITE.url + "/") && u.endsWith(".md"));
  assert.ok(own.length >= pages.filter(p => !LANGS.some(l => p.startsWith(l.code + "/"))).length * 0.9, `only ${own.length} Markdown links for ${pages.length} pages`);
  for (const u of own) assert.ok(existsSync(join(DIST, u.slice(SITE.url.length + 1))), u);
  assert.match(llms, /llms-full\.txt/);
  const full = readFileSync(join(DIST, "llms-full.txt"), "utf8");
  // llms-full.txt is the English site; translated blog pages (/<lang>/blog/) are in the sitemap instead. job/ only opens what someone was sent.
  const english = pages.filter(p => !LANGS.some(l => p.startsWith(l.code + "/")) && !p.startsWith("job/"));
  for (const p of english) if (p !== "call-with-john.html") assert.ok(full.includes("URL: " + SITE.url + "/" + p.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")), `llms-full.txt is missing ${p}`);
});

test("sitemap lists every page and every page has valid JSON-LD", () => {
  const sm = readFileSync(join(DIST, "sitemap.xml"), "utf8");
  // The receipt link page (r/) and the proof file page (report/) and the signed page check (page/) and the agreement page (job/) only open what someone was sent, and the founders' calendars are for people we send it to, so they are noindex and never listed.
  const PRIVATE = /(^|\/)(r|report|page|job)\/index\.html$|^(call-with-(louis|john)|startup-call)\.html$/;
  for (const p of pages.filter(p => PRIVATE.test(p))) { assert.match(readFileSync(join(DIST, p), "utf8"), /<meta name="robots" content="noindex/, p); assert.ok(!sm.includes(`/${p.replace(/(index)?\.html$/, "")}</loc>`), p); }
  for (const p of pages.filter(p => !PRIVATE.test(p))) assert.ok(sm.includes("<loc>" + SITE.url + "/" + p.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "") + "</loc>"), `sitemap is missing ${p}`);
  for (const p of pages) {
    const blocks = [...readFileSync(join(DIST, p), "utf8").matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(blocks.length, `${p} has no JSON-LD`);
    for (const b of blocks) assert.doesNotThrow(() => JSON.parse(b[1]), p);
  }
});

// Cloudflare Pages answers /x.html with a 308 to /x. Search engines skip sitemap URLs that redirect.
test("sitemap, canonical and hreflang URLs are the clean form Pages serves, never .html", () => {
  const sm = readFileSync(join(DIST, "sitemap.xml"), "utf8");
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.ok(locs.length > 10);
  for (const u of locs) assert.doesNotMatch(u, /\.html$/, `sitemap lists ${u}`);
  for (const p of pages) {
    const html = readFileSync(join(DIST, p), "utf8");
    const canon = html.match(/<link rel="canonical" href="([^"]+)">/);
    assert.ok(canon, `${p} has no canonical`);
    assert.doesNotMatch(canon[1], /\.html$/, `${p} canonical ${canon[1]}`);
    for (const m of html.matchAll(/<link rel="alternate" hreflang="[^"]+" href="([^"]+)">/g)) assert.doesNotMatch(m[1], /\.html$/, `${p} hreflang ${m[1]}`);
  }
});

test("Markdown copies keep code blocks exactly: a space before a dot or a semicolon stays", () => {
  const md = readFileSync(join(DIST, "gateway.md"), "utf8");
  assert.match(md, /docker build -f kit\/vernot-gateway\/Dockerfile -t vernot-gateway \.\n/);
});

test("Markdown copies keep the <placeholders> in commands and tables", () => {
  const missing = [];
  for (const p of pages.filter(p => !LANGS.some(l => p.startsWith(l.code + "/")))) {
    const html = readFileSync(join(DIST, p), "utf8"), md = readFileSync(join(DIST, p.replace(/\.html$/, ".md")), "utf8");
    const main = (html.match(/<main[\s\S]*<\/main>/)?.[0] ?? "").replace(/<(script|svg|form|button)[\s\S]*?<\/\1>/g, "");
    for (const [block] of main.matchAll(/<(pre|td)\b[\s\S]*?<\/\1>/g))
      for (const [, name] of block.matchAll(/&lt;([a-z][\w .-]*)&gt;/gi)) if (!md.includes(`<${name}>`)) missing.push(`${p}: <${name}>`);
  }
  assert.deepEqual([...new Set(missing)], []);
});
