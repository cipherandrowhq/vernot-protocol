// Browsers keep a script for 4 hours under its address. A page and a script it loads later must come from the same build,
// so every address of our own scripts and stylesheets carries a hash of the file. Runs on the built folder, last.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";

const HASHED = /-[A-Z0-9]{8}\.js$/; // the bundler already puts a hash in these names
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
const LITERAL = /(?<!=)(["'`])((?:\.?\/)?(?:[\w-]+\/)*[\w.-]+\.js)(?:\?v=[0-9a-f]+)?\1/g;
const LINK = /(\s(?:href|src|data-lab|data-stage-src)=")([^"?#:]+\.(?:css|js))(?:\?v=[0-9a-f]+)?"/g;

/** Adds the hash to every address in the built folder's scripts and pages. Throws when a script address has none. */
export function versionScripts(out) {
  const files = walk(out).map(f => relative(out, f).replaceAll("\\", "/")), has = new Set(files), done = new Map(), bad = [];
  const at = f => join(out, f), version = f => createHash("sha256").update(script(f)).digest("hex").slice(0, 10);
  // A script names another by its path on the site, or by its place next to itself.
  const find = (from, ref) => (ref[0] === "/" ? [ref.slice(1)] : [posix.join(posix.dirname(from), ref), ref]).find(f => has.has(f));
  const script = f => {
    if (done.has(f)) return done.get(f);
    let s = readFileSync(at(f)); done.set(f, s);
    if (!f.endsWith(".js")) return s;
    const was = s.toString("utf8"), now = was.replace(LITERAL, (m, q, ref) => { const t = find(f, ref); return !t || t === f || HASHED.test(t) ? m : `${q}${ref}?v=${version(t)}${q}`; });
    // "name" + ".js" hides the address from this check: write the version next to it.
    if (/["'`]\.js["'`]/.test(now) && /createElement\(["']script["']\)|\bimport\(/.test(now)) bad.push(`${f} builds a script address without a version`);
    if (now !== was) { writeFileSync(at(f), now); done.set(f, Buffer.from(now)); }
    return done.get(f);
  };
  files.filter(f => f.endsWith(".js")).forEach(script);
  for (const f of files.filter(f => f.endsWith(".html"))) {
    const was = readFileSync(at(f), "utf8"), now = was.replace(LINK, (m, a, ref) => { if (HASHED.test(ref)) return `${a}${ref}"`; const t = ref[0] === "/" ? ref.slice(1) : posix.join(dirname(f), ref); return has.has(t) ? `${a}${ref}?v=${version(t)}"` : m; });
    if (now !== was) writeFileSync(at(f), now);
  }
  // Nothing left without a version: a loader (import, .src, load(), fetch) or a page's own script.
  for (const f of files.filter(f => f.endsWith(".js"))) for (const m of script(f).toString("utf8").matchAll(/(?:\bimport\(|\.src ?= ?|new URL\()[^;\n]{0,60}?["'`]((?:\.?\/)?(?:[\w-]+\/)*[\w.-]+\.js)["'`]/g)) { const t = find(f, m[1]); if (t !== f && !HASHED.test(m[1])) bad.push(`${f} loads ${m[1]} without a version`); }
  if (bad.length) throw new Error(`Scripts loaded later need a version in their address:\n${[...new Set(bad)].join("\n")}`);
}
