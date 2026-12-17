// Design review of the docs pages (17 Dec 2026): opaque header, anchor jumps, the version badge, the OTel guide.
// Run after `node build.mjs`: node test/docs-review.browser.cjs   (DIST=<dir> to test another build)
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = process.env.DIST || path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
const PUBLISHED = fs.readFileSync(path.join(__dirname, "../../cipherandrow/content/site.mjs"), "utf8").match(/sdkPublished:\s*"([^"]+)"/)[1];
(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(ROOT, decodeURI(q.url.split("?")[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); const ok = fs.existsSync(f); r.writeHead(ok ? 200 : 404, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };

  // 16. FAQ: the sticky header is opaque, and a jump to an answer lands just below it.
  for (const [name, vp] of [["desktop", DESK], ["phone", PHONE]]) for (const scheme of ["light", "dark"]) {
    const p = await b.newPage({ viewport: vp, colorScheme: scheme }); await p.goto(`${base}/faq.html`);
    const bg = await p.evaluate(() => getComputedStyle(document.querySelector(".site-head")).backgroundColor);
    ok(!/\/ 0?\.\d+\)$|rgba\(.*, 0?\.\d+\)$/.test(bg), `16 ${name} ${scheme}: the header is opaque (${bg})`);
    await p.close();
  }
  for (const [name, vp] of [["desktop", DESK], ["phone", PHONE]]) for (const id of ["available-now", "verify-years-later", "cloud-outage"]) {
    const p = await b.newPage({ viewport: vp }); await p.goto(`${base}/faq.html#${id}`); await p.waitForTimeout(2500);
    const m = await p.evaluate((id) => { const e = document.getElementById(id), h = document.querySelector(".site-head").getBoundingClientRect(); return { top: Math.round(e.getBoundingClientRect().top), head: Math.round(h.bottom) }; }, id);
    ok(m.top >= m.head && m.top <= m.head + 60, `16 ${name}: #${id} lands just under the header (top ${m.top}, header ends ${m.head})`);
    await p.close();
  }

  // 17. The header badge shows the published SDK version.
  { const p = await b.newPage({ viewport: DESK }); await p.goto(`${base}/faq.html`);
    const t = (await p.locator(".site-head .tag").first().innerText()).trim();
    ok(t === `v${PUBLISHED}`, `17 header badge reads the published version (${t}, published ${PUBLISHED})`);
    await p.close(); }

  // 18. OTel guide: the release pill sits on its own line, contents numbers are one column, phone code shows it scrolls.
  { const p = await b.newPage({ viewport: DESK }); await p.goto(`${base}/claude-opentelemetry.html`); await p.waitForTimeout(300);
    const m = await p.evaluate(() => { const tag = document.querySelector(".note > .tag:first-child"); const note = tag.parentElement; const rg = document.createRange(); rg.setStartAfter(tag); rg.setEndAfter(note.lastChild); const first = rg.getClientRects()[0]; return { tagBottom: tag.getBoundingClientRect().bottom, textTop: first.top }; });
    ok(m.textTop >= m.tagBottom - 1, `18 the Next SDK release pill is on its own line (pill ends ${m.tagBottom}, text starts ${m.textTop})`);
    const nums = await p.evaluate(() => [...document.querySelectorAll(".toc-side a span, .pp-toc a span")].filter((s) => s.offsetParent).map((s) => { const r = s.getBoundingClientRect(); const rg = document.createRange(); rg.setStartAfter(s); rg.setEndAfter(s.parentElement.lastChild); return { n: s.textContent, right: Math.round(r.right * 2) / 2, text: Math.round(rg.getBoundingClientRect().left * 2) / 2 }; }));
    const rights = new Set(nums.map((x) => x.right)), texts = new Set(nums.map((x) => x.text));
    ok(nums.length >= 10 && rights.size === 1 && texts.size === 1, `18 contents numbers 1 to ${nums.length} end in one column and the titles start in one (${[...rights].join("/")} | ${[...texts].join("/")})`);
    await p.close(); }
  { const p = await b.newPage({ viewport: PHONE }); await p.goto(`${base}/claude-opentelemetry.html`); await p.waitForTimeout(400);
    const m = await p.evaluate(() => [...document.querySelectorAll("main pre")].map((e) => ({ over: e.scrollWidth > e.clientWidth + 1, hint: e.classList.contains("x-more") })));
    ok(m.some((x) => x.over) && m.every((x) => x.over === x.hint), `18 phone: every code block that scrolls sideways shows a fade edge (${m.filter((x) => x.hint).length} of ${m.filter((x) => x.over).length})`);
    const end = await p.evaluate(async () => { const e = [...document.querySelectorAll("main pre")].find((x) => x.scrollWidth > x.clientWidth + 1); e.scrollLeft = e.scrollWidth; await new Promise((r) => setTimeout(r, 150)); return e.classList.contains("x-more"); });
    ok(!end, "18 phone: scrolled to its end, the code block drops the fade");
    await p.close(); }

  await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
