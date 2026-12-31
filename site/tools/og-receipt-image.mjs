// Makes assets/og-receipt.png (1200x630), what Slack, email and iMessage show under a pasted receipt link.
// Every link shows the same picture, also a broken or forged one, so it carries no tick and no words about the result.
//   node tools/og-receipt-image.mjs            (needs Playwright with Chromium)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const font = (w) => readFileSync(new URL(`../assets/fonts/geist-latin-${w}-normal.woff2`, import.meta.url)).toString("base64");
const K = "#17171a", G = "#0f8f60";
const sq = [[0, 0], [66, 0], [0, 16.5], [66, 16.5], [16.5, 33], [49.5, 33], [16.5, 49.5], [49.5, 49.5], [33, 66]];
const mark = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 80 80">${sq.map(([x, y]) => `<rect x="${x}" y="${y}" width="14" height="14" rx="3.5" fill="${y < 20 ? K : G}"/>`).join("")}</svg>`;
const row = (a, b) => `<div class="row"><i style="width:${a}px"></i><b style="width:${b}px"></b></div>`;
const html = `<!doctype html><style>
${[400, 600].map((w) => `@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font(w)});font-weight:${w}}`).join("")}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;background:#f1f0ec;font-family:Geist;color:${K};position:relative;overflow:hidden}
.name{position:absolute;left:84px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;gap:34px}
.name h1{font-size:84px;font-weight:600;letter-spacing:-.03em;line-height:1}
.name p{font-size:30px;color:#66655f}
.paper{position:absolute;right:84px;top:84px;width:430px;height:620px;background:#fff;border:1px solid #dddbd4;border-radius:22px 22px 0 0;padding:40px;box-shadow:0 24px 60px rgba(23,23,26,.10)}
.head{height:26px;width:210px;border-radius:7px;background:${K};margin:36px 0 34px}
.row{display:grid;grid-template-columns:110px 1fr;align-items:center;height:46px;border-top:1px solid #eceae4}
.row i,.row b{height:12px;border-radius:6px;background:#d9d7d0}.row b{background:#a9a79f}
.btn{height:50px;width:190px;border-radius:25px;background:${G};margin-top:30px}
</style><div class="name">${mark(92)}<h1>Signed<br>receipt</h1><p>VERNOT by Cipher &amp; Row</p></div>
<div class="paper">${mark(40)}<div class="head"></div>${row(64, 190)}${row(48, 230)}${row(70, 150)}${row(56, 210)}${row(66, 170)}</div>`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await p.setContent(html); await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: new URL("../assets/og-receipt.png", import.meta.url).pathname });
await b.close();
