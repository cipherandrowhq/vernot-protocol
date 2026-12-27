// The Verify page and a trail: it names what it was given, and one click opens it, checked, in the receipt viewer.
// Run after `node build.mjs`: node test/verify-trail.browser.cjs [screenshot dir]
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path"), vm = require("vm");
const ROOT = process.env.DIST || path.join(__dirname, "../dist"), SHOTS = process.argv[2];
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.posix.normalize("/" + decodeURI(q.url.split("?")[0]))); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  const base = `http://localhost:${srv.address().port}`, b = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  const ctx = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout, CompressionStream, DecompressionStream, Blob, Response });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../assets/viewer.js"), "utf8") + ";globalThis.V = VernotViewer;", ctx);
  const s = await (await ctx.V.makeViewerDemo()).samples(), j = JSON.parse(s.withkeys);
  const n8n = JSON.stringify([{ order: "José 注文", vernot: { records: j.records, publicKey: j.keys[0] } }]);
  for (const [name, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
    let status = 404;
    const c = await b.newContext({ ...opts, deviceScaleFactor: 2 }), p = await c.newPage(), errors = [];
    // Leaving a page mid animation aborts the site's page transition. Chromium reports that as an error on every page; it is not one.
    p.on("pageerror", (e) => { if (!/^Transition was aborted/.test(e.message)) errors.push(e.message); });
    // The sample keys are not in any registry: answer for it, first "no such key", then "too busy".
    await c.route(/\/public-keys\//, (r) => r.fulfill({ status, headers: { "access-control-allow-origin": "*" }, body: "{}" }));
    const shot = async (n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/vt-${name}-${n}.png` }); };
    for (const [kind, text] of [["trail", s.withkeys], ["n8n output", n8n]]) {
      await p.goto(`${base}/verify.html`);
      await p.setInputFiles("#ck-file", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(text) });
      await p.waitForSelector("#ck-err a");
      ok(/not a single message/.test(await p.locator("#ck-err").innerText()), `${name}: ${kind} is named, not called broken`);
      await p.locator("#ck-err").scrollIntoViewIfNeeded(); await shot(`${kind.slice(0, 3)}-verify`);
      await p.click("#ck-err a"); await p.waitForSelector("#vw-out:not([hidden])");
      ok(p.url().endsWith("/receipts.html") && /Authentic/.test(await p.locator("#vw-h").innerText()), `${name}: ${kind} opens checked in the receipt viewer`);
      await p.locator("#vw-out").scrollIntoViewIfNeeded(); await shot(`${kind.slice(0, 3)}-viewer`);
    }
    await p.reload(); await p.waitForTimeout(300);
    ok(await p.locator("#vw-in").inputValue() === "", `${name}: a reload starts empty`);
    status = 429;
    await p.setInputFiles("#vw-file", { name: "t.json", mimeType: "application/json", buffer: Buffer.from(s.withkeys) });
    await p.waitForSelector("#vw-err:not([hidden])");
    ok(/neither confirmed nor refused/.test(await p.locator("#vw-err").innerText()) && await p.locator("#vw-out").isHidden(), `${name}: a busy registry is not a verdict`);
    await p.locator("#vw-err").scrollIntoViewIfNeeded(); await shot("busy");
    await p.goto(`${base}/verify.html`); await p.fill("#ck-in", "{not json"); await p.click("#ck-go"); await p.waitForSelector("#ck-err:not([hidden])");
    ok(/does not parse/.test(await p.locator("#ck-err").innerText()), `${name}: a broken file is still called broken`);
    ok(!errors.length, `${name}: no page errors ${errors.join("; ")}`);
    await c.close();
  }
  await b.close(); srv.close();
  if (fail) { console.error(`${fail} failed`); process.exit(1); }
})();
