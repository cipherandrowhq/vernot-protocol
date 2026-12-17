// The Reviews tab lists paid reviews and pilot requests newest first, fits a phone, and opens the account's review.
// Run after `OUT_DIR=/tmp/admin-demo ADMIN_DEMO=1 node build.mjs`: SITE_DIST=/tmp/admin-demo node test/admin-reviews.browser.cjs
const { chromium, devices } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = process.env.SITE_DIST ? path.resolve(process.env.SITE_DIST) : path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(ROOT, decodeURI(q.url.split("?")[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", devices["iPhone 13"]]]) {
    const ctx = await b.newContext(opts); const p = await ctx.newPage();
    const errors = []; p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(base + "/admin/"); await p.waitForSelector("#f");
    await p.click("#f button"); await p.waitForSelector("[data-tab=reviews]");
    await p.click("[data-tab=reviews]"); await p.waitForSelector(".rv-table tbody tr");
    ok(await p.getAttribute("[data-tab=reviews]", "aria-selected") === "true", `${name}: Reviews tab is selected`);
    const rows = await p.$$eval(".rv-table tbody tr", (trs) => trs.map((tr) => ({ text: tr.innerText, open: tr.querySelector('a[href^="#review/"]')?.getBoundingClientRect().toJSON() })));
    ok(rows.length === 3, `${name}: three reviews listed (${rows.length})`);
    ok(/Pilot request/.test(rows[0].text) && /Paid/.test(rows[1].text) && /txn_/.test(rows[1].text), `${name}: newest first, kind and Paddle id shown`);
    const w = await p.evaluate(() => innerWidth);
    ok(rows.every((r) => r.open && r.open.left >= 0 && r.open.right <= w + 0.5), `${name}: every Open review button fits the screen`);
    await p.click('.rv-table a[href^="#review/"]');
    await p.waitForSelector(".review-out table", { timeout: 10000 });
    ok(/All reviews/.test(await p.textContent("#back")), `${name}: back goes to all reviews`);
    ok(await p.getAttribute("[data-tab=reviews]", "aria-selected") === "true", `${name}: Reviews tab stays selected on the report`);
    await p.click("#back"); await p.waitForSelector(".rv-table");
    ok(errors.length === 0, `${name}: no page errors ${errors.join("; ")}`);
    await ctx.close();
  }
  await b.close(); srv.close();
  process.exit(fail ? 1 : 0);
})();
