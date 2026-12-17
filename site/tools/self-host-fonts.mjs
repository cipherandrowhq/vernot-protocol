// Writes the self-hosted web fonts both sites use, so no page asks Google for anything.
// Before 17 Dec 2026 every page loaded fonts.googleapis.com and fonts.gstatic.com, which sent each
// visitor's IP address and the page they were on to Google (an EU privacy problem) and put a third
// party in the CSP. The files come from Fontsource (same SIL OFL 1.1 fonts Google serves, split into
// the same unicode-range subsets), so a browser still downloads only the subsets a page needs.
//
//   cd /tmp/fonts && npm i @fontsource/geist@5 @fontsource/geist-mono@5 @fontsource-variable/source-serif-4@5 \
//     @fontsource/hanken-grotesk@5 @fontsource/jetbrains-mono@5
//   node site/vernot/tools/self-host-fonts.mjs /tmp/fonts/node_modules
//
// Output: site/vernot/assets/fonts/{fonts.css,fonts-app.css,*.woff2,OFL-*.txt} and
//         site/cipherandrow/assets/fonts/{fonts.css,*.woff2,OFL-*.txt}
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const NM = process.argv[2];
if (!NM || !existsSync(NM)) throw new Error("usage: node self-host-fonts.mjs <node_modules with the @fontsource packages>");
const SITE = join(dirname(fileURLToPath(import.meta.url)), "../..");

// [package, css files, family name the site CSS uses]. Weights match the old Google Fonts URLs.
const GEIST = ["@fontsource/geist", ["400", "500", "600", "700"], "Geist"];
const GEIST_MONO = ["@fontsource/geist-mono", ["400", "600"], "Geist Mono"];
const SERIF = ["@fontsource-variable/source-serif-4", ["opsz", "opsz-italic"], "Source Serif 4"];
const HANKEN = ["@fontsource/hanken-grotesk", ["400", "500", "600", "700"], "Hanken Grotesk"];
const JB_MONO = ["@fontsource/jetbrains-mono", ["400", "600"], "JetBrains Mono"];

const OUT = [
  [join(SITE, "vernot/assets/fonts"), { "fonts.css": [GEIST, GEIST_MONO, SERIF], "fonts-app.css": [HANKEN, JB_MONO] }],
  [join(SITE, "cipherandrow/assets/fonts"), { "fonts.css": [HANKEN, JB_MONO] }],
];

function fontFaces([pkg, files, family], dir, used) {
  let css = "";
  for (const f of files) {
    const src = readFileSync(join(NM, pkg, f + ".css"), "utf8");
    // Keep woff2 only (every browser the sites support reads it) and point it at /assets/fonts/.
    css += src
      .replace(/font-family: '[^']+'/g, `font-family: '${family}'`)
      .replace(/src: url\(\.\/files\/([^)]+\.woff2)\) format\('(woff2(?:-variations)?)'\)(?:, url\([^)]+\.woff\) format\('woff'\))?;/g, (_, file, fmt) => {
        used.add([join(NM, pkg, "files", file), file]);
        return `src: url(/assets/fonts/${file}) format('${fmt}');`;
      });
  }
  return css;
}

for (const [dir, sheets] of OUT) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const used = new Set();
  for (const [name, fonts] of Object.entries(sheets)) {
    const css = fonts.map(f => fontFaces(f, dir, used)).join("\n");
    if (/url\(\.\//.test(css)) throw new Error(`${name}: a font file was not rewritten`);
    writeFileSync(join(dir, name), `/* Self-hosted fonts (SIL OFL 1.1, from Fontsource). Made by site/vernot/tools/self-host-fonts.mjs; do not edit. */\n${css}`);
  }
  for (const [from, file] of used) copyFileSync(from, join(dir, file));
  for (const [pkg] of new Set(Object.values(sheets).flat())) copyFileSync(join(NM, pkg, "LICENSE"), join(dir, `OFL-${pkg.split("/")[1]}.txt`));
  console.log(dir, used.size, "font files");
}
