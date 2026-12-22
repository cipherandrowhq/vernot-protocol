// Finds dead links in the built sites: a page that was not built, or an #anchor that is not on it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// `sites`: { origin: dist folder }. Checks every page of `from`; links to sites not listed are skipped.
export function deadLinks(sites, from) {
  const ids = new Map(), redirects = {}, bad = new Set();
  const idsOf = f => ids.get(f) ?? (ids.set(f, new Set([...readFileSync(f, "utf8").matchAll(/\b(?:id|name)="([^"]+)"/g)].map(m => m[1]))), ids.get(f));
  for (const [origin, dir] of Object.entries(sites)) {
    const f = join(dir, "_redirects");
    redirects[origin] = new Set(existsSync(f) ? readFileSync(f, "utf8").split("\n").map(l => l.trim().split(/\s+/)[0]).filter(Boolean) : []);
  }
  for (const page of readdirSync(sites[from], { recursive: true }).filter(f => f.endsWith(".html"))) {
    for (const m of readFileSync(join(sites[from], page), "utf8").matchAll(/<a\b[^>]*?\bhref="([^"]+)"/g)) {
      let u; try { u = new URL(m[1].replace(/&amp;/g, "&"), `${from}/${page}`); } catch { bad.add(`${page}: bad address ${m[1]}`); continue; }
      const dir = sites[u.origin];
      if (!dir) continue;
      const path = decodeURIComponent(u.pathname);
      const file = [path, `${path}.html`, `${path}index.html`, `${path}/index.html`].map(x => join(dir, x)).find(f => /\.\w+$/.test(f) && existsSync(f));
      if (!file) { if (!redirects[u.origin].has(path) && !redirects[u.origin].has(path.replace(/\.html$/, ""))) bad.add(`${page}: no page at ${u.href}`); }
      else if (u.hash && file.endsWith(".html") && !idsOf(file).has(decodeURIComponent(u.hash.slice(1)))) bad.add(`${page}: no ${u.hash} on ${u.origin}${u.pathname}`);
    }
  }
  return [...bad];
}

// Cloudflare Pages serves /x.html at /x and applies _redirects first, so "/x /x.html" never ends.
export function redirectLoops(text) {
  return text.split("\n").map(l => l.trim().split(/\s+/)).filter(([a, b]) => a && b && a.replace(/\.html$/, "") === b.replace(/[#?].*$/, "").replace(/\.html$/, "")).map(r => r.join(" "));
}
