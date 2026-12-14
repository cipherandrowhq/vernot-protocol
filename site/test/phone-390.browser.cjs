// Pages at 390px: nothing sticks out sideways and the key buttons keep their text inside.
// Run after `LAUNCH_DATE=2026-12-08 node build.mjs`: node test/phone-390.browser.cjs
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(ROOT, decodeURI(q.url.split("?")[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); if (!fs.existsSync(f)) f = path.join(ROOT, "404.html"); r.writeHead(f.endsWith("404.html") ? 404 : 200, { "content-type": TYPES[path.extname(f)] || "text/plain" }); r.end(fs.readFileSync(f)); }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  for (const pg of ["/", "/high-volume.html", "/how-to-use.html", "/quickstart.html", "/404-not-a-page.html"]) {
    await p.goto(base + pg); await p.waitForTimeout(300);
    const r = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll("body *")].filter(e => { if (e.closest(".scroll, pre")) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 1; }).slice(0, 4).map(e => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right));
      const btnSpill = [...document.querySelectorAll(".btn, button")].filter(e => !e.closest(".tabs, .vd-tabs") && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== "visible" || (e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > w + 1))).slice(0, 4).map(e => e.textContent.trim().slice(0, 30));
      const tables = [...document.querySelectorAll("table")].filter(t => !t.closest(".scroll") && t.getBoundingClientRect().right > w + 1).length;
      return { sw: document.documentElement.scrollWidth, w, wide, btnSpill, tables };
    });
    ok(r.sw <= r.w + 1, `${pg}: page is not wider than the phone (${r.sw} vs ${r.w}) ${r.wide.join(" | ")}`);
    ok(!r.btnSpill.length, `${pg}: no button text spills out ${r.btnSpill.join(" | ")}`);
    ok(r.tables === 0, `${pg}: every wide table sits in a scroll box (${r.tables} do not)`);
  }
  await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
