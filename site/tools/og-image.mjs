// Makes assets/og.png (1200x630), the preview image Google, Slack, X and LinkedIn show for vernot.dev.
// The byte strip is the real VERNOT-N approval from content/data/format-side.json.
//   node tools/og-image.mjs            (needs Playwright with Chromium; fetches the Geist fonts)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = await import("playwright")); }

const side = JSON.parse(readFileSync(new URL("../content/data/format-side.json", import.meta.url), "utf8"));
const N = side.formats.find(f => f.name === "VERNOT-N");
const JSONMIN = side.formats.find(f => f.name === "JSON (minified)");
const bytes = N.full.match(/../g);
// Same field split and colours as the home page explorer.
const FIELDS = [["#a78bfa", 1], ["#60a5fa", 1], ["#22d3ee", 2], ["#34d399", 7], ["#a3e635", 8], ["#facc15", 2], ["#fb923c", 38], ["#f472b6", 2], ["#c084fc", 10], ["#2dd4bf", 3], ["#9ca3af", 32]];
let at = 0;
const strip = FIELDS.map(([c, len]) => { const s = bytes.slice(at, at + len); at += len; return `<span style="color:${c}">${s.join(" ")}</span>`; }).join(" ");

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@500;600;700&family=Geist+Mono:wght@400;600&display=block" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;background:#0c0c0d;color:#f4f4f5;font-family:Geist,system-ui,sans-serif;position:relative;overflow:hidden}
.glow{position:absolute;right:-180px;top:-220px;width:720px;height:720px;border-radius:50%;background:radial-gradient(circle,rgba(16,163,104,.32),rgba(16,163,104,0) 65%)}
.pad{position:absolute;inset:64px 72px}
.brand{display:flex;align-items:center;gap:14px;font-weight:700;font-size:30px;letter-spacing:.02em}
.brand sup{font-size:.5em;line-height:0;vertical-align:.9em;margin-left:1px;font-weight:500}
.brand svg{width:30px;height:30px;flex:none}
.brand small{font:600 16px "Geist Mono",monospace;color:#a1a1aa;border:1px solid #3f3f46;border-radius:999px;padding:5px 12px;margin-left:8px;letter-spacing:0}
h1{font-size:68px;line-height:1.03;letter-spacing:-.025em;font-weight:700;margin-top:44px;max-width:900px}
h1 em{font-style:normal;color:#34d399}
.card{position:absolute;left:0;right:0;bottom:0;border:1px solid #27272a;background:#151517;border-radius:16px;padding:22px 24px}
.card-top{display:flex;justify-content:space-between;align-items:baseline;font:600 15px "Geist Mono",monospace;color:#a1a1aa;margin-bottom:12px}
.card-top b{color:#f4f4f5;font-weight:600}
.hex{font:15px/1.65 "Geist Mono",monospace;word-spacing:1px}
.foot{display:flex;gap:26px;margin-top:14px;font:500 15px Geist,sans-serif;color:#a1a1aa}
.foot b{color:#f4f4f5;font-weight:600}
</style></head><body><div class="glow"></div><div class="pad">
<div class="brand"><svg viewBox="0 0 80 80" aria-hidden="true" focusable="false"><rect x="0" y="0" width="14" height="14" rx="3.5" fill="#f4f4f5"/><rect x="66" y="0" width="14" height="14" rx="3.5" fill="#f4f4f5"/><rect x="0" y="16.5" width="14" height="14" rx="3.5" fill="#f4f4f5"/><rect x="66" y="16.5" width="14" height="14" rx="3.5" fill="#f4f4f5"/><rect x="16.5" y="33" width="14" height="14" rx="3.5" fill="#34d399"/><rect x="49.5" y="33" width="14" height="14" rx="3.5" fill="#34d399"/><rect x="16.5" y="49.5" width="14" height="14" rx="3.5" fill="#34d399"/><rect x="49.5" y="49.5" width="14" height="14" rx="3.5" fill="#34d399"/><rect x="33" y="66" width="14" height="14" rx="3.5" fill="#34d399"/></svg><span>VERNOT<sup>™</sup></span><small>vernot.dev</small></div>
<h1>Signed proof of what AI agents say, <em>and who let them.</em></h1>
<div class="card"><div class="card-top"><span><b>VERNOT-N</b> · one agent approval, byte by byte</span><span><b>${N.bytes} bytes</b> · JSON ${JSONMIN.bytes}</span></div>
<div class="hex">${strip}</div>
<div class="foot"><span><b>ML-DSA-44</b> NIST FIPS 204</span><span><b>Works with</b> MCP · A2A · x402</span><span><b>Open spec</b> royalty free</span></div></div>
</div></body></html>`;

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await p.setContent(html, { waitUntil: "networkidle" });
await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: new URL("../assets/og.png", import.meta.url).pathname });
await b.close();
console.log("wrote assets/og.png");
