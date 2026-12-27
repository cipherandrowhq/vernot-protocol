// Text is first drawn in a font the visitor already has, then again when ours arrives. If the two differ in width or height, lines
// wrap differently and the page moves. These stand-ins are Arial and Times stretched to our fonts' measures, so it stays put.
// Runs on the built folder, before the scripts and stylesheets get their version. The dashboard's own stylesheets are left alone.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SANS = ["Arial", "Liberation Sans"], BOLD = ["Arial Bold", "Arial-BoldMT", "Liberation Sans Bold"], SERIF = ["Times New Roman", "TimesNewRomanPSMT", "Liberation Serif"];
// [weights, local fonts, size, ascent, descent] in percent: our average letter width in English text over the local font's.
const LIKE = {
  "Hanken Grotesk": [["400", SANS, 101.2, 98.82, 29.94], ["500", SANS, 101.74, 98.29, 29.78], ["600", BOLD, 94.78, 105.51, 31.97], ["700", BOLD, 95.25, 104.99, 31.81]],
  Geist: [["400", SANS, 104.95, 95.76, 28.11], ["500", SANS, 107.33, 93.64, 27.49], ["600", BOLD, 101.6, 98.92, 29.04], ["700 900", BOLD, 103.76, 96.86, 28.43]],
  "Source Serif 4": [["200 900", SERIF, 111.35, 93.04, 30.09]],
};
const face = (family, letters) => ([weight, from, size, up, down]) => `@font-face{font-family:"${family} Stand-in";font-weight:${weight};src:${from.map(f => `local("${f}")`).join(",")};size-adjust:${size}%;ascent-override:${up}%;descent-override:${down}%;line-gap-override:0%;unicode-range:${letters}}`;
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);

/** Links that fetch the fonts of a page's first screen with the page itself. Other alphabets use other files, so those pages have none. */
export const earlyFonts = (name, weights, lang) => /^(ar|bg|el|he|hi|ja|ko|ru|th|uk|zh)/.test(lang || "") ? "" : weights.map(w => `<link rel="preload" href="/assets/fonts/${name}-latin-${w}-normal.woff2" as="font" type="font/woff2" crossorigin>\n`).join("");

/** Puts the stand-in after each of `families` in the site's stylesheets and in the pages that carry their styles. */
export function steadyFonts(out, families) {
  const list = new RegExp(`"(${families.join("|")})",(?!"\\1 Stand-in")`, "g"), add = s => s.replace(list, '"$1","$1 Stand-in",'), used = new Set();
  for (const f of walk(out).filter(f => /\.(css|html)$/.test(f) && !/[/\\](account|admin|growth|fonts)[/\\]/.test(f))) {
    const was = readFileSync(f, "utf8"), now = f.endsWith(".css") ? add(was) : was.replace(/<style[^>]*>[\s\S]*?<\/style>/g, add);
    if (now !== was) { writeFileSync(f, now); for (const m of was.matchAll(list)) used.add(m[1]); }
  }
  // Only for the letters our files hold: the rest (Greek or Russian, say) stay in the visitor's own system font.
  const css = join(out, "assets/fonts/fonts.css"), fonts = readFileSync(css, "utf8"), blocks = fonts.match(/@font-face\s*\{[^}]*\}/g);
  const letters = f => [...new Set(blocks.filter(b => b.includes(`'${f}'`)).flatMap(b => b.match(/unicode-range:\s*([^;]+);/)[1].split(",").map(r => r.trim())))].join(",");
  writeFileSync(css, fonts + families.flatMap(f => LIKE[f].map(face(f, letters(f)))).join("\n") + "\n");
  for (const f of families) if (!used.has(f)) throw new Error(`steady-fonts.mjs: no stylesheet asks for "${f}",`);
}
