// Renders the blog covers into ../assets/covers/<topic>{,-dark}.webp. Run `npm ci` in ../../cipherandrow/field3d first. Needs Playwright.
// Usage: node render.cjs [topic...]
const { chromium } = require("playwright"), fs = require("fs"), path = require("path"), F = path.join(__dirname, "../../cipherandrow/field3d");
const { build } = require(path.join(F, "node_modules/esbuild")), OUT = path.join(__dirname, "../assets/covers"), W = 1440, H = 720;
(async () => {
  const js = (await build({ entryPoints: [path.join(__dirname, "covers.js")], bundle: true, write: false, format: "iife", globalName: "Covers", nodePaths: [path.join(F, "node_modules")], define: { PEOPLE: "{}" } })).outputFiles[0].text;
  const b = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }); fs.mkdirSync(OUT, { recursive: true });
  await Promise.all([false, true].map(async dark => {
    const p = await b.newPage(); await p.setContent("<body></body>"); await p.addScriptTag({ content: js });
    for (const n of process.argv.length > 2 ? process.argv.slice(2) : await p.evaluate(() => Covers.NAMES)) { const u = await p.evaluate(([n, dark, w, h]) => Covers.draw(n, dark, w, h), [n, dark, W, H]), f = `${n}${dark ? "-dark" : ""}.webp`, buf = Buffer.from(u.split(",")[1], "base64"); fs.writeFileSync(path.join(OUT, f), buf); console.log(f, (buf.length / 1024).toFixed(0) + " KB"); }
  }));
  await b.close();
})();
