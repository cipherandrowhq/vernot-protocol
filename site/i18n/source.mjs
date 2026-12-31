// The English each blog translation is made from, and its fingerprint.
// A translation stores `src`, the fingerprint of the English it was made from. When the English
// post changes, the fingerprint changes and the build leaves that translation out (and lists it)
// until it is translated again, so a translated page never says what the English stopped saying.
// Only the launch build enforces this; preview builds (noindex) show stale translations too.
//   node i18n/source.mjs              fingerprint of every post
//   node i18n/source.mjs <slug>       that post's English, as JSON, in the shape a translation has
//   node i18n/source.mjs --stale <code>  posts and pages missing or stale in that language
//   node i18n/source.mjs --stale all    everything stale, in every language; fails if there is any (CI)
//   node i18n/source.mjs --page <path>   a site page's English (pages in TRANSLATED_PAGES), as JSON
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { liveText } from "./hosts.mjs";

// Draft notes are never translated or published, so they are not part of the fingerprint.
export const FIELDS = ["title", "seoTitle", "description", "summary", "tldr", "body", "faq"];

export function sourceOf(p) {
  const o = {};
  for (const k of FIELDS) if (p[k] !== undefined && p[k] !== null && p[k] !== "") o[k] = p[k];
  return o;
}
export const fingerprint = p => createHash("sha256").update(liveText(JSON.stringify(sourceOf(p)))).digest("hex").slice(0, 12);

// vernot.dev pages that are translated (Jack, 6 Dec 2026: main pages; docs stay English).
// r/index.html (receipt links) is skipped in a build with RECEIPT_LINKS=0.
export const TRANSLATED_PAGES = ["index.html", "industries.html", "use-cases.html", "standards.html", "r/index.html"];

// One language: i18n/<code>.mjs ({ ui, posts }) plus one i18n/<code>/<slug>.json per post.
export async function loadLang(code) {
  const t = (await import(fileURLToPath(new URL(`./${code}.mjs`, import.meta.url)))).default;
  const dir = fileURLToPath(new URL(`./${code}/`, import.meta.url));
  const posts = { ...(t.posts || {}) };
  if (existsSync(dir)) for (const f of readdirSync(dir).filter(f => f.endsWith(".json"))) posts[f.slice(0, -5)] = JSON.parse(readFileSync(dir + f, "utf8"));
  return { ui: t.ui || {}, posts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Translations are made from the live build's English: launch features stay off unless
  // LAUNCH_FEATURES=1 is set, as on the live site. Translating launch-features English makes every
  // translated page stale (404) in the live build.
  process.env.LAUNCH ??= "1";
  // VERNOT Cloud is open on the live site (20 Dec 2026): translate the open English.
  process.env.CLOUD_OPEN ??= "1"; process.env.CLOUD_API_LIVE ??= "1"; process.env.CLOUD_PAGES ??= "1";
  const { POSTS } = await import("../content/posts.mjs");
  const [a, b] = process.argv.slice(2);
  const { PAGES } = await import("../content/pages.mjs");
  const { pageKey, pageSource, pageFingerprint, loadPages } = await import("./pages.mjs");
  const pages = PAGES.filter(p => TRANSLATED_PAGES.includes(p.path));
  const list = async code => {
    const t = await loadLang(code), tp = loadPages(fileURLToPath(new URL(`./${code}/pages`, import.meta.url)));
    const state = (have, src) => !have ? "missing" : have.src !== src ? "stale" : "";
    return [...POSTS.map(p => [p.slug, state(t.posts[p.slug], fingerprint(p))]), ...pages.map(p => [`page:${p.path}`, state(tp[pageKey(p.path)], pageFingerprint(p))])]
      .filter(([, s]) => s).map(l => l.join(" "));
  };
  if (a === "--stale" && b === "all") {
    const codes = readdirSync(new URL(".", import.meta.url)).filter(c => existsSync(new URL(`./${c}/pages`, import.meta.url)));
    const stale = [];
    for (const c of codes) stale.push(...(await list(c)).filter(l => l.endsWith(" stale")).map(l => `${c} ${l}`));
    console.log(stale.length ? stale.join("\n") : `vernot: no stale translation in ${codes.length} languages`);
    if (stale.length) process.exitCode = 1;
  } else if (a === "--stale") {
    for (const l of await list(b)) console.log(l);
  } else if (a === "--page") {
    const p = pages.find(x => x.path === b);
    if (!p) throw new Error(`not a translated page: ${b}`);
    console.log(JSON.stringify({ src: pageFingerprint(p), ...pageSource(p) }, null, 2));
  } else if (a) {
    const p = POSTS.find(x => x.slug === a);
    if (!p) throw new Error(`no post ${a}`);
    console.log(JSON.stringify({ src: fingerprint(p), ...sourceOf(p) }, null, 2));
  } else for (const p of POSTS) console.log(fingerprint(p), p.slug);
}
