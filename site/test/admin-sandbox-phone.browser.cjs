// On a phone, staff can reach Approve and Decline on every sandbox request without scrolling sideways.
// Run after `ADMIN_DEMO=1 node build.mjs`: node test/admin-sandbox-phone.browser.cjs  (SITE_DIST=<dir> for another build)
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = process.env.SITE_DIST ? path.resolve(process.env.SITE_DIST) : path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(ROOT, decodeURI(q.url.split("?")[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = []; p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base + "/admin/#sandbox"); await p.waitForSelector("#f");
  await p.click("#f button"); await p.waitForTimeout(500);
  await p.evaluate(() => { location.hash = "#sandbox"; });
  await p.waitForSelector("[data-approve]", { timeout: 10000 });
  const m = await p.evaluate(() => [...document.querySelectorAll("[data-approve], [data-decline], .sbx-note")].map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.approve ? "approve" : e.dataset.decline ? "decline" : "note", inside: r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 40 }; }));
  ok(m.length > 0, `sandbox requests render (${m.length} controls)`);
  const out = m.filter((x) => !x.inside);
  ok(!out.length, `every Approve, Decline and note box fits the screen${out.length ? ` (${out.length} cut: ${[...new Set(out.map((x) => x.id))].join(", ")})` : ""}`);
  ok(errors.length === 0, `no page errors ${errors.join("; ")}`);
  await b.close(); srv.close();
  process.exit(fail ? 1 : 0);
})();
