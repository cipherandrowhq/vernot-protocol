// Agent controls screens in the dashboard, on sample data. Off (no features.agent_controls): no link, no page,
// no usage numbers. On: the agents list, the inline kill confirm, Cloud as a control root, at 390 px too.
// Run from site/vernot: node test/portal-agent-controls.browser.cjs (serves the source files, no build needed).
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const SITE = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
(async () => {
  const srv = http.createServer((q, r) => {
    const u = decodeURI(q.url.split("?")[0]);
    const f = u.startsWith("/account/") ? path.join(SITE, "portal", u.slice(9) || "index.html") : path.join(SITE, u);
    const ok = f.startsWith(SITE) && fs.existsSync(f) && fs.statSync(f).isFile();
    let body = ok ? fs.readFileSync(f) : "";
    if (ok && f.endsWith(path.join("portal", "index.html"))) body = body.toString().replace("__VERNOT_API__", "demo").replace(/<link href="https:\/\/fonts[^>]*>/, "");
    r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(body);
  }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  const open = async (query, vp = { width: 1280, height: 900 }) => {
    const p = await b.newPage({ viewport: vp, isMobile: vp.width < 500, hasTouch: vp.width < 500 });
    const errors = []; p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${base}/account/?${query}#controls`);
    await p.waitForSelector("#emailForm");
    await p.fill("#email", "ops@northwind.example"); await p.click("#emailForm button[type=submit]");
    await p.waitForSelector(".dash"); await p.waitForTimeout(500);
    return { p, errors };
  };

  { const { p, errors } = await open("demo");
    ok(!(await p.$('a[data-go="controls"]')), "off: no Agent controls link");
    ok((await p.textContent(".main h1")) === "Overview" && !(await p.$("#controlsMount")), "off: #controls opens the overview");
    ok(!(await p.content()).includes("Protected agents"), "off: no agent counts in usage");
    ok(errors.length === 0, "off: no page errors " + errors.join("; "));
    await p.close(); }

  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const { p, errors } = await open("demo&agent_controls", vp);
    const w = vp.width;
    ok(Boolean(await p.$('a[data-go="controls"]')) && Boolean(await p.$("#controlsMount .panel")), `${w}: link and page`);
    ok((await p.$$("#controlsMount tbody tr[data-agent]")).length === 5, `${w}: five protected agents`);
    ok(await p.$eval('tr[data-agent="invoice-bot"] .ac-act', (c) => !c.querySelector("button") && c.querySelector("a")?.getAttribute("href") === "https://gateway.northwind.example/v1/guard/ui" && c.textContent === "Gateway console"),
      `${w}: a named agent has no kill button and links to its gateway console`);
    ok(await p.$eval('tr[data-agent="sha256:' + "b7".repeat(32) + '"] .ac-act', (c) => !c.querySelector("button, a") && c.textContent === "In gateway console"),
      `${w}: a hashed name with no console link says where to stop it`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}: no sideways scroll`);
    await p.click("#controlsMount button.btn.danger");
    ok(Boolean(await p.$(".ac-confirm")), `${w}: kill asks inline first`);
    await p.click(".ac-confirm button.btn.danger");
    ok((await p.textContent(".ac-confirm .msg")).includes("Paste the revocation"), `${w}: without Cloud as a root, a kill needs a pasted revocation`);
    await p.click(".ac-confirm button.btn.ghost");
    ok(!(await p.$(".ac-confirm")), `${w}: cancel closes the confirm`);
    await p.click("text=Turn on"); await p.waitForSelector("#controlsMount .codebox");
    ok((await p.textContent("#controlsMount .codebox")).includes("key_id"), `${w}: Cloud root on shows the root entry to copy`);
    await p.click("#controlsMount button.btn.danger"); await p.click(".ac-confirm button.btn.danger");
    await p.waitForSelector("text=Kill pending");
    ok(true, `${w}: kill queued shows Kill pending`);
    ok(errors.length === 0, `${w}: no page errors ` + errors.join("; "));
    await p.close();
  }
  await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
