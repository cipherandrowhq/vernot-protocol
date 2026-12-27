// Browser check for the playground: sign the sample, verify it, tamper three ways, refuse a bad type.
// Run after `node build.mjs`: node test/playground.browser.cjs
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "../dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
(async () => {
  const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.posix.normalize("/" + decodeURI(q.url.split("?")[0]))); const ok = fs.existsSync(f) && fs.statSync(f).isFile(); r.writeHead(ok ? 200 : 404, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(ok ? fs.readFileSync(f) : ""); }).listen(0);
  const base = `http://localhost:${srv.address().port}`;
  const b = await chromium.launch(); const p = await b.newPage();
  const errors = []; p.on("pageerror", e => errors.push(e.message));
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
  await p.goto(base + "/playground.html");
  await p.click("#pg-sign");
  await p.waitForSelector("#pg-out:not([hidden])");
  await p.waitForSelector(".pg-v-h");
  ok(await p.textContent(".pg-v-h").then(t => t.startsWith("Valid")), "sample signs and verifies");
  const sizes = await p.$$eval(".pg-v", els => els.map(e => +e.textContent.replace(/[^\d]/g, "")));
  ok(sizes.length === 4 && sizes[1] < sizes[0] && sizes[2] > 2400 && sizes[3] > sizes[2], `sizes J ${sizes[0]}, N ${sizes[1]}, signed ${sizes[2]}, envelope ${sizes[3]}`);
  for (const [t, want] of [["content", "Refused"], ["sig", "Refused"], ["replay", "Refused"], ["none", "Valid"]]) {
    await p.click(`.pg-tamper [data-t=${t}]`); await p.waitForTimeout(400);
    ok((await p.textContent(".pg-v-h")).startsWith(want), `${t}: ${want}`);
  }
  await p.fill("#pg-msg", '{"type":"not_a_type","content":"x"}'); await p.click("#pg-sign"); await p.waitForTimeout(300);
  ok(/unknown_type/.test(await p.textContent("#pg-err")), "unknown type is refused with a clear error");
  await p.fill("#pg-msg", "{oops"); await p.click("#pg-sign"); await p.waitForTimeout(200);
  ok(/valid JSON/.test(await p.textContent("#pg-err")), "bad JSON is refused with a clear error");
  ok(errors.length === 0, "no page errors " + errors.join("; "));
  await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
