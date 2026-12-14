// Makes the raster icons from assets/vernot-favicon.svg: favicon.ico (16, 32, 48),
// apple-touch-icon.png (180) and icon-96.png (Google wants a multiple of 48 px), icon-192.png / icon-512.png for the web manifest.
// The PNGs sit on the site's dark background so the mark reads on any home screen.
//   node tools/icons.mjs            (needs Playwright with Chromium)
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = await import("playwright")); }

const A = new URL("../assets/", import.meta.url);
const BG = "#0d0d0c";
// Dark-scheme colours of the mark, fixed, so the raster icons do not depend on the viewer's theme.
const mark = readFileSync(new URL("vernot-favicon.svg", A), "utf8").replace(/<style>[\s\S]*?<\/style>/, "<style>.k{fill:#ededea}.g{fill:#34d399}</style>");

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
// pad = share of the edge left empty; tiny favicons keep almost none so the mark stays legible.
async function png(size, pad, bg) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * (1 - 2 * pad));
  await page.setContent(`<html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${bg}">${mark.replace('width="80" height="80"', `width="${inner}" height="${inner}"`)}</body></html>`);
  return page.screenshot({ type: "png", omitBackground: bg === "transparent" });
}
writeFileSync(new URL("apple-touch-icon.png", A), await png(180, 0.2, BG));
writeFileSync(new URL("icon-96.png", A), await png(96, 0.14, BG));
writeFileSync(new URL("icon-192.png", A), await png(192, 0.2, BG));
writeFileSync(new URL("icon-512.png", A), await png(512, 0.2, BG));
// ICO with PNG entries (Vista and later read these); rounded dark tile so the light/green mark shows on light tabs too.
const ico = [];
for (const s of [16, 32, 48]) ico.push([s, await png(s, 0.12, BG)]);
await browser.close();
const head = Buffer.alloc(6 + 16 * ico.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(ico.length, 4);
let off = head.length;
ico.forEach(([s, buf], i) => {
  const o = 6 + 16 * i;
  head.writeUInt8(s, o); head.writeUInt8(s, o + 1); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(off, o + 12); off += buf.length;
});
writeFileSync(new URL("favicon.ico", A), Buffer.concat([head, ...ico.map(([, b]) => b)]));
console.log("wrote favicon.ico, apple-touch-icon.png, icon-96.png, icon-192.png, icon-512.png");
