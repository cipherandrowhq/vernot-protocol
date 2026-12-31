// Translated site pages (both sites). One file per page: <site>/i18n/<code>/pages/<key>.json, where
// key is the page path without .html and with "/" as "--" (industries/freight.html -> industries--freight).
// Each file carries `src`, the fingerprint of the English it was made from; launch builds leave out a
// stale page, so a translated page never says what the English stopped saying.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { liveText } from "./hosts.mjs";

export const PAGE_FIELDS = ["title", "seoTitle", "description", "hero", "body", "faq", "crumbs"];
export const pageKey = path => path.replace(/\.html$/, "").replace(/\//g, "--");

// The translatable part of a page; crumbs keep only their names (paths stay English).
export function pageSource(p) {
  const o = {};
  for (const k of PAGE_FIELDS) {
    const v = p[k];
    if (v === undefined || v === null || v === "") continue;
    o[k] = k === "crumbs" ? v.map(c => c[0]) : k === "faq" ? v.map(f => Array.isArray(f) ? f : [f.q, f.a]) : v;
  }
  return o;
}
export const pageFingerprint = p => createHash("sha256").update(liveText(JSON.stringify(pageSource(p)))).digest("hex").slice(0, 12);

export function loadPages(dir) {
  const out = {};
  if (existsSync(dir)) for (const f of readdirSync(dir).filter(f => f.endsWith(".json"))) out[f.slice(0, -5)] = JSON.parse(readFileSync(dir + "/" + f, "utf8"));
  return out;
}

// A translated page object: English page with the translated fields put back (crumb paths kept).
export function applyPage(p, t) {
  const x = { ...p };
  for (const k of PAGE_FIELDS) if (t[k] !== undefined && k !== "crumbs") x[k] = k === "faq" && p.faq?.[0] && !Array.isArray(p.faq[0]) ? t.faq.map(([q, a]) => ({ q, a })) : t[k];
  if (t.crumbs && p.crumbs) x.crumbs = p.crumbs.map((c, i) => [t.crumbs[i] ?? c[0], ...c.slice(1)]);
  return x;
}

// What a translated page must keep from the English: code, scripts, drawings, links, ids, placeholders,
// headings and product terms, and no more "immutable" than the English. Returns a list of problems.
import { KEEP, IMMUTABLE } from "./glossary.mjs";
const all = (s, re) => [...s.matchAll(re)].map(m => m[1] ?? m[0]).sort();
const count = (s, re) => (s.match(re) || []).length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function pageProblems(en, x, code) {
  const out = [], src = pageSource(en);
  for (const k of Object.keys(x)) if (k !== "src" && !PAGE_FIELDS.includes(k)) out.push(`unknown field ${k}`);
  for (const k of Object.keys(src)) if (x[k] === undefined) out.push(`${k} missing`);
  if (src.faq && x.faq?.length !== src.faq.length) out.push("faq count");
  if (src.crumbs && x.crumbs?.length !== src.crumbs.length) out.push("crumbs count");
  const text = o => [o.hero, o.body, ...(o.faq || []).flat()].filter(Boolean).join("\n");
  const a = text(src), b = text(x);
  const rules = [["code blocks", /<pre[\s\S]*?<\/pre>/g], ["scripts", /<script[\s\S]*?<\/script>/g], ["drawings", /<svg[\s\S]*?<\/svg>/g],
    ["placeholders", /__[A-Z][\w:-]*__/g], ["links", /href="([^"]*)"/g], ["ids", /\sid="([^"]*)"/g], ["form fields", /\sname="([^"]*)"/g]];
  for (const [what, re] of rules) if (!same(all(b, re), all(a, re))) out.push(`${what} must be unchanged`);
  for (const h of ["h1", "h2", "h3"]) if (count(b, new RegExp(`<${h}[\\s>]`, "g")) !== count(a, new RegExp(`<${h}[\\s>]`, "g"))) out.push(`${h} count`);
  const enAll = [src.title, src.description, a].join("\n"), trAll = [x.title, x.description, b].join("\n");
  for (const k of KEEP) if (enAll.includes(k) && !trAll.includes(k)) out.push(`keep "${k}" untranslated`);
  if (!IMMUTABLE[code]) out.push(`no "immutable" rule for ${code} in glossary.mjs`);
  else if (count(trAll, IMMUTABLE[code]) > count(enAll, IMMUTABLE.en)) out.push(`says "immutable" more than the English (rule: tamper-evident)`);
  return out;
}
