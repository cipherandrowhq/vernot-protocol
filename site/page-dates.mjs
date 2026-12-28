// The day each page last really changed, for the sitemap and the structured data of both sites. Google ignores dates that
// aren't accurate, so nobody types them: a page keeps its date until its own words, links or pictures change.
// Each launch build publishes /page-dates.json, a fingerprint and a day per page. The next build reads it from the live site,
// keeps the day of every page whose fingerprint is the same and gives the others today. page-dates.json beside build.mjs is
// where this started (worked out from the site as it was each day); it only counts for pages the live file doesn't have.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Stands for the page's own day until the build knows it. */
export const PAGE_DATE = "__PAGE_DATE__";
/** Stands for the newest day of any page. */
export const SITE_DATE = "__SITE_DATE__";

const pick = (html, re) => re.exec(html)?.[1] ?? "";

/** What a reader or a search engine would call the page: title, description and the main part's words, links and what its pictures
 *  show. Header, footer, menus, the About VERNOT box under every post, styles, scripts and picture files are left out: a change there
 *  isn't a change to the page, and would re-date thousands of pages at once. */
export function fingerprint(html) {
  const main = (pick(html, /<main\b[^>]*>([\s\S]*)<\/main>/) || pick(html, /<body\b[^>]*>([\s\S]*)<\/body>/))
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ").replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<nav\b[\s\S]*?<\/nav>/g, " ").replace(/<aside class="post-close"[\s\S]*?<\/aside>/g, " ");
  const uses = [...main.matchAll(/<(?:a\b[^>]*?\shref|img\b[^>]*?\salt)="([^"]*)"/g)].map(m => m[1].replace(/\?v=[0-9a-f]+/, ""));
  const words = main.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(JSON.stringify([pick(html, /<title>([\s\S]*?)<\/title>/), pick(html, /<meta name="description" content="([^"]*)"/), words, uses])).digest("hex").slice(0, 12);
}

/** The dates to start from. live: where the last build's file is; without it (tests, a build on a computer) only the
 *  file in the repository counts. If the live file can't be read the build stops: Cloudflare keeps the site as it was, dates included.
 *  Going on would lose the days of every page changed since the start. undated: go on anyway (PAGE_DATES_UNDATED=1, for a fix that
 *  can't wait for the live site): changed pages then have no date until they change again. */
export async function knownDates({ file, live, get = fetch, wait = 3000, undated = process.env.PAGE_DATES_UNDATED === "1" }) {
  const start = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (!live) return { pages: start, sure: true };
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise(r => setTimeout(r, wait * i));
    try {
      const r = await get(`${live}/page-dates.json`, { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (r.status === 404) return { pages: start, sure: true }; // the first build with this file
      if (r.ok) return { pages: { ...start, ...await r.json() }, sure: true };
    } catch { /* try again */ }
  }
  if (!undated) throw new Error(`could not read ${live}/page-dates.json, which holds each page's date. Run the build again, or set PAGE_DATES_UNDATED=1 to go on without dates for changed pages`);
  console.warn(`could not read ${live}/page-dates.json: pages that changed go out without a date`);
  return { pages: start, sure: false };
}

/** [fingerprint, day] of a page. The day is null when the page changed and nothing says when: no date beats a wrong one. */
export function dateOf(html, was, { today, sure = true }) {
  const print = fingerprint(html);
  return was?.[0] === print ? was : [print, sure ? today : null];
}

const walk = (d, at = "") => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name), `${at}${e.name}/`) : [at + e.name]);

/** Writes the dates into the built folder. pages: every page's path. since: { path: day } for pages that can't have changed before a day (blog posts). */
export function writeDates(out, { known, pages, since = {}, today = new Date().toISOString().slice(0, 10) }) {
  const dates = {}, texts = [], all = new Set(pages);
  for (const f of walk(out).filter(f => /\.(html|xml|txt|md|json)$/.test(f))) {
    const s = readFileSync(join(out, f), "utf8");
    if (!all.has(f) && !s.includes(PAGE_DATE) && !s.includes(SITE_DATE)) continue;
    if (!f.endsWith(".html")) { texts.push([f, s]); continue; }
    let [print, day] = dateOf(s, known.pages[f], { today, sure: known.sure });
    if (day && since[f] > day) day = since[f];
    dates[f] = [print, day];
    writeFileSync(join(out, f), day ? s.replaceAll(PAGE_DATE, day)
      : s.replaceAll(`,"dateModified":"${PAGE_DATE}"`, "").replace(new RegExp(`<p\\b[^>]*>[^<]*${PAGE_DATE}[^<]*</p>`, "g"), ""));
  }
  const newest = Object.values(dates).map(d => d[1]).filter(Boolean).sort().at(-1) ?? today;
  // A page's Markdown copy says the page's day. A list of many pages leaves the sentence out.
  const inText = (f, s) => { const day = f.endsWith(".md") && dates[f.replace(/\.md$/, ".html")]?.[1]; return day ? s.replaceAll(PAGE_DATE, day) : s.replace(new RegExp(`\\s*Last updated ${PAGE_DATE}\\.`, "g"), ""); };
  // A sitemap line names its page: <lastmod>__PAGE_DATE__ about.html</lastmod>.
  for (const [f, s] of texts) writeFileSync(join(out, f), inText(f, s.replaceAll(SITE_DATE, newest)
    .replace(new RegExp(`<lastmod>${PAGE_DATE} ([^<]+)</lastmod>`, "g"), (_, p) => dates[p][1] ? `<lastmod>${dates[p][1]}</lastmod>` : "")));
  writeFileSync(join(out, "page-dates.json"), `{\n${Object.keys(dates).filter(p => p !== "404.html").sort().map(p => `${JSON.stringify(p)}:${JSON.stringify(dates[p])}`).join(",\n")}\n}\n`);
  return dates;
}
