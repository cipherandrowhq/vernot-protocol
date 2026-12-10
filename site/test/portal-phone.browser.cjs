// Dashboard checks on a phone: hidden buttons stay hidden (the SSO button showed with SSO off), and
// tables that the site stylesheet stacks into cards keep a label on every cell.
// Run after `node build.mjs`: node test/portal-phone.browser.cjs
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(ROOT, decodeURI(q.url.split("?")[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = []; p.on("pageerror", e => errors.push(e.message));
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  await p.goto(base + "/account/?demo");
  await p.waitForSelector("#emailForm");
  const shown = await p.evaluate(() => { const x = document.createElement("button"); x.className = "btn ghost"; x.hidden = true; document.body.append(x); const d = getComputedStyle(x).display; x.remove(); return d; });
  ok(shown === "none", `a hidden .btn is not displayed (display: ${shown})`);
  await p.fill("#email", "ops@northwind.example"); await p.click("#emailForm button[type=submit]"); await p.waitForSelector(".dash");
  for (const page of ["agents", "keys", "receipts", "team", "audit"]) {
    await p.evaluate(h => { location.hash = h; }, page); await p.waitForTimeout(900);
    const r = await p.evaluate(() => {
      const out = { stacked: 0, unlabeled: [] };
      for (const t of document.querySelectorAll(".page table")) {
        const head = t.querySelector("thead"); if (!head || getComputedStyle(head).display !== "none") continue;
        const names = [...head.querySelectorAll("th")].map(th => th.textContent.trim());
        for (const tr of t.querySelectorAll("tbody tr")) [...tr.children].forEach((td, i) => { out.stacked++; if (names[i] && td.dataset.l !== names[i]) out.unlabeled.push(names[i]); });
      }
      return out;
    });
    ok((page !== "agents" || r.stacked > 0) && r.unlabeled.length === 0, `${page}: every stacked cell has its column label (${r.stacked} cells${r.unlabeled.length ? ", missing " + [...new Set(r.unlabeled)].join(", ") : ""})`);
  }
  ok(errors.length === 0, "no page errors " + errors.join("; "));
  await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
